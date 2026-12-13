import { defineConfig } from '@playwright/test';

const headers: Record<string, string> = {};
if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}
if (process.env.GITHUB_RUN_ID) headers['X-CI-Run-Id'] = process.env.GITHUB_RUN_ID;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'https://lab.0trust.dev',
    extraHTTPHeaders: headers,
    trace: 'off'
  }
});
