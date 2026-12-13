import { getGcpAccessToken, tracedFetch, withModule, type GcpAuthEnv } from '@c2pig/lab-runtime';
import type { PlaybookActionItem, TinesDispatchRecord } from '../../src/contracts/aisContract.ts';
import { derToP1363, pemToSpki, type KmsSigner } from '../kms/signer.ts';
import { canonicalJsonStringify, copyBytes, fromB64, rid, sha256Hex, utf8 } from '../shared/crypto.ts';

export const TINES_WEBHOOK_URL_SECRET_ID = 'ais-tines-webhook-url';
export const TINES_PUBLIC_KEY_SECRET_ID = 'ais-tines-public-key';
export const TINES_TIMEOUT_MS = 6000;
const ALLOWED_TINES_URL = /^https:\/\/[a-z0-9-]+\.(3b\.run|tines\.com)\//i;

export interface TinesEnv extends GcpAuthEnv {
  GCP_PROJECT_ID?: string;
  TINES_WEBHOOK_URL?: string;
  TINES_PUBLIC_KEY_PEM?: string;
}

export interface TinesConfig {
  webhookUrl: string;
  publicKeyPem: string;
}

const CACHE_MS = 5 * 60_000;
let cached: { at: number; config: TinesConfig | null } | null = null;
export function resetTinesConfigCache(): void { cached = null; }

async function readSecret(projectId: string, secretId: string, token: string, fetchImpl: typeof fetch): Promise<string | null> {
  const url = `https://secretmanager.googleapis.com/v1/projects/${projectId}/secrets/${secretId}/versions/latest:access`;
  const res = await tracedFetch('secretmanager', url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4000)
  }, { fetchImpl });
  if (!res.ok) return null;
  const body = (await res.json()) as { payload?: { data?: string } };
  if (!body.payload?.data) return null;
  return new TextDecoder().decode(fromB64(body.payload.data)).trim();
}

export async function resolveTinesConfig(env: TinesEnv, fetchImpl: typeof fetch = fetch): Promise<TinesConfig | null> {
  const envUrl = env.TINES_WEBHOOK_URL?.trim();
  const envPem = env.TINES_PUBLIC_KEY_PEM?.trim();
  if (envUrl && envPem) return { webhookUrl: envUrl, publicKeyPem: envPem };
  if (!env.GCP_PROJECT_ID) return null;
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.config;

  let config: TinesConfig | null = null;
  try {
    const token = await getGcpAccessToken(env);
    if (token) {
      const [urlVal, pemVal] = await Promise.all([
        envUrl || readSecret(env.GCP_PROJECT_ID, TINES_WEBHOOK_URL_SECRET_ID, token, fetchImpl),
        envPem || readSecret(env.GCP_PROJECT_ID, TINES_PUBLIC_KEY_SECRET_ID, token, fetchImpl)
      ]);
      if (urlVal && pemVal) config = { webhookUrl: urlVal, publicKeyPem: pemVal };
    }
  } catch (err) {
    console.warn('[tines3b] Secret Manager lookup failed:', err instanceof Error ? err.message : 'unknown');
  }
  cached = { at: Date.now(), config };
  return config;
}

/**
 * Verify Tines 3B's asymmetric ECDSA P-256 signature over the raw response body.
 * Accepts either:
 *   - `x-tines-signature: es256=<base64url raw P1363 or DER signature>` (e.g. from Tines 3B Secrets Service)
 *   - `x-tines-signature: <compact ES256 JWS>` whose `body_sha256` claim matches the response SHA-256
 */
export async function verifyTinesAsymmetricSignature(
  publicKeyPem: string,
  rawBody: string,
  headerValue: string | null
): Promise<boolean> {
  if (!headerValue || !publicKeyPem) return false;
  try {
    const key = await crypto.subtle.importKey('spki', pemToSpki(publicKeyPem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const trimmed = headerValue.trim();

    if (trimmed.startsWith('es256=')) {
      const sigRaw = fromB64(trimmed.slice('es256='.length));
      const sig = sigRaw.length === 64 ? sigRaw : derToP1363(sigRaw);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, copyBytes(sig), utf8(rawBody));
    }

    const parts = trimmed.split('.');
    if (parts.length === 3) {
      const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64(parts[2]), utf8(`${parts[0]}.${parts[1]}`));
      if (!ok) return false;
      const claims = JSON.parse(new TextDecoder().decode(fromB64(parts[1]))) as { body_sha256?: string; exp?: number };
      if (typeof claims.exp === 'number' && claims.exp < Math.floor(Date.now() / 1000)) return false;
      if (claims.body_sha256 && claims.body_sha256 !== (await sha256Hex(rawBody))) return false;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface DispatchInput {
  sessionId: string;
  caseId: string;
  caseHash: string;
  proposalId: string;
  argsHash: string;
  approvalJti: string;
  approver: string;
  actions: PlaybookActionItem[];
  traceparent: string;
}

export type DispatchOutcome =
  | { ok: true; status: 200; record: TinesDispatchRecord }
  | { ok: false; status: number; record: TinesDispatchRecord };

/**
 * Secretless, fail-closed dispatch to Tines 3B (`0trust-secops` workflow).
 * No shared secret and NO local SOAR fallback: unconfigured or invalid Tines responses fail closed.
 */
async function dispatchToTinesInner(
  env: TinesEnv,
  soarSigner: KmsSigner,
  input: DispatchInput,
  tinesFetch: typeof fetch = fetch,
  secretFetch: typeof fetch = fetch
): Promise<DispatchOutcome> {
  const nowIso = new Date().toISOString();
  const dispatchJwtJti = rid('soar');
  const payload = {
    schema: 'ai-secops.soar.dispatch/v1',
    session_id: input.sessionId,
    case_id: input.caseId,
    case_hash: input.caseHash,
    proposal_id: input.proposalId,
    approval_jti: input.approvalJti,
    args_hash: input.argsHash,
    approver: input.approver,
    actions: input.actions,
    traceparent: input.traceparent
  };
  const body = canonicalJsonStringify(payload);
  const bodySha256 = await sha256Hex(body);

  const fail = (status: number, errorCode: string, message: string): DispatchOutcome => ({
    ok: false,
    status,
    record: {
      status: 'DISPATCH_FAILED',
      httpStatus: status,
      callbackVerified: false,
      dispatchJwtJti,
      bodySha256,
      errorCode,
      message,
      at: nowIso
    }
  });

  const cfg = await resolveTinesConfig(env, secretFetch);
  if (!cfg) {
    return fail(503, 'TINES_NOT_CONFIGURED', 'Tines 3B webhook URL and public key are not configured (fail-closed; no local fallback).');
  }
  if (!ALLOWED_TINES_URL.test(cfg.webhookUrl)) {
    return fail(400, 'TINES_URL_INVALID', 'Tines webhook URL must target https://*.3b.run or https://*.tines.com.');
  }

  const exp = Math.floor(Date.now() / 1000) + 60;
  const { jws } = await soarSigner.sign('soar+jwt', {
    aud: 'tines-3b-secops',
    jti: dispatchJwtJti,
    exp,
    approval_jti: input.approvalJti,
    args_hash: input.argsHash,
    body_sha256: bodySha256
  });

  try {
    const res = await tracedFetch('tines', cfg.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jws}`,
        traceparent: input.traceparent,
        'x-0trust-traceparent': input.traceparent
      },
      body,
      signal: AbortSignal.timeout(TINES_TIMEOUT_MS)
    }, { fetchImpl: tinesFetch });
    const text = await res.text();
    if (!res.ok) {
      return fail(res.status >= 400 ? res.status : 502, `TINES_HTTP_${res.status}`, `Tines 3B rejected dispatch with HTTP ${res.status}.`);
    }

    const sigVerified = await verifyTinesAsymmetricSignature(cfg.publicKeyPem, text, res.headers.get('x-tines-signature'));
    if (!sigVerified) {
      return fail(502, 'TINES_SIGNATURE_INVALID', 'Tines 3B response failed asymmetric ECDSA public-key verification.');
    }

    let storyRunGuid: string | undefined;
    try {
      const parsed = JSON.parse(text) as { story_run_guid?: string };
      if (typeof parsed.story_run_guid === 'string' && parsed.story_run_guid.trim()) {
        storyRunGuid = parsed.story_run_guid.trim().slice(0, 80);
      }
    } catch {
      return fail(502, 'TINES_BAD_RESPONSE', 'Tines 3B response was not valid JSON.');
    }
    if (!storyRunGuid) {
      return fail(502, 'TINES_MISSING_GUID', 'Tines 3B response omitted story_run_guid.');
    }

    return {
      ok: true,
      status: 200,
      record: {
        status: 'DISPATCHED',
        httpStatus: res.status,
        storyRunGuid,
        callbackVerified: true,
        dispatchJwtJti,
        bodySha256,
        message: `Tines 3B story run ${storyRunGuid} verified via ECDSA public key (ES256 Dispatch JWT).`,
        at: nowIso
      }
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    return fail(504, isTimeout ? 'TINES_TIMEOUT' : 'TINES_UNREACHABLE', isTimeout ? 'Tines 3B timed out after 6s (fail-closed).' : 'Tines 3B endpoint unreachable (fail-closed).');
  }
}

/** Module-level span for Grafana Service Map (`zerotrust-lab-ai-secops.soar -> tines`). */
export function dispatchToTines3B(...args: Parameters<typeof dispatchToTinesInner>) {
  return withModule('soar', () => dispatchToTinesInner(...args));
}
