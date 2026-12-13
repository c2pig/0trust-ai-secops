import { expect, test } from '@playwright/test';

test('Workbench 6 Analyst Desk loads with Guided/Free-style switch and read-only Control Plane', async ({ page }) => {
  await page.goto('/ai-secops');
  await expect(page.getByText('SecOps · AI Analyst Agent')).toBeVisible();
  await expect(page.getByRole('button', { name: /Free-style/i })).toBeVisible();
  await page.getByRole('button', { name: /Free-style/i }).click();
  await expect(page.getByText('AI SecOps Specialist Chat')).toBeVisible();
  await expect(page.getByText('SecOps AI Control Plane')).toBeVisible();
});
