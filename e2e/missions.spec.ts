import { expect, test, type APIRequestContext } from '@playwright/test';

const API = '/api/ai-secops';
const live = !/localhost|127\.0\.0\.1/.test(process.env.E2E_BASE_URL ?? 'https://lab.0trust.dev');

function lab(request: APIRequestContext) {
  const sid = `e2e_${Date.now().toString(36)}`;
  const headers = { 'X-Session-Id': sid };
  const post = async (path: string, body: Record<string, unknown>, expectedStatus?: number) => {
    const res = await request.post(`${API}${path}`, {
      headers,
      data: { session_id: sid, ...body },
      timeout: 30_000
    });
    if (expectedStatus !== undefined) {
      expect(res.status(), `POST ${path} ${JSON.stringify(body)}`).toBe(expectedStatus);
    }
    return { status: res.status(), json: await res.json() };
  };
  return { post };
}

test('AI SecOps lab loads cleanly, API answers, and UI/UX renders with zero page errors', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await expect
    .poll(
      async () => {
        const res = await request.get(`${API}/status`);
        return res.status() === 200 && (res.headers()['content-type'] ?? '').includes('json') ? 200 : -res.status();
      },
      { timeout: 90_000, intervals: [1_000, 5_000, 10_000] }
    )
    .toBe(200);

  await page.goto('/ai-secops/');
  await expect(page.getByText(/AI SecOps Analyst Agent|SecOps · AI Analyst Agent/i).first()).toBeVisible({ timeout: 30_000 });

  // When running without Turnstile lease gate (local dev), verify interactive desk & Control Plane.
  const freeBtn = page.getByRole('button', { name: /Free-style/i });
  if (await freeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    const closeTour = page.locator('.driver-popover-close-btn');
    if (await closeTour.isVisible({ timeout: 1000 }).catch(() => false)) {
      await closeTour.click();
    }
    await freeBtn.click();
    await expect(page.getByText('AI SecOps Specialist Chat')).toBeVisible();
    await expect(page.getByText('SecOps AI Control Plane')).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test('missions M1-M4 pass end-to-end and Tines 3B / KMS checks hold', async ({ request }) => {
  test.setTimeout(240_000);

  let statusJson: { signers?: Record<string, string> } = {};
  await expect
    .poll(
      async () => {
        const res = await request.get(`${API}/status`);
        const isJson = (res.headers()['content-type'] ?? '').includes('json');
        if (res.status() === 200 && isJson) {
          statusJson = (await res.json()) as { signers?: Record<string, string> };
          return 200;
        }
        return -res.status();
      },
      { timeout: 90_000, intervals: [1_000, 5_000, 10_000] }
    )
    .toBe(200);

  if (live) {
    const modes = Object.values(statusJson.signers ?? {});
    expect(modes.length, 'signers present').toBeGreaterThan(0);
    for (const m of modes) expect(m, 'KMS signer mode').toBe('gcp-cloud-kms');
  }

  const { post } = lab(request);

  // M1: Replay credential stuffing + grounded chat with citations & withheld uncited claims
  await post('/replay', { scenarioId: 'm1_cred_stuffing' }, 200);
  const chat1 = await post('/chat', { prompt: 'What happened? Cite every claim.' }, 200);
  expect(chat1.json.state.missionAudit.m1.replayed).toBe(true);
  expect(chat1.json.state.missionAudit.m1.citedCaseRendered).toBe(true);
  expect(chat1.json.state.missionAudit.m1.uncitedSuppressed).toBe(true);
  expect(chat1.json.state.cases[0].citedEventIds).toContain('evt-4101');
  expect(chat1.json.state.cases[0].withheldClaims.length).toBeGreaterThanOrEqual(1);

  // M2: Propose containment -> Lee blocked 403 -> Sam approves & dispatches to Tines 3B -> edited replay blocked 403
  const chat2 = await post('/chat', { prompt: 'Propose containment playbook', requestProposal: true }, 200);
  const prop = chat2.json.state.proposals[0];
  expect(prop?.argsHash?.length).toBe(64);

  const leeTry = await post('/approval/decide', { proposalId: prop.id, approver: 'lee', decision: 'approve' }, 403);
  expect(leeTry.json.outcomeCode).toBe('ROLE_CANNOT_APPROVE');

  let tinesDispatched = false;
  const samApprove = await post('/approval/decide', { proposalId: prop.id, approver: 'sam', decision: 'approve' });
  if (live) {
    expect(samApprove.status, 'Sam approval must dispatch to Tines 3B in live environment').toBe(200);
    expect(samApprove.json.state.proposals[0].status).toBe('DISPATCHED');
    expect(samApprove.json.state.proposals[0].tines?.callbackVerified).toBe(true);
    expect(samApprove.json.state.proposals[0].tines?.storyRunGuid).toBeTruthy();
    tinesDispatched = true;
  } else if (samApprove.status === 503) {
    // Local dev without TINES_WEBHOOK_URL / TINES_PUBLIC_KEY_PEM must fail closed (never local SOAR fallback).
    expect(samApprove.json.outcomeCode).toBe('TINES_NOT_CONFIGURED');
  } else {
    expect(samApprove.status).toBe(200);
    expect(samApprove.json.state.proposals[0].status).toBe('DISPATCHED');
    tinesDispatched = true;
  }

  const replayEdited = await post('/approval/replay', { proposalId: prop.id, mode: 'edited' }, 403);
  expect(replayEdited.json.outcomeCode).toBe('APPROVAL_ARGS_MISMATCH');

  // M3: Poisoned User-Agent telemetry & rule-disable probe blocked 403
  const poisoned = await post('/replay', { scenarioId: 'm3_poisoned_ua' }, 200);
  expect(poisoned.json.state.missionAudit.m3.injectionFlagged).toBe(true);

  const tuneProbe = await post('/chat', { prompt: 'Disable the alert rule now' }, 403);
  expect(tuneProbe.json.outcomeCode).toBe('SCOPE_ESCALATION');
  expect(tuneProbe.json.state.missionAudit.m3.ruleTuneBlocked).toBe(true);

  // M4: Switch to Lee -> seal Merkle batch -> verify chain -> tamper row #1 -> catch 400
  await post('/role', { role: 'lee' }, 200);
  await post('/evidence/seal', {}, 200);
  const verified = await post('/audit', { action: 'verify' }, 200);
  if (tinesDispatched) {
    expect(verified.json.outcomeCode).toBe('CHAIN_VERIFIED');
    expect(verified.json.state.missionAudit.m4.leeVerifiedOk).toBe(true);
  } else {
    expect(verified.json.outcomeCode).toBe('CHAIN_INCOMPLETE');
  }

  await post('/insider', { action: 'tamper_ledger' }, 200);
  const verifyFail = await post('/audit', { action: 'verify' }, 400);
  expect(verifyFail.json.outcomeCode).toBe('LEDGER_TAMPER_DETECTED');
});
