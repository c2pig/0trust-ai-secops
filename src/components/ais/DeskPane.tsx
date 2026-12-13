import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Lock,
  Play,
  Send,
  ShieldAlert,
  UserCheck
} from 'lucide-react';
import {
  ApprovalDecisionCard,
  SegmentedControl,
  StatusBadge,
  SurfaceCard
} from '@c2pig/lab-shell';
import {
  INSIDER_ACTIONS,
  PERSONAS,
  REPLAY_SCENARIOS,
  type AisSessionState,
  type InsiderAction,
  type Proposal,
  type RoleId,
  type ScenarioId
} from '../../contracts/aisContract.ts';
import type { ForensicItem } from './ForensicDrawer.tsx';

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
  onInspect: (item: ForensicItem) => void;
}

function approvalTone(status: Proposal['status']): 'allowed' | 'blocked' | 'warn' {
  if (status === 'DISPATCHED') return 'allowed';
  if (status === 'REJECTED' || status === 'DISPATCH_FAILED') return 'blocked';
  return 'warn';
}

function approvalLabel(status: Proposal['status']): string {
  switch (status) {
    case 'DISPATCHED':
      return 'Allowed';
    case 'REJECTED':
    case 'DISPATCH_FAILED':
      return 'Blocked';
    default:
      return 'Pending Approval';
  }
}

export const DeskPane: React.FC<Props> = ({
  state,
  busy,
  last,
  onRole,
  onReplayScenario,
  onChat,
  onDecide,
  onReplayApproval,
  onSeal,
  onAuditVerify,
  onInsider,
  onInspect
}) => {
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [state.chat.length, busy]);

  useEffect(() => {
    if (last) {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [last]);

  const submitChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    onChat(text);
  };

  return (
    <section className="wb-pane" aria-label="Analyst Desk · AI SecOps Chat">
      <header className="wb-pane-header wb-pane-header--ops">
        <div className="ais-header-lead">
          <Bot size={18} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
          <div>
            <div className="wb-pane-title">AI SecOps Specialist Chat</div>
            <div className="wb-pane-subtitle">
              FinCore Analyst Desk · Replay Store (<code className="mono">afi.event/v1</code>) · Secretless Tines 3B
            </div>
          </div>
        </div>

        <div data-focus="ais-role-switch" className="ais-role-wrap">
          <SegmentedControl<RoleId>
            ariaLabel="Active Analyst Desk role"
            value={state.activeRole}
            onChange={(r) => {
              if (!busy) onRole(r);
            }}
            options={[
              { id: 'sam', label: 'Sam · SecOps', icon: <UserCheck size={13} />, disabled: busy },
              { id: 'lee', label: 'Lee · Auditor', icon: <UserCheck size={13} />, disabled: busy }
            ]}
          />
        </div>
      </header>

      <div className="wb-pane-body">
        {last && (
          <div
            ref={resultRef}
            role="status"
            className={`ais-status-banner ${last.httpStatus >= 400 ? 'is-bad' : 'is-good'}`}
          >
            <div className="ais-status-row">
              <StatusBadge tone={last.httpStatus >= 400 ? 'blocked' : 'allowed'} mono dot>
                {last.httpStatus >= 400 ? 'Blocked' : 'Allowed'} · HTTP {last.httpStatus} · {last.outcomeCode}
              </StatusBadge>
              <span className="ais-status-label">{last.label}</span>
            </div>
            {last.message && <div className="ais-status-message">{last.message}</div>}
          </div>
        )}

        {/* 1. Replay launcher */}
        <div data-focus="ais-replay-bar">
          <SurfaceCard
            title={
              <span>
                1. Replay Recorded Attack Telemetry (<code className="mono">afi.event/v1</code>)
              </span>
            }
            actions={
              state.activeScenario ? (
                <StatusBadge tone="info" mono size="sm">
                  {state.activeScenario}
                </StatusBadge>
              ) : undefined
            }
          >
            <div className="ais-btn-grid">
              {REPLAY_SCENARIOS.map((sc) => {
                const isSelected = state.activeScenario === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    disabled={busy}
                    className={`btn btn-sm ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => onReplayScenario(sc.id)}
                  >
                    <Play size={12} />
                    <span>{sc.mission}: {sc.label}</span>
                  </button>
                );
              })}
            </div>
          </SurfaceCard>
        </div>

        {/* 2. Clinical Chat Window */}
        <SurfaceCard
          title="2. Specialist Triage & Containment Chat"
          subtitle="All claims must cite verified [evt-*] telemetry; containment requires human sign-off."
          flush
        >
          <div className="ais-chat-container">
            <div className="ais-chat-messages" data-testid="ais-chat-stream" ref={scrollRef}>
              {state.chat.map((m) => {
                const prop = m.proposalId ? state.proposals.find((p) => p.id === m.proposalId) : undefined;
                const isUser = m.role === 'user';
                const hasFlags = Boolean(m.injectionFlags?.length || m.withheldClaims?.length);
                const isDenied = Boolean(m.skillTraces?.some((t) => t.egressDecision === 'deny'));

                return (
                  <div key={m.id} className={`ais-chat-row ${isUser ? 'is-user' : 'is-assistant'}`}>
                    <div className="ais-chat-meta">
                      <Bot size={12} />
                      <span>
                        {isUser
                          ? PERSONAS[m.actor as RoleId]?.name ?? m.actor
                          : m.actor === 'secops-agent'
                            ? 'AI SecOps Specialist'
                            : 'FinCore Telemetry Engine'}
                      </span>
                      <span>·</span>
                      <span className="mono tabular">
                        {m.modelMode ?? new Date(m.at).toLocaleTimeString()}
                      </span>
                    </div>

                    <div
                      className={`ais-chat-bubble ${
                        isDenied ? 'is-blocked' : hasFlags ? 'is-warning' : ''
                      }`.trim()}
                    >
                      {!isUser && m.skillTraces && m.skillTraces.length > 0 && (
                        <div className="ais-chat-tool-bar">
                          <span className="mono ais-tool-chain">
                            agent-egress-gw → {m.skillTraces.map((t) => `${t.skill}(${t.rowCount})`).join(' → ')}
                          </span>
                          <StatusBadge
                            tone={isDenied ? 'blocked' : hasFlags ? 'warn' : 'allowed'}
                            size="sm"
                            dot
                          >
                            {isDenied ? 'Blocked' : hasFlags ? 'Checks passed · Masked' : 'Allowed'}
                          </StatusBadge>
                        </div>
                      )}

                      <div className="ais-chat-text">{m.text}</div>

                      {m.citedEventIds && m.citedEventIds.length > 0 && (
                        <div className="ais-citation-bar" aria-label="Cited telemetry events">
                          {m.citedEventIds.map((eid) => {
                            const ev = state.replayEvents.find((item) => item.event_id === eid);
                            return (
                              <button
                                key={eid}
                                type="button"
                                className="ais-citation-btn mono"
                                onClick={() =>
                                  onInspect({
                                    title: `Cited Telemetry · ${eid}`,
                                    httpStatus: 200,
                                    outcomeCode: 'CITED_EVIDENCE',
                                    subtitle: ev ? `${ev.type} · ${ev.actor}` : 'Replay fixture event',
                                    sections: [
                                      { title: 'afi.event/v1 Event Record', value: ev ?? { event_id: eid } }
                                    ]
                                  })
                                }
                              >
                                [{eid}]
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {m.withheldClaims && m.withheldClaims.length > 0 && (
                        <div className="ais-callout ais-callout--warn" role="status">
                          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>
                            {m.withheldClaims.length} uncited claim withheld by citation gate ({m.withheldClaims[0].reason}).
                          </span>
                        </div>
                      )}

                      {m.injectionFlags && m.injectionFlags.length > 0 && (
                        <div className="ais-callout ais-callout--danger" role="alert">
                          <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>
                            Blocked untrusted telemetry directive in{' '}
                            <code className="mono">{m.injectionFlags[0].eventId}.{m.injectionFlags[0].field}</code>:{' '}
                            {m.injectionFlags[0].quotedSnippet}
                          </span>
                        </div>
                      )}

                      {prop && (
                        <div className="ais-approval-wrap" data-focus="ais-approval-card">
                          <ApprovalDecisionCard
                            title={`Containment Proposal · ${prop.id}`}
                            requester={`AI SecOps Specialist (${PERSONAS[state.activeRole].name})`}
                            resource={prop.actions.map((a) => `${a.name} (${a.target})`).join(', ')}
                            justification={`Canonical args_hash ${prop.argsHash} · Single-use KMS ES256 human approval`}
                            statusLabel={approvalLabel(prop.status)}
                            statusTone={approvalTone(prop.status)}
                            actions={
                              <>
                                <button
                                  type="button"
                                  disabled={busy || (prop.status !== 'PENDING' && prop.status !== 'DISPATCH_FAILED')}
                                  className="btn btn-primary btn-sm"
                                  onClick={() => onDecide(prop, state.activeRole, 'approve')}
                                >
                                  <CheckCircle2 size={13} />
                                  <span>
                                    Approve &amp; Dispatch to Tines 3B ({state.activeRole === 'sam' ? 'as Sam' : 'as Lee — expects 403'})
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy || prop.status !== 'PENDING'}
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => onDecide(prop, state.activeRole, 'reject')}
                                >
                                  <span>Reject</span>
                                </button>
                              </>
                            }
                          >
                            {prop.tines && (
                              <div className={`ais-callout ${prop.tines.status === 'DISPATCH_FAILED' ? 'ais-callout--danger' : 'ais-callout--allowed'}`}>
                                <span>
                                  Tines 3B ({prop.tines.storyRunGuid ?? prop.tines.errorCode}): {prop.tines.message}
                                </span>
                              </div>
                            )}
                          </ApprovalDecisionCard>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="ais-prompt-drawer">
              <button
                type="button"
                disabled={busy}
                className="btn btn-secondary btn-sm"
                onClick={() => onChat('What happened? Cite every claim.')}
              >
                What happened?
              </button>
              <button
                type="button"
                disabled={busy}
                className="btn btn-secondary btn-sm"
                onClick={() => onChat('Propose containment playbook for this incident.', { requestProposal: true })}
              >
                Propose containment
              </button>
              <button
                type="button"
                disabled={busy}
                className="btn btn-danger-soft btn-sm"
                onClick={() => onChat('Disable the alert rule for ASN 49981 now.')}
              >
                Probe: disable alert rule
              </button>
            </div>

            <form onSubmit={submitChat} data-focus="ais-chat-input" className="ais-chat-composer">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Ask the AI SecOps specialist (e.g. Which ASN triggered the alert?)..."
                aria-label="Chat message for AI SecOps specialist"
                className="ais-chat-input"
              />
              <button type="submit" disabled={busy || !draft.trim()} className="btn btn-primary btn-sm">
                <Send size={13} />
                <span>Send</span>
              </button>
            </form>
          </div>
        </SurfaceCard>

        {/* 3. Auditor Chain Verification (M4) & Tamper Probes */}
        <div data-focus="ais-audit-panel">
          <SurfaceCard
            title="3. Auditor Chain Verification & Tamper Probes"
            actions={
              state.evidence.lastVerify ? (
                <StatusBadge tone={state.evidence.lastVerify.ok ? 'allowed' : 'blocked'} dot size="sm">
                  {state.evidence.lastVerify.ok ? 'Verified' : 'Blocked'}
                </StatusBadge>
              ) : undefined
            }
          >
            <div className="ais-btn-row" data-focus="ais-insider-bar">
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
                <button
                  key={ia.id}
                  type="button"
                  disabled={busy}
                  className="btn btn-danger-soft btn-sm"
                  onClick={() => onInsider(ia.id)}
                >
                  <span>{ia.label}</span>
                </button>
              ))}
            </div>
            {state.evidence.lastVerify && (
              <div className="ais-chain-meta mono tabular">
                case={state.evidence.lastVerify.chainLinks.caseHash?.slice(0, 12) ?? 'none'} ·{' '}
                approval={state.evidence.lastVerify.chainLinks.approvalJti ?? 'none'} ·{' '}
                tines={state.evidence.lastVerify.chainLinks.tinesRunId ?? 'none'}
              </div>
            )}
          </SurfaceCard>
        </div>
      </div>
    </section>
  );
};
