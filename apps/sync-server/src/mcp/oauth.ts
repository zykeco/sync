import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { McpEnv } from '../env.js';

import type { AuthStore } from './auth-store.js';

export interface TokenIssueResult {
  accessToken: string;
  expiresIn: number;
}

export type TokenVerifyResult =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

const PAYLOAD_RANDOM_BYTES = 16;
const PAYLOAD_EXPIRY_BYTES = 8;
const PAYLOAD_BYTES = PAYLOAD_RANDOM_BYTES + PAYLOAD_EXPIRY_BYTES;
const SIG_HEX_LEN = 64; // sha256 hex = 64 chars

function sign(payload: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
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
 * where `payload = random(16) || expiryUnixSeconds(uint64BE)`.
 *
 * Stateless — verification needs only the signing secret.
 */
export function issueToken(env: McpEnv, nowMs: number = Date.now()): TokenIssueResult {
  const expiresAt = Math.floor(nowMs / 1000) + env.tokenTtlSeconds;
  const payload = Buffer.alloc(PAYLOAD_BYTES);
  randomBytes(PAYLOAD_RANDOM_BYTES).copy(payload, 0);
  payload.writeBigUInt64BE(BigInt(expiresAt), PAYLOAD_RANDOM_BYTES);
  const sig = sign(payload, env.tokenSecret);
  return {
    accessToken: `${b64urlEncode(payload)}.${sig}`,
    expiresIn: env.tokenTtlSeconds,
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
  if (!payload || payload.length !== PAYLOAD_BYTES) return { ok: false, reason: 'malformed' };

  const expectedSigHex = sign(payload, env.tokenSecret);
  const a = Buffer.from(sigHex, 'hex');
  const b = Buffer.from(expectedSigHex, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }

  const expiresAt = Number(payload.readBigUInt64BE(PAYLOAD_RANDOM_BYTES));
  if (Math.floor(nowMs / 1000) >= expiresAt) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, expiresAt };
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
 * + the read secret. Returns the access token on success.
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

  return { ok: true, token: issueToken(env, nowMs) };
}
