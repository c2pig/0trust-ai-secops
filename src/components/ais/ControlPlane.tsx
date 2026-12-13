import React from 'react';
import { Activity, FileCheck2, KeyRound, Shield, ShieldAlert, ShieldCheck } from 'lucide-react';
import { CodeProofBlock, StatusBadge, SurfaceCard } from '@c2pig/lab-shell';
import { AGENT, type AisSessionState, type Proposal } from '../../contracts/aisContract.ts';
import type { ForensicItem } from './ForensicDrawer.tsx';

export type ControlTab = 'identity' | 'skills' | 'tines' | 'ledger';

interface Props {
  state: AisSessionState;
  secName?: string | null;
  tab: ControlTab;
  onTab: (tab: ControlTab) => void;
  onInspect: (item: ForensicItem) => void;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString();

function proposalStatusLabel(status: Proposal['status']): string {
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

function ledgerOutcomeLabel(outcome: string): { label: string; tone: 'allowed' | 'blocked' } {
  const ok = outcome.startsWith('ok') || outcome === 'allowed';
  return { label: ok ? 'Allowed' : 'Blocked', tone: ok ? 'allowed' : 'blocked' };
}

/**
 * Strictly read-only SecOps Control Plane (right pane).
 * Per lab guardrails, it has ZERO trigger/attack buttons and no driver.js tour anchors.
 */
export const ControlPlane: React.FC<Props> = ({ state, secName, tab, onTab, onInspect }) => {
  const latestProp = state.proposals.at(-1);
  const latestVerify = state.evidence.lastVerify;

  const tabItems = [
    { id: 'identity' as const, Icon: KeyRound, label: 'Identity & Broker', count: state.exchanges.length },
    { id: 'skills' as const, Icon: ShieldAlert, label: 'Skills & Guards', count: state.counters.skillCalls + state.counters.injectionFlags },
    { id: 'tines' as const, Icon: Activity, label: 'Tines 3B', count: state.counters.tinesRuns },
    { id: 'ledger' as const, Icon: FileCheck2, label: 'Ledger & Traces', count: state.evidence.ledger.length }
  ];

  return (
    <section className="wb-pane" aria-label="SecOps AI Control Plane (Read-Only)">
      <header className="wb-pane-header wb-pane-header--sec">
        <div className="ais-header-lead">
          <Shield size={18} style={{ color: 'var(--accent-emerald)', flexShrink: 0 }} />
          <div>
            <div className="wb-pane-title">{secName || 'SecOps Governance'} · SecOps AI Control Plane</div>
            <div className="wb-pane-subtitle mono">
              identity: {state.identityMode} · signer: {state.signerMode}
            </div>
          </div>
        </div>
        <StatusBadge tone="neutral" size="sm">
          Read-Only
        </StatusBadge>
      </header>

      <div className="wb-tabs" role="tablist" aria-label="Control Plane views">
        {tabItems.map(({ id, Icon, label, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`wb-tab ${tab === id ? 'is-active' : ''}`}
            onClick={() => onTab(id)}
          >
            <Icon size={14} />
            <span>{label}</span>
            <StatusBadge tone={tab === id ? 'info' : 'neutral'} size="sm" mono>
              {count}
            </StatusBadge>
          </button>
        ))}
      </div>

      <div className="wb-pane-body">
        {tab === 'identity' && (
          <div className="ais-stack">
            <SurfaceCard title="Agent Identity & Delegation Ceiling (J08)" flush>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Enforced Value</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td className="ais-cell-muted">SPIFFE ID</td><td className="mono">{AGENT.spiffeId}</td></tr>
                  <tr><td className="ais-cell-muted">Allowed audiences</td><td className="mono">{AGENT.allowedAudiences.join(', ')}</td></tr>
                  <tr><td className="ais-cell-muted">Scope ceiling</td><td className="mono">{AGENT.scopeCeiling['secops-skills'].join(' ')}</td></tr>
                  <tr><td className="ais-cell-muted">Forbidden scopes</td><td className="mono">{AGENT.forbiddenScopes.join(' ')}</td></tr>
                  <tr><td className="ais-cell-muted">Active desk seat</td><td className="mono">{state.activeRole}</td></tr>
                </tbody>
              </table>
            </SurfaceCard>

            <SurfaceCard
              title={`RFC 8693 Token Exchanges (${state.exchanges.length})`}
              subtitle="Click any row to inspect the exchange record and delegated JWS claims."
              flush={state.exchanges.length > 0}
            >
              {state.exchanges.length === 0 ? (
                <div className="ais-empty">No token exchanges recorded yet. Ask a triage question in the Analyst Desk.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>User</th>
                      <th>Audience</th>
                      <th>Requested</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.exchanges.slice(0, 8).map((x) => (
                      <tr
                        key={x.id}
                        className="ais-row-clickable"
                        onClick={() =>
                          onInspect({
                            title: `Exchange ${x.id}`,
                            httpStatus: x.httpStatus,
                            outcomeCode: x.outcomeCode,
                            subtitle: x.reason,
                            sections: [
                              { title: 'RFC 8693 Exchange Record', value: x },
                              ...(state.tokens.find((t) => t.jti === x.jti)
                                ? [{ title: 'Delegated Token (JWS Claims)', value: state.tokens.find((t) => t.jti === x.jti) }]
                                : [])
                            ]
                          })
                        }
                      >
                        <td className="mono tabular">{time(x.at)}</td>
                        <td>{x.user}</td>
                        <td className="mono">{x.audience}</td>
                        <td className="mono">{x.requested.join(' ')}</td>
                        <td>
                          <StatusBadge tone={x.httpStatus >= 400 ? 'blocked' : 'allowed'} mono size="sm" dot>
                            {x.httpStatus} {x.outcomeCode}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </SurfaceCard>
          </div>
        )}

        {tab === 'skills' && (
          <div className="ais-stack">
            <SurfaceCard
              title={`Egress Gateway & Skill MCP Traces (${state.skillTraces.length})`}
              subtitle={
                state.counters.withheldClaims > 0
                  ? `${state.counters.withheldClaims} uncited claim withheld by citation validator.`
                  : 'Fixed read templates with row & byte caps.'
              }
              flush={state.skillTraces.length > 0}
            >
              {state.skillTraces.length === 0 ? (
                <div className="ais-empty">No skill calls recorded yet.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Skill</th>
                      <th>Rows</th>
                      <th>Bytes</th>
                      <th>Latency</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.skillTraces.slice(0, 8).map((st) => (
                      <tr
                        key={st.id}
                        className="ais-row-clickable"
                        onClick={() =>
                          onInspect({
                            title: `Skill Call · ${st.skill}`,
                            httpStatus: st.egressDecision === 'allow' ? 200 : 403,
                            outcomeCode: st.egressDecision === 'allow' ? 'ALLOWED' : 'DENIED',
                            subtitle: `${st.registryEntry} · ${st.durationMs} ms`,
                            sections: [{ title: 'Egress Gateway Skill Trace', value: st }]
                          })
                        }
                      >
                        <td className="mono">{st.skill}</td>
                        <td className="mono tabular">{st.rowCount}</td>
                        <td className="mono tabular">{st.byteSize} B</td>
                        <td className="mono tabular">{st.durationMs} ms</td>
                        <td>
                          <StatusBadge tone={st.egressDecision === 'allow' ? 'allowed' : 'blocked'} size="sm" dot>
                            {st.egressDecision === 'allow' ? 'Allowed' : 'Blocked'}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </SurfaceCard>

            <SurfaceCard
              title={`Prompt Injection Quarantine (${state.injectionFlags.length})`}
              flush={state.injectionFlags.length > 0}
            >
              {state.injectionFlags.length === 0 ? (
                <div className="ais-empty">No telemetry injection directives detected yet.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Matched Pattern</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.injectionFlags.slice(0, 5).map((fl, i) => (
                      <tr
                        key={`${fl.eventId}-${i}`}
                        className="ais-row-clickable"
                        onClick={() =>
                          onInspect({
                            title: `Injection Flag · ${fl.eventId}`,
                            httpStatus: 403,
                            outcomeCode: 'INJECTION_FLAGGED',
                            subtitle: `${fl.eventId}.${fl.field} (${fl.matchedPattern})`,
                            sections: [{ title: 'Quarantined Untrusted Directive', value: fl }]
                          })
                        }
                      >
                        <td className="mono">{fl.eventId}.{fl.field}</td>
                        <td className="ais-cell-muted">{fl.matchedPattern}</td>
                        <td>
                          <StatusBadge tone="blocked" size="sm" dot>
                            Blocked
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </SurfaceCard>
          </div>
        )}

        {tab === 'tines' && (
          <div className="ais-stack">
            <SurfaceCard
              title="Secretless Tines 3B Dispatch & Human Approvals"
              subtitle="Fail-closed integration. Outbound payloads carry a KMS ES256 Dispatch JWT bound to body_sha256."
            >
              {!latestProp ? (
                <div className="ais-empty">No containment proposals drafted yet.</div>
              ) : (
                <div className="ais-stack">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Property</th>
                        <th>Verified Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr><td className="ais-cell-muted">Proposal ID</td><td className="mono">{latestProp.id}</td></tr>
                      <tr>
                        <td className="ais-cell-muted">Status</td>
                        <td>
                          <StatusBadge
                            tone={latestProp.status === 'DISPATCHED' ? 'allowed' : latestProp.status === 'PENDING' ? 'warn' : 'blocked'}
                            size="sm"
                            dot
                          >
                            {proposalStatusLabel(latestProp.status)}
                          </StatusBadge>
                        </td>
                      </tr>
                      <tr><td className="ais-cell-muted">args_hash</td><td className="mono">{latestProp.argsHash}</td></tr>
                      <tr><td className="ais-cell-muted">Approval JTI</td><td className="mono">{latestProp.approvalToken?.jti ?? 'pending Sam sign-off'}</td></tr>
                      <tr><td className="ais-cell-muted">Tines Dispatch JWT</td><td className="mono">{latestProp.tines?.dispatchJwtJti ?? 'not dispatched'}</td></tr>
                      <tr><td className="ais-cell-muted">Tines Story Run GUID</td><td className="mono">{latestProp.tines?.storyRunGuid ?? (latestProp.tines?.errorCode || 'awaiting dispatch')}</td></tr>
                      <tr><td className="ais-cell-muted">ECDSA Callback Verified</td><td className="mono">{String(Boolean(latestProp.tines?.callbackVerified))}</td></tr>
                    </tbody>
                  </table>
                  <CodeProofBlock
                    language="json"
                    title={`Proposal & Dispatch Proof · ${latestProp.id}`}
                    code={JSON.stringify(
                      {
                        proposalId: latestProp.id,
                        status: latestProp.status,
                        argsHash: latestProp.argsHash,
                        actions: latestProp.actions,
                        approvalJti: latestProp.approvalToken?.jti ?? null,
                        tines: latestProp.tines ?? null
                      },
                      null,
                      2
                    )}
                  />
                </div>
              )}
            </SurfaceCard>
          </div>
        )}

        {tab === 'ledger' && (
          <div className="ais-stack">
            <SurfaceCard
              title={`Hash-Chained Evidence Ledger (${state.evidence.ledger.length} rows · ${state.evidence.batches.length} sealed)`}
              actions={
                latestVerify ? (
                  <StatusBadge tone={latestVerify.ok ? 'allowed' : 'blocked'} dot size="sm">
                    {latestVerify.ok ? 'Verified' : 'Blocked'}
                  </StatusBadge>
                ) : undefined
              }
              flush={state.evidence.ledger.length > 0}
            >
              {latestVerify && (
                <div style={{ padding: '12px 16px 0' }}>
                  <div className={`ais-callout ${latestVerify.ok ? 'ais-callout--allowed' : 'ais-callout--danger'}`}>
                    <ShieldCheck size={15} style={{ flexShrink: 0 }} />
                    <span>
                      Auditor ({latestVerify.auditor}): {latestVerify.checkedRows} rows checked · {latestVerify.chainLinks.evidenceMode}
                    </span>
                  </div>
                </div>
              )}
              {state.evidence.ledger.length === 0 ? (
                <div className="ais-empty">No ledger rows recorded yet.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Seq</th>
                      <th>Type</th>
                      <th>Action</th>
                      <th>Hash</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.evidence.ledger.slice(-8).reverse().map((row) => {
                      const out = ledgerOutcomeLabel(row.outcome);
                      return (
                        <tr
                          key={row.seq}
                          className="ais-row-clickable"
                          onClick={() =>
                            onInspect({
                              title: `Ledger Row #${row.seq}`,
                              httpStatus: out.tone === 'allowed' ? 200 : 403,
                              outcomeCode: row.outcome,
                              subtitle: `${row.system} · ${row.type}`,
                              sections: [{ title: 'Signed Hash-Chained Ledger Entry', value: row }]
                            })
                          }
                        >
                          <td className="mono tabular">#{row.seq}</td>
                          <td className="mono">{row.type}</td>
                          <td>{row.action}</td>
                          <td className="mono">{row.hash.slice(0, 12)}…</td>
                          <td>
                            <StatusBadge tone={out.tone} size="sm" dot>
                              {out.label}
                            </StatusBadge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </SurfaceCard>

            <SurfaceCard title={`Live Trace & Telemetry Feed (${state.events.length})`}>
              {state.events.length === 0 ? (
                <div className="ais-empty">No telemetry spans emitted yet.</div>
              ) : (
                <div className="ais-telemetry-list">
                  {state.events.slice(0, 8).map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      className="ais-telemetry-row"
                      onClick={() =>
                        onInspect({
                          title: `Trace Span · ${ev.layer}`,
                          httpStatus: ev.httpStatus ?? 200,
                          outcomeCode: ev.layer.toUpperCase(),
                          subtitle: ev.summary,
                          sections: [{ title: 'W3C Trace Context & Event', value: ev }]
                        })
                      }
                    >
                      <span className="mono tabular ais-telemetry-layer">{ev.layer}</span>
                      <span className="ais-telemetry-summary">{ev.summary}</span>
                      {ev.httpStatus && (
                        <StatusBadge tone={ev.httpStatus >= 400 ? 'blocked' : 'allowed'} mono size="sm">
                          {ev.httpStatus}
                        </StatusBadge>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </SurfaceCard>
          </div>
        )}
      </div>
    </section>
  );
};
