import { createBaseLabApp, verifyRouterSecret, type StateStore } from '@c2pig/lab-runtime';
import { API_PREFIX } from '../src/contracts/aisContract.ts';
import { parseLeaseId } from '../services/evidence/sessionBucket.ts';
import { handleAgentApi } from './agentApi.ts';
import { createRuntime, toDeps } from './engine/runtime.ts';
import { handleAisRequest, type AisRuntimeEnv } from './handler.ts';

export { verifyRouterSecret };
export type CloudRunEnv = AisRuntimeEnv;

export const runtimeExtras = (): Partial<CloudRunEnv> => ({
  OTEL_SERVICE_NAME: process.env.OTEL_SERVICE_NAME || 'zerotrust-lab-ai-secops',
  GCP_PROJECT_ID: process.env.GCP_PROJECT_ID,
  GCP_REGION: process.env.GCP_REGION,
  VERTEX_MODEL: process.env.VERTEX_MODEL,
  GCP_KMS_TOKEN_KEY_VERSION: process.env.GCP_KMS_TOKEN_KEY_VERSION,
  GCP_KMS_APPROVAL_KEY_VERSION: process.env.GCP_KMS_APPROVAL_KEY_VERSION,
  GCP_KMS_LEDGER_KEY_VERSION: process.env.GCP_KMS_LEDGER_KEY_VERSION,
  GCP_KMS_SOAR_KEY_VERSION: process.env.GCP_KMS_SOAR_KEY_VERSION,
  KMS_SANDBOX_FALLBACK: process.env.KMS_SANDBOX_FALLBACK,
  KMS_FAIL_CLOSED: process.env.KMS_FAIL_CLOSED,
  LLM_SANDBOX_FALLBACK: process.env.LLM_SANDBOX_FALLBACK,
  AGENT_IDENTITY_SANDBOX_FALLBACK: process.env.AGENT_IDENTITY_SANDBOX_FALLBACK,
  AGENT_IDENTITY_ISSUER: process.env.AGENT_IDENTITY_ISSUER,
  AGENT_IDENTITY_AUDIENCE: process.env.AGENT_IDENTITY_AUDIENCE,
  AGENT_ENGINE_RESOURCE: process.env.AGENT_ENGINE_RESOURCE,
  AGENT_API_ENABLED: process.env.AGENT_API_ENABLED,
  AGENT_RUNS_REMOTE: process.env.AGENT_RUNS_REMOTE,
  AGENT_API_BASE_URL: process.env.AGENT_API_BASE_URL,
  TINES_WEBHOOK_URL: process.env.TINES_WEBHOOK_URL,
  TINES_PUBLIC_KEY_PEM: process.env.TINES_PUBLIC_KEY_PEM,
  EVIDENCE_BUCKET: process.env.EVIDENCE_BUCKET,
  EVIDENCE_RETENTION_DAYS: process.env.EVIDENCE_RETENTION_DAYS,
  EVIDENCE_SESSION_BUCKETS: process.env.EVIDENCE_SESSION_BUCKETS,
  EVIDENCE_SESSION_LOCATION: process.env.EVIDENCE_SESSION_LOCATION,
  EVIDENCE_SESSION_DAILY_MAX: process.env.EVIDENCE_SESSION_DAILY_MAX,
  OTLP_FLUSH_TIMEOUT_MS: process.env.OTLP_FLUSH_TIMEOUT_MS,
  AGENT_CONTENT_CAPTURE: process.env.AGENT_CONTENT_CAPTURE
});

export function createCloudRunApp(options?: {
  env?: CloudRunEnv;
  kv?: StateStore;
  fetchImpl?: typeof fetch;
  tinesFetchImpl?: typeof fetch;
}) {
  const rtEnv = options?.env ?? (runtimeExtras() as CloudRunEnv);
  const rt = createRuntime(rtEnv, options?.fetchImpl);
  if (!options?.env && process.env.GCP_KMS_TOKEN_KEY_VERSION) {
    void rt.signers.token.getMode().then((m) => console.log(`[ai-secops] token signer mode: ${m}`)).catch((err) => console.error('[ai-secops] token signer init failed:', err));
    void rt.signers.soar.getMode().then((m) => console.log(`[ai-secops] soar signer mode: ${m}`)).catch((err) => console.error('[ai-secops] soar signer init failed:', err));
  }
  return createBaseLabApp<CloudRunEnv>({
    labSlug: 'ai-secops',
    env: options?.env,
    kv: options?.kv,
    extraEnv: runtimeExtras(),
    registerRoutes(app, wrap) {
      const handler = wrap(({ request, env }) =>
        handleAisRequest(request, env, (e) => toDeps(rt, e, options?.fetchImpl, parseLeaseId(request.headers.get('x-lab-lease-id')), options?.tinesFetchImpl))
      );
      app.all(`${API_PREFIX}/*`, handler);
      app.all('/agent-api/*', wrap(({ request, env }) =>
        handleAgentApi(request, env, (e) => toDeps(rt, e, options?.fetchImpl, undefined, options?.tinesFetchImpl))
      ));
    }
  });
}
