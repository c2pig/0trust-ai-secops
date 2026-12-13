import React from 'react';
import { Activity, FileCheck2, KeyRound, Shield, ShieldAlert, ShieldCheck } from 'lucide-react';
import { CodeProofBlock, StatusBadge } from '@c2pig/lab-shell';
import { AGENT, type AisSessionState } from '../../contracts/aisContract.ts';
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

/**
 * Strictly read-only SecOps Control Plane (right pane).
 * Per lab guardrails, it has ZERO trigger/attack buttons and no driver.js tour anchors.
 */
export const ControlPlane: React.FC<Props> = ({ state, secName, tab, onTab, onInspect }) => {
  const latestProp = state.proposals.at(-1);
  const latestVerify = state.evidence.lastVerify;

  return (
    <section className="sds-pane" aria-label="SecOps AI Control Plane (Read-Only)">
      <header className="sds-pane-header is-sec-header">
        <div className="ais-header-lead">
          <Shield size={18} style={{ color: 'var(--accent-emerald)', flexShrink: 0 }} />
          <div>
            <div className="sds-title">{secName || 'SecOps Governance'} · SecOps AI Control Plane</div>
            <div className="sds-muted">
              identity: {state.identityMode} · signer: {state.signerMode}
            </div>
          </div>
        </div>
        <StatusBadge tone="info" mono size="sm">
          Read-Only
        </StatusBadge>
      </header>

      <div className="ais-kpi-grid" aria-label="SecOps runtime counters">
        <div className="ais-kpi">
          <div className="ais-kpi-label">Skill calls</div>
          <div className="ais-kpi-value">{state.counters.skillCalls}</div>
        </div>
        <div className="ais-kpi">
          <div className="ais-kpi-label">Withheld claims</div>
          <div className="ais-kpi-value">{state.counters.withheldClaims}</div>
        </div>
        <div className="ais-kpi">
          <div className="ais-kpi-label">Injection flags</div>
          <div className="ais-kpi-value">{state.counters.injectionFlags}</div>
        </div>
        <div className="ais-kpi">
          <div className="ais-kpi-label">Tines 3B runs</div>
          <div className="ais-kpi-value">{state.counters.tinesRuns}</div>
        </div>
      </div>

      <div className="sds-tabs" role="tablist" aria-label="Control Plane views">
        {([
          ['identity', KeyRound, 'Identity & Broker'],
          ['skills', ShieldAlert, 'Skills & Guards'],
          ['tines', Activity, 'Tines 3B & Approvals'],
          ['ledger', FileCheck2, 'Ledger & Traces']
        ] as const).map(([id, Icon, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`sds-tab ${tab === id ? 'is-active' : ''}`}
            onClick={() => onTab(id)}
          >
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="sds-pane-body">
        {tab === 'identity' && (
          <div className="sds-list">
            <div className="sds-card">
              <div className="sds-title">Agent Identity &amp; Delegation Ceiling (J08)</div>
              <table className="sds-table">
                <tbody>
                  <tr><td className="sds-muted">SPIFFE ID</td><td className="sds-mono">{AGENT.spiffeId}</td></tr>
                  <tr><td className="sds-muted">Allowed audiences</td><td className="sds-mono">{AGENT.allowedAudiences.join(', ')}</td></tr>
                  <tr><td className="sds-muted">Scope ceiling</td><td className="sds-mono">{AGENT.scopeCeiling['secops-skills'].join(' ')}</td></tr>
                  <tr><td className="sds-muted">Forbidden scopes</td><td className="sds-mono">{AGENT.forbiddenScopes.join(' ')}</td></tr>
                  <tr><td className="sds-muted">Active desk seat</td><td className="sds-mono">{state.activeRole}</td></tr>
                </tbody>
              </table>
            </div>

            <div className="sds-card">
              <div className="sds-title">RFC 8693 Token Exchanges ({state.exchanges.length})</div>
              {state.exchanges.length === 0 ? (
                <div className="sds-muted">No token exchanges recorded yet. Ask a triage question in the Analyst Desk.</div>
              ) : (
                <table className="sds-table">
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
                        <td className="sds-mono tabular">{time(x.at)}</td>
                        <td>{x.user}</td>
                        <td className="sds-mono">aud={x.audience}</td>
                        <td className="sds-mono">{x.requested.join(' ')}</td>
                        <td>
                          <StatusBadge tone={x.httpStatus >= 400 ? 'blocked' : 'allowed'} mono size="sm">
                            {x.httpStatus} {x.outcomeCode}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {tab === 'skills' && (
          <div className="sds-list">
            <div className="sds-card">
              <div className="sds-title">Egress Gateway &amp; Skill MCP Traces ({state.skillTraces.length})</div>
              {state.skillTraces.length === 0 ? (
                <div className="sds-muted">No skill calls recorded yet.</div>
              ) : (
                <table className="sds-table">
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
                        <td className="sds-mono">{st.skill}</td>
                        <td className="sds-mono tabular">{st.rowCount} rows</td>
                        <td className="sds-mono tabular">{st.byteSize} B</td>
                        <td className="sds-mono tabular">{st.durationMs} ms</td>
                        <td>
                          <StatusBadge tone={st.egressDecision === 'allow' ? 'allowed' : 'blocked'} mono size="sm">
                            {st.egressDecision === 'allow' ? 'Allowed' : 'Blocked'}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="sds-card">
              <div className="sds-title">Prompt Injection Quarantine ({state.injectionFlags.length})</div>
              {state.injectionFlags.length === 0 ? (
                <div className="sds-muted">No telemetry injection directives detected yet.</div>
              ) : (
                <table className="sds-table">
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
                        <td className="sds-mono">{fl.eventId}.{fl.field}</td>
                        <td className="sds-muted">{fl.matchedPattern}</td>
                        <td>
                          <StatusBadge tone="blocked" mono size="sm">
                            Blocked
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {tab === 'tines' && (
          <div className="sds-list">
            <div className="sds-card">
              <div className="sds-title">Secretless Tines 3B Dispatch &amp; Human Approvals</div>
              <div className="sds-muted">
                Fail-closed integration (no local SOAR fallback). Outbound payloads carry a short-lived KMS ES256 Dispatch JWT bound to <code className="sds-mono">body_sha256</code>; Tines 3B responses are verified with Tines&apos;s ECDSA public key.
              </div>
              {!latestProp ? (
                <div className="sds-muted">No containment proposals drafted yet.</div>
              ) : (
                <>
                  <table className="sds-table">
                    <tbody>
                      <tr><td className="sds-muted">Proposal ID</td><td className="sds-mono">{latestProp.id}</td></tr>
                      <tr>
                        <td className="sds-muted">Status</td>
                        <td>
                          <StatusBadge
                            tone={latestProp.status === 'DISPATCHED' ? 'allowed' : latestProp.status === 'PENDING' ? 'warn' : 'blocked'}
                            mono
                            size="sm"
                          >
                            {latestProp.status}
                          </StatusBadge>
                        </td>
                      </tr>
                      <tr><td className="sds-muted">args_hash</td><td className="sds-mono">{latestProp.argsHash}</td></tr>
                      <tr><td className="sds-muted">Approval JTI</td><td className="sds-mono">{latestProp.approvalToken?.jti ?? 'pending Sam sign-off'}</td></tr>
                      <tr><td className="sds-muted">Tines Dispatch JWT</td><td className="sds-mono">{latestProp.tines?.dispatchJwtJti ?? 'not dispatched'}</td></tr>
                      <tr><td className="sds-muted">Tines Story Run GUID</td><td className="sds-mono">{latestProp.tines?.storyRunGuid ?? (latestProp.tines?.errorCode || 'awaiting dispatch')}</td></tr>
                      <tr><td className="sds-muted">ECDSA Callback Verified</td><td className="sds-mono">{String(Boolean(latestProp.tines?.callbackVerified))}</td></tr>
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
                </>
              )}
            </div>
          </div>
        )}

        {tab === 'ledger' && (
          <div className="sds-list">
            <div className="sds-card">
              <div className="sds-row">
                <span className="sds-title">
                  Hash-Chained Evidence Ledger ({state.evidence.ledger.length} rows · {state.evidence.batches.length} sealed)
                </span>
                {latestVerify && (
                  <StatusBadge tone={latestVerify.ok ? 'allowed' : 'blocked'} mono size="sm">
                    {latestVerify.ok ? 'Verified' : 'Failed'}
                  </StatusBadge>
                )}
              </div>
              {latestVerify && (
                <div className={`ais-callout ${latestVerify.ok ? 'ais-callout--allowed' : 'ais-callout--danger'}`}>
                  <ShieldCheck size={15} style={{ flexShrink: 0 }} />
                  <span>
                    Auditor ({latestVerify.auditor}): {latestVerify.checkedRows} rows checked · {latestVerify.chainLinks.evidenceMode}
                  </span>
                </div>
              )}
              <table className="sds-table">
                <tbody>
                  {state.evidence.ledger.slice(-8).reverse().map((row) => (
                    <tr
                      key={row.seq}
                      className="ais-row-clickable"
                      onClick={() =>
                        onInspect({
                          title: `Ledger Row #${row.seq}`,
                          httpStatus: row.outcome.startsWith('ok') || row.outcome === 'allowed' ? 200 : 403,
                          outcomeCode: row.outcome,
                          subtitle: `${row.system} · ${row.type}`,
                          sections: [{ title: 'Signed Hash-Chained Ledger Entry', value: row }]
                        })
                      }
                    >
                      <td className="sds-mono tabular">#{row.seq}</td>
                      <td className="sds-mono">{row.type}</td>
                      <td>{row.action}</td>
                      <td className="sds-mono">{row.hash.slice(0, 12)}…</td>
                      <td>
                        <StatusBadge
                          tone={row.outcome.startsWith('ok') || row.outcome === 'allowed' ? 'allowed' : 'blocked'}
                          mono
                          size="sm"
                        >
                          {row.outcome}
                        </StatusBadge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="sds-card">
              <div className="sds-title">Live Trace &amp; Telemetry Feed ({state.events.length})</div>
              <div className="sds-telemetry-list">
                {state.events.slice(0, 8).map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    className="sds-telemetry-row"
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
                    <span className="sds-mono tabular">{ev.layer}</span>
                    <span style={{ flex: 1, textAlign: 'left' }}>{ev.summary}</span>
                    {ev.httpStatus && (
                      <StatusBadge tone={ev.httpStatus >= 400 ? 'blocked' : 'allowed'} mono size="sm">
                        {ev.httpStatus}
                      </StatusBadge>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
