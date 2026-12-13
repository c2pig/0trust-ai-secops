import { type StateStore } from '@c2pig/lab-runtime';
import {
  AGENT, EMPTY_AUDIT, LAB_SLUG, PERSONAS, type AisSessionState, type RoleId
} from '../../src/contracts/aisContract.ts';
import type { AgentIdentityVerifier, SandboxAgentIdentity } from '../../services/identity/agentIdentity.ts';
import type { KmsSigner } from '../../services/kms/signer.ts';
import { appendLedger, emptyEvidence, pseudonym, type NewLedgerEvent } from '../../services/ledger/ledger.ts';
import type { EvidenceQueue } from '../../services/evidence/store.ts';
import { rid } from '../../services/shared/crypto.ts';
import { toCanonicalEvent } from '../../services/telemetry/canonical.ts';
import { count, type SinkEnv, type TelemetrySink } from '../../services/telemetry/sink.ts';
import type { TinesEnv } from '../../services/soar/tines3b.ts';

export const STATE_PREFIX = `lab:${LAB_SLUG}:`;
export const STATE_TTL_SECONDS = 3600;
const MAX_EVENTS = 60;

export interface AisEnv extends SinkEnv, TinesEnv {
  GCP_PROJECT_ID?: string;
  GCP_REGION?: string;
  VERTEX_MODEL?: string;
  GCP_KMS_TOKEN_KEY_VERSION?: string;
  GCP_KMS_APPROVAL_KEY_VERSION?: string;
  GCP_KMS_LEDGER_KEY_VERSION?: string;
  GCP_KMS_SOAR_KEY_VERSION?: string;
  KMS_SANDBOX_FALLBACK?: string;
  KMS_FAIL_CLOSED?: string;
  LLM_SANDBOX_FALLBACK?: string;
  AGENT_IDENTITY_SANDBOX_FALLBACK?: string;
  AGENT_IDENTITY_ISSUER?: string;
  AGENT_IDENTITY_AUDIENCE?: string;
  AGENT_ENGINE_RESOURCE?: string;
  AGENT_API_ENABLED?: string;
  AGENT_RUNS_REMOTE?: string;
  AGENT_API_BASE_URL?: string;
  EVIDENCE_BUCKET?: string;
  EVIDENCE_RETENTION_DAYS?: string;
  EVIDENCE_SESSION_BUCKETS?: string;
  EVIDENCE_SESSION_LOCATION?: string;
  EVIDENCE_SESSION_DAILY_MAX?: string;
}

export interface EngineDeps {
  env: AisEnv;
  signers: { token: KmsSigner; approval: KmsSigner; ledger: KmsSigner; soar: KmsSigner; agentSandbox: KmsSigner };
  sandboxIdentity: SandboxAgentIdentity;
  verifier: AgentIdentityVerifier;
  agentCredentialSource?: () => Promise<string>;
  agentInvoke?: (classMethod: string, input: Record<string, unknown>) => Promise<unknown>;
  fetchImpl?: typeof fetch;
  /** Optional test-only Tines HTTP transport override (never a local SOAR fallback). */
  tinesFetchImpl?: typeof fetch;
  telemetry?: TelemetrySink;
  evidence?: EvidenceQueue;
  tp?: string;
}

export interface ActionResult {
  httpStatus: number;
  outcomeCode: string;
  message: string;
  state: AisSessionState;
  data?: Record<string, unknown>;
}

export interface Ctx {
  state: AisSessionState;
  deps: EngineDeps;
  tp: string;
  traceId: string;
  spanId?: string;
  taskId?: string;
}

export function mkCtx(state: AisSessionState, deps: EngineDeps, tp: string): Ctx {
  const parts = tp.split('-');
  return { state, deps, tp, traceId: parts[1] || '0'.repeat(32), spanId: parts[2] };
}

export function tele(
  c: Ctx,
  e: { layer: AisSessionState['events'][number]['layer']; summary: string; httpStatus?: number; outcomeCode?: string }
): void {
  c.state.events = [{ id: rid('evt'), at: new Date().toISOString(), traceparent: c.tp, ...e }, ...c.state.events].slice(0, MAX_EVENTS);
}

export async function emit(
  c: Ctx,
  actor: RoleId | 'agent' | 'system',
  e: Omit<NewLedgerEvent, 'actor_pseudo'> & { reason_code?: string; args_digest?: string; requested_scope?: string; granted_scope?: string }
): Promise<void> {
  const email = actor === 'agent' ? AGENT.owner : actor === 'system' ? 'system@fincore.example' : PERSONAS[actor].email;
  const actor_pseudo = await pseudonym(email);
  const { reason_code, args_digest, requested_scope, granted_scope, ...ledgerFields } = e;
  const row = await appendLedger(c.state.evidence, c.deps.signers.ledger, { ...ledgerFields, actor_pseudo });
  c.deps.evidence?.items.push({ kind: 'rows', session: c.state.sessionId, rows: [row] });

  const canonical = toCanonicalEvent({
    event_id: rid('ev'),
    trace_id: c.traceId,
    span_id: c.spanId,
    session_id: c.state.sessionId,
    task_id: c.taskId,
    type: e.type,
    system: e.system,
    action: e.action,
    reason_code: reason_code ?? e.outcome,
    outcome: e.outcome,
    actor_pseudo,
    agent_spiffe_id: AGENT.spiffeId,
    args_digest,
    ledger_seq: row.seq,
    requested_scope,
    granted_scope,
    tines_run_id: e.tines_run_id
  });
  c.deps.telemetry?.addEvent(canonical);
  count('ais.decisions', { type: canonical.type, decision: canonical.decision, reason_code: canonical.reason_code });
}

export async function rootSpan<T extends { httpStatus: number; outcomeCode?: string }>(
  c: Ctx,
  name: string,
  attrsFn: () => Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const t0 = Date.now();
  const prevSpan = c.spanId;
  const spanId = c.deps.telemetry?.newSpanId() ?? prevSpan;
  c.spanId = spanId;
  try {
    const out = await fn();
    c.deps.telemetry?.addSpan({
      traceId: c.traceId,
      spanId: spanId!,
      parentSpanId: prevSpan,
      name,
      startMs: t0,
      endMs: Date.now(),
      attrs: { ...attrsFn(), 'http.status_code': out.httpStatus, '0trust.outcome': out.outcomeCode ?? 'OK' },
      error: out.httpStatus >= 500 ? out.outcomeCode : undefined
    });
    return out;
  } finally {
    c.spanId = prevSpan;
  }
}

export async function withSpan<T>(
  c: Ctx,
  name: string,
  attrs: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>,
  extra?: (r: T) => Record<string, string | number | boolean | undefined>
): Promise<T> {
  const t0 = Date.now();
  const prevSpan = c.spanId;
  const spanId = c.deps.telemetry?.newSpanId() ?? prevSpan;
  c.spanId = spanId;
  try {
    const out = await fn();
    c.deps.telemetry?.addSpan({
      traceId: c.traceId,
      spanId: spanId!,
      parentSpanId: prevSpan,
      name,
      startMs: t0,
      endMs: Date.now(),
      attrs: { ...attrs, ...(extra ? extra(out) : {}) }
    });
    return out;
  } finally {
    c.spanId = prevSpan;
  }
}

export function res(c: Ctx, httpStatus: number, outcomeCode: string, message: string, data?: Record<string, unknown>): ActionResult {
  c.state.updatedAt = new Date().toISOString();
  return { httpStatus, outcomeCode, message, state: c.state, ...(data ? { data } : {}) };
}

export function recompute(state: AisSessionState): void {
  state.counters = {
    skillCalls: state.skillTraces.filter((s) => s.egressDecision === 'allow').length,
    deniedCalls: state.events.filter((e) => (e.httpStatus ?? 200) >= 400).length,
    injectionFlags: state.injectionFlags.length,
    withheldClaims: state.cases.reduce((acc, c) => acc + c.withheldClaims.length, 0),
    proposals: state.proposals.length,
    approvals: state.proposals.filter((p) => p.approvalToken !== undefined).length,
    tinesRuns: state.proposals.filter((p) => p.tines?.status === 'DISPATCHED').length
  };
  state.updatedAt = new Date().toISOString();
}

export async function createDefaultSessionState(sessionId: string, deps: EngineDeps): Promise<AisSessionState> {
  const [tokenMode, approvalMode, ledgerMode, soarMode] = await Promise.all([
    deps.signers.token.getMode(),
    deps.signers.approval.getMode(),
    deps.signers.ledger.getMode(),
    deps.signers.soar.getMode()
  ]);
  const allKms = [tokenMode, approvalMode, ledgerMode, soarMode].every((m) => m === 'gcp-cloud-kms');
  return {
    sessionId,
    activeRole: 'sam',
    activeScenario: null,
    identityMode: deps.verifier.mode,
    signerMode: allKms ? 'gcp-cloud-kms' : 'ephemeral-p256-sandbox',
    replayEvents: [],
    observedEventIds: [],
    cases: [],
    proposals: [],
    chat: [
      {
        id: rid('msg'),
        at: new Date().toISOString(),
        role: 'system',
        actor: 'system',
        text: 'FinCore AI SecOps Specialist desk ready. Replay a telemetry burst or ask a triage question as Sam (On-call SecOps), then switch to Lee (Auditor) to verify the cryptographic chain.'
      }
    ],
    skillTraces: [],
    exchanges: [],
    tokens: [],
    injectionFlags: [],
    evidence: emptyEvidence(),
    events: [],
    missionAudit: JSON.parse(JSON.stringify(EMPTY_AUDIT)),
    counters: { skillCalls: 0, deniedCalls: 0, injectionFlags: 0, withheldClaims: 0, proposals: 0, approvals: 0, tinesRuns: 0 },
    updatedAt: new Date().toISOString()
  };
}

const memoryFallback = new Map<string, AisSessionState>();

export async function loadSessionState(kv: StateStore | undefined, sessionId: string, deps: EngineDeps): Promise<AisSessionState> {
  const key = `${STATE_PREFIX}${sessionId}`;
  if (kv) {
    const raw = await kv.get(key);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as AisSessionState;
        if (parsed && parsed.sessionId === sessionId) return parsed;
      } catch {
        /* reset corrupt state */
      }
    }
  } else if (memoryFallback.has(key)) {
    return structuredClone(memoryFallback.get(key)!);
  }
  const fresh = await createDefaultSessionState(sessionId, deps);
  await saveSessionState(kv, fresh);
  return fresh;
}

export async function saveSessionState(kv: StateStore | undefined, state: AisSessionState): Promise<void> {
  const key = `${STATE_PREFIX}${state.sessionId}`;
  if (kv) {
    await kv.put(key, JSON.stringify(state), { expirationTtl: STATE_TTL_SECONDS });
  } else {
    memoryFallback.set(key, structuredClone(state));
  }
}

export function resetMemorySessionsForTests(): void {
  memoryFallback.clear();
}
