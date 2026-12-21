import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { Scope } from '@zykeco/data-api';

import type { McpEnv } from '../env.js';

import type { AuthStore } from './auth-store.js';
import { normalizeScopes, parseScopeParam, scopeParamOf } from './scopes.js';

export interface TokenIssueResult {
  accessToken: string;
  expiresIn: number;
  /** Present only when refresh tokens are enabled (authorization_code grant). */
  refreshToken?: string;
  /** The OAuth `scope` of the token response (`data:read` for full access). */
  scope: string;
}

/** `scopes`: what the token may read; null = everything (no scope claim). */
export type TokenVerifyResult =
  | { ok: true; expiresAt: number; scopes: Scope[] | null }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export type RefreshVerifyResult =
  | { ok: true; clientId: string; absoluteMaxAt: number; scopes: Scope[] | null }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'wrong_type' };

const PAYLOAD_RANDOM_BYTES = 16;
const PAYLOAD_EXPIRY_BYTES = 8;
const PAYLOAD_BYTES = PAYLOAD_RANDOM_BYTES + PAYLOAD_EXPIRY_BYTES;
/** Upper bound of a scope claim (every data scope fits several times over). */
const SCOPE_CLAIM_MAX_BYTES = 512;
const SIG_HEX_LEN = 64; // sha256 hex = 64 chars

function sign(payload: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * The scope claim of a scoped token. A scoped token never becomes a full one:
 * a list that names no data scope throws (an absent claim means full access).
 */
function grantedScopes(scopes: readonly Scope[]): Scope[] {
  const granted = normalizeScopes(scopes);
  if (granted.length === 0) throw new Error('a scoped MCP token needs at least one data scope');
  return granted;
}

function b64urlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Buffer | null {
  try {
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
  } catch {
    return null;
  }
}

/**
 * Issue an opaque, HMAC-signed bearer token.
 *
 * Token layout: `${b64url(payload)}.${hex(hmac_sha256(payload, secret))}`
 * where `payload = random(16) || expiryUnixSeconds(uint64BE) || scopeClaim`.
 * The scope claim is the connection's scopes, space separated (UTF-8), and is
 * absent for full access: a 24-byte payload (every token issued before scopes
 * existed) reads everything.
 *
 * Stateless — verification needs only the signing secret.
 */
export function issueToken(
  env: McpEnv,
  nowMs: number = Date.now(),
  scopes: readonly Scope[] | null = null,
): TokenIssueResult {
  const expiresAt = Math.floor(nowMs / 1000) + env.tokenTtlSeconds;
  const granted = scopes === null ? null : grantedScopes(scopes);
  const claim = granted === null ? Buffer.alloc(0) : Buffer.from(granted.join(' '), 'utf8');
  const payload = Buffer.alloc(PAYLOAD_BYTES + claim.length);
  randomBytes(PAYLOAD_RANDOM_BYTES).copy(payload, 0);
  payload.writeBigUInt64BE(BigInt(expiresAt), PAYLOAD_RANDOM_BYTES);
  claim.copy(payload, PAYLOAD_BYTES);
  const sig = sign(payload, env.tokenSecret);
  return {
    accessToken: `${b64urlEncode(payload)}.${sig}`,
    expiresIn: env.tokenTtlSeconds,
    scope: scopeParamOf(granted),
  };
}

export function verifyToken(
  token: string,
  env: McpEnv,
  nowMs: number = Date.now(),
): TokenVerifyResult {
  const dot = token.indexOf('.');
  if (dot <= 0) return { ok: false, reason: 'malformed' };
  const payloadB64 = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (sigHex.length !== SIG_HEX_LEN) return { ok: false, reason: 'malformed' };

  const payload = b64urlDecode(payloadB64);
  if (!payload || payload.length < PAYLOAD_BYTES) return { ok: false, reason: 'malformed' };
  if (payload.length > PAYLOAD_BYTES + SCOPE_CLAIM_MAX_BYTES) {
    return { ok: false, reason: 'malformed' };
  }

  const expectedSigHex = sign(payload, env.tokenSecret);
  const a = Buffer.from(sigHex, 'hex');
  const b = Buffer.from(expectedSigHex, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let scopes: Scope[] | null = null;
  if (payload.length > PAYLOAD_BYTES) {
    scopes = parseScopeParam(payload.subarray(PAYLOAD_BYTES).toString('utf8'));
    if (scopes === null) return { ok: false, reason: 'malformed' };
  }

  const expiresAt = Number(payload.readBigUInt64BE(PAYLOAD_RANDOM_BYTES));
  if (Math.floor(nowMs / 1000) >= expiresAt) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, expiresAt, scopes };
}

interface RefreshPayload {
  v: 1;
  typ: 'refresh';
  cid: string;
  jti: string;
  exp: number;
  max: number;
  /** The connection's scopes, space separated; absent = full access. */
  scope?: string;
}

/**
 * Issue a stateless, HMAC-signed refresh token.
 *
 * Token layout: `${b64url(JSON(payload))}.${hex(hmac_sha256(b64url, secret))}`
 * where the payload binds the issuing `client_id` (`cid`), a sliding expiry
 * (`exp`) and the absolute chain cap (`max`). Because the binding is carried in
 * the signature — not in server state — the token keeps working across server
 * restarts (the in-memory client registry being lost does not matter).
 *
 * `absoluteMaxAt` (unix seconds) caps the chain on re-issue; omit it on first
 * issue to start a fresh `refreshMaxTtlSeconds` window.
 *
 * NOTE: these tokens are stateless, so re-issue is NOT reuse-detected
 * rotation — a previously issued refresh token remains valid until its own
 * `exp`. See `grantRefreshToken`.
 */
export function issueRefreshToken(
  env: McpEnv,
  clientId: string,
  nowMs: number = Date.now(),
  absoluteMaxAt?: number,
  scopes: readonly Scope[] | null = null,
): string {
  const nowSec = Math.floor(nowMs / 1000);
  const max = absoluteMaxAt ?? nowSec + env.refreshMaxTtlSeconds;
  const exp = Math.min(nowSec + env.refreshTtlSeconds, max);
  const payload: RefreshPayload = {
    v: 1,
    typ: 'refresh',
    cid: clientId,
    jti: randomBytes(12).toString('base64url'),
    exp,
    max,
    ...(scopes === null ? {} : { scope: grantedScopes(scopes).join(' ') }),
  };
  const b64 = b64urlEncode(Buffer.from(JSON.stringify(payload)));
  const sig = sign(Buffer.from(b64), env.tokenSecret);
  return `${b64}.${sig}`;
}

export function verifyRefreshToken(
  token: string,
  env: McpEnv,
  nowMs: number = Date.now(),
): RefreshVerifyResult {
  const dot = token.indexOf('.');
  if (dot <= 0) return { ok: false, reason: 'malformed' };
  const b64 = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (sigHex.length !== SIG_HEX_LEN) return { ok: false, reason: 'malformed' };

  const expectedSigHex = sign(Buffer.from(b64), env.tokenSecret);
  const a = Buffer.from(sigHex, 'hex');
  const b = Buffer.from(expectedSigHex, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  const raw = b64urlDecode(b64);
  if (!raw) return { ok: false, reason: 'malformed' };
  let payload: Partial<RefreshPayload>;
  try {
    payload = JSON.parse(raw.toString('utf8')) as Partial<RefreshPayload>;
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (payload.typ !== 'refresh') return { ok: false, reason: 'wrong_type' };
  if (payload.v !== 1) return { ok: false, reason: 'malformed' };
  if (
    typeof payload.cid !== 'string' ||
    payload.cid.length === 0 ||
    typeof payload.jti !== 'string' ||
    payload.jti.length === 0 ||
    typeof payload.exp !== 'number' ||
    typeof payload.max !== 'number' ||
    (payload.scope !== undefined && typeof payload.scope !== 'string')
  ) {
    return { ok: false, reason: 'malformed' };
  }
  let scopes: Scope[] | null = null;
  if (payload.scope !== undefined) {
    scopes = parseScopeParam(payload.scope);
    if (scopes === null) return { ok: false, reason: 'malformed' };
  }

  if (Math.floor(nowMs / 1000) >= payload.exp) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, clientId: payload.cid, absoluteMaxAt: payload.max, scopes };
}

export interface ClientCredentialsRequest {
  clientId: string;
  clientSecret: string;
  grantType: string;
}

export type GrantResult =
  | { ok: true; token: TokenIssueResult }
  | { ok: false; status: number; error: string; description?: string };

/**
 * Validate a client_credentials grant request against the configured MCP env
 * + the read secret. Returns the access token on success. Full access: the
 * caller holds the owner's own read secret.
 */
export function grantClientCredentials(
  req: ClientCredentialsRequest,
  env: McpEnv,
  readSecret: string,
  nowMs: number = Date.now(),
): GrantResult {
  if (req.grantType !== 'client_credentials') {
    return {
      ok: false,
      status: 400,
      error: 'unsupported_grant_type',
      description: 'only client_credentials is supported',
    };
  }
  if (!req.clientId || !req.clientSecret) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'missing credentials' };
  }
  const cidA = Buffer.from(req.clientId);
  const cidB = Buffer.from(env.clientId);
  const secA = Buffer.from(req.clientSecret);
  const secB = Buffer.from(readSecret);
  const cidOk = cidA.length === cidB.length && timingSafeEqual(cidA, cidB);
  const secOk = secA.length === secB.length && timingSafeEqual(secA, secB);
  if (!cidOk || !secOk) {
    return { ok: false, status: 401, error: 'invalid_client' };
  }
  return { ok: true, token: issueToken(env, nowMs) };
}

/**
 * Compute the PKCE S256 code challenge for a verifier.
 *
 * RFC 7636 §4.2: `BASE64URL(SHA256(ASCII(verifier)))`.
 */
export function pkceS256Challenge(verifier: string): string {
  return b64urlEncode(createHash('sha256').update(verifier).digest());
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export interface AuthCodeRequest {
  grantType: string;
  code: string;
  redirectUri: string;
  clientId: string;
  codeVerifier: string;
}

/**
 * Validate an authorization_code grant + PKCE verifier and exchange it for a
 * bearer token. The code is single-use — `consumeCode` deletes it regardless
 * of validation outcome past the lookup.
 */
export function grantAuthorizationCode(
  req: AuthCodeRequest,
  env: McpEnv,
  store: AuthStore,
  nowMs: number = Date.now(),
): GrantResult {
  if (req.grantType !== 'authorization_code') {
    return {
      ok: false,
      status: 400,
      error: 'unsupported_grant_type',
    };
  }
  if (!req.code || !req.clientId || !req.codeVerifier || !req.redirectUri) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'missing parameter' };
  }
  // RFC 7636: verifier is 43-128 chars of [A-Z a-z 0-9 - . _ ~]
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(req.codeVerifier)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      description: 'malformed code_verifier',
    };
  }

  const rec = store.consumeCode(req.code, nowMs);
  if (!rec) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      description: 'code unknown or expired',
    };
  }
  if (rec.clientId !== req.clientId) {
    return { ok: false, status: 400, error: 'invalid_grant', description: 'client_id mismatch' };
  }
  if (rec.redirectUri !== req.redirectUri) {
    return { ok: false, status: 400, error: 'invalid_grant', description: 'redirect_uri mismatch' };
  }

  const expected = pkceS256Challenge(req.codeVerifier);
  if (!timingSafeEqualStr(expected, rec.codeChallenge)) {
    return { ok: false, status: 400, error: 'invalid_grant', description: 'pkce mismatch' };
  }

  // The token carries the groups the owner approved on the consent page.
  const token = issueToken(env, nowMs, rec.scopes);
  if (env.refreshEnabled) {
    token.refreshToken = issueRefreshToken(env, rec.clientId, nowMs, undefined, rec.scopes);
  }
  return { ok: true, token };
}

export interface RefreshTokenRequest {
  grantType: string;
  refreshToken: string;
  clientId: string;
}

/**
 * Validate a refresh_token grant and exchange it for a fresh access token plus
 * a re-issued refresh token. Stateless: the refresh token's own signature is
 * the sole credential, and the re-issued token inherits the original chain cap
 * (`absoluteMaxAt`) so a session cannot slide forever.
 *
 * SECURITY NOTE: because there is no server-side state, this is sliding
 * re-issuance, NOT reuse-detected rotation. The presented refresh token is
 * still valid until its own `exp` after this call, so a leaked refresh token
 * cannot be individually revoked before then (it can be replayed to mint
 * parallel chains, all bounded by the same `absoluteMaxAt`). Rotate
 * `tokenSecret` to invalidate every outstanding token at once. Reuse detection
 * would require persisting `jti` — out of scope for the stateless design.
 */
export function grantRefreshToken(
  req: RefreshTokenRequest,
  env: McpEnv,
  nowMs: number = Date.now(),
): GrantResult {
  if (req.grantType !== 'refresh_token') {
    return { ok: false, status: 400, error: 'unsupported_grant_type' };
  }
  if (!env.refreshEnabled) {
    return {
      ok: false,
      status: 400,
      error: 'unsupported_grant_type',
      description: 'refresh tokens are disabled',
    };
  }
  if (!req.refreshToken || !req.clientId) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'missing parameter' };
  }

  const v = verifyRefreshToken(req.refreshToken, env, nowMs);
  if (!v.ok) {
    return { ok: false, status: 400, error: 'invalid_grant', description: `refresh ${v.reason}` };
  }
  if (!timingSafeEqualStr(v.clientId, req.clientId)) {
    return { ok: false, status: 400, error: 'invalid_grant', description: 'client_id mismatch' };
  }

  // A refresh keeps the connection's scopes.
  const token = issueToken(env, nowMs, v.scopes);
  token.refreshToken = issueRefreshToken(env, v.clientId, nowMs, v.absoluteMaxAt, v.scopes);
  return { ok: true, token };
}
