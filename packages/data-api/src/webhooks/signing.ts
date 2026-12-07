import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Standard Webhooks signing (https://www.standardwebhooks.com): the same
 * headers and signature on both servers, so a receiver can verify with any
 * Standard Webhooks library.
 *
 * - `webhook-id`: the delivery id; a retry sends the same id and body.
 * - `webhook-timestamp`: UTC seconds of this attempt.
 * - `webhook-signature`: `v1,<base64 HMAC-SHA256(key, "{id}.{timestamp}.{body}")>`,
 *   several space separated while a rotated secret is still valid.
 */

export const WEBHOOK_SECRET_PREFIX = 'whsec_';

/** The tolerance a receiver should allow between `webhook-timestamp` and its clock. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/** A new endpoint secret: `whsec_` plus 32 random bytes in base64. */
export function generateWebhookSecret(): string {
  return WEBHOOK_SECRET_PREFIX + randomBytes(32).toString('base64');
}

/**
 * Whether a secret can sign: `whsec_` plus base64 of 24 to 64 bytes, or (for
 * a self-hosted server configured by hand) any other string of at least 32
 * characters.
 */
export function isValidWebhookSecret(secret: string): boolean {
  if (secret.startsWith(WEBHOOK_SECRET_PREFIX)) {
    const encoded = secret.slice(WEBHOOK_SECRET_PREFIX.length);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
    const bytes = Buffer.from(encoded, 'base64').length;
    return bytes >= 24 && bytes <= 64;
  }
  return secret.length >= 32;
}

/**
 * The HMAC key of a secret. A `whsec_` secret is base64, as Standard Webhooks
 * defines it. Any other string is used as its UTF-8 bytes: Standard Webhooks
 * libraries verify such a secret in their raw format (`{ format: 'raw' }` in
 * the JavaScript library).
 */
export function webhookSecretKey(secret: string): Buffer {
  if (!isValidWebhookSecret(secret)) throw new Error('invalid webhook secret');
  return secret.startsWith(WEBHOOK_SECRET_PREFIX)
    ? Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), 'base64')
    : Buffer.from(secret, 'utf8');
}

/** The base64 signature of one message (without the `v1,` prefix). */
export function signWebhookPayload(
  secret: string,
  id: string,
  timestampSeconds: number,
  body: string,
): string {
  return createHmac('sha256', webhookSecretKey(secret))
    .update(`${id}.${timestampSeconds}.${body}`)
    .digest('base64');
}

export interface WebhookSignatureInput {
  id: string;
  /** UTC seconds of this attempt. */
  timestampSeconds: number;
  /** The exact bytes sent as the request body. */
  body: string;
  /** The current secret first, then a rotated one still valid. */
  secrets: readonly string[];
}

/** The headers of one delivery attempt. */
export function webhookHeaders(input: WebhookSignatureInput): Record<string, string> {
  if (input.secrets.length === 0) throw new Error('a webhook needs a secret to sign with');
  const signature = input.secrets
    .map((s) => `v1,${signWebhookPayload(s, input.id, input.timestampSeconds, input.body)}`)
    .join(' ');
  return {
    'content-type': 'application/json',
    'webhook-id': input.id,
    'webhook-timestamp': String(input.timestampSeconds),
    'webhook-signature': signature,
  };
}

export interface WebhookVerifyInput {
  /** The raw request body, exactly as received. */
  body: string;
  headers: Headers | Record<string, string | undefined>;
  secret: string;
  /** The receiver's clock in ms (default: now). */
  now?: number;
  toleranceSeconds?: number;
}

function header(headers: WebhookVerifyInput['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

/**
 * Verifies a delivery as a receiver would: the timestamp is within the
 * tolerance (5 minutes by default) and one of the `v1` signatures matches.
 * Compares in constant time.
 */
export function verifyWebhook(input: WebhookVerifyInput): boolean {
  const id = header(input.headers, 'webhook-id');
  const timestamp = header(input.headers, 'webhook-timestamp');
  const signatures = header(input.headers, 'webhook-signature');
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false;
  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
  const tolerance = input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - Number(timestamp)) > tolerance) return false;
  let expected: Buffer;
  try {
    expected = Buffer.from(
      signWebhookPayload(input.secret, id, Number(timestamp), input.body),
      'base64',
    );
  } catch {
    return false;
  }
  return signatures.split(' ').some((entry) => {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
