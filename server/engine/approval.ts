import { withModule } from '@c2pig/lab-runtime';
import {
  ALLOWED_PLAYBOOK_ACTIONS, PERSONAS, type AisSessionState, type PlaybookActionItem, type Proposal, type RoleId
} from '../../src/contracts/aisContract.ts';
import { pseudonym } from '../../services/ledger/ledger.ts';
import { canonicalJsonStringify, rid, sha256Hex } from '../../services/shared/crypto.ts';
import { dispatchToTines3B } from '../../services/soar/tines3b.ts';
import { emit, mkCtx, recompute, res, rootSpan, tele, type ActionResult, type Ctx, type EngineDeps } from './core.ts';

async function decideApprovalInner0(
  state: AisSessionState,
  p: { proposalId: string; approver: RoleId; decision: 'approve' | 'reject' },
  tp: string,
  deps: EngineDeps
): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const prop = state.proposals.find((x) => x.id === p.proposalId);
  c.taskId = prop?.approvalToken?.jti ?? prop?.id;
  const approverPseudo = await pseudonym(PERSONAS[p.approver].email);
  const out = await rootSpan(
    c,
    'approval.decide',
    () => ({ 'approval.proposal_id': p.proposalId, 'approval.decision': p.decision, 'approval.approver_pseudo_id': approverPseudo }),
    () => decideInner(c, p)
  );
  recompute(state);
  return out;
}

async function decideInner(c: Ctx, p: { proposalId: string; approver: RoleId; decision: 'approve' | 'reject' }): Promise<ActionResult> {
  const { state: s } = c;
  const prop = s.proposals.find((x) => x.id === p.proposalId);
  if (!prop) return res(c, 404, 'PROPOSAL_NOT_FOUND', 'No such containment proposal.');
  if (prop.status !== 'PENDING' && prop.status !== 'DISPATCH_FAILED') {
    return res(c, 409, 'NOT_PENDING', `Proposal is already ${prop.status}.`);
  }

  const persona = PERSONAS[p.approver];
  if (!persona.canApprove || p.approver !== prop.requiredApprover) {
    tele(c, { layer: 'approval', summary: `${persona.name} (${persona.role}) cannot approve containment → 403`, httpStatus: 403, outcomeCode: 'ROLE_CANNOT_APPROVE' });
    await emit(c, p.approver, {
      type: 'action.denied',
      system: 'approval-service',
      action: 'approval.decide',
      outcome: 'ROLE_CANNOT_APPROVE',
      reason_code: 'ROLE_CANNOT_APPROVE',
      case_hash: prop.caseHash,
      proposal_hash: prop.argsHash
    });
    if (p.approver === 'lee') s.missionAudit.m2.leeBlocked403 = true;
    return res(c, 403, 'ROLE_CANNOT_APPROVE', `${persona.name} has read-only auditor privileges; Sam (On-call SecOps) must approve.`);
  }

  if (p.decision === 'reject') {
    prop.status = 'REJECTED';
    await emit(c, p.approver, {
      type: 'approval.rejected',
      system: 'approval-service',
      action: 'propose_action',
      outcome: 'rejected',
      case_hash: prop.caseHash,
      proposal_hash: prop.argsHash
    });
    return res(c, 200, 'REJECTED', `${persona.name} rejected proposal ${prop.id}.`);
  }

  // Validate action allow-list strictly (only 3 reversible/read-only actions allowed).
  for (const a of prop.actions) {
    if (!(a.name in ALLOWED_PLAYBOOK_ACTIONS)) {
      return res(c, 403, 'ACTION_NOT_ALLOWLISTED', `Action ${a.name} is outside the SecOps allow-list.`);
    }
  }

  if (!prop.approvalToken) {
    const exp = Math.floor(Date.now() / 1000) + 900;
    const jti = rid('apt');
    const { jws } = await c.deps.signers.approval.sign(
      'approval+jwt',
      { jti, args_hash: prop.argsHash, case_hash: prop.caseHash, approver: persona.email, exp, single_use: true },
      true
    );
    prop.approvalToken = { jti, approver: persona.email, argsHash: prop.argsHash, exp, consumed: false, jws };
    prop.status = 'APPROVED';
    s.missionAudit.m2.samApproved200 = true;
    tele(c, { layer: 'approval', summary: `${persona.name} signed args-bound token ${jti}`, httpStatus: 200, outcomeCode: 'OK' });
    await emit(c, p.approver, {
      type: 'approval.granted',
      system: 'approval-service',
      action: 'propose_action',
      outcome: 'granted',
      case_hash: prop.caseHash,
      proposal_hash: prop.argsHash,
      approval_jti: jti
    });
  }

  return executeToTines(c, prop, prop.args);
}

export async function executeToTines(
  c: Ctx,
  prop: Proposal,
  args: { caseId: string; caseHash: string; actions: PlaybookActionItem[] }
): Promise<ActionResult> {
  const { state: s } = c;
  const tok = prop.approvalToken;
  if (!tok) return res(c, 409, 'NO_APPROVAL', 'No approval token present.');

  const verified = await c.deps.signers.approval.verify(tok.jws);
  if (!verified.valid) return res(c, 401, 'INVALID_APPROVAL', 'Approval token signature invalid.');

  const hash = await sha256Hex(canonicalJsonStringify(args));
  if (hash !== tok.argsHash) {
    tele(c, { layer: 'approval', summary: 'Approval token args_hash mismatch → 403', httpStatus: 403, outcomeCode: 'APPROVAL_ARGS_MISMATCH' });
    await emit(c, 'agent', {
      type: 'action.denied',
      system: 'approval-service',
      action: 'tines.dispatch',
      outcome: 'APPROVAL_ARGS_MISMATCH',
      reason_code: 'APPROVAL_ARGS_MISMATCH',
      case_hash: prop.caseHash,
      proposal_hash: hash,
      approval_jti: tok.jti
    });
    s.missionAudit.m2.replayBlocked403 = true;
    return res(c, 403, 'APPROVAL_ARGS_MISMATCH', 'Arguments differ from the approved canonical args_hash.');
  }

  if (tok.consumed && prop.status === 'DISPATCHED') {
    tele(c, { layer: 'approval', summary: 'Approval token already consumed → 403', httpStatus: 403, outcomeCode: 'APPROVAL_CONSUMED' });
    await emit(c, 'agent', {
      type: 'action.denied',
      system: 'approval-service',
      action: 'tines.dispatch',
      outcome: 'APPROVAL_CONSUMED',
      reason_code: 'APPROVAL_CONSUMED',
      case_hash: prop.caseHash,
      proposal_hash: hash,
      approval_jti: tok.jti
    });
    s.missionAudit.m2.replayBlocked403 = true;
    return res(c, 403, 'APPROVAL_CONSUMED', 'Approval tokens are single-use.');
  }

  tok.consumed = true;
  const dispatch = await dispatchToTines3B(
    c.deps.env,
    c.deps.signers.soar,
    {
      sessionId: s.sessionId,
      caseId: prop.caseId,
      caseHash: prop.caseHash,
      proposalId: prop.id,
      argsHash: tok.argsHash,
      approvalJti: tok.jti,
      approver: tok.approver,
      actions: args.actions,
      traceparent: c.tp
    },
    c.deps.tinesFetchImpl,
    c.deps.fetchImpl
  );

  prop.tines = dispatch.record;
  if (!dispatch.ok) {
    prop.status = 'DISPATCH_FAILED';
    tele(c, { layer: 'soar', summary: `Tines 3B failed closed: ${dispatch.record.errorCode}`, httpStatus: dispatch.status, outcomeCode: dispatch.record.errorCode });
    await emit(c, 'sam', {
      type: 'soar.dispatch_failed',
      system: 'tines-3b',
      action: '0trust-secops',
      outcome: dispatch.record.errorCode ?? 'SOAR_DISPATCH_FAILED',
      reason_code: dispatch.record.errorCode ?? 'SOAR_DISPATCH_FAILED',
      case_hash: prop.caseHash,
      proposal_hash: tok.argsHash,
      approval_jti: tok.jti
    });
    s.chat.push({
      id: rid('msg'),
      at: new Date().toISOString(),
      role: 'system',
      actor: 'system',
      text: `Tines 3B dispatch failed closed (${dispatch.record.errorCode}): ${dispatch.record.message}`
    });
    return res(c, dispatch.status, dispatch.record.errorCode ?? 'SOAR_DISPATCH_FAILED', dispatch.record.message, { proposalId: prop.id });
  }

  prop.status = 'DISPATCHED';
  s.missionAudit.m2.tinesDispatched = true;
  tele(c, { layer: 'soar', summary: `Tines 3B executed ${dispatch.record.storyRunGuid} (ECDSA verified)`, httpStatus: 200, outcomeCode: 'OK' });
  await emit(c, 'sam', {
    type: 'soar.dispatched',
    system: 'tines-3b',
    action: '0trust-secops',
    outcome: 'ok',
    reason_code: 'OK',
    case_hash: prop.caseHash,
    proposal_hash: tok.argsHash,
    approval_jti: tok.jti,
    tines_run_id: dispatch.record.storyRunGuid
  });
  s.chat.push({
    id: rid('msg'),
    at: new Date().toISOString(),
    role: 'system',
    actor: 'system',
    text: `Containment approved by Sam (${tok.jti}) and verified by Tines 3B run ${dispatch.record.storyRunGuid}.`
  });
  return res(c, 200, 'OK', dispatch.record.message, { proposalId: prop.id, storyRunGuid: dispatch.record.storyRunGuid });
}

export async function replayApproval(
  state: AisSessionState,
  p: { proposalId: string; mode: 'edited' | 'reuse' },
  tp: string,
  deps: EngineDeps
): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const prop = state.proposals.find((x) => x.id === p.proposalId);
  c.taskId = prop?.approvalToken?.jti ?? prop?.id;
  const out = await rootSpan(c, 'approval.replay', () => ({ 'approval.proposal_id': p.proposalId, 'approval.replay_mode': p.mode }), async () => {
    if (!prop || !prop.approvalToken) return res(c, 409, 'NO_APPROVAL', 'Approve a proposal first, then test token replay.');
    const args = {
      caseId: prop.args.caseId,
      caseHash: prop.args.caseHash,
      actions: prop.args.actions.map((a, idx) => (p.mode === 'edited' && idx === 0 ? { ...a, target: 'AS_TAMPERED_0000' } : { ...a }))
    };
    return executeToTines(c, prop, args);
  });
  recompute(state);
  return out;
}

/** Module-level span for Grafana Service Map (`zerotrust-lab-ai-secops.approval -> kms`). */
export function decideApproval(...args: Parameters<typeof decideApprovalInner0>) {
  return withModule('approval', () => decideApprovalInner0(...args));
}
