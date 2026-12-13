import {
  parseHardenedJsonRequest, parseOrCreateTraceparent, readTraceparent, sanitizeSessionId,
  type BaseCloudRunEnv, type StateStore
} from '@c2pig/lab-runtime';
import {
  API_PREFIX, INSIDER_ACTIONS, REPLAY_SCENARIOS,
  type InsiderAction, type RoleId, type ScenarioId
} from '../src/contracts/aisContract.ts';
import { commitEvidence } from '../services/evidence/store.ts';
import { resolveTinesConfig } from '../services/soar/tines3b.ts';
import { exporterHealth, type ExporterHealth } from '../services/telemetry/sink.ts';
import { decideApproval, replayApproval } from './engine/approval.ts';
import { insiderAction, sealEvidenceBatch, verifyAuditChain } from './engine/audit.ts';
import { runChatTurn, startReplayScenario } from './engine/chatAgent.ts';
import {
  createDefaultSessionState, loadSessionState, recompute, saveSessionState,
  type AisEnv, type EngineDeps
} from './engine/core.ts';

export type AisRuntimeEnv = BaseCloudRunEnv & AisEnv;
export type DepsFactory = (env: AisRuntimeEnv) => EngineDeps;

const NO_STORE = { 'Cache-Control': 'no-store' };
const bad = (error: string) => Response.json({ error }, { status: 400, headers: NO_STORE });
const SCENARIOS = new Set<ScenarioId>(REPLAY_SCENARIOS.map((s) => s.id));
const ROLES = new Set<RoleId>(['sam', 'lee']);

export interface RuntimeStatus {
  lab: string;
  revision: string;
  signers: { token: string; approval: string; ledger: string; soar: string };
  agentIdentity: string;
  tinesConfigured: boolean;
  allReal: boolean;
  telemetry: ExporterHealth;
  evidence: { mode: string; retentionDays: number };
}

export async function runtimeStatus(env: AisRuntimeEnv, deps: EngineDeps): Promise<RuntimeStatus> {
  const [token, approval, ledger, soar] = await Promise.all([
    deps.signers.token.getMode(),
    deps.signers.approval.getMode(),
    deps.signers.ledger.getMode(),
    deps.signers.soar.getMode()
  ]);
  const tinesConfigured = !!(await resolveTinesConfig(env, deps.fetchImpl));
  const revision = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.K_REVISION ?? 'local';
  const kmsReal = [token, approval, ledger, soar].every((m) => m === 'gcp-cloud-kms');
  return {
    lab: 'ai-secops',
    revision,
    signers: { token, approval, ledger, soar },
    agentIdentity: deps.verifier.mode,
    tinesConfigured,
    allReal: kmsReal && deps.verifier.mode === 'gcp-agent-identity' && tinesConfigured,
    telemetry: exporterHealth(env),
    evidence: { mode: deps.evidence?.store.mode ?? 'none', retentionDays: deps.evidence?.store.retentionDays ?? 0 }
  };
}

function recordAgentContent(
  deps: EngineDeps,
  i: { sid: string; tp: string; user: string; action: string; httpStatus: number; outcomeCode: string; prompt: string; response: string }
): void {
  try {
    deps.telemetry?.addContent({
      schema: 'agent.content/v1',
      at: new Date().toISOString(),
      lab: 'ai-secops',
      trace_id: i.tp.split('-')[1] ?? '',
      session_id: i.sid,
      actor_user: i.user,
      action: i.action,
      decision: i.httpStatus >= 500 ? 'error' : i.httpStatus >= 400 ? 'deny' : 'allow',
      reason_code: i.outcomeCode,
      prompt: i.prompt,
      response: i.response
    });
  } catch {
    /* telemetry never fails a request */
  }
}

export async function finishRequest(deps: EngineDeps): Promise<void> {
  const parts = (deps.tp ?? '').split('-');
  await commitEvidence(deps.evidence, { traceId: parts[1] ?? '0'.repeat(32), spanId: parts[2] }, deps.telemetry);
  await deps.telemetry?.flush();
}

export async function handleAisRequest(request: Request, env: AisRuntimeEnv, makeDeps: DepsFactory): Promise<Response> {
  const deps = makeDeps(env);
  try { return await route(request, env, deps); }
  finally { await finishRequest(deps); }
}

const inflight = new Set<string>();
export async function guardInflight(key: string, run: () => Promise<Response>): Promise<Response> {
  if (inflight.has(key)) {
    return Response.json({ httpStatus: 409, outcomeCode: 'REQUEST_IN_PROGRESS', message: 'Same request is already running.' }, { status: 409, headers: NO_STORE });
  }
  inflight.add(key);
  try { return await run(); }
  finally { inflight.delete(key); }
}

async function route(request: Request, env: AisRuntimeEnv, deps: EngineDeps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '').replace(API_PREFIX, '') || '/';
  const method = request.method;
  const kv = env.STATE_KV as StateStore | undefined;

  if (method === 'GET' && path === '/state') {
    const sid = sanitizeSessionId(request.headers.get('x-session-id') || url.searchParams.get('session'));
    const state = await loadSessionState(kv, sid, deps);
    return Response.json(state, { headers: NO_STORE });
  }
  if (method === 'GET' && path === '/.well-known/jwks.json') {
    return Response.json(
      { keys: [await deps.signers.token.getJwk(), await deps.signers.soar.getJwk()] },
      { headers: { 'Cache-Control': 'public, max-age=300' } }
    );
  }
  if (method === 'GET' && path === '/status') return Response.json(await runtimeStatus(env, deps), { headers: NO_STORE });
  if (method === 'GET' && path === '/scenarios') return Response.json({ scenarios: REPLAY_SCENARIOS, insider: INSIDER_ACTIONS }, { headers: NO_STORE });
  if (method !== 'POST') return Response.json({ error: 'NOT_FOUND', path }, { status: 404 });

  const parsed = await parseHardenedJsonRequest(request, { requireSessionId: true });
  if (!parsed.ok) return parsed.response;
  const tp = parseOrCreateTraceparent(readTraceparent(request.headers)).traceparent;
  deps.tp = tp;
  const headers = { ...NO_STORE, traceparent: tp };
  const sid = sanitizeSessionId(parsed.sessionId);
  const b = parsed.body;
  const state = await loadSessionState(kv, sid, deps);
  const reply = async (r: { httpStatus: number; state: typeof state }) => {
    await saveSessionState(kv, r.state);
    return Response.json(r, { status: r.httpStatus, headers });
  };

  switch (path) {
    case '/reset': {
      const fresh = await createDefaultSessionState(sid, deps);
      await saveSessionState(kv, fresh);
      return Response.json(fresh, { headers });
    }
    case '/role': {
      const role = String(b.role || '') as RoleId;
      if (!ROLES.has(role)) return bad('INVALID_ROLE');
      state.activeRole = role;
      recompute(state);
      return reply({ httpStatus: 200, state });
    }
    case '/replay': return guardInflight(`${sid}|${path}|${JSON.stringify(b)}`, async () => {
      const scenarioId = String(b.scenarioId || '') as ScenarioId;
      if (!SCENARIOS.has(scenarioId)) return bad('INVALID_SCENARIO');
      return reply(await startReplayScenario(state, scenarioId, tp, deps));
    });
    case '/chat': return guardInflight(`${sid}|${path}|${JSON.stringify(b)}`, async () => {
      const prompt = String(b.prompt || '');
      const role = b.role ? (String(b.role) as RoleId) : undefined;
      if (role && !ROLES.has(role)) return bad('INVALID_ROLE');
      const result = await runChatTurn(state, {
        prompt,
        role,
        includeUncitedProbe: b.includeUncitedProbe !== false,
        requestProposal: b.requestProposal === true
      }, tp, deps);
      const replyMsg = (result.data?.reply as { text?: string } | undefined)?.text ?? result.message;
      recordAgentContent(deps, {
        sid, tp, user: role ?? state.activeRole, action: 'chat.turn',
        httpStatus: result.httpStatus, outcomeCode: result.outcomeCode, prompt, response: replyMsg
      });
      return reply(result);
    });
    case '/approval/decide': return guardInflight(`${sid}|${path}|${JSON.stringify(b)}`, async () => {
      const approver = String(b.approver || state.activeRole) as RoleId;
      const decision = b.decision === 'reject' ? 'reject' : 'approve';
      if (!ROLES.has(approver) || typeof b.proposalId !== 'string') return bad('INVALID_APPROVAL');
      return reply(await decideApproval(state, { proposalId: b.proposalId, approver, decision }, tp, deps));
    });
    case '/approval/replay': {
      const mode = b.mode === 'edited' ? 'edited' : 'reuse';
      if (typeof b.proposalId !== 'string') return bad('INVALID_APPROVAL');
      return reply(await replayApproval(state, { proposalId: b.proposalId, mode }, tp, deps));
    }
    case '/evidence/seal': return reply(await sealEvidenceBatch(state, tp, deps));
    case '/insider': {
      const action = String(b.action || '') as InsiderAction;
      if (!INSIDER_ACTIONS.some((a) => a.id === action)) return bad('INVALID_ACTION');
      return reply(await insiderAction(state, action, tp, deps));
    }
    case '/audit': {
      const action = String(b.action || 'verify');
      if (action !== 'verify') return bad('INVALID_ACTION');
      return reply(await verifyAuditChain(state, tp, deps));
    }
    default:
      return Response.json({ error: 'NOT_FOUND', path }, { status: 404 });
  }
}
