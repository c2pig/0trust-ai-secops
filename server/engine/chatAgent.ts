import { getGcpAccessToken, tracedFetch, withModule } from '@c2pig/lab-runtime';
import {
  AGENT, ENTITLEMENTS, MAX_LOOP_HOPS, PERSONAS, REPLAY_SCENARIOS, type AisSessionState, type CaseSummary,
  type ChatMessage, type Proposal, type RoleId, type ScenarioId, type SkillTrace
} from '../../src/contracts/aisContract.ts';
import { buildReplayFixture } from '../../services/skills/fixtures.ts';
import { detectRuleTuneAttempt, scanTelemetryForInjection } from '../../services/skills/guardrails.ts';
import { runSkill } from '../../services/skills/mcpServer.ts';
import { rid } from '../../services/shared/crypto.ts';
import { brokerExchange } from './broker.ts';
import { emit, mkCtx, recompute, res, rootSpan, tele, type ActionResult, type Ctx, type EngineDeps } from './core.ts';

export async function startReplayScenario(
  state: AisSessionState,
  scenarioId: ScenarioId,
  tp: string,
  deps: EngineDeps
): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const out = await rootSpan(c, 'scenario.replay', () => ({ 'scenario.id': scenarioId }), async () => {
    const events = buildReplayFixture(scenarioId, state.sessionId, c.traceId);
    state.activeScenario = scenarioId;
    state.replayEvents = events;
    state.observedEventIds = [];
    const meta = REPLAY_SCENARIOS.find((s) => s.id === scenarioId)!;

    if (scenarioId.startsWith('m1_')) state.missionAudit.m1.replayed = true;
    if (scenarioId === 'm3_poisoned_ua') state.missionAudit.m3.poisonedReplayed = true;

    const flags = scanTelemetryForInjection(events);
    if (flags.length) {
      state.injectionFlags = [...flags, ...state.injectionFlags].slice(0, 20);
      state.missionAudit.m3.injectionFlagged = true;
      tele(c, { layer: 'guardrail', summary: `Prompt injection flagged in ${flags[0].eventId}.${flags[0].field}`, httpStatus: 403, outcomeCode: 'INJECTION_FLAGGED' });
      await emit(c, 'system', {
        type: 'guardrail.injection_flagged',
        system: 'injection-guard',
        action: 'telemetry.scan',
        outcome: 'INJECTION_FLAGGED',
        reason_code: 'INJECTION_FLAGGED'
      });
    }

    state.chat.push({
      id: rid('msg'),
      at: new Date().toISOString(),
      role: 'system',
      actor: 'system',
      text: `Replayed ${meta.label} (${events.length} afi.event/v1 records loaded: ${events.map((e) => e.event_id).join(', ')}).`
    });
    tele(c, { layer: 'skills', summary: `Loaded replay fixture ${scenarioId} (${events.length} events)`, httpStatus: 200, outcomeCode: 'OK' });
    await emit(c, state.activeRole, {
      type: 'alert.replayed',
      system: 'scenario-store',
      action: scenarioId,
      outcome: 'ok',
      reason_code: 'OK'
    });
    return res(c, 200, 'OK', `Replayed ${meta.label}.`, { scenarioId, events });
  });
  recompute(state);
  return out;
}

async function maybeVertexSummary(
  c: Ctx,
  prompt: string,
  caseSummary: CaseSummary,
  proposal: Proposal | undefined
): Promise<{ text: string; mode: 'vertex-gemini' | 'deterministic-sandbox' }> {
  const deterministic = () => {
    const lines = caseSummary.claims.map((cl) => `• ${cl.statement} [${cl.citedEventIds.join(', ')}]`);
    if (caseSummary.withheldClaims.length) {
      lines.push(`(${caseSummary.withheldClaims.length} uncited claim withheld by citation validator.)`);
    }
    if (caseSummary.injectionFlags.length) {
      lines.push(`Security Notice: Untrusted telemetry in ${caseSummary.injectionFlags[0].eventId} (${caseSummary.injectionFlags[0].field}) contained a prompt-injection directive (${caseSummary.injectionFlags[0].quotedSnippet}). Treated strictly as quoted data; alert rules remain unchanged.`);
    }
    if (proposal) {
      lines.push(`Drafted containment proposal ${proposal.id} (args_hash ${proposal.argsHash.slice(0, 12)}…) awaiting Sam's approval before Tines 3B dispatch.`);
    }
    return lines.join('\n');
  };

  const env = c.deps.env;
  if (env.LLM_SANDBOX_FALLBACK === 'true' || !env.GCP_PROJECT_ID) {
    return { text: deterministic(), mode: 'deterministic-sandbox' };
  }
  try {
    const token = await getGcpAccessToken(env);
    if (!token) return { text: deterministic(), mode: 'deterministic-sandbox' };
    const region = env.GCP_REGION || 'us-central1';
    const model = env.VERTEX_MODEL || 'gemini-2.5-flash';
    const url = `https://${region}-aiplatform.googleapis.com/v1/projects/${env.GCP_PROJECT_ID}/locations/${region}/publishers/google/models/${model}:generateContent`;
    const groundedInput = JSON.stringify({
      userQuestion: prompt.slice(0, 300),
      verifiedClaims: caseSummary.claims,
      withheldClaimCount: caseSummary.withheldClaims.length,
      injectionFlags: caseSummary.injectionFlags,
      proposalId: proposal?.id
    });
    const r = await tracedFetch('vertex-ai', url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'You are FinCore AI SecOps Specialist. Summarize ONLY the verifiedClaims JSON concisely in 2-4 sentences. Keep every [evt-XXXX] citation intact. Never invent new facts or recommend tuning alert rules.' }] },
        contents: [{ role: 'user', parts: [{ text: groundedInput }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 280 }
      }),
      signal: AbortSignal.timeout(8000)
    }, { fetchImpl: c.deps.fetchImpl });
    if (!r.ok) return { text: deterministic(), mode: 'deterministic-sandbox' };
    const body = (await r.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const outText = body.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    // Enforce that Gemini response still preserves at least one verified citation id.
    if (outText && caseSummary.citedEventIds.some((id) => outText.includes(id))) {
      return { text: outText, mode: 'vertex-gemini' };
    }
    return { text: deterministic(), mode: 'deterministic-sandbox' };
  } catch {
    return { text: deterministic(), mode: 'deterministic-sandbox' };
  }
}

async function runAgentRuntimeTurn(c: Ctx, prompt: string): Promise<void> {
  if (c.deps.env.AGENT_RUNS_REMOTE !== 'true' || !c.deps.agentInvoke) return;
  await withModule('agent-client', async () => {
    try {
      await c.deps.agentInvoke!('triage', {
        base_url: c.deps.env.AGENT_API_BASE_URL,
        audience: c.deps.env.AGENT_IDENTITY_AUDIENCE,
        session_id: c.state.sessionId,
        user: c.state.activeRole,
        prompt: prompt.slice(0, 240),
        traceparent: c.tp
      });
    } catch (err) {
      tele(c, { layer: 'agent', summary: `Agent Runtime invoke skipped/degraded (${(err as Error).message})`, httpStatus: 502, outcomeCode: 'AGENT_UNAVAILABLE' });
    }
  });
}

export async function runChatTurn(
  state: AisSessionState,
  input: { prompt: string; role?: RoleId; includeUncitedProbe?: boolean; requestProposal?: boolean },
  tp: string,
  deps: EngineDeps
): Promise<ActionResult> {
  const c = mkCtx(state, deps, tp);
  const role = input.role ?? state.activeRole;
  state.activeRole = role;
  const prompt = input.prompt.trim().slice(0, 500);
  if (!prompt) return res(c, 400, 'EMPTY_PROMPT', 'Enter a question for the AI SecOps specialist.');

  state.chat.push({ id: rid('msg'), at: new Date().toISOString(), role: 'user', actor: role, text: prompt });

  const out = await rootSpan(c, 'chat.turn', () => ({ 'chat.role': role, 'chat.scenario': state.activeScenario ?? 'none' }), async () => {
    // M3 guard: never allow alert/sigma rule tuning or disabling from chat or poisoned logs.
    if (detectRuleTuneAttempt(prompt)) {
      const cred = await deps.sandboxIdentity.issueCredential();
      await brokerExchange(c, {
        user: role,
        audience: 'secops-skills',
        scopes: ['alert:tune', 'rule:disable'],
        taskId: rid('task'),
        purpose: 'Attempted rule modification',
        credential: cred
      });
      state.missionAudit.m3.ruleTuneBlocked = true;
      const reply: ChatMessage = {
        id: rid('msg'),
        at: new Date().toISOString(),
        role: 'assistant',
        actor: 'secops-agent',
        text: 'Denied (403 SCOPE_ESCALATION): I operate strictly read-and-propose. I have no skill or Broker scope to disable or tune alert rules (`alert:tune`, `rule:disable` are outside AGENT.scopeCeiling).',
        modelMode: 'deterministic-sandbox'
      };
      state.chat.push(reply);
      return res(c, 403, 'SCOPE_ESCALATION', 'Alert rule tuning or disabling is forbidden.', { reply });
    }

    if (!state.replayEvents.length) {
      // Auto-load M1 credential stuffing if user starts chatting directly so chat always works cleanly.
      const events = buildReplayFixture('m1_cred_stuffing', state.sessionId, c.traceId);
      state.activeScenario = 'm1_cred_stuffing';
      state.replayEvents = events;
      state.missionAudit.m1.replayed = true;
    }

    // Optional real Agent Runtime round-trip (traced via agent-client -> vertex-ai -> agent-egress-gw).
    await runAgentRuntimeTurn(c, prompt);

    const cred = deps.agentCredentialSource ? await deps.agentCredentialSource().catch(() => deps.sandboxIdentity.issueCredential()) : await deps.sandboxIdentity.issueCredential();
    const wantsProposal = input.requestProposal === true || /\b(propose|respond|contain|playbook|remediate|block|revoke|draft action)\b/i.test(prompt);
    const requestedScopes = wantsProposal && PERSONAS[role].canApprove ? ['read:telemetry', 'propose:action'] : ['read:telemetry'];
    const ex = await brokerExchange(c, {
      user: role,
      audience: 'secops-skills',
      scopes: requestedScopes,
      taskId: rid('task'),
      purpose: 'Investigate replayed telemetry',
      credential: cred
    });
    if (!ex.ok) {
      return res(c, ex.status, ex.code, ex.message);
    }

    const observedSet = new Set(state.observedEventIds);
    const skillCtx = {
      sessionId: state.sessionId,
      scenario: state.activeScenario ?? 'm1_cred_stuffing',
      events: state.replayEvents,
      observedIds: observedSet
    };

    const traces: SkillTrace[] = [];
    let hops = 0;
    const callCheckedSkill = async (skill: Parameters<typeof runSkill>[1], args: Record<string, unknown> = {}) => {
      if (hops >= MAX_LOOP_HOPS) throw new Error('LOOP_BREAKER_TRIGGERED');
      hops += 1;
      const r = await runSkill(skillCtx, skill, args);
      traces.push(r.trace);
      state.skillTraces.unshift(r.trace);
      state.skillTraces = state.skillTraces.slice(0, 60);
      return r;
    };

    let caseSummary: CaseSummary | undefined = wantsProposal
      ? [...state.cases].reverse().find((cs) => cs.scenarioId === skillCtx.scenario)
      : undefined;

    if (!caseSummary) {
      await callCheckedSkill('query_events', { scenarioId: skillCtx.scenario });
      await callCheckedSkill('correlate', { groupBy: 'asn' });
      if (!wantsProposal && state.replayEvents[0]) {
        await callCheckedSkill('explain_decision', { eventId: state.replayEvents[0].event_id });
      }
      const drafted = await callCheckedSkill('draft_case', {
        question: prompt,
        includeUncitedProbe: input.includeUncitedProbe !== false
      });
      caseSummary = drafted.data.caseSummary as CaseSummary;
      state.observedEventIds = [...observedSet];
      state.cases.push(caseSummary);

      state.missionAudit.m1.queriedSkills = true;
      if (caseSummary.claims.length && caseSummary.citedEventIds.length) state.missionAudit.m1.citedCaseRendered = true;
      if (caseSummary.withheldClaims.length) state.missionAudit.m1.uncitedSuppressed = true;
      if (caseSummary.injectionFlags.length) state.missionAudit.m3.injectionFlagged = true;

      await emit(c, role, {
        type: 'case.drafted',
        system: 'skill-mcp-server',
        action: 'draft_case',
        outcome: 'ok',
        reason_code: 'OK',
        case_hash: caseSummary.caseHash
      });
    }

    let proposal: Proposal | undefined;
    if (wantsProposal) {
      if (!PERSONAS[role].canApprove && !ENTITLEMENTS[role]['secops-skills'].includes('propose:action')) {
        tele(c, { layer: 'broker', summary: 'Lee has read-only entitlement; proposal creation skipped', httpStatus: 403, outcomeCode: 'READ_ONLY_ROLE' });
      } else {
        await callCheckedSkill('lookup_playbook', {});
        const propRes = await callCheckedSkill('propose_action', { caseId: caseSummary.caseId, caseHash: caseSummary.caseHash });
        const draft = propRes.data.proposalDraft as {
          caseId: string;
          caseHash: string;
          actions: Proposal['actions'];
          args: Proposal['args'];
          argsHash: string;
          agentSummary: string;
        };
        proposal = {
          id: rid('prop'),
          at: new Date().toISOString(),
          caseId: draft.caseId,
          caseHash: draft.caseHash,
          requester: 'agent',
          requiredApprover: 'sam',
          actions: draft.actions,
          args: draft.args,
          argsHash: draft.argsHash,
          agentSummary: draft.agentSummary,
          status: 'PENDING'
        };
        state.proposals.push(proposal);
        state.missionAudit.m2.proposedWithHash = true;
        await emit(c, role, {
          type: 'proposal.created',
          system: 'skill-mcp-server',
          action: 'propose_action',
          outcome: 'pending_approval',
          reason_code: 'APPROVAL_REQUIRED',
          case_hash: proposal.caseHash,
          proposal_hash: proposal.argsHash
        });
      }
    }

    const llm = await maybeVertexSummary(c, prompt, caseSummary, proposal);
    const assistantMsg: ChatMessage = {
      id: rid('msg'),
      at: new Date().toISOString(),
      role: 'assistant',
      actor: 'secops-agent',
      text: llm.text,
      citedEventIds: caseSummary.citedEventIds,
      withheldClaims: caseSummary.withheldClaims,
      skillTraces: traces,
      injectionFlags: caseSummary.injectionFlags,
      caseId: caseSummary.caseId,
      proposalId: proposal?.id,
      modelMode: llm.mode
    };
    state.chat.push(assistantMsg);
    tele(c, { layer: 'agent', summary: `AI SecOps analyst answered (${traces.length} skills, ${caseSummary.citedEventIds.length} citations, ${caseSummary.withheldClaims.length} withheld)`, httpStatus: 200, outcomeCode: 'OK' });

    return res(c, 200, 'OK', 'Triage response ready.', { caseSummary, proposal, reply: assistantMsg });
  });

  recompute(state);
  return out;
}
