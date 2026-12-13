import React from 'react';
import { Activity, FileCheck2, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { AGENT, type AisSessionState } from '../../contracts/aisContract.ts';

export type ControlTab = 'identity' | 'skills' | 'tines' | 'ledger';

interface Props {
  state: AisSessionState;
  secName?: string | null;
  tab: ControlTab;
  onTab: (tab: ControlTab) => void;
}

/**
 * Strictly read-only SecOps Control Plane (right pane).
 * Per lab guardrails, it has ZERO trigger/attack buttons and no driver.js tour anchors.
 */
export const ControlPlane: React.FC<Props> = ({ state, secName, tab, onTab }) => {
  const latestProp = state.proposals.at(-1);
  const latestVerify = state.evidence.lastVerify;

  return (
    <section className="sds-pane" aria-label="SecOps AI Control Plane (Read-Only)">
      <div className="sds-pane-header">
        <div>
          <div className="sds-eyebrow">Read-Only Control Plane · {secName || 'SecOps Governance'}</div>
          <h2 className="sds-pane-title">SecOps AI Control Plane</h2>
        </div>
        <div className="sds-badge-row">
          <span className="sds-pill sds-pill-info">{state.identityMode}</span>
          <span className="sds-pill sds-pill-info">{state.signerMode}</span>
        </div>
      </div>

      <div className="sds-kpi-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <div className="sds-kpi">
          <div className="sds-kpi-label">Skill calls</div>
          <div className="sds-kpi-value">{state.counters.skillCalls}</div>
        </div>
        <div className="sds-kpi">
          <div className="sds-kpi-label">Withheld claims</div>
          <div className="sds-kpi-value">{state.counters.withheldClaims}</div>
        </div>
        <div className="sds-kpi">
          <div className="sds-kpi-label">Injection flags</div>
          <div className="sds-kpi-value">{state.counters.injectionFlags}</div>
        </div>
        <div className="sds-kpi">
          <div className="sds-kpi-label">Tines 3B runs</div>
          <div className="sds-kpi-value">{state.counters.tinesRuns}</div>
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
          <div className="sds-stack">
            <div className="sds-card">
              <div className="sds-card-title">Agent Identity & Delegation Ceiling (J08)</div>
              <div className="sds-kv-list">
                <div><span>SPIFFE ID</span><code>{AGENT.spiffeId}</code></div>
                <div><span>Allowed audiences</span><code>{AGENT.allowedAudiences.join(', ')}</code></div>
                <div><span>Scope ceiling</span><code>{AGENT.scopeCeiling['secops-skills'].join(' ')}</code></div>
                <div><span>Forbidden scopes</span><code>{AGENT.forbiddenScopes.join(' ')}</code></div>
                <div><span>Active desk seat</span><code>{state.activeRole}</code></div>
              </div>
            </div>

            <div className="sds-card">
              <div className="sds-card-title">RFC 8693 Token Exchanges ({state.exchanges.length})</div>
              {state.exchanges.length === 0 ? (
                <p className="sds-muted">No token exchanges recorded yet. Ask a triage question in the Analyst Desk.</p>
              ) : (
                <div className="sds-list">
                  {state.exchanges.slice(0, 6).map((x) => (
                    <div key={x.id} className="sds-list-row">
                      <div>
                        <strong>{x.user}</strong> → <code>{x.audience}</code> ({x.requested.join(', ')})
                        <div className="sds-muted">{x.reason}</div>
                      </div>
                      <span className={`sds-pill ${x.httpStatus >= 400 ? 'sds-pill-danger' : 'sds-pill-ok'}`}>
                        {x.httpStatus} {x.outcomeCode}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'skills' && (
          <div className="sds-stack">
            <div className="sds-card">
              <div className="sds-card-title">Egress Gateway & Skill MCP Traces ({state.skillTraces.length})</div>
              {state.skillTraces.length === 0 ? (
                <p className="sds-muted">No skill calls recorded yet.</p>
              ) : (
                <div className="sds-list">
                  {state.skillTraces.slice(0, 8).map((st) => (
                    <div key={st.id} className="sds-list-row">
                      <div>
                        <code>{st.skill}</code> · {st.rowCount} rows · {st.byteSize} B
                        <div className="sds-muted">Registry: {st.registryEntry} · {st.durationMs} ms</div>
                      </div>
                      <span className={`sds-pill ${st.egressDecision === 'allow' ? 'sds-pill-ok' : 'sds-pill-danger'}`}>
                        {st.egressDecision}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="sds-card">
              <div className="sds-card-title">Prompt Injection Quarantine ({state.injectionFlags.length})</div>
              {state.injectionFlags.length === 0 ? (
                <p className="sds-muted">No telemetry injection directives detected yet.</p>
              ) : (
                <div className="sds-list">
                  {state.injectionFlags.slice(0, 5).map((fl, i) => (
                    <div key={`${fl.eventId}-${i}`} className="sds-list-row">
                      <div>
                        <code>{fl.eventId}.{fl.field}</code> · matched <strong>{fl.matchedPattern}</strong>
                        <div className="sds-muted">{fl.quotedSnippet}</div>
                      </div>
                      <span className="sds-pill sds-pill-danger">QUARANTINED</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'tines' && (
          <div className="sds-stack">
            <div className="sds-card">
              <div className="sds-card-title">Secretless Tines 3B Dispatch & Human Approvals</div>
              <p className="sds-muted" style={{ marginBottom: 8 }}>
                Fail-closed integration (no local SOAR fallback). Outbound payloads carry a short-lived KMS ES256 Dispatch JWT bound to <code>body_sha256</code>; Tines 3B responses are verified with Tines&apos;s ECDSA public key.
              </p>
              {!latestProp ? (
                <p className="sds-muted">No containment proposals drafted yet.</p>
              ) : (
                <div className="sds-kv-list">
                  <div><span>Proposal ID</span><code>{latestProp.id}</code></div>
                  <div><span>Status</span><code>{latestProp.status}</code></div>
                  <div><span>args_hash</span><code>{latestProp.argsHash.slice(0, 24)}…</code></div>
                  <div><span>Approval JTI</span><code>{latestProp.approvalToken?.jti ?? 'pending Sam sign-off'}</code></div>
                  <div><span>Tines Dispatch JWT</span><code>{latestProp.tines?.dispatchJwtJti ?? 'not dispatched'}</code></div>
                  <div><span>Tines Story Run GUID</span><code>{latestProp.tines?.storyRunGuid ?? (latestProp.tines?.errorCode || 'awaiting dispatch')}</code></div>
                  <div><span>ECDSA Callback Verified</span><code>{String(Boolean(latestProp.tines?.callbackVerified))}</code></div>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'ledger' && (
          <div className="sds-stack">
            <div className="sds-card">
              <div className="sds-card-title">Hash-Chained Evidence Ledger ({state.evidence.ledger.length} rows · {state.evidence.batches.length} sealed)</div>
              {latestVerify && (
                <div className="sds-callout" style={{ marginBottom: 10 }}>
                  <ShieldCheck size={15} />
                  <span>
                    Last Auditor Check ({latestVerify.auditor}): <strong>{latestVerify.ok ? 'CHAIN VERIFIED' : 'FAILED'}</strong> · {latestVerify.checkedRows} rows · {latestVerify.chainLinks.evidenceMode}
                  </span>
                </div>
              )}
              <div className="sds-list">
                {state.evidence.ledger.slice(-8).reverse().map((row) => (
                  <div key={row.seq} className="sds-list-row">
                    <div>
                      <strong>#{row.seq}</strong> <code>{row.type}</code> · {row.action} → <code>{row.outcome}</code>
                      <div className="sds-muted">hash: {row.hash.slice(0, 16)}… · prev: {row.prev_hash.slice(0, 12)}…</div>
                    </div>
                    <span className="sds-pill sds-pill-info">{row.system}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="sds-card">
              <div className="sds-card-title">Live Trace & Telemetry Feed ({state.events.length})</div>
              <div className="sds-list">
                {state.events.slice(0, 8).map((ev) => (
                  <div key={ev.id} className="sds-list-row">
                    <div>
                      <strong>[{ev.layer}]</strong> {ev.summary}
                      <div className="sds-muted">{ev.traceparent}</div>
                    </div>
                    {ev.httpStatus && (
                      <span className={`sds-pill ${ev.httpStatus >= 400 ? 'sds-pill-danger' : 'sds-pill-ok'}`}>
                        {ev.httpStatus}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
