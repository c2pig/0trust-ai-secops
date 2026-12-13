import React, { useCallback, useEffect, useState } from 'react';
import { Columns2, Monitor, RotateCcw, Shield } from 'lucide-react';
import {
  RoleSwitcherBar,
  SegmentedControl,
  WorkbenchHeader,
  XRayTelemetryDrawer,
  useVerifiedUser,
  type ObservabilitySpan,
  type RoleSeatItem
} from '@c2pig/lab-shell';
import {
  API_PREFIX, EMPTY_AUDIT,
  type AisSessionState, type InsiderAction, type Proposal, type RoleId, type ScenarioId
} from '../contracts/aisContract.ts';
import { ControlPlane, type ControlTab } from '../components/ais/ControlPlane.tsx';
import { DeskPane, type LastResult } from '../components/ais/DeskPane.tsx';
import { ForensicDrawer, type ForensicItem } from '../components/ais/ForensicDrawer.tsx';
import { GuidedLocatedBanner, GuidedMissionCards, GuidedModeSwitch } from '../guided/shell/GuidedChrome.tsx';
import { GuidedMode } from '../guided/shell/GuidedMode.tsx';
import { requestFailedResult } from '../guided/shell/guidedTypes.ts';
import { useGuidedFlow } from '../guided/shell/useGuidedFlow.ts';
import { AIS_MISSIONS, type AisStep } from '../guided/aisMissions.ts';
import { startAisTour } from '../guided/aisTour.ts';

type ViewMode = 'split' | 'desk' | 'control-plane';
type MobileSeat = 'desk' | 'sec';
type ApiResult = { httpStatus?: number; outcomeCode?: string; message?: string; state?: AisSessionState } & Record<string, unknown>;
const EMPTY_TRACE = '00-00000000000000000000000000000000-0000000000000000-01';

const freshSessionId = () => `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function emptyState(sessionId: string): AisSessionState {
  return {
    sessionId,
    activeRole: 'sam',
    activeScenario: null,
    identityMode: 'sandbox-agent-identity',
    signerMode: 'ephemeral-p256-sandbox',
    replayEvents: [],
    observedEventIds: [],
    cases: [],
    proposals: [],
    chat: [],
    skillTraces: [],
    exchanges: [],
    tokens: [],
    injectionFlags: [],
    evidence: { ledger: [], batches: [], lastVerify: null },
    events: [],
    missionAudit: JSON.parse(JSON.stringify(EMPTY_AUDIT)),
    counters: { skillCalls: 0, deniedCalls: 0, injectionFlags: 0, withheldClaims: 0, proposals: 0, approvals: 0, tinesRuns: 0 },
    updatedAt: new Date().toISOString()
  };
}

export const AisPage: React.FC = () => {
  const [sessionId] = useState(freshSessionId);
  const [state, setState] = useState<AisSessionState>(() => emptyState(sessionId));
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [mobileSeat, setMobileSeat] = useState<MobileSeat>('desk');
  const [tab, setTab] = useState<ControlTab>('identity');
  const [last, setLast] = useState<LastResult | null>(null);
  const [inspected, setInspected] = useState<ForensicItem | null>(null);
  const [spans, setSpans] = useState<ObservabilitySpan[]>([]);
  const [busy, setBusy] = useState(false);
  const verifiedUser = useVerifiedUser();

  const span = useCallback((method: string, path: string, status: number, ms: number, traceparent: string, summary: Record<string, unknown>) => {
    const parts = traceparent.split('-');
    setSpans((prev) => [{
      id: `sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      traceparent,
      trace_id: parts[1] || '0'.repeat(32),
      span_id: parts[2] || '0'.repeat(16),
      parent_span_id: '0'.repeat(16),
      session_id: sessionId,
      method,
      path,
      status,
      latency_ms: ms,
      timestamp: new Date().toISOString(),
      otlp_export: 'configured',
      redacted_auth_header: null,
      redaction_applied: false,
      execution_origin: 'cloudflare-edge',
      response_summary: summary
    } as ObservabilitySpan, ...prev].slice(0, 40));
  }, [sessionId]);

  const call = useCallback(async (path: string, body: Record<string, unknown>) => {
    const t0 = performance.now();
    const res = await fetch(`${API_PREFIX}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session-Id': sessionId },
      body: JSON.stringify({ session_id: sessionId, ...body })
    });
    const data = (await res.json().catch(() => null)) as ApiResult | null;
    span('POST', `${API_PREFIX}${path}`, res.status, Math.max(1, Math.round(performance.now() - t0)), res.headers.get('traceparent') || EMPTY_TRACE, { path, outcome: data?.outcomeCode });
    if (data?.state) setState(data.state);
    return { status: res.status, data };
  }, [sessionId, span]);

  useEffect(() => {
    void fetch(`${API_PREFIX}/state?session=${encodeURIComponent(sessionId)}`, { headers: { 'X-Session-Id': sessionId }, cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AisSessionState>) : null))
      .then((s) => s && setState(s))
      .catch(() => undefined);
  }, [sessionId]);

  const guarded = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const op = (label: string, path: string, body: Record<string, unknown>) => guarded(async () => {
    const { status, data } = await call(path, body);
    setLast({
      label,
      httpStatus: data?.httpStatus ?? status,
      outcomeCode: data?.outcomeCode ?? (typeof data?.error === 'string' ? data.error : status < 400 ? 'OK' : 'HTTP_ERROR'),
      message: data?.message ?? (status >= 400 ? `Request failed with HTTP ${status}.` : undefined)
    });
  });

  const resetSession = async (): Promise<boolean> => {
    setBusy(true);
    try {
      const { status, data } = await call('/reset', {});
      if (data && (data as unknown as AisSessionState).sessionId) { setState(data as unknown as AisSessionState); setLast(null); }
      return status < 400;
    } finally {
      setBusy(false);
    }
  };

  const guided = useGuidedFlow<AisStep>({
    storagePrefix: 'ai-secops',
    missions: AIS_MISSIONS,
    state,
    reset: resetSession,
    navigate: (step) => {
      setViewMode('split');
      if (step.locate.pane === 'desk') setMobileSeat('desk');
      else { if (step.locate.tab) setTab(step.locate.tab); setMobileSeat('sec'); }
      setLast(null);
    },
    openTour: startAisTour
  });

  const runGuidedStep = (step: AisStep) => guided.guard(step, async () => {
    const run = step.run;
    setBusy(true);
    try {
      let path = '';
      let body: Record<string, unknown> = {};
      switch (run.type) {
        case 'role': path = '/role'; body = { role: run.role }; break;
        case 'replay': path = '/replay'; body = { scenarioId: run.scenarioId }; break;
        case 'chat': path = '/chat'; body = { prompt: run.prompt, requestProposal: run.requestProposal, includeUncitedProbe: run.includeUncitedProbe }; break;
        case 'approve': {
          const p = state.proposals.find((x) => x.status === 'PENDING' || x.status === 'DISPATCH_FAILED');
          if (p) { path = '/approval/decide'; body = { proposalId: p.id, approver: run.approver, decision: 'approve' }; }
          break;
        }
        case 'replay_approval': {
          const p = state.proposals.find((x) => x.approvalToken);
          if (p) { path = '/approval/replay'; body = { proposalId: p.id, mode: run.mode }; }
          break;
        }
        case 'seal': path = '/evidence/seal'; body = {}; break;
        case 'audit_verify': path = '/audit'; body = { action: 'verify' }; break;
      }
      if (!path) {
        guided.record(step, { code: 'APPLIED', tone: 'ok', text: '' });
        return;
      }
      const { status, data } = await call(path, body);
      if (!data || (status >= 400 && !data.outcomeCode)) {
        guided.record(step, requestFailedResult(data ? new Error(`HTTP ${status}`) : undefined));
        return;
      }
      const httpStatus = data.httpStatus ?? status;
      guided.record(step, {
        code: `${httpStatus} ${data.outcomeCode ?? ''}`.trim(),
        tone: httpStatus >= 400 ? 'block' : 'ok',
        text: data.message || ''
      });
    } finally {
      setBusy(false);
    }
  });

  const pending = state.proposals.filter((x) => x.status === 'PENDING').length;
  const seats: RoleSeatItem<MobileSeat>[] = [
    { id: 'desk', name: 'Sam Patel / Lee Ortega', roleLabel: 'Analyst Desk · Chat & Triage', appLabel: 'AI SecOps chat + replay + approvals', badge: pending > 0 ? { text: `${pending} Pending`, tone: 'crimson', pulse: true } : null },
    { id: 'sec', name: verifiedUser.name || 'SecOps Control Plane', roleLabel: 'SecOps AI Control Plane', appLabel: 'Identity · Skills · Tines 3B · Ledger', isAssignedSecurityRole: true }
  ];

  const showDesk = viewMode !== 'control-plane';
  const showSec = viewMode !== 'desk';

  return (
    <div className="wb-shell">
      <WorkbenchHeader
        title="SecOps · AI Analyst Agent"
        icon={<Shield size={18} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />}
        backHref="/"
        backLabel="All Labs"
        actions={
          <>
            <GuidedModeSwitch
              mode={guided.mode}
              onChange={guided.setMode}
              onTour={() => startAisTour(guided.mode)}
            />
            {guided.mode === 'self-drive' && (
              <>
                <SegmentedControl<ViewMode>
                  className="wb-desktop-only"
                  ariaLabel="Workspace layout mode"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { id: 'split', label: 'Split View', icon: <Columns2 size={14} /> },
                    { id: 'desk', label: 'Analyst Desk', icon: <Monitor size={14} /> },
                    { id: 'control-plane', label: 'Control Plane', icon: <Shield size={14} /> }
                  ]}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => void resetSession()}
                >
                  <RotateCcw size={13} />
                  <span>Reset Session</span>
                </button>
              </>
            )}
          </>
        }
      />

      {guided.mode === 'guided' ? (
        <GuidedMode
          finish={{
            title: 'You proved safe AI SecOps operations',
            text: 'Every claim cited verified telemetry, poisoned logs could not alter alert rules, Sam approved args-bound containment into Tines 3B without shared secrets, and Lee verified the hash-chained ledger.'
          }}
          missions={AIS_MISSIONS}
          missionIndex={guided.missionIndex}
          completed={guided.completed}
          busy={busy}
          lastResult={guided.lastResult}
          stepResults={guided.stepResults}
          onRunStep={runGuidedStep}
          onLocate={guided.locate}
          onNextMission={guided.nextMission}
          onRestartMission={guided.restartMission}
          onOpenSelfDrive={() => guided.setMode('self-drive')}
          onReplay={guided.replay}
        />
      ) : (
        <>
          <GuidedMissionCards missions={AIS_MISSIONS} earned={guided.earned} onLocateStep={guided.locate} />
          {guided.located && <GuidedLocatedBanner from={guided.located.from} onBack={() => guided.setMode('guided')} />}
          <div className="wb-container wb-mobile-switcher">
            <RoleSwitcherBar
              seats={seats}
              activeSeatId={mobileSeat}
              onSelectSeat={setMobileSeat}
              currentUserName={verifiedUser.name}
              ariaLabel="Switch between Analyst Desk and Control Plane"
            />
          </div>
          <main className="wb-container wb-workspace">
            <div className={viewMode === 'split' ? 'wb-split-grid' : 'wb-single-grid'}>
              {showDesk && (
                <div className={mobileSeat === 'desk' ? '' : 'wb-hidden-mobile'}>
                  <DeskPane
                    state={state}
                    busy={busy}
                    last={last}
                    onRole={(role) => op(`switch role -> ${role}`, '/role', { role })}
                    onReplayScenario={(scenarioId) => op(`replay ${scenarioId}`, '/replay', { scenarioId })}
                    onChat={(prompt, opts) => op('chat turn', '/chat', { prompt, ...opts })}
                    onDecide={(p, approver, decision) => op(`${approver} ${decision}`, '/approval/decide', { proposalId: p.id, approver, decision })}
                    onReplayApproval={(p, mode) => op(`replay approval (${mode})`, '/approval/replay', { proposalId: p.id, mode })}
                    onSeal={() => op('seal batch', '/evidence/seal', {})}
                    onAuditVerify={() => op('Lee audit verify', '/audit', { action: 'verify' })}
                    onInsider={(action: InsiderAction) => op(`insider -> ${action}`, '/insider', { action })}
                    onInspect={setInspected}
                  />
                </div>
              )}
              {showSec && (
                <div className={mobileSeat === 'sec' ? '' : 'wb-hidden-mobile'}>
                  <ControlPlane state={state} secName={verifiedUser.name} tab={tab} onTab={setTab} onInspect={setInspected} />
                </div>
              )}
            </div>
          </main>
        </>
      )}

      <ForensicDrawer item={inspected} onClose={() => setInspected(null)} />
      <XRayTelemetryDrawer spans={spans} onClear={() => setSpans([])} />
    </div>
  );
};
