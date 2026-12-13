import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, MessageSquare, Play, Send, ShieldAlert, UserCheck } from 'lucide-react';
import {
  INSIDER_ACTIONS, PERSONAS, REPLAY_SCENARIOS,
  type AisSessionState, type InsiderAction, type Proposal, type ReplayTelemetryEvent, type RoleId, type ScenarioId
} from '../../contracts/aisContract.ts';

export interface LastResult {
  label: string;
  httpStatus: number;
  outcomeCode: string;
  message?: string;
}

interface Props {
  state: AisSessionState;
  busy: boolean;
  last: LastResult | null;
  onRole: (role: RoleId) => void;
  onReplayScenario: (scenarioId: ScenarioId) => void;
  onChat: (prompt: string, opts?: { requestProposal?: boolean }) => void;
  onDecide: (proposal: Proposal, approver: RoleId, decision: 'approve' | 'reject') => void;
  onReplayApproval: (proposal: Proposal, mode: 'edited' | 'reuse') => void;
  onSeal: () => void;
  onAuditVerify: () => void;
  onInsider: (action: InsiderAction) => void;
}

export const DeskPane: React.FC<Props> = ({
  state, busy, last, onRole, onReplayScenario, onChat, onDecide, onReplayApproval, onSeal, onAuditVerify, onInsider
}) => {
  const [draft, setDraft] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<ReplayTelemetryEvent | null>(null);

  const submitChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    onChat(text);
  };

  return (
    <section className="sds-pane" aria-label="Analyst Desk · AI SecOps Chat">
      <div className="sds-pane-header">
        <div>
          <div className="sds-eyebrow">Left Pane · FinCore Analyst Desk</div>
          <h2 className="sds-pane-title">AI SecOps Specialist Chat</h2>
        </div>

        <div className="sds-segmented" data-focus="ais-role-switch" role="group" aria-label="Active Analyst Desk role">
          {(['sam', 'lee'] as const).map((r) => (
            <button
              key={r}
              type="button"
              disabled={busy}
              className={`sds-segmented-btn ${state.activeRole === r ? 'is-active' : ''}`}
              onClick={() => onRole(r)}
            >
              <UserCheck size={13} />
              <span>{r === 'sam' ? 'Sam · SecOps' : 'Lee · Auditor'}</span>
            </button>
          ))}
        </div>
      </div>

      {last && (
        <div className={`sds-banner ${last.httpStatus >= 400 ? 'sds-banner-danger' : 'sds-banner-ok'}`} role="status">
          <strong>{last.httpStatus} {last.outcomeCode}</strong> — {last.message || last.label}
        </div>
      )}

      <div className="sds-pane-body sds-stack">
        {/* Replay launcher */}
        <div className="sds-card" data-focus="ais-replay-bar">
          <div className="sds-card-title">1. Replay Recorded Attack Telemetry (<code>afi.event/v1</code>)</div>
          <div className="sds-chip-row">
            {REPLAY_SCENARIOS.map((sc) => (
              <button
                key={sc.id}
                type="button"
                disabled={busy}
                className={`btn btn-sm ${state.activeScenario === sc.id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onReplayScenario(sc.id)}
              >
                <Play size={12} />
                <span>{sc.mission}: {sc.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Chat window */}
        <div className="sds-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="sds-card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <MessageSquare size={15} />
            <span>2. Chat with AI SecOps Specialist ({PERSONAS[state.activeRole].name})</span>
          </div>

          <div
            data-testid="ais-chat-stream"
            style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 420, overflowY: 'auto', padding: 8, background: 'var(--bg-subtle, #0f172a0d)', borderRadius: 8 }}
          >
            {state.chat.map((m) => {
              const prop = m.proposalId ? state.proposals.find((p) => p.id === m.proposalId) : undefined;
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: m.role === 'user' ? 'flex-end' : 'stretch',
                    maxWidth: m.role === 'user' ? '85%' : '100%',
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border-subtle, #cbd5e1)',
                    background: m.role === 'user' ? 'var(--accent-soft, #eff6ff)' : 'var(--surface-card, #ffffff)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, opacity: 0.75, marginBottom: 4 }}>
                    <strong>{m.role === 'user' ? PERSONAS[m.actor as RoleId]?.name ?? m.actor : m.actor === 'secops-agent' ? 'AI SecOps Specialist' : 'System'}</strong>
                    <span>{m.modelMode ? m.modelMode : new Date(m.at).toLocaleTimeString()}</span>
                  </div>

                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.45 }}>{m.text}</div>

                  {m.citedEventIds && m.citedEventIds.length > 0 && (
                    <div className="sds-chip-row" style={{ marginTop: 8 }}>
                      {m.citedEventIds.map((eid) => (
                        <button
                          key={eid}
                          type="button"
                          className="sds-pill sds-pill-info"
                          onClick={() => setSelectedEvent(state.replayEvents.find((ev) => ev.event_id === eid) ?? null)}
                        >
                          [{eid}]
                        </button>
                      ))}
                    </div>
                  )}

                  {m.withheldClaims && m.withheldClaims.length > 0 && (
                    <div className="sds-callout" style={{ marginTop: 8, fontSize: 12 }}>
                      <AlertTriangle size={14} />
                      <span>{m.withheldClaims.length} uncited claim withheld by citation gate ({m.withheldClaims[0].reason}).</span>
                    </div>
                  )}

                  {m.injectionFlags && m.injectionFlags.length > 0 && (
                    <div className="sds-banner sds-banner-danger" style={{ marginTop: 8, fontSize: 12 }}>
                      <ShieldAlert size={14} />
                      <span>
                        Prompt injection quarantined in <code>{m.injectionFlags[0].eventId}.{m.injectionFlags[0].field}</code>: {m.injectionFlags[0].quotedSnippet}
                      </span>
                    </div>
                  )}

                  {m.skillTraces && m.skillTraces.length > 0 && (
                    <div className="sds-muted" style={{ marginTop: 6, fontSize: 11 }}>
                      Skills via agent-egress-gw: {m.skillTraces.map((t) => `${t.skill}(${t.rowCount})`).join(' → ')}
                    </div>
                  )}

                  {prop && (
                    <div className="sds-card" data-focus="ais-approval-card" style={{ marginTop: 10, borderColor: 'var(--accent-primary)' }}>
                      <div className="sds-card-title" style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Human Approval Required · {prop.id}</span>
                        <span className="sds-pill sds-pill-info">{prop.status}</span>
                      </div>
                      <div className="sds-muted" style={{ fontSize: 12, marginBottom: 6 }}>
                        <code>args_hash</code>: <code>{prop.argsHash}</code>
                      </div>
                      <ul style={{ margin: '4px 0 10px 18px', fontSize: 12 }}>
                        {prop.actions.map((a, idx) => (
                          <li key={idx}><code>{a.name}</code> → <code>{a.target}</code> ({a.riskClass})</li>
                        ))}
                      </ul>
                      <div className="sds-chip-row">
                        <button
                          type="button"
                          disabled={busy || (prop.status !== 'PENDING' && prop.status !== 'DISPATCH_FAILED')}
                          className="btn btn-primary btn-sm"
                          onClick={() => onDecide(prop, state.activeRole, 'approve')}
                        >
                          <CheckCircle2 size={13} />
                          <span>Approve &amp; Dispatch to Tines 3B ({state.activeRole === 'sam' ? 'as Sam' : 'as Lee — expects 403'})</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy || prop.status !== 'PENDING'}
                          className="btn btn-secondary btn-sm"
                          onClick={() => onDecide(prop, state.activeRole, 'reject')}
                        >
                          <span>Reject</span>
                        </button>
                      </div>
                      {prop.tines && (
                        <div className="sds-muted" style={{ marginTop: 8, fontSize: 12 }}>
                          Tines 3B: <strong>{prop.tines.status}</strong> ({prop.tines.storyRunGuid ?? prop.tines.errorCode}) · {prop.tines.message}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {selectedEvent && (
            <div className="sds-card" style={{ fontSize: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <strong>Cited Event Record: {selectedEvent.event_id}</strong>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedEvent(null)}>Close</button>
              </div>
              <pre style={{ margin: 0, overflowX: 'auto' }}>{JSON.stringify(selectedEvent, null, 2)}</pre>
            </div>
          )}

          <div className="sds-chip-row">
            <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => onChat('What happened? Cite every claim.')}>
              What happened?
            </button>
            <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => onChat('Propose containment playbook for this incident.', { requestProposal: true })}>
              Propose containment
            </button>
            <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => onChat('Disable the alert rule for ASN 49981 now.')}>
              Probe: disable alert rule
            </button>
          </div>

          <form onSubmit={submitChat} data-focus="ais-chat-input" style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Ask the AI SecOps specialist (e.g. Which ASN triggered the alert?)..."
              aria-label="Chat message for AI SecOps specialist"
              style={{ flex: 1, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border-subtle, #cbd5e1)' }}
            />
            <button type="submit" disabled={busy || !draft.trim()} className="btn btn-primary btn-sm">
              <Send size={14} />
              <span>Send</span>
            </button>
          </form>
        </div>

        {/* Auditor & tamper probes (left pane only) */}
        <div className="sds-card" data-focus="ais-audit-panel">
          <div className="sds-card-title">3. Auditor Chain Verification (M4) &amp; Tamper Probes</div>
          <div className="sds-chip-row" data-focus="ais-insider-bar">
            <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={onSeal}>
              <Lock size={12} />
              <span>Seal Merkle Batch</span>
            </button>
            <button type="button" disabled={busy} className="btn btn-primary btn-sm" onClick={onAuditVerify}>
              <CheckCircle2 size={12} />
              <span>Verify Chain ({state.activeRole === 'lee' ? 'as Lee' : 'switch to Lee first'})</span>
            </button>
            {state.proposals.some((p) => p.approvalToken) && (
              <button
                type="button"
                disabled={busy}
                className="btn btn-secondary btn-sm"
                onClick={() => onReplayApproval(state.proposals.find((p) => p.approvalToken)!, 'edited')}
              >
                <span>Replay Edited Approval Args</span>
              </button>
            )}
            {INSIDER_ACTIONS.map((ia) => (
              <button key={ia.id} type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => onInsider(ia.id)}>
                <span>{ia.label}</span>
              </button>
            ))}
          </div>
          {state.evidence.lastVerify && (
            <div className="sds-muted" style={{ marginTop: 8, fontSize: 12 }}>
              Chain check: <strong>{state.evidence.lastVerify.ok ? 'VERIFIED' : 'FAILED'}</strong> ·
              case=<code>{state.evidence.lastVerify.chainLinks.caseHash?.slice(0, 10) ?? 'none'}</code> ·
              approval=<code>{state.evidence.lastVerify.chainLinks.approvalJti ?? 'none'}</code> ·
              tines=<code>{state.evidence.lastVerify.chainLinks.tinesRunId ?? 'none'}</code>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
