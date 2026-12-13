#!/usr/bin/env node
/** Live smoke check for https://lab.0trust.dev/ai-secops */
const base = (process.argv[2] ?? 'https://lab.0trust.dev').replace(/\/$/, '');
const headers: Record<string, string> = { 'Content-Type': 'application/json' };
if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}
const statusRes = await fetch(`${base}/api/ai-secops/status`, { headers });
if (!statusRes.ok) throw new Error(`status check failed: HTTP ${statusRes.status}`);
console.log('status:', await statusRes.json());
export {};
