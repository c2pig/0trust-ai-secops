import { getGcpAccessToken, type GcpAuthEnv, tracedFetch } from '@c2pig/lab-runtime';
import { count } from '../telemetry/sink.ts';
import type { EvidenceMode, EvidenceStore } from './store.ts';

export const SESSION_BUCKET_PREFIX = 'ai-secops-ev-';
export const SESSION_RETENTION_SECONDS = 86400;
export const DEFAULT_DAILY_CEILING = 200;
const LEASE_ID = /^[a-f0-9]{16}$/;

export interface SessionBucketEnv extends GcpAuthEnv {
  GCP_PROJECT_ID?: string;
  EVIDENCE_SESSION_BUCKETS?: string;
  EVIDENCE_SESSION_LOCATION?: string;
  EVIDENCE_SESSION_DAILY_MAX?: string;
}

export function parseLeaseId(value: string | null | undefined): string | undefined {
  const v = value?.trim().toLowerCase();
  return v && LEASE_ID.test(v) ? v : undefined;
}
export const sessionBucketName = (leaseId: string): string => `${SESSION_BUCKET_PREFIX}${leaseId.toLowerCase()}`;

const ensured = new Map<string, Promise<void>>();
const created = { day: '', n: 0 };
export function resetSessionBucketsForTests(): void { ensured.clear(); created.day = ''; created.n = 0; }

export class SessionEvidenceStore implements EvidenceStore {
  mode: EvidenceMode = 'gcs-retention-lock';
  retentionDays: number;
  private shared: EvidenceStore;
  private env: SessionBucketEnv;
  private bucket: string;
  private fetchImpl: typeof fetch;
  constructor(env: SessionBucketEnv, shared: EvidenceStore, leaseId: string, fetchImpl: typeof fetch = fetch) {
    this.env = env; this.shared = shared; this.bucket = sessionBucketName(leaseId); this.fetchImpl = fetchImpl; this.retentionDays = shared.retentionDays;
  }

  private async api(token: string, method: string, url: string, body?: unknown): Promise<Response> {
    return tracedFetch('gcs', url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    }, { fetchImpl: this.fetchImpl });
  }

  private async createAndLock(token: string): Promise<void> {
    const project = this.env.GCP_PROJECT_ID;
    if (!project) throw new Error('no project id');
    const today = new Date().toISOString().slice(0, 10);
    if (created.day !== today) { created.day = today; created.n = 0; }
    const max = Number(this.env.EVIDENCE_SESSION_DAILY_MAX) || DEFAULT_DAILY_CEILING;
    if (created.n >= max) throw Object.assign(new Error('daily session bucket ceiling reached'), { ceiling: true });
    created.n += 1;
    const res = await this.api(token, 'POST', `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(project)}`, {
      name: this.bucket,
      location: this.env.EVIDENCE_SESSION_LOCATION || 'us-central1',
      iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: 'enforced' },
      retentionPolicy: { retentionPeriod: String(SESSION_RETENTION_SECONDS) },
      lifecycle: { rule: [{ action: { type: 'Delete' }, condition: { age: 2 } }] },
      labels: { purpose: 'ais-session-evidence', lab: 'ai-secops', 'managed-by': 'runtime' }
    });
    if (res.status === 409) return;
    if (!res.ok) throw new Error(`bucket create failed: HTTP ${res.status}`);
    const meta = (await res.json()) as { metageneration?: string };
    const lock = await this.api(token, 'POST', `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/lockRetentionPolicy?ifMetagenerationMatch=${encodeURIComponent(meta.metageneration ?? '1')}`);
    if (!lock.ok) throw new Error(`retention lock failed: HTTP ${lock.status}`);
  }

  private ensureBucket(token: string): Promise<void> {
    let p = ensured.get(this.bucket);
    if (!p) {
      p = this.createAndLock(token);
      ensured.set(this.bucket, p);
      p.catch(() => ensured.delete(this.bucket));
    }
    return p;
  }

  private async putSession(key: string, body: unknown): Promise<void> {
    const token = await getGcpAccessToken(this.env);
    if (!token) throw new Error('no GCP access token');
    await this.ensureBucket(token);
    const res = await this.api(token, 'POST', `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(key)}`, body ?? {});
    if (res.ok || res.status === 412) return;
    throw new Error(`session evidence write failed: HTTP ${res.status}`);
  }

  async put(key: string, body: unknown): Promise<void> {
    const sharedWrite = this.shared.put(key, body);
    sharedWrite.catch(() => {});
    try {
      await this.putSession(key, body);
      count('ais.evidence.session_bucket', { result: 'ok' });
    } catch (err) {
      count('ais.evidence.session_bucket', { result: (err as { ceiling?: boolean }).ceiling ? 'ceiling' : 'fallback' });
    }
    await sharedWrite;
  }
}

export function withSessionBucket(env: SessionBucketEnv, shared: EvidenceStore, leaseId: string | undefined, fetchImpl?: typeof fetch): EvidenceStore {
  if (!leaseId || env.EVIDENCE_SESSION_BUCKETS !== 'true' || shared.mode !== 'gcs-retention-lock') return shared;
  return new SessionEvidenceStore(env, shared, leaseId, fetchImpl);
}
