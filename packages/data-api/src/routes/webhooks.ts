import { Type, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import {
  accessOfManifest,
  intersectAccess,
  SHARING_GROUPS,
  type GroupAccess,
} from '@zykeco/sync-protocol';
import { Hono, type Context, type MiddlewareHandler } from 'hono';

import { ApiError, badRequest, notFound } from '../errors.js';
import { MAX_LIMIT } from '../read/list.js';
import * as S from '../schemas/index.js';
import { accessOfScopes, type Authorize, type Principal, type Scope } from '../scopes.js';
import type { WebhookEngine } from '../webhooks/engine.js';
import {
  accessCoversGroups,
  applyEndpointPatch,
  changeNeedsDataRead,
  newEndpointId,
  newWebhookEndpoint,
  rotateEndpointSecret,
  scopesCoverEndpoint,
  scopesCoverGroups,
  type EndpointPatch,
  type NewEndpointInput,
} from '../webhooks/endpoints.js';
import { buildTestDelivery } from '../webhooks/events.js';
import type {
  DeliveryPosition,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookManagementStore,
  WebhookStore,
} from '../webhooks/model.js';
import { generateWebhookSecret } from '../webhooks/signing.js';
import { parseQuery, PRINCIPAL_KEY, type QueryParam } from './data.js';

/** The webhook state of the caller's owner, as the routes use it. */
export interface WebhookOwner {
  store: WebhookStore;
  /**
   * The owner's long-lived engine, the one its dispatcher ticks: the routes
   * send tests through it and run every change in its gate. A per-request
   * engine would have a gate of its own and lose every guarantee of it.
   */
  engine: WebhookEngine;
  /**
   * The endpoint writes. Absent on a server whose endpoints come from its
   * environment (self-hosted): create, update, delete and rotate answer
   * `405 managed_by_environment`, reads, tests and retries work.
   */
  management?: WebhookManagementStore;
}

export interface WebhookRoutesDeps<P extends Principal = Principal> {
  /** Resolves the caller; see {@link Authorize}. */
  authorize: Authorize<P>;
  /** The caller's webhook state. */
  open: (c: Context, principal: P) => WebhookOwner | Promise<WebhookOwner>;
  /**
   * Middleware run after authorization and before every `/v1/webhooks*`
   * handler (the backend's gates: a wipe in progress answers `423
   * data_deleting` to a retry). The principal is in `c.get('dataApiPrincipal')`.
   */
  gates?: MiddlewareHandler[];
  /**
   * Checks a URL on create and update, after the package's own checks (an
   * absolute `http:` or `https:` URL without credentials). Throw an
   * `ApiError` or an `Error` (answered as `400 bad_request`) to refuse. Zyke
   * Cloud: HTTPS only and the SSRF guard.
   */
  validateUrl?: (url: string) => void | Promise<void>;
  /** Endpoints per owner; more answer `409 limit_exceeded`. Default: unlimited. */
  maxEndpoints?: number;
  /**
   * While it answers true, the delivery log shows no bodies and no response
   * excerpts, whatever the caller's scopes (the backend's wipe fence). Asked
   * inside the send gate after the deliveries are read, right before the
   * answer is built, so both a fence raised while a request reads and a score
   * hidden meanwhile are honoured. Keep it a fast lookup: it is bounded by
   * `redactTimeoutMs`, and throwing or not answering in time hides the bodies.
   */
  redactBodies?: (c: Context, principal: P) => boolean | Promise<boolean>;
  /** The bound of `redactBodies` (default 2000 ms). */
  redactTimeoutMs?: number;
  /**
   * Called after an endpoint was created (the backend's security notice
   * mail). It cannot fail the request: an error is passed to `onError` and
   * the caller still gets the secret, which is shown only once.
   */
  onEndpointCreated?: (c: Context, principal: P, endpoint: WebhookEndpoint) => void | Promise<void>;
  /** Errors of `onEndpointCreated` (default: `console.error`). */
  onError?: (err: unknown) => void;
  now?: () => number;
  newEndpointId?: () => string;
}

/** One `/v1/webhooks` operation: the table both the router and the OpenAPI document are built from. */
export interface WebhookRoute {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  summary: string;
  description?: string;
  scope: Scope;
  /** An endpoint configuration write: `405 managed_by_environment` without a management store. */
  managementWrite?: boolean;
  pathParams: readonly { name: string; description: string }[];
  query: readonly QueryParam[];
  body?: TSchema;
  status: 200 | 201 | 202 | 204;
  response?: TSchema;
  /** The error statuses the operation may answer, for the OpenAPI document. */
  errors: readonly number[];
}

// The webhook schemas with the sharing fields. Built here from the shared
// ones so the route table (and so the OpenAPI document) carries them.
const GroupName = Type.Union(
  SHARING_GROUPS.map((g) => Type.Literal(g)),
  { description: 'A data group (see `sharing` of `/v1/whoami`)' },
);

const EndpointGroups = Type.Union([
  Type.Array(GroupName, {
    minItems: 1,
    description:
      'Only data of these groups, rows and embedded fields; null: every group of its collections, embedded groups included. With `includeRecords`, creating or changing it needs data scopes covering every group (`data:read` covers all). The change feed cursors in its events continue for a reader with the same access: a key whose scopes grant these groups (null: `data:read`), on what the user shares',
  }),
  Type.Null(),
]);

const WebhookEndpointView = Type.Object({
  ...S.WebhookEndpoint.properties,
  groups: EndpointGroups,
});

const CreatedWebhookEndpointView = Type.Object({
  ...WebhookEndpointView.properties,
  secret: Type.String({
    description: 'The signing secret (`whsec_…`), shown only in this answer',
  }),
});

const WebhookDeliveryView = Type.Object({
  ...S.WebhookDelivery.properties,
  groups: Type.Union([
    Type.Array(GroupName, {
      description:
        'The data groups the body may contain, ids included; empty for an event without data. The body and the response excerpt are shown only with data scopes covering them, on what the user shares now',
    }),
    Type.Null({
      description:
        'The body needs full access (a row in it names no group): shown and retried only with `data:read`, and shown and sent only while the user shares everything',
    }),
  ]),
  body: Type.Union([
    Type.Unknown({
      description:
        'The event sent (see the `webhooks` section); only with data scopes covering `groups`, null once purged (7 days, a wipe, a sharing change or a configuration change)',
    }),
    Type.Null(),
  ]),
  responseExcerpt: Type.Union([
    Type.String({
      description: 'Up to 4 KiB of the last response; only with data scopes covering `groups`',
    }),
    Type.Null(),
  ]),
});

const CreateWebhookBodyWithGroups = Type.Object(
  { ...S.CreateWebhookBody.properties, groups: Type.Optional(EndpointGroups) },
  { additionalProperties: false },
);

const PatchWebhookBodyWithGroups = Type.Object(
  { ...S.PatchWebhookBody.properties, groups: Type.Optional(EndpointGroups) },
  { additionalProperties: false },
);

const ID = { name: 'id', description: 'The endpoint id' };
const DELIVERY_ID = { name: 'deliveryId', description: 'The delivery id (the `webhook-id`)' };
const COMMON_ERRORS = [401, 403, 404, 423, 429];

/** The `/v1/webhooks` operations, for the router and the OpenAPI document. */
export function webhookRouteTable(): WebhookRoute[] {
  return [
    {
      method: 'get',
      path: '/v1/webhooks',
      summary: 'List webhook endpoints',
      scope: 'webhooks:read',
      pathParams: [],
      query: [],
      status: 200,
      response: Type.Object({ data: Type.Array(WebhookEndpointView) }),
      errors: [401, 403, 423, 429],
    },
    {
      method: 'post',
      path: '/v1/webhooks',
      summary: 'Create a webhook endpoint',
      description:
        'Answers the endpoint with its signing secret, shown only here. With `includeRecords: true` it needs data scopes covering every group of the endpoint (`data:read` covers all) as well as `webhooks:write`.',
      scope: 'webhooks:write',
      managementWrite: true,
      pathParams: [],
      query: [],
      body: CreateWebhookBodyWithGroups,
      status: 201,
      response: S.Single(CreatedWebhookEndpointView),
      errors: [400, 401, 403, 405, 409, 423, 429],
    },
    {
      method: 'get',
      path: '/v1/webhooks/:id',
      summary: 'A webhook endpoint',
      scope: 'webhooks:read',
      pathParams: [ID],
      query: [],
      status: 200,
      response: S.Single(WebhookEndpointView),
      errors: COMMON_ERRORS,
    },
    {
      method: 'patch',
      path: '/v1/webhooks/:id',
      summary: 'Change a webhook endpoint',
      description:
        'Changing the URL, `includeRecords`, collections, groups or events cancels the deliveries queued under the old configuration and builds their range again under the new one. When the result sends records, a change of those fields or re-enabling needs data scopes covering every group of the endpoint as it is afterwards (`data:read` covers all) as well as `webhooks:write`.',
      scope: 'webhooks:write',
      managementWrite: true,
      pathParams: [ID],
      query: [],
      body: PatchWebhookBodyWithGroups,
      status: 200,
      response: S.Single(WebhookEndpointView),
      errors: [400, ...COMMON_ERRORS, 405],
    },
    {
      method: 'delete',
      path: '/v1/webhooks/:id',
      summary: 'Delete a webhook endpoint',
      description: 'Deletes the endpoint with its delivery log.',
      scope: 'webhooks:write',
      managementWrite: true,
      pathParams: [ID],
      query: [],
      status: 204,
      errors: [...COMMON_ERRORS, 405],
    },
    {
      method: 'post',
      path: '/v1/webhooks/:id/rotate-secret',
      summary: 'Rotate the signing secret',
      description:
        'Answers the new secret, shown only here. For 24 hours deliveries carry signatures with both secrets.',
      scope: 'webhooks:write',
      managementWrite: true,
      pathParams: [ID],
      query: [],
      status: 200,
      response: S.Single(S.RotatedSecret),
      errors: [...COMMON_ERRORS, 405],
    },
    {
      method: 'post',
      path: '/v1/webhooks/:id/test',
      summary: 'Queue a test event',
      description:
        'Queues `webhook.test` (also for a disabled endpoint) and answers the pending delivery. The delivery worker sends it like every other delivery, never inside this request; read its outcome from the delivery log.',
      scope: 'webhooks:write',
      pathParams: [ID],
      query: [],
      status: 202,
      response: S.Single(WebhookDeliveryView),
      errors: COMMON_ERRORS,
    },
    {
      method: 'get',
      path: '/v1/webhooks/:id/deliveries',
      summary: 'The delivery log',
      description:
        "Newest first. Bodies and response excerpts only with data scopes covering the delivery's `groups`, and none while a change of what the user shares is being enforced; bodies are kept for 7 days.",
      scope: 'webhooks:read',
      pathParams: [ID],
      query: [
        {
          name: 'limit',
          kind: 'integer',
          description: `Page size, 1 to ${MAX_LIMIT} (default 100)`,
        },
        { name: 'cursor', kind: 'string', description: 'The `nextCursor` of the previous page' },
      ],
      status: 200,
      response: S.Page(WebhookDeliveryView),
      errors: [400, ...COMMON_ERRORS],
    },
    {
      method: 'post',
      path: '/v1/webhooks/:id/deliveries/:deliveryId/retry',
      summary: 'Retry a delivery',
      description:
        'Queues one more attempt with the same `webhook-id` and body. A `records.changed` delivery (records or only ids) needs data scopes covering its `groups` too (`null`: `data:read`); events without data need `webhooks:write` alone. `410 delivery_expired` once the body is gone, the configuration changed, the data was wiped or the Ready Score it names is hidden; `423 data_deleting` while a change of what the user shares is being enforced.',
      scope: 'webhooks:write',
      pathParams: [ID, DELIVERY_ID],
      query: [],
      status: 202,
      response: S.Single(WebhookDeliveryView),
      errors: [...COMMON_ERRORS, 410],
    },
  ];
}

const NO_STORE = { 'cache-control': 'no-store' };

/** The endpoint as the API shows it: never a secret. */
export function endpointView(e: WebhookEndpoint) {
  return {
    id: e.id,
    url: e.url,
    description: e.description,
    collections: e.collections === null ? null : [...e.collections],
    events: e.events === null ? null : [...e.events],
    includeRecords: e.includeRecords,
    groups: e.groups === null ? null : [...e.groups],
    enabled: e.enabled,
    disabledReason: e.disabledReason,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    lastSuccessAt: e.lastSuccessAt,
    lastFailureAt: e.lastFailureAt,
  };
}

/**
 * A delivery as the API shows it. The body and the response excerpt only when
 * `bodies` (the caller holds a data scope and no fence is up), when `access`
 * (the caller's, from its scopes and what the user shares now; omitted: not
 * checked) covers the delivery's groups (a body that needs full access only
 * full access), and never for a delivery that names the Ready Score while it
 * is hidden (`scoreHidden`, read in the gate).
 */
export function deliveryView(
  d: WebhookDelivery,
  show: { bodies: boolean; scoreHidden: boolean; access?: GroupAccess | null },
) {
  const covered = show.access === undefined || accessCoversGroups(show.access, d.groups);
  const withBody = show.bodies && covered && !(d.holdsScore && show.scoreHidden);
  let body: unknown = null;
  if (withBody && d.body !== null) {
    try {
      body = JSON.parse(d.body);
    } catch {
      body = null;
    }
  }
  return {
    id: d.id,
    endpointId: d.endpointId,
    eventType: d.eventType,
    status: d.status,
    attempts: d.attempts,
    holdsRecords: d.holdsRecords,
    groups: d.groups === null ? null : [...d.groups],
    createdAt: d.createdAt,
    nextAttemptAt: d.nextAttemptAt,
    lastAttemptAt: d.lastAttemptAt,
    lastStatusCode: d.lastStatusCode,
    lastError: d.lastError,
    deliveredAt: d.deliveredAt,
    body,
    responseExcerpt: withBody ? d.responseExcerpt : null,
  };
}

const insufficient = (message: string) => new ApiError(403, 'insufficient_scope', message);
const deliveryExpired = (message: string) => new ApiError(410, 'delivery_expired', message);

function encodePosition(p: DeliveryPosition): string {
  return Buffer.from(JSON.stringify([p.createdAt, p.id])).toString('base64url');
}

function decodePosition(cursor: string): DeliveryPosition {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      Number.isSafeInteger(value[0]) &&
      typeof value[1] === 'string'
    ) {
      return { createdAt: value[0] as number, id: value[1] };
    }
  } catch {
    // answered below
  }
  throw badRequest('invalid cursor', { parameter: 'cursor' });
}

/** The package's own URL checks; the server's `validateUrl` runs after them. */
function checkUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('url must be an absolute URL', { field: 'url' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw badRequest('url must use https (or http where the server allows it)', { field: 'url' });
  }
  if (url.username || url.password) {
    throw badRequest('url must not hold credentials', { field: 'url' });
  }
}

async function readBody<T>(c: Context, schema: TSchema): Promise<T> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw badRequest('the body must be JSON');
  }
  if (!Value.Check(schema, value)) {
    const first = Value.Errors(schema, value).First();
    throw badRequest(
      first ? `${first.path || 'body'}: ${first.message}` : 'invalid body',
      first ? { field: first.path.replace(/^\//, '') || null } : undefined,
    );
  }
  return value as T;
}

/**
 * The webhook management router: every `/v1/webhooks*` endpoint. Mount it at
 * the root next to `createDataRoutes`; it claims no other path.
 *
 * Every endpoint change runs in the owner's send gate (`engine.exclusive`), so
 * it waits for an attempt in flight and no attempt sends under the old
 * configuration afterwards.
 */
export function createWebhookRoutes<P extends Principal>(deps: WebhookRoutesDeps<P>) {
  type Env = { Variables: { [PRINCIPAL_KEY]: P } };
  const app = new Hono<Env>();
  const now = deps.now ?? Date.now;
  const newId = deps.newEndpointId ?? newEndpointId;

  const authorize =
    (scope: Scope): MiddlewareHandler<Env> =>
    async (c, next) => {
      const result = await deps.authorize(c, scope);
      if (result instanceof Response) return result;
      c.set(PRINCIPAL_KEY, result);
      await next();
    };

  /**
   * Whether bodies may be shown at all: the caller holds a data scope (which
   * groups it covers is decided per delivery, see `deliveryView`), no fence
   * of the server is up and the sharing fence is down. Run inside the send
   * gate, so bounded: an error or no answer in time hides them.
   */
  const showBodies = async (c: Context, p: P, owner: WebhookOwner): Promise<boolean> => {
    if (accessOfScopes(p.scopes) === null) return false;
    const redact = deps.redactBodies;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve()
          .then(async () => {
            if (redact && (await redact(c, p))) return false;
            return !(await owner.engine.sharingFenced());
          })
          .then(
            (show) => show,
            () => false,
          ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), deps.redactTimeoutMs ?? 2000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * What a caller may see of logged bodies: its scopes intersected with what
   * the user shares now, so a body that needs full access shows only with
   * `data:read` while everything is shared. `null` (nothing) when the
   * caller holds no data scope or the manifest cannot be read in time.
   */
  const viewAccess = async (p: P, owner: WebhookOwner): Promise<GroupAccess | null> => {
    const granted = accessOfScopes(p.scopes);
    if (granted === null) return null;
    try {
      return intersectAccess(granted, accessOfManifest(await owner.engine.sharing()));
    } catch {
      return null;
    }
  };

  const checkTarget = async (url: string) => {
    checkUrl(url);
    if (!deps.validateUrl) return;
    try {
      await deps.validateUrl(url);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw badRequest(err instanceof Error ? err.message : 'url refused', { field: 'url' });
    }
  };

  const endpointOr404 = async (owner: WebhookOwner, id: string) => {
    const endpoint = await owner.store.getEndpoint(id);
    if (!endpoint) throw notFound('no such webhook endpoint');
    return endpoint;
  };

  type Handler = (input: {
    c: Context<Env>;
    principal: P;
    owner: WebhookOwner;
    management: WebhookManagementStore | undefined;
    query: ReturnType<typeof parseQuery>;
  }) => Promise<Response>;

  const handlers: Record<string, Handler> = {
    'get /v1/webhooks': async ({ c, owner }) => {
      const list = await owner.store.listEndpoints();
      list.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
      return c.json({ data: list.map(endpointView) }, 200, NO_STORE);
    },

    'post /v1/webhooks': async ({ c, principal, owner, management }) => {
      const body = await readBody<NewEndpointInput>(c, CreateWebhookBodyWithGroups);
      const endpoint = newWebhookEndpoint({
        id: newId(),
        fields: body,
        secret: generateWebhookSecret(),
        now: now(),
      });
      // The scope first: a caller who may not make this endpoint learns nothing about the URL.
      if (
        changeNeedsDataRead(endpoint, { created: true }) &&
        !scopesCoverEndpoint(principal.scopes, endpoint)
      ) {
        throw insufficient(
          'an endpoint that sends records needs data scopes covering its groups as well',
        );
      }
      await checkTarget(body.url);
      await owner.engine.exclusive(async () => {
        if (deps.maxEndpoints !== undefined) {
          const count = (await owner.store.listEndpoints()).length;
          if (count >= deps.maxEndpoints) {
            throw new ApiError(
              409,
              'limit_exceeded',
              `at most ${deps.maxEndpoints} webhook endpoints`,
            );
          }
        }
        await management!.createEndpoint(endpoint, await owner.engine.headCursor());
      });
      try {
        await deps.onEndpointCreated?.(c, principal, endpoint);
      } catch (err) {
        (deps.onError ?? ((e: unknown) => console.error('onEndpointCreated failed', e)))(err);
      }
      return c.json(
        { data: { ...endpointView(endpoint), secret: endpoint.secret } },
        201,
        NO_STORE,
      );
    },

    'get /v1/webhooks/:id': async ({ c, owner }) => {
      const endpoint = await endpointOr404(owner, c.req.param('id')!);
      return c.json({ data: endpointView(endpoint) }, 200, NO_STORE);
    },

    'patch /v1/webhooks/:id': async ({ c, principal, owner, management }) => {
      const id = c.req.param('id')!;
      const patch = await readBody<EndpointPatch>(c, PatchWebhookBodyWithGroups);
      // The scope first, against the endpoint as it is now (checked again in the gate).
      const preview = applyEndpointPatch(await endpointOr404(owner, id), patch, now()).next;
      if (
        changeNeedsDataRead(preview, { patch }) &&
        !scopesCoverEndpoint(principal.scopes, preview)
      ) {
        throw insufficient(
          'changing an endpoint that sends records needs data scopes covering its groups as well',
        );
      }
      if (patch.url !== undefined) await checkTarget(patch.url);
      const next = await owner.engine.exclusive(async () => {
        const current = await endpointOr404(owner, id);
        const { next } = applyEndpointPatch(current, patch, now());
        if (changeNeedsDataRead(next, { patch }) && !scopesCoverEndpoint(principal.scopes, next)) {
          throw insufficient(
            'changing an endpoint that sends records needs data scopes covering its groups as well',
          );
        }
        if (!(await management!.replaceEndpoint(next, current.configRevision))) {
          throw notFound('no such webhook endpoint');
        }
        return next;
      });
      return c.json({ data: endpointView(next) }, 200, NO_STORE);
    },

    'delete /v1/webhooks/:id': async ({ c, owner, management }) => {
      const id = c.req.param('id')!;
      const deleted = await owner.engine.exclusive(() => management!.deleteEndpoint(id));
      if (!deleted) throw notFound('no such webhook endpoint');
      return c.body(null, 204, NO_STORE);
    },

    'post /v1/webhooks/:id/rotate-secret': async ({ c, owner, management }) => {
      const id = c.req.param('id')!;
      const rotated = await owner.engine.exclusive(async () => {
        const current = await endpointOr404(owner, id);
        const next = rotateEndpointSecret(current, generateWebhookSecret(), now());
        if (!(await management!.replaceEndpoint(next, current.configRevision))) {
          throw notFound('no such webhook endpoint');
        }
        return next;
      });
      return c.json(
        { data: { secret: rotated.secret, previousValidUntil: rotated.previousValidUntil } },
        200,
        NO_STORE,
      );
    },

    'post /v1/webhooks/:id/test': async ({ c, principal, owner }) => {
      const id = c.req.param('id')!;
      // Queued only: the server's delivery worker sends it, so the request neither sends nor
      // awaits its own delivery. The answer is built in the gate, like the retry's: no attempt
      // can finish and no endpoint change can delete the row before it, so it is always the
      // accepted, pending delivery.
      const view = await owner.engine.exclusive(async () => {
        const endpoint = await endpointOr404(owner, id);
        const d = buildTestDelivery({ endpoint, now: now() });
        if (!(await owner.store.queueDelivery(d))) throw notFound('no such webhook endpoint');
        const queued = await owner.store.getDelivery(d.id);
        if (!queued) throw notFound('no such webhook endpoint');
        // A test names no score and no group: nothing to hide but the whole body.
        return deliveryView(queued, {
          bodies: await showBodies(c, principal, owner),
          scoreHidden: false,
        });
      });
      return c.json({ data: view }, 202, NO_STORE);
    },

    'get /v1/webhooks/:id/deliveries': async ({ c, principal, owner, query }) => {
      const endpoint = await endpointOr404(owner, c.req.param('id')!);
      const limit = (query.limit as number | undefined) ?? 100;
      if (limit < 1 || limit > MAX_LIMIT) {
        throw badRequest(`limit must be 1 to ${MAX_LIMIT}`, { parameter: 'limit' });
      }
      const cursor = query.cursor as string | undefined;
      const after = cursor === undefined ? null : decodePosition(cursor);
      // The page, the wipe fence and the score visibility from one view, and
      // the answer built in it: a hide commits in the exclusive section, never
      // in between, and the fence is asked after the rows were read.
      const answer = await owner.engine.shared(async () => {
        const page = await owner.store.listDeliveries(endpoint.id, { limit, after });
        const bodies = await showBodies(c, principal, owner);
        const scoreHidden =
          bodies && page.deliveries.some((d) => d.holdsScore)
            ? await owner.engine.scoreHidden()
            : false;
        const access = bodies ? await viewAccess(principal, owner) : null;
        return {
          data: page.deliveries.map((d) => deliveryView(d, { bodies, scoreHidden, access })),
          nextCursor: page.next ? encodePosition(page.next) : null,
        };
      });
      return c.json(answer, 200, NO_STORE);
    },

    'post /v1/webhooks/:id/deliveries/:deliveryId/retry': async ({ c, principal, owner }) => {
      const id = c.req.param('id')!;
      const deliveryId = c.req.param('deliveryId')!;
      const view = await owner.engine.exclusive(async () => {
        const endpoint = await endpointOr404(owner, id);
        const d = await owner.store.getDelivery(deliveryId);
        if (!d || d.endpointId !== id) throw notFound('no such delivery');
        // Decided on the delivery as stored, in the gate, before anything
        // about its state is told: a `records.changed` body names records by
        // id even when it holds none, so retrying one needs scopes covering
        // its groups (one that needs full access: `data:read`). Events
        // without data need `webhooks:write` alone.
        if (d.eventType === 'records.changed' && !scopesCoverGroups(principal.scopes, d.groups)) {
          throw insufficient(
            'retrying a delivery with data needs data scopes covering its groups as well (data:read when they are null)',
          );
        }
        // Checked in the gate: a fence raised after this read waits for this
        // section (`drainUser`), and the purge then cancels what it queued.
        if (await owner.engine.sharingFenced()) {
          throw new ApiError(
            423,
            'data_deleting',
            'a change of what is shared is being applied; retry later',
          );
        }
        if (d.body === null || d.status === 'cancelled') {
          throw deliveryExpired('the delivery body is no longer kept');
        }
        if (d.endpointRevision !== endpoint.configRevision) {
          throw deliveryExpired('the endpoint configuration changed since');
        }
        if (d.epoch !== null && (await owner.store.getCursor(id))?.epoch !== d.epoch) {
          throw deliveryExpired('the data was wiped or reset since');
        }
        if (d.holdsScore && (await owner.engine.scoreHidden())) {
          await owner.store.cancelDelivery(d.id, 'visibility_changed');
          throw deliveryExpired('the Ready Score it names is hidden now');
        }
        const requeued = await owner.store.requeueDelivery(d.id, {
          expectedRevision: endpoint.configRevision,
          now: now(),
        });
        if (!requeued) throw deliveryExpired('the delivery can no longer be sent');
        // The answer is built in the gate: nothing can delete the row, and no
        // hide can commit, before it; the fence is asked after the reads. A
        // score delivery got this far only while the score is shown.
        const after = await owner.store.getDelivery(d.id);
        if (!after) throw notFound('no such delivery');
        const bodies = await showBodies(c, principal, owner);
        return deliveryView(after, {
          bodies,
          scoreHidden: false,
          access: bodies ? await viewAccess(principal, owner) : null,
        });
      });
      return c.json({ data: view }, 202, NO_STORE);
    },
  };

  for (const route of webhookRouteTable()) {
    const handler = handlers[`${route.method} ${route.path}`];
    if (!handler) throw new Error(`no handler for ${route.method} ${route.path}`);
    app.on(
      route.method.toUpperCase(),
      route.path,
      authorize(route.scope),
      ...((deps.gates ?? []) as MiddlewareHandler<Env>[]),
      async (c) => {
        try {
          const principal = c.get(PRINCIPAL_KEY);
          const query = parseQuery(c, route.query);
          const owner = await deps.open(c, principal);
          if (route.managementWrite && !owner.management) {
            throw new ApiError(
              405,
              'managed_by_environment',
              'webhook endpoints of this server are configured in its environment',
            );
          }
          return await handler({ c, principal, owner, management: owner.management, query });
        } catch (err) {
          if (err instanceof ApiError) {
            return c.json(err.toBody(), err.status as 400, NO_STORE);
          }
          throw err;
        }
      },
    );
  }

  const unknown = (c: Context) =>
    c.json(notFound(`no such endpoint: ${c.req.method} ${c.req.path}`).toBody(), 404, NO_STORE);
  app.all('/v1/webhooks', unknown);
  app.all('/v1/webhooks/*', unknown);
  return app;
}
