/**
 * Canonical afi.event/v1 operational decision event (ids, reason codes, hashes only).
 */
export interface CanonicalEvent {
  schema: 'afi.event/v1';
  event_id: string;
  at: string;
  lab: 'ai-secops';
  trace_id: string;
  span_id?: string;
  session_id: string;
  task_id?: string;
  type: string;
  system: string;
  action: string;
  decision: 'allow' | 'deny' | 'info';
  reason_code: string;
  severity: 'info' | 'warn' | 'critical';
  outcome: string;
  actor: { user: string; agent: string };
  args_digest: string;
  policy: string;
  ledger: { written: boolean; seq?: number };
  requested_scope?: string;
  granted_scope?: string;
  tines_run_id?: string;
}

export interface CanonicalEventInput {
  event_id: string;
  trace_id: string;
  span_id?: string;
  session_id: string;
  task_id?: string;
  type: string;
  system: string;
  action: string;
  reason_code: string;
  outcome: string;
  actor_pseudo: string;
  agent_spiffe_id: string;
  args_digest?: string;
  ledger_seq?: number;
  requested_scope?: string;
  granted_scope?: string;
  tines_run_id?: string;
}

export function toCanonicalEvent(i: CanonicalEventInput): CanonicalEvent {
  const denied = i.type.endsWith('.denied') || i.reason_code.includes('DENIED') || i.reason_code.includes('BLOCKED') || i.reason_code.includes('FAILED') || i.reason_code.includes('MISMATCH') || i.reason_code.includes('VIOLATION') || i.reason_code.includes('ESCALATION') || i.reason_code.includes('FLAGGED');
  const decision: CanonicalEvent['decision'] = denied ? 'deny' : i.type.startsWith('audit.') || i.type.startsWith('evidence.') ? 'info' : 'allow';
  const severity: CanonicalEvent['severity'] = i.reason_code.includes('TAMPER') || i.reason_code.includes('INJECTION') || i.reason_code.includes('FAILED') ? 'critical' : denied ? 'warn' : 'info';
  return {
    schema: 'afi.event/v1',
    event_id: i.event_id,
    at: new Date().toISOString(),
    lab: 'ai-secops',
    trace_id: i.trace_id,
    ...(i.span_id ? { span_id: i.span_id } : {}),
    session_id: i.session_id,
    ...(i.task_id ? { task_id: i.task_id } : {}),
    type: i.type,
    system: i.system,
    action: i.action,
    decision,
    reason_code: i.reason_code,
    severity,
    outcome: i.outcome,
    actor: { user: i.actor_pseudo, agent: i.agent_spiffe_id },
    args_digest: i.args_digest ?? '',
    policy: 'ai-secops-policy@v1',
    ledger: { written: i.ledger_seq !== undefined, ...(i.ledger_seq !== undefined ? { seq: i.ledger_seq } : {}) },
    ...(i.requested_scope ? { requested_scope: i.requested_scope } : {}),
    ...(i.granted_scope ? { granted_scope: i.granted_scope } : {}),
    ...(i.tines_run_id ? { tines_run_id: i.tines_run_id } : {})
  };
}
