import type { AuthConfig } from '@zykeco/server-core';
import {
  readSharing,
  sameManifest,
  SHARING_CONFLICT_CODE,
  SharingPutBodySchema,
  type SharingPolicy,
} from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import type { Db } from '../db/client.js';
import { DATA_DELETING, GATE_BUSY, type WriteGate } from '../sharing/gate.js';
import { readSharingPolicyOf, storeSharingPolicy } from '../sharing/policy.js';
import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

/** Sharing changes accepted per hour, as on Zyke Cloud. */
export const SHARING_CHANGES_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

/** A sliding-window counter of accepted change requests. */
export interface ChangeLimiter {
  /** Counts one request; `retryAfterSeconds` when the budget is used up (not counted then). */
  hit(nowMs?: number): { ok: true } | { ok: false; retryAfterSeconds: number };
}

export function createChangeLimiter(
  max: number = SHARING_CHANGES_PER_HOUR,
  windowMs: number = HOUR_MS,
): ChangeLimiter {
  const hits: number[] = [];
  return {
    hit(nowMs = Date.now()) {
      while (hits.length > 0 && hits[0]! <= nowMs - windowMs) hits.shift();
      if (hits.length >= max) {
        return { ok: false, retryAfterSeconds: Math.ceil((hits[0]! + windowMs - nowMs) / 1000) };
      }
      hits.push(nowMs);
      return { ok: true };
    },
  };
}

export interface SharingRoutesDeps {
  db: Db;
  auth: AuthConfig;
  gate: WriteGate;
  limiter?: ChangeLimiter;
}

type Outcome =
  | { kind: 'applied'; policy: SharingPolicy }
  | { kind: 'conflict'; policy: SharingPolicy };

/**
 * The server's data sharing policy, mounted at `/v1/sync/sharing` (WRITE_SECRET),
 * the same wire as Zyke Cloud's `/api/v1/sync/sharing`:
 *
 * - `GET /` answers the `SharingPolicy` (`{ manifest, revision }`; everything
 *   shared at revision 0 when none is stored).
 * - `PUT /` `{ manifest, baseRevision }` answers `200 SharingPolicy` once the
 *   change is stored and enforced on the whole store (one write batch, see
 *   `storeSharingPolicy`). A manifest equal to the stored one answers the
 *   stored policy, whatever `baseRevision` says, and changes nothing.
 *   Otherwise a `baseRevision` that is not the stored revision answers
 *   `409 { code: 'sharing_conflict', message, policy }` and changes nothing.
 *   `400 bad_request`, `423 data_deleting` while a wipe or another change
 *   runs, `429 rate_limited` (with `Retry-After`) past
 *   {@link SHARING_CHANGES_PER_HOUR} changes an hour.
 *
 * The change runs exclusive in the write gate: sync writes already admitted
 * finish first, new ones answer 423 until it is done, so no write can read
 * the old policy and land after the new one.
 */
export function sharingRoutes(deps: SharingRoutesDeps): Hono {
  const { db, gate } = deps;
  const limiter = deps.limiter ?? createChangeLimiter();
  const app = new Hono();

  app.get('/', requireAuth('write', deps.auth), async (c) => c.json(await readSharingPolicyOf(db)));

  app.put('/', requireAuth('write', deps.auth), async (c) => {
    const body = await parseJsonBody(c, SharingPutBodySchema);
    if (body instanceof Response) return body;
    // Unknown group names (a newer app) are dropped, which can only narrow; `basics` is implied.
    const manifest = readSharing(body.manifest);
    if (!manifest) {
      return c.json(
        { code: 'bad_request', message: 'body must be { manifest, baseRevision }' },
        400,
      );
    }

    // The app retrying its own change gets the stored policy, never a 409.
    const current = await readSharingPolicyOf(db);
    if (sameManifest(current.manifest, manifest)) return c.json(current);

    const limited = limiter.hit();
    if (!limited.ok) {
      c.header('Retry-After', String(limited.retryAfterSeconds));
      return c.json(
        { code: 'rate_limited', message: 'too many sharing changes, retry later' },
        429,
      );
    }

    const outcome = await gate.exclusive(async (): Promise<Outcome> => {
      // Read again inside the gate: another change may have committed meanwhile.
      const stored = await readSharingPolicyOf(db);
      if (sameManifest(stored.manifest, manifest)) return { kind: 'applied', policy: stored };
      if (body.baseRevision !== stored.revision) return { kind: 'conflict', policy: stored };
      const policy: SharingPolicy = { manifest, revision: stored.revision + 1 };
      await storeSharingPolicy(db, policy);
      return { kind: 'applied', policy };
    });

    if (outcome === GATE_BUSY) return c.json(DATA_DELETING, 423);
    if (outcome.kind === 'conflict') {
      return c.json(
        {
          code: SHARING_CONFLICT_CODE,
          message: 'the sharing policy changed since baseRevision',
          policy: outcome.policy,
        },
        409,
      );
    }
    return c.json(outcome.policy);
  });

  return app;
}
