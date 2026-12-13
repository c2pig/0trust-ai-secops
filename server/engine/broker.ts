import { withModule } from '@c2pig/lab-runtime';
import {
  AGENT, ENTITLEMENTS, PERSONAS, TOKEN_TTL_SECONDS, type Audience, type RoleId
} from '../../src/contracts/aisContract.ts';
import { AGENT_REGISTRY } from '../../services/identity/agentIdentity.ts';
import { pseudonym } from '../../services/ledger/ledger.ts';
import { canonicalJsonStringify, rid, sha256Hex } from '../../services/shared/crypto.ts';
import { emit, tele, withSpan, type Ctx } from './core.ts';

export type BrokerResult =
  | { ok: true; token: string; claims: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string };

export interface ExchangeParams {
  user: RoleId;
  audience: string;
  scopes: string[];
  taskId: string;
  purpose: string;
  credential: string | undefined;
}

async function brokerExchangeInner0(c: Ctx, p: ExchangeParams): Promise<BrokerResult> {
  c.taskId ??= p.taskId;
  return withSpan(
    c,
    'broker.exchange',
    { 'broker.audience': p.audience, 'broker.requested_scope': p.scopes.join(' '), 'enduser.pseudo_id': await pseudonym(PERSONAS[p.user].email) },
    () => exchangeInner(c, p),
    (r) => (r.ok ? { outcome: 'OK', 'broker.granted_scope': String(r.claims.scope ?? '') } : { outcome: r.code, 'http.status_code': r.status })
  );
}

async function exchangeInner(c: Ctx, p: ExchangeParams): Promise<BrokerResult> {
  const { state: s, deps } = c;
  const deny = async (status: number, code: string, message: string): Promise<BrokerResult> => {
    s.exchanges.unshift({ id: rid('xch'), at: new Date().toISOString(), user: p.user, audience: p.audience as Audience, requested: p.scopes, granted: [], reason: message, outcomeCode: code, httpStatus: status });
    s.exchanges = s.exchanges.slice(0, 40);
    tele(c, { layer: 'broker', summary: `token-exchange aud=${p.audience} → ${code}`, httpStatus: status, outcomeCode: code });
    await emit(c, p.user, {
      type: 'token.denied',
      system: 'broker',
      action: 'token.exchange',
      outcome: code,
      reason_code: code,
      args_digest: await sha256Hex(canonicalJsonStringify(p.scopes)),
      requested_scope: p.scopes.join(' '),
      granted_scope: ''
    });
    return { ok: false, status, code, message };
  };

  const v = await deps.verifier.verify(p.credential);
  if (!v.ok || !v.spiffeId) {
    return deny(401, 'UNATTESTED_WORKLOAD', `Agent credential not verifiable (${v.reason ?? 'unknown'}).`);
  }
  const reg = AGENT_REGISTRY[v.spiffeId];
  if (!reg || !(p.audience in reg.ceiling) || !(AGENT.allowedAudiences as readonly string[]).includes(p.audience)) {
    return deny(403, 'AUDIENCE_NOT_ALLOWED', `Audience ${p.audience} is not allowed for ${v.spiffeId}.`);
  }

  const ceiling = reg.ceiling[p.audience] as readonly string[];
  const forbidden = p.scopes.filter((x) => (AGENT.forbiddenScopes as readonly string[]).includes(x) || !ceiling.includes(x));
  if (forbidden.length) {
    return deny(403, 'SCOPE_ESCALATION', `Scope ${forbidden.join(', ')} is never delegated to the AI SecOps agent (ceiling: ${ceiling.join(' ')}).`);
  }

  const entitled = ENTITLEMENTS[p.user][p.audience as Audience] ?? [];
  const granted = p.scopes.filter((x) => entitled.includes(x));
  if (!granted.length) {
    return deny(403, 'SCOPE_ESCALATION', `${PERSONAS[p.user].name} is not entitled to ${p.scopes.join(', ')}.`);
  }

  const now = Math.floor(Date.now() / 1000);
  const jti = rid('dtk');
  const claims = {
    iss: 'https://issuer.ai-secops.0trust.dev',
    sub: PERSONAS[p.user].sid,
    act: { sub: v.spiffeId },
    aud: p.audience,
    scope: granted.join(' '),
    task: { id: p.taskId, purpose: p.purpose },
    chain: { depth: 1, root_sid: PERSONAS[p.user].sid },
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
    jti
  };
  const { jws, kid, signer } = await deps.signers.token.sign('JWT', claims, true);
  s.tokens.unshift({ jti, aud: claims.aud, scope: claims.scope, user: p.user, taskId: p.taskId, exp: claims.exp, jwsPreview: `${jws.split('.')[0]}.${jws.split('.')[1]}.…`, signer, kid });
  s.tokens = s.tokens.slice(0, 20);
  s.exchanges.unshift({
    id: rid('xch'),
    at: new Date().toISOString(),
    user: p.user,
    audience: p.audience as Audience,
    requested: p.scopes,
    granted,
    reason: granted.length < p.scopes.length ? 'Narrowed to user entitlement ∩ agent ceiling' : 'Granted within read/propose ceiling (5m TTL)',
    outcomeCode: 'OK',
    httpStatus: 200,
    jti,
    expiresInSec: TOKEN_TTL_SECONDS
  });
  s.exchanges = s.exchanges.slice(0, 40);
  tele(c, { layer: 'broker', summary: `token-exchange aud=${p.audience} scope=[${granted.join(' ')}] ttl=${TOKEN_TTL_SECONDS}s`, httpStatus: 200, outcomeCode: 'OK' });
  await emit(c, p.user, {
    type: 'token.exchanged',
    system: 'broker',
    action: 'token.exchange',
    outcome: 'ok',
    reason_code: 'OK',
    args_digest: await sha256Hex(canonicalJsonStringify(claims.task)),
    requested_scope: p.scopes.join(' '),
    granted_scope: granted.join(' ')
  });
  return { ok: true, token: jws, claims };
}

/** Module-level span for Grafana Service Map (`zerotrust-lab-ai-secops.broker -> kms`). */
export function brokerExchange(...args: Parameters<typeof brokerExchangeInner0>) {
  return withModule('broker', () => brokerExchangeInner0(...args));
}
