import { expect, test } from '@playwright/test';

test('AI SecOps lab loads cleanly, API answers, and UI/UX renders with zero page errors', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await expect
    .poll(
      async () => {
        const res = await request.get('/api/ai-secops/status');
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
