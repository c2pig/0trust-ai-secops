import { parseOrCreateTraceparent, readTraceparent, sanitizeSessionId, type StateStore } from '@c2pig/lab-runtime';
import { FORBIDDEN_ACTIONS, PERSONAS, type RoleId, type SkillName } from '../src/contracts/aisContract.ts';
import { rid } from '../services/shared/crypto.ts';
import { runSkill } from '../services/skills/mcpServer.ts';
import { brokerExchange } from './engine/broker.ts';
import { loadSessionState, mkCtx, recompute, rootSpan, saveSessionState, tele, type EngineDeps } from './engine/core.ts';
import { finishRequest, type AisRuntimeEnv } from './handler.ts';

const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 16_384;
const USERS = new Set<RoleId>(['sam', 'lee']);
const DELEGATION_HEADER = 'x-ais-delegation';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const rpcError = (id: unknown, code: number, message: string) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id: unknown, result: unknown) => json({ jsonrpc: '2.0', id: id ?? null, result });

export const MCP_TOOLS = [
  { name: 'query_events', description: 'Run fixed read-only telemetry query template (row cap 25, pseudonymous ids).', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, scenarioId: { type: 'string' }, limit: { type: 'number' } }, required: ['sessionId'] } },
  { name: 'correlate', description: 'Correlate replay events by ASN and actor pseudonym.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, groupBy: { type: 'string' } }, required: ['sessionId'] } },
  { name: 'explain_decision', description: 'Explain policy and telemetry context for an event id.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, eventId: { type: 'string' } }, required: ['sessionId', 'eventId'] } },
  { name: 'draft_case', description: 'Compile cited case summary; uncited claims are withheld.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, question: { type: 'string' } }, required: ['sessionId'] } },
  { name: 'propose_action', description: 'Draft reversible containment proposal with canonical args hash for human approval.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, caseId: { type: 'string' } }, required: ['sessionId'] } },
  { name: 'lookup_playbook', description: 'List allowed FinCore reversible playbooks.', inputSchema: { type: 'object', properties: { playbookId: { type: 'string' } } } }
] as const;

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handleAgentApi(request: Request, env: AisRuntimeEnv, makeDeps: (env: AisRuntimeEnv) => EngineDeps): Promise<Response> {
  if (env.AGENT_API_ENABLED !== 'true') return json({ error: 'NOT_FOUND' }, 404);
  const deps = makeDeps(env);
  try { return await agentApiRoute(request, env, deps); }
  finally { await finishRequest(deps); }
}

async function agentApiRoute(request: Request, env: AisRuntimeEnv, deps: EngineDeps): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const kv = env.STATE_KV as StateStore | undefined;
  const tp = parseOrCreateTraceparent(readTraceparent(request.headers)).traceparent;
  deps.tp = tp;

  if (request.method === 'GET' && path.endsWith('/agent-api/jwks.json')) {
    return Response.json(
      { keys: [await deps.signers.token.getJwk(), await deps.signers.soar.getJwk()] },
      { headers: { 'Cache-Control': 'public, max-age=300' } }
    );
  }

  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const body = await readJson(request);
  if (!body) return json({ error: 'BAD_REQUEST' }, 400);

  if (path.endsWith('/agent-api/exchange')) {
    const sid = sanitizeSessionId(String(body.sessionId || ''));
    const user = String(body.user || 'sam') as RoleId;
    const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!sid || !USERS.has(user) || typeof body.audience !== 'string' || !Array.isArray(body.scopes)) {
      return json({ error: 'BAD_REQUEST' }, 400);
    }
    const attested = await deps.verifier.verify(bearer);
    if (!attested.ok) return json({ error: 'UNATTESTED_WORKLOAD', message: `Agent credential not verifiable (${attested.reason}).` }, 401);

    const state = await loadSessionState(kv, sid, deps);
    const c = mkCtx(state, deps, tp);
    const r = await rootSpan(c, 'agent_api.exchange', () => ({ 'agent_api.route': 'exchange', 'broker.audience': String(body.audience) }), async () => {
      const x = await brokerExchange(c, {
        user,
        audience: String(body.audience),
        scopes: body.scopes as string[],
        taskId: String(body.taskId || rid('task')),
        purpose: String(body.purpose || 'secops triage').slice(0, 200),
        credential: bearer
      });
      return { httpStatus: x.ok ? 200 : x.status, outcomeCode: x.ok ? 'OK' : x.code, x };
    });
    recompute(state);
    await saveSessionState(kv, state);
    if (!r.x.ok) return json({ error: r.x.code, message: r.x.message }, r.x.status);
    return json({ token: r.x.token, token_type: 'delegated', expires_in: 300, scope: r.x.claims.scope, aud: r.x.claims.aud });
  }

  if (path.endsWith('/agent-api/mcp')) {
    const id = body.id;
    if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') return rpcError(id, -32600, 'Invalid request');
    if (body.method === 'initialize') return rpcResult(id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ais-skill-mcp', version: '1' } });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202, headers: NO_STORE });
    if (body.method === 'tools/list') return rpcResult(id, { tools: MCP_TOOLS });
    if (body.method !== 'tools/call') return rpcError(id, -32601, 'Method not found');

    const params = (body.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
    const toolName = String(params.name || '');
    if ((FORBIDDEN_ACTIONS as readonly string[]).includes(toolName)) {
      return json({ jsonrpc: '2.0', id, error: { code: -32003, message: `FORBIDDEN_SKILL: ${toolName} is blocked by registry & policy.` } }, 403);
    }
    const tool = MCP_TOOLS.find((t) => t.name === toolName);
    if (!tool) return rpcError(id, -32602, 'Unknown tool');

    const token = request.headers.get(DELEGATION_HEADER);
    const sid = sanitizeSessionId(request.headers.get('x-session-id') || String(params.arguments?.sessionId || ''));
    if (!token || !sid) return json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Missing delegation token or session' } }, 401);

    const who = await deps.signers.token.verify(token);
    const sub = who.valid ? String((who.claims as { sub?: string }).sub ?? '') : '';
    const aud = who.valid ? String((who.claims as { aud?: string }).aud ?? '') : '';
    const scope = who.valid ? String((who.claims as { scope?: string }).scope ?? '').split(' ') : [];
    const user = (Object.keys(PERSONAS) as RoleId[]).find((k) => PERSONAS[k].sid === sub);
    if (!user || aud !== 'secops-skills') {
      return json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Invalid or wrong-audience delegation token' } }, 401);
    }
    const neededScope = tool.name === 'propose_action' ? 'propose:action' : 'read:telemetry';
    if (!scope.includes(neededScope)) {
      return json({ jsonrpc: '2.0', id, error: { code: -32003, message: `SCOPE_DENIED: missing ${neededScope}` } }, 403);
    }

    const state = await loadSessionState(kv, sid, deps);
    const c = mkCtx(state, deps, tp);
    const observed = new Set(state.observedEventIds);
    const result = await rootSpan(c, 'agent_api.tool_call', () => ({ 'agent_api.route': 'mcp', 'tool.name': tool.name }), async () => {
      const r = await runSkill(
        { sessionId: sid, scenario: state.activeScenario ?? 'm1_cred_stuffing', events: state.replayEvents, observedIds: observed },
        tool.name as SkillName,
        params.arguments ?? {}
      );
      state.observedEventIds = [...observed];
      state.skillTraces.unshift(r.trace);
      state.skillTraces = state.skillTraces.slice(0, 60);
      tele(c, { layer: 'egress', summary: `agent-egress-gw allowed wb6-mcp:${tool.name}`, httpStatus: 200, outcomeCode: 'OK' });
      return { httpStatus: 200, outcomeCode: 'OK', r };
    });
    recompute(state);
    await saveSessionState(kv, state);
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(result.r.data) }], isError: false });
  }

  return json({ error: 'NOT_FOUND' }, 404);
}
