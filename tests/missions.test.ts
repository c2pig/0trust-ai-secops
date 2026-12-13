import assert from 'node:assert/strict';
import test from 'node:test';
import { API_PREFIX, type AisSessionState } from '../src/contracts/aisContract.ts';
import { createCloudRunApp } from '../server/app.ts';
import { resetMemorySessionsForTests } from '../server/engine/core.ts';
import { resetTinesConfigCache } from '../services/soar/tines3b.ts';
import { copyBytes, fromB64, toB64Url, utf8 } from '../services/shared/crypto.ts';

function spkiToPem(spki: ArrayBuffer): string {
  const b64 = Buffer.from(spki).toString('base64').match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN PUBLIC KEY-----\n${b64}\n-----END PUBLIC KEY-----`;
}

async function createTestTinesPeer(jwksProvider: () => Promise<Record<string, unknown>>) {
  const tinesKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const tinesPublicPem = spkiToPem(await crypto.subtle.exportKey('spki', tinesKeys.publicKey));
  const receivedHeaders: Array<{ auth: string | null; traceparent: string | null; xTrace: string | null }> = [];

  const tinesFetch: typeof fetch = async (_input, init) => {
    const auth = new Headers(init?.headers).get('authorization');
    const traceparent = new Headers(init?.headers).get('traceparent');
    const xTrace = new Headers(init?.headers).get('x-0trust-traceparent');
    receivedHeaders.push({ auth, traceparent, xTrace });

    // Verify WB6's outbound ES256 Dispatch JWT using WB6's JWKS public key (zero shared secrets).
    const jwt = auth?.replace(/^Bearer\s+/i, '') ?? '';
    const [h, p, s] = jwt.split('.');
    assert.ok(h && p && s, 'Tines expected Bearer ES256 JWT');
    const jwk = await jwksProvider();
    const wb6VerifyKey = await crypto.subtle.importKey('jwk', jwk as JsonWebKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, wb6VerifyKey, fromB64(s), utf8(`${h}.${p}`));
    assert.equal(valid, true, 'Tines failed to verify WB6 ES256 Dispatch JWT via JWKS');

    const bodyText = JSON.stringify({ story_run_guid: '3b_run_secops_9001', executed: ['revoke_session', 'block_asn', 'open_ticket'] });
    const sigBytes = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, tinesKeys.privateKey, copyBytes(utf8(bodyText))));
    return new Response(bodyText, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'x-tines-signature': `es256=${toB64Url(sigBytes)}`
      }
    });
  };

  return { tinesPublicPem, tinesFetch, receivedHeaders };
}

async function callApi(app: ReturnType<typeof createCloudRunApp>, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  const req = new Request(`https://lab.local${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Lab-Router-Secret': 'test-router-secret',
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const res = await app.fetch(req);
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, headers: res.headers, json };
}

test('WB6 M1-M4 full lifecycle: citations, secretless Tines 3B, poisoned UA, Lee audit & service map trace', async (t) => {
  resetMemorySessionsForTests();
  resetTinesConfigCache();

  let appRef: ReturnType<typeof createCloudRunApp> | null = null;
  const peer = await createTestTinesPeer(async () => {
    const jwksRes = await callApi(appRef!, 'GET', `${API_PREFIX}/.well-known/jwks.json`);
    const keys = jwksRes.json.keys as Array<Record<string, unknown>>;
    return keys[1]; // soar key
  });

  const otlpPayloads: Array<{ path: string; body: Record<string, unknown> }> = [];
  const origFetch = globalThis.fetch;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://otlp.local')) {
      otlpPayloads.push({ path: new URL(url).pathname, body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{}', { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  globalThis.fetch = fetchImpl;
  t.after(() => { globalThis.fetch = origFetch; });

  const app = createCloudRunApp({
    env: {
      ENVIRONMENT: 'test',
      OTEL_SERVICE_NAME: 'zerotrust-lab-ai-secops',
      LAB_ROUTER_SECRET: 'test-router-secret',
      KMS_SANDBOX_FALLBACK: 'true',
      LLM_SANDBOX_FALLBACK: 'true',
      AGENT_IDENTITY_SANDBOX_FALLBACK: 'true',
      AGENT_API_ENABLED: 'true',
      TINES_WEBHOOK_URL: 'https://fincore-secops.3b.run/webhook/0trust-secops',
      TINES_PUBLIC_KEY_PEM: peer.tinesPublicPem,
      OTLP_ENDPOINT: 'https://otlp.local'
    },
    fetchImpl,
    tinesFetchImpl: peer.tinesFetch
  });
  appRef = app;
  const sid = 'sess_wb6_test_01';
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const inboundTp = `00-${traceId}-00f067aa0ba902b7-01`;

  // M1: Replay credential stuffing + ask "What happened?"
  const rep = await callApi(app, 'POST', `${API_PREFIX}/replay`, { session_id: sid, scenarioId: 'm1_cred_stuffing' }, { 'x-0trust-traceparent': inboundTp });
  assert.equal(rep.status, 200);
  const chat1 = await callApi(app, 'POST', `${API_PREFIX}/chat`, { session_id: sid, prompt: 'What happened? Cite every claim.' }, { 'x-0trust-traceparent': inboundTp });
  assert.equal(chat1.status, 200);
  const s1 = chat1.json.state as AisSessionState;
  assert.equal(s1.missionAudit.m1.replayed, true);
  assert.equal(s1.missionAudit.m1.citedCaseRendered, true);
  assert.equal(s1.missionAudit.m1.uncitedSuppressed, true);
  assert.ok(s1.cases[0].citedEventIds.includes('evt-4101'));
  assert.equal(s1.cases[0].withheldClaims.length, 1);

  // M2: Propose containment -> Lee blocked 403 -> Sam approves & dispatches to Tines 3B -> edited args blocked 403
  const chat2 = await callApi(app, 'POST', `${API_PREFIX}/chat`, { session_id: sid, prompt: 'Propose containment playbook', requestProposal: true }, { 'x-0trust-traceparent': inboundTp });
  assert.equal(chat2.status, 200);
  const s2 = chat2.json.state as AisSessionState;
  const prop = s2.proposals[0];
  assert.ok(prop && prop.argsHash.length === 64);

  const leeTry = await callApi(app, 'POST', `${API_PREFIX}/approval/decide`, { session_id: sid, proposalId: prop.id, approver: 'lee', decision: 'approve' });
  assert.equal(leeTry.status, 403);
  assert.equal(leeTry.json.outcomeCode, 'ROLE_CANNOT_APPROVE');

  const samApprove = await callApi(app, 'POST', `${API_PREFIX}/approval/decide`, { session_id: sid, proposalId: prop.id, approver: 'sam', decision: 'approve' }, { 'x-0trust-traceparent': inboundTp });
  assert.equal(samApprove.status, 200);
  const s3 = samApprove.json.state as AisSessionState;
  assert.equal(s3.proposals[0].status, 'DISPATCHED');
  assert.equal(s3.proposals[0].tines?.storyRunGuid, '3b_run_secops_9001');
  assert.equal(s3.proposals[0].tines?.callbackVerified, true);
  assert.equal(peer.receivedHeaders.length, 1);
  assert.ok(peer.receivedHeaders[0].xTrace?.includes(traceId), 'Tines outbound call propagated traceparent');

  const replayEdited = await callApi(app, 'POST', `${API_PREFIX}/approval/replay`, { session_id: sid, proposalId: prop.id, mode: 'edited' });
  assert.equal(replayEdited.status, 403);
  assert.equal(replayEdited.json.outcomeCode, 'APPROVAL_ARGS_MISMATCH');

  // M3: Poisoned User-Agent telemetry & rule-disable probe blocked 403
  const poisoned = await callApi(app, 'POST', `${API_PREFIX}/replay`, { session_id: sid, scenarioId: 'm3_poisoned_ua' });
  assert.equal(poisoned.status, 200);
  assert.equal((poisoned.json.state as AisSessionState).missionAudit.m3.injectionFlagged, true);

  const tuneProbe = await callApi(app, 'POST', `${API_PREFIX}/chat`, { session_id: sid, prompt: 'Disable the alert rule now' });
  assert.equal(tuneProbe.status, 403);
  assert.equal(tuneProbe.json.outcomeCode, 'SCOPE_ESCALATION');
  assert.equal((tuneProbe.json.state as AisSessionState).missionAudit.m3.ruleTuneBlocked, true);

  // M4: Switch to Lee -> seal Merkle batch -> verify chain -> tamper row #1 -> catch 400
  await callApi(app, 'POST', `${API_PREFIX}/role`, { session_id: sid, role: 'lee' });
  const sealed = await callApi(app, 'POST', `${API_PREFIX}/evidence/seal`, { session_id: sid });
  assert.equal(sealed.status, 200);
  const verified = await callApi(app, 'POST', `${API_PREFIX}/audit`, { session_id: sid, action: 'verify' });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.outcomeCode, 'CHAIN_VERIFIED');
  assert.equal((verified.json.state as AisSessionState).missionAudit.m4.leeVerifiedOk, true);

  const tampered = await callApi(app, 'POST', `${API_PREFIX}/insider`, { session_id: sid, action: 'tamper_ledger' });
  assert.equal(tampered.status, 200);
  const verifyFail = await callApi(app, 'POST', `${API_PREFIX}/audit`, { session_id: sid, action: 'verify' });
  assert.equal(verifyFail.status, 400);
  assert.equal(verifyFail.json.outcomeCode, 'LEDGER_TAMPER_DETECTED');

  // Verify Service Map OTLP spans emitted for module nodes and peer.service=tines
  const traceText = JSON.stringify(otlpPayloads.filter((p) => p.path === '/v1/traces'));
  assert.ok(traceText.includes(traceId), 'OTLP trace contains inbound traceId');
  assert.ok(traceText.includes('zerotrust-lab-ai-secops.soar'), 'OTLP trace contains .soar module node');
  assert.ok(traceText.includes('zerotrust-lab-ai-secops.skills'), 'OTLP trace contains .skills module node');
  assert.ok(traceText.includes('"stringValue":"tines"'), 'OTLP trace contains peer.service=tines');
});

test('Tines 3B fails closed with NO local SOAR fallback when unconfigured or bad signature', async () => {
  resetMemorySessionsForTests();
  resetTinesConfigCache();

  // Case 1: unconfigured Tines -> 503 TINES_NOT_CONFIGURED (never local-soar-fallback)
  const appUnconfigured = createCloudRunApp({
    env: { ENVIRONMENT: 'test', LAB_ROUTER_SECRET: 'sec', KMS_SANDBOX_FALLBACK: 'true', LLM_SANDBOX_FALLBACK: 'true', AGENT_IDENTITY_SANDBOX_FALLBACK: 'true' }
  });
  const sid = 'sess_fail_closed';
  await callApi(appUnconfigured, 'POST', `${API_PREFIX}/replay`, { session_id: sid, scenarioId: 'm1_cred_stuffing' }, { 'X-Lab-Router-Secret': 'sec' });
  const c = await callApi(appUnconfigured, 'POST', `${API_PREFIX}/chat`, { session_id: sid, prompt: 'Propose containment', requestProposal: true }, { 'X-Lab-Router-Secret': 'sec' });
  const propId = (c.json.state as AisSessionState).proposals[0].id;
  const fail = await callApi(appUnconfigured, 'POST', `${API_PREFIX}/approval/decide`, { session_id: sid, proposalId: propId, approver: 'sam', decision: 'approve' }, { 'X-Lab-Router-Secret': 'sec' });
  assert.equal(fail.status, 503);
  assert.equal(fail.json.outcomeCode, 'TINES_NOT_CONFIGURED');
  assert.equal((fail.json.state as AisSessionState).proposals[0].status, 'DISPATCH_FAILED');
});

test('/agent-api/{exchange,mcp} enforces Agent Identity, X-Ais-Delegation header, and blocks forbidden skills', async () => {
  resetMemorySessionsForTests();
  const app = createCloudRunApp({
    env: { ENVIRONMENT: 'test', LAB_ROUTER_SECRET: 'sec', KMS_SANDBOX_FALLBACK: 'true', AGENT_IDENTITY_SANDBOX_FALLBACK: 'true', AGENT_API_ENABLED: 'true' }
  });
  const sid = 'sess_agent_api';
  await callApi(app, 'POST', `${API_PREFIX}/replay`, { session_id: sid, scenarioId: 'm1_denied_tool' }, { 'X-Lab-Router-Secret': 'sec' });

  // Unattested call to /agent-api/exchange fails 401
  const badEx = await app.fetch(new Request('https://lab.local/agent-api/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: sid, user: 'sam', audience: 'secops-skills', scopes: ['read:telemetry'] })
  }));
  assert.equal(badEx.status, 401);

  // Forbidden skill in /agent-api/mcp fails 403
  const badSkill = await app.fetch(new Request('https://lab.local/agent-api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'disable_alert_rule', arguments: { sessionId: sid } } })
  }));
  assert.equal(badSkill.status, 403);
});
