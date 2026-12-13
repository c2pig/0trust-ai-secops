import { AGENT } from '../../src/contracts/aisContract.ts';
import { KmsSigner } from '../kms/signer.ts';
import { fromB64, utf8 } from '../shared/crypto.ts';

export interface VerifiedAgent { ok: boolean; spiffeId?: string; reason?: string }
export interface AgentIdentityVerifier {
  readonly mode: 'sandbox-agent-identity' | 'gcp-agent-identity';
  verify(credential: string | undefined): Promise<VerifiedAgent>;
}

export interface AgentRegistryEntry { spiffeId: string; ceiling: Record<string, readonly string[]>; maxDepth: number; owner: string; riskTier: string }
export const AGENT_REGISTRY: Record<string, AgentRegistryEntry> = {
  [AGENT.spiffeId]: { spiffeId: AGENT.spiffeId, ceiling: AGENT.scopeCeiling, maxDepth: AGENT.maxDelegationDepth, owner: AGENT.owner, riskTier: AGENT.riskTier }
};

export class SandboxAgentIdentity implements AgentIdentityVerifier {
  readonly mode = 'sandbox-agent-identity' as const;
  private readonly signer: KmsSigner;
  constructor(signer: KmsSigner) {
    this.signer = signer;
  }
  async issueCredential(spiffeId: string = AGENT.spiffeId): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const { jws } = await this.signer.sign('JWT', { iss: 'https://sandbox.agent-identity.example', sub: spiffeId, aud: 'agent-broker', iat: now, exp: now + 600 }, true);
    return jws;
  }
  async verify(credential: string | undefined): Promise<VerifiedAgent> {
    if (!credential) return { ok: false, reason: 'NO_CREDENTIAL' };
    const v = await this.signer.verify(credential);
    if (!v.valid || !v.claims) return { ok: false, reason: 'BAD_SIGNATURE' };
    const sub = String(v.claims.sub || '');
    if (Number(v.claims.exp) < Date.now() / 1000) return { ok: false, reason: 'EXPIRED' };
    if (!AGENT_REGISTRY[sub]) return { ok: false, reason: 'UNKNOWN_SPIFFE_ID' };
    return { ok: true, spiffeId: sub };
  }
}

interface GoogleJwk { kid: string; n: string; e: string; kty: string }
export interface GoogleVerifierOptions {
  audience: string;
  issuer: string;
  fetchImpl?: typeof fetch;
  maxAgeSec?: number;
  skewSec?: number;
  now?: () => number;
}
export const MAX_AGENT_TOKEN_AGE_SEC = 300;
const JWKS_TTL_MS = 86_400_000;
const JWKS_REFETCH_MIN_MS = 60_000;

export class GoogleAgentIdentityVerifier implements AgentIdentityVerifier {
  readonly mode = 'gcp-agent-identity' as const;
  private keys: { at: number; jwks: GoogleJwk[] } | null = null;
  private readonly o: Required<Omit<GoogleVerifierOptions, 'fetchImpl' | 'now'>> & { fetchImpl: typeof fetch; now: () => number };
  constructor(opts: GoogleVerifierOptions) {
    this.o = { maxAgeSec: MAX_AGENT_TOKEN_AGE_SEC, skewSec: 60, fetchImpl: fetch, now: Date.now, ...opts };
  }
  private async loadJwks(): Promise<GoogleJwk[]> {
    const { fetchImpl, issuer } = this.o;
    const disc = (await (await fetchImpl(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(4000) })).json()) as { issuer?: string; jwks_uri?: string };
    if (disc.issuer !== issuer || !disc.jwks_uri) throw new Error('DISCOVERY_ISSUER_MISMATCH');
    if (new URL(disc.jwks_uri).origin !== new URL(issuer).origin) throw new Error('JWKS_ORIGIN_MISMATCH');
    const body = (await (await fetchImpl(disc.jwks_uri, { signal: AbortSignal.timeout(4000) })).json()) as { keys: GoogleJwk[] };
    this.keys = { at: this.o.now(), jwks: body.keys };
    return body.keys;
  }
  private async findKey(kid: string | undefined): Promise<GoogleJwk | undefined> {
    const fresh = this.keys && this.o.now() - this.keys.at < JWKS_TTL_MS;
    const hit = fresh ? this.keys!.jwks.find((k) => k.kid === kid) : undefined;
    if (hit) return hit;
    if (fresh && this.o.now() - this.keys!.at < JWKS_REFETCH_MIN_MS) return undefined;
    return (await this.loadJwks()).find((k) => k.kid === kid);
  }
  async verify(credential: string | undefined): Promise<VerifiedAgent> {
    if (!credential) return { ok: false, reason: 'NO_CREDENTIAL' };
    const [h, p, s] = credential.split('.');
    if (!h || !p || !s) return { ok: false, reason: 'MALFORMED' };
    try {
      const header = JSON.parse(new TextDecoder().decode(fromB64(h))) as { kid?: string; alg?: string };
      const claims = JSON.parse(new TextDecoder().decode(fromB64(p))) as { iss?: string; aud?: string | string[]; exp?: number; iat?: number; sub?: string };
      if (header.alg !== 'RS256') return { ok: false, reason: 'BAD_ALG' };
      if (claims.iss !== this.o.issuer) return { ok: false, reason: 'BAD_ISSUER' };
      const jwk = await this.findKey(header.kid);
      if (!jwk) return { ok: false, reason: 'UNKNOWN_KID' };
      const key = await crypto.subtle.importKey('jwk', jwk as JsonWebKey, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64(s), utf8(`${h}.${p}`));
      if (!ok) return { ok: false, reason: 'BAD_SIGNATURE' };
      const nowSec = this.o.now() / 1000;
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!aud.includes(this.o.audience)) return { ok: false, reason: 'BAD_AUDIENCE' };
      if (typeof claims.exp !== 'number' || claims.exp + this.o.skewSec < nowSec) return { ok: false, reason: 'EXPIRED' };
      if (typeof claims.iat !== 'number' || claims.iat - this.o.skewSec > nowSec) return { ok: false, reason: 'BAD_IAT' };
      if (nowSec - claims.iat > this.o.maxAgeSec + this.o.skewSec) return { ok: false, reason: 'TOKEN_TOO_OLD' };
      const sub = String(claims.sub || '');
      return AGENT_REGISTRY[sub] ? { ok: true, spiffeId: sub } : { ok: false, reason: 'UNKNOWN_SPIFFE_ID' };
    } catch {
      return { ok: false, reason: 'VERIFY_ERROR' };
    }
  }
}

export function registerAgentSpiffeIds(ids: string): string[] {
  const added: string[] = [];
  for (const id of ids.split(',').map((x) => x.trim()).filter(Boolean)) {
    AGENT_REGISTRY[id] = { ...AGENT_REGISTRY[AGENT.spiffeId], spiffeId: id };
    added.push(id);
  }
  return added;
}
