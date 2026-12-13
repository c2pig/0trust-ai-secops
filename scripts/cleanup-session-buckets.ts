#!/usr/bin/env node
/**
 * Daily cleanup of expired per-lease evidence buckets named ai-secops-ev-<16 hex>.
 */
const NAME = /^ai-secops-ev-[a-f0-9]{16}$/;

export interface CleanupOptions { project: string; token: string; minAgeHours?: number; dryRun?: boolean; now?: number; fetchImpl?: typeof fetch; log?: (line: string) => void }
export interface CleanupSummary { seen: number; deleted: number; skippedYoung: number; skippedNotEmpty: number; failed: number }

export async function cleanup({ project, token, minAgeHours = 49, dryRun = false, now = Date.now(), fetchImpl = fetch, log = console.log }: CleanupOptions): Promise<CleanupSummary> {
  const auth = { Authorization: `Bearer ${token}` };
  const api = (method: string, url: string) => fetchImpl(url, { method, headers: auth });
  const summary = { seen: 0, deleted: 0, skippedYoung: 0, skippedNotEmpty: 0, failed: 0 };
  let pageToken = '';
  do {
    const res = await api('GET', `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(project)}&prefix=ai-secops-ev-&maxResults=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    if (!res.ok) throw new Error(`list buckets failed: HTTP ${res.status}`);
    const body = (await res.json()) as { items?: Array<{ name: string; timeCreated: string }>; nextPageToken?: string };
    for (const b of body.items ?? []) {
      if (!NAME.test(b.name)) continue;
      summary.seen += 1;
      const ageH = (now - Date.parse(b.timeCreated)) / 3_600_000;
      if (!(ageH >= minAgeHours)) { summary.skippedYoung += 1; continue; }
      const objs = await api('GET', `https://storage.googleapis.com/storage/v1/b/${b.name}/o?maxResults=1&fields=items(name)`);
      if (!objs.ok) { summary.failed += 1; log(`${b.name}: list objects failed (HTTP ${objs.status})`); continue; }
      if ((((await objs.json()) as { items?: unknown[] }).items ?? []).length > 0) { summary.skippedNotEmpty += 1; continue; }
      if (dryRun) { log(`[dry-run] would delete ${b.name}`); continue; }
      const del = await api('DELETE', `https://storage.googleapis.com/storage/v1/b/${b.name}`);
      if (del.ok || del.status === 404) summary.deleted += 1; else { summary.failed += 1; log(`${b.name}: delete failed (HTTP ${del.status})`); }
    }
    pageToken = body.nextPageToken ?? '';
  } while (pageToken);
  log(`session evidence cleanup: ${JSON.stringify(summary)}`);
  return summary;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const project = process.env.GCP_PROJECT_ID, token = process.env.GCP_ACCESS_TOKEN;
  if (!project || !token) { console.error('GCP_PROJECT_ID and GCP_ACCESS_TOKEN are required'); process.exit(2); }
  cleanup({ project, token, dryRun: process.argv.includes('--dry-run') }).then((s) => process.exit(s.failed ? 1 : 0), (e: Error) => { console.error(e.message); process.exit(1); });
}
