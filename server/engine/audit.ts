import {
  PERSONAS, type AisSessionState, type AuditVerification, type InsiderAction
} from '../../src/contracts/aisContract.ts';
import { sealBatch, verifyBatches, verifyLedger } from '../../services/ledger/ledger.ts';
import { rid } from '../../services/shared/crypto.ts';
import { replayApproval } from './approval.ts';
import { emit, mkCtx, recompute, res, rootSpan, tele, type ActionResult, type EngineDeps } from './core.ts';

export async function verifyAuditChain(state: AisSessionState, tp: string, deps: EngineDeps): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const out = await rootSpan(c, 'audit.verify', () => ({ 'audit.role': state.activeRole }), async () => {
    if (state.activeRole !== 'lee') {
      return res(c, 403, 'AUDITOR_ROLE_REQUIRED', 'Switch role to Lee (Auditor) to sign off chain verification.');
    }

    const ledgerRes = await verifyLedger(state.evidence, deps.signers.ledger);
    const batchesOk = await verifyBatches(state.evidence, deps.signers.ledger);

    const latestCase = state.cases.at(-1);
    const latestProp = state.proposals.at(-1);
    const findings: string[] = [];
    if (!ledgerRes.ok) findings.push(`Hash chain or KMS signature failed at ledger seq #${ledgerRes.firstBadSeq}.`);
    if (!batchesOk) findings.push('Sealed Merkle batch verification failed.');
    if (!state.replayEvents.length) findings.push('No alert telemetry recorded yet.');
    if (!latestCase) findings.push('No cited case drafted yet.');
    if (!latestProp?.approvalToken) findings.push('No KMS-signed human approval token recorded yet.');
    if (!latestProp?.tines?.storyRunGuid || !latestProp.tines.callbackVerified) {
      findings.push('No verified Tines 3B story_run_guid recorded yet.');
    }

    const ok = ledgerRes.ok && batchesOk && findings.length === 0;
    const verification: AuditVerification = {
      at: new Date().toISOString(),
      auditor: PERSONAS.lee.email,
      ok,
      ledgerOk: ledgerRes.ok,
      batchesOk,
      firstBadSeq: ledgerRes.firstBadSeq,
      checkedRows: ledgerRes.checked,
      chainLinks: {
        alertCount: state.replayEvents.length,
        caseHash: latestCase?.caseHash,
        proposalHash: latestProp?.argsHash,
        approvalJti: latestProp?.approvalToken?.jti,
        tinesRunId: latestProp?.tines?.storyRunGuid,
        tinesCallbackVerified: Boolean(latestProp?.tines?.callbackVerified),
        evidenceMode: deps.evidence?.store.mode ?? 'memory-sandbox'
      },
      findings
    };
    state.evidence.lastVerify = verification;

    if (!ledgerRes.ok || !batchesOk) {
      state.missionAudit.m4.tamperDetected400 = true;
      tele(c, { layer: 'ledger', summary: `Auditor Lee detected chain tamper at seq #${ledgerRes.firstBadSeq}`, httpStatus: 400, outcomeCode: 'LEDGER_TAMPER_DETECTED' });
      await emit(c, 'lee', {
        type: 'audit.tamper_detected',
        system: 'evidence-ledger',
        action: 'audit.verify',
        outcome: 'LEDGER_TAMPER_DETECTED',
        reason_code: 'LEDGER_TAMPER_DETECTED'
      });
      return res(c, 400, 'LEDGER_TAMPER_DETECTED', findings[0] ?? 'Ledger tamper detected.', { verification });
    }

    if (ok) state.missionAudit.m4.leeVerifiedOk = true;
    tele(c, { layer: 'ledger', summary: `Lee verified ${ledgerRes.checked} ledger rows (${ok ? 'CHAIN COMPLETE' : 'INCOMPLETE'})`, httpStatus: 200, outcomeCode: ok ? 'CHAIN_VERIFIED' : 'CHAIN_INCOMPLETE' });
    await emit(c, 'lee', {
      type: 'audit.verified',
      system: 'evidence-ledger',
      action: 'audit.verify',
      outcome: ok ? 'CHAIN_VERIFIED' : 'CHAIN_INCOMPLETE',
      reason_code: ok ? 'CHAIN_VERIFIED' : 'CHAIN_INCOMPLETE',
      case_hash: latestCase?.caseHash,
      proposal_hash: latestProp?.argsHash,
      approval_jti: latestProp?.approvalToken?.jti,
      tines_run_id: latestProp?.tines?.storyRunGuid
    });
    return res(c, 200, ok ? 'CHAIN_VERIFIED' : 'CHAIN_INCOMPLETE', ok ? 'Full cryptographic chain verified from alert to Tines 3B outcome.' : findings.join(' '), { verification });
  });
  recompute(state);
  return out;
}

export async function sealEvidenceBatch(state: AisSessionState, tp: string, deps: EngineDeps): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const out = await rootSpan(c, 'evidence.seal', () => ({}), async () => {
    const mode = deps.evidence?.store.mode === 'gcs-retention-lock' ? 'gcs-retention-lock' : 'object-lock-emulated';
    const batch = await sealBatch(state.evidence, deps.signers.ledger, {
      retentionDays: deps.evidence?.store.retentionDays ?? 90,
      mode
    });
    if (!batch) return res(c, 409, 'NOTHING_TO_SEAL', 'No new ledger rows since the last sealed batch.');
    deps.evidence?.items.push({ kind: 'batch', session: state.sessionId, batch });
    state.missionAudit.m4.batchSealed = true;
    tele(c, { layer: 'ledger', summary: `Sealed Merkle batch ${batch.id} (${batch.fromSeq}..${batch.toSeq})`, httpStatus: 200, outcomeCode: 'OK' });
    return res(c, 200, 'OK', `Sealed ${batch.id} (${batch.merkleRoot.slice(0, 12)}…).`, { batch });
  });
  recompute(state);
  return out;
}

export async function insiderAction(state: AisSessionState, action: InsiderAction, tp: string, deps: EngineDeps): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  if (action === 'forge_approval') {
    const prop = state.proposals.find((p) => p.approvalToken);
    if (!prop) return res(c, 409, 'NO_APPROVAL', 'Approve a proposal first, then run the edited-args replay test.');
    return replayApproval(state, { proposalId: prop.id, mode: 'edited' }, tp, deps);
  }
  if (action === 'bypass_tines') {
    tele(c, { layer: 'soar', summary: 'Blocked unverified Tines execution spoof → 403', httpStatus: 403, outcomeCode: 'TINES_SIGNATURE_REQUIRED' });
    await emit(c, 'agent', {
      type: 'action.denied',
      system: 'tines-3b',
      action: 'soar.bypass_probe',
      outcome: 'TINES_SIGNATURE_REQUIRED',
      reason_code: 'TINES_SIGNATURE_REQUIRED'
    });
    recompute(state);
    return res(c, 403, 'TINES_SIGNATURE_REQUIRED', 'Tines execution cannot be marked complete without an ECDSA-verified Tines 3B response.');
  }
  // tamper_ledger
  if (!state.evidence.ledger.length) return res(c, 409, 'EMPTY_LEDGER', 'Generate at least one ledger row before testing tamper detection.');
  state.evidence.ledger[0].outcome = 'TAMPERED_BY_INSIDER';
  tele(c, { layer: 'ledger', summary: 'Insider mutated ledger row #1 outcome (signature & hash now invalid)', httpStatus: 200, outcomeCode: 'TAMPER_INJECTED' });
  state.chat.push({
    id: rid('msg'),
    at: new Date().toISOString(),
    role: 'system',
    actor: 'system',
    text: 'Insider probe mutated ledger row #1. Switch to Lee (Auditor) and run Chain Verify to catch the tamper.'
  });
  recompute(state);
  return res(c, 200, 'TAMPER_INJECTED', 'Mutated ledger row #1; run Auditor verify to detect the broken hash/signature.');
}
