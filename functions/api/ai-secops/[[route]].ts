import type { BaseCloudRunEnv } from '@c2pig/lab-runtime';
import { verifyRouterAuth } from '@c2pig/lab-runtime/routerToken';
import { createRuntime, toDeps, type Runtime } from '../../../server/engine/runtime.ts';
import { handleAisRequest, type AisRuntimeEnv } from '../../../server/handler.ts';

let rt: Runtime | null = null;

export async function onRequest(context: { request: Request; env: BaseCloudRunEnv }): Promise<Response> {
  if (context.env.ENVIRONMENT === 'production' || Boolean(context.env.LAB_ROUTER_SECRET) || Boolean(context.env.ROUTER_JWKS_URL)) {
    const auth = await verifyRouterAuth({
      headers: context.request.headers,
      labSlug: 'ai-secops',
      expectedSecret: context.env.LAB_ROUTER_SECRET,
      jwksUrl: context.env.ROUTER_JWKS_URL,
      expectedIssuer: context.env.ROUTER_TOKEN_ISSUER
    });
    if (!auth.ok) return Response.json({ error: 'FORBIDDEN_DIRECT_ORIGIN' }, { status: 403 });
  }
  const env = {
    ...context.env,
    KMS_SANDBOX_FALLBACK: 'true',
    LLM_SANDBOX_FALLBACK: 'true',
    AGENT_IDENTITY_SANDBOX_FALLBACK: 'true'
  } as AisRuntimeEnv;
  rt ??= createRuntime(env);
  return handleAisRequest(context.request, env, (e) => toDeps(rt!, e));
}
