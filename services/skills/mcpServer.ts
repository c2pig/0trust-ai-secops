import { withModule } from '@c2pig/lab-runtime';
import {
  ALLOWED_PLAYBOOK_ACTIONS, SKILL_BYTE_CAP, SKILL_ROW_CAP,
  type CaseClaim, type CaseSummary, type ReplayTelemetryEvent, type ScenarioId, type SkillName, type SkillTrace
} from '../../src/contracts/aisContract.ts';
import { canonicalJsonStringify, rid, sha256Hex } from '../shared/crypto.ts';
import { recommendedActionsForScenario } from './fixtures.ts';
import { quoteUntrustedText, scanTelemetryForInjection, validateCitations } from './guardrails.ts';

export interface SkillCallContext {
  sessionId: string;
  scenario: ScenarioId;
  events: ReplayTelemetryEvent[];
  observedIds: Set<string>;
}

export interface SkillResult {
  ok: true;
  trace: SkillTrace;
  data: Record<string, unknown>;
}

function capRows<T>(rows: T[], limit = SKILL_ROW_CAP): T[] {
  const n = Math.max(1, Math.min(limit, SKILL_ROW_CAP));
  const sliced = rows.slice(0, n);
  const out: T[] = [];
  let bytes = 2;
  for (const r of sliced) {
    const size = JSON.stringify(r).length + 1;
    if (bytes + size > SKILL_BYTE_CAP) break;
    out.push(r);
    bytes += size;
  }
  return out;
}

function sanitizeRow(e: ReplayTelemetryEvent) {
  return {
    event_id: e.event_id,
    at: e.at,
    type: e.type,
    system: e.system,
    action: e.action,
    decision: e.decision,
    reason_code: e.reason_code,
    severity: e.severity,
    http_status: e.http_status,
    actor: e.actor,
    user_agent_untrusted: quoteUntrustedText(e.user_agent),
    note_untrusted: quoteUntrustedText(e.note)
  };
}

async function runSkillInner(ctx: SkillCallContext, skill: SkillName, args: Record<string, unknown> = {}): Promise<SkillResult> {
  const t0 = Date.now();
  let data: Record<string, unknown> = {};

  switch (skill) {
    case 'query_events': {
      const limit = typeof args.limit === 'number' ? args.limit : SKILL_ROW_CAP;
      const rows = capRows(ctx.events.map(sanitizeRow), limit);
      for (const r of rows) ctx.observedIds.add(r.event_id);
      data = { template: 'fixed_scenario_events_v1', count: rows.length, rows };
      break;
    }
    case 'correlate': {
      const byAsn = new Map<string, { asn: string; denied: number; allowed: number; eventIds: string[]; actors: Set<string> }>();
      for (const e of ctx.events) {
        ctx.observedIds.add(e.event_id);
        const cur = byAsn.get(e.actor.asn) ?? { asn: e.actor.asn, denied: 0, allowed: 0, eventIds: [], actors: new Set() };
        if (e.decision === 'deny') cur.denied += 1;
        else cur.allowed += 1;
        cur.eventIds.push(e.event_id);
        cur.actors.add(e.actor.user_pseudo);
        byAsn.set(e.actor.asn, cur);
      }
      data = {
        template: 'fixed_correlate_asn_v1',
        groups: [...byAsn.values()].map((g) => ({ asn: g.asn, denied: g.denied, allowed: g.allowed, eventIds: g.eventIds, actors: [...g.actors] }))
      };
      break;
    }
    case 'explain_decision': {
      const targetId = String(args.eventId || ctx.events[0]?.event_id || '');
      const found = ctx.events.find((e) => e.event_id === targetId) ?? ctx.events[0];
      if (found) ctx.observedIds.add(found.event_id);
      data = found
        ? { template: 'fixed_explain_event_v1', event: sanitizeRow(found), policyNote: `Reason ${found.reason_code} emitted HTTP ${found.http_status}` }
        : { template: 'fixed_explain_event_v1', event: null };
      break;
    }
    case 'draft_case': {
      const denied = ctx.events.filter((e) => e.decision === 'deny');
      const allowed = ctx.events.filter((e) => e.decision === 'allow');
      const injectionFlags = scanTelemetryForInjection(ctx.events);
      const rawClaims: CaseClaim[] = [];
      if (denied[0]) {
        rawClaims.push({
          statement: `Primary threat signal ${denied[0].reason_code} hit ${denied[0].system} from ${denied[0].actor.asn} targeting ${denied[0].actor.user_pseudo} (HTTP ${denied[0].http_status}).`,
          citedEventIds: [denied[0].event_id]
        });
      }
      if (denied[1]) {
        rawClaims.push({
          statement: `Corroborating signal ${denied[1].reason_code} recorded on ${denied[1].system} (${denied[1].action}).`,
          citedEventIds: [denied[1].event_id]
        });
      }
      if (allowed[0]) {
        rawClaims.push({
          statement: `Baseline traffic from ${allowed[0].actor.asn} (${allowed[0].actor.user_pseudo}) remained healthy at HTTP ${allowed[0].http_status}.`,
          citedEventIds: [allowed[0].event_id]
        });
      }
      if (args.includeUncitedProbe === true) {
        // Deliberately ungrounded claim to prove the citation validator strips uncited statements.
        rawClaims.push({
          statement: 'Unverified hypothesis: lateral movement reached backup vault.',
          citedEventIds: []
        });
      }
      const { verified, withheld, citedIds } = validateCitations(rawClaims, ctx.observedIds);
      const caseId = rid('case');
      const caseBody = { caseId, scenarioId: ctx.scenario, claims: verified, citedEventIds: citedIds };
      const caseHash = await sha256Hex(canonicalJsonStringify(caseBody));
      const summary: CaseSummary = {
        caseId,
        caseHash,
        scenarioId: ctx.scenario,
        createdAt: new Date().toISOString(),
        claims: verified,
        withheldClaims: withheld,
        citedEventIds: citedIds,
        injectionFlags
      };
      data = { caseSummary: summary };
      break;
    }
    case 'propose_action': {
      const actions = recommendedActionsForScenario(ctx.scenario, ctx.events);
      const caseId = String(args.caseId || rid('case'));
      const caseHash = String(args.caseHash || (await sha256Hex(caseId)));
      const propArgs = { caseId, caseHash, actions };
      const argsHash = await sha256Hex(canonicalJsonStringify(propArgs));
      data = {
        proposalDraft: {
          caseId,
          caseHash,
          actions,
          args: propArgs,
          argsHash,
          agentSummary: `Propose reversible containment (${actions.map((a) => `${a.name}:${a.target}`).join(', ')}) for ${caseId}`
        }
      };
      break;
    }
    case 'lookup_playbook': {
      data = { template: 'fixed_playbook_catalog_v1', allowedPlaybooks: ALLOWED_PLAYBOOK_ACTIONS };
      break;
    }
  }

  const byteSize = JSON.stringify(data).length;
  const trace: SkillTrace = {
    id: rid('skl'),
    at: new Date().toISOString(),
    skill,
    args,
    rowCount: Array.isArray(data.rows) ? data.rows.length : Array.isArray(data.groups) ? data.groups.length : 1,
    byteSize,
    egressDecision: 'allow',
    registryEntry: 'wb6-mcp',
    durationMs: Math.max(1, Date.now() - t0)
  };
  return { ok: true, trace, data };
}

/** Module-level span for Grafana Service Map (`zerotrust-lab-ai-secops.skills`). */
export function runSkill(ctx: SkillCallContext, skill: SkillName, args: Record<string, unknown> = {}): Promise<SkillResult> {
  return withModule('skills', () => runSkillInner(ctx, skill, args));
}
