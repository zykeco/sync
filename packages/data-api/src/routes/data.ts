import { Type, type TSchema } from '@sinclair/typebox';
import { collectionGroup } from '@zykeco/server-core';
import {
  SHARE_EVERYTHING,
  SPO2_READING_SOURCES,
  type SharingGroup,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import { Hono, type Context, type MiddlewareHandler } from 'hono';

import { ApiError, badRequest, notFound } from '../errors.js';
import { readChanges } from '../read/changes.js';
import { listCollections } from '../read/collections.js';
import { getResource, listResource, MAX_LIMIT, type ListParams } from '../read/list.js';
import { readPreferences, readProfile } from '../read/profile.js';
import { getRawRecord, listRawRecords, MAX_RAW_FILTERS } from '../read/raw.js';
import { LIST_RESOURCES } from '../read/resources.js';
import {
  assertCollectionReadable,
  assertGroupReadable,
  readAccessOf,
  type ReadAccess,
} from '../read/sharing.js';
import * as S from '../schemas/index.js';
import {
  sharingSummary,
  type Authorize,
  type Principal,
  type Scope,
  type ServerKind,
} from '../scopes.js';
import type { SqlClient } from '../sql.js';
import { buildOpenApiDocument } from '../openapi.js';

export interface DataRoutesDeps<P extends Principal = Principal> {
  /** Which server this is, for `/v1/whoami` and the OpenAPI document. */
  server: ServerKind;
  /** Resolves the caller; see {@link Authorize}. */
  authorize: Authorize<P>;
  /** The caller's records store (a libsql `Client`, e.g. `db.$client`). */
  openStore: (c: Context, principal: P) => SqlClient | Promise<SqlClient>;
  /**
   * The user's sharing manifest, as the server stores it (default: everything
   * shared). Every read answers under the manifest intersected with the
   * caller's scopes: rows of withheld groups are not read, their embedded
   * fields are null, and a typed resource of a withheld group answers `403
   * not_shared` (not shared) or `403 insufficient_scope` (not granted).
   */
  sharingOf?: (c: Context, principal: P) => SharingManifest | Promise<SharingManifest>;
  /**
   * Middleware run after authorization and before every `/v1/data/*` handler
   * (the backend's deletion and cold storage gates). The principal is in
   * `c.get('dataApiPrincipal')`.
   */
  gates?: MiddlewareHandler[];
  /** The `servers[0].url` of the OpenAPI document; default: the request's origin. */
  publicUrl?: string;
  /**
   * Whether the OpenAPI document lists `/v1/webhooks` and the webhook events:
   * true where the server mounts `createWebhookRoutes` (default false).
   */
  openApiWebhooks?: boolean;
}

/** A query parameter of a route: parsed from the query string, documented in OpenAPI. */
export interface QueryParam {
  name: string;
  kind: 'string' | 'integer' | 'list';
  description: string;
  required?: boolean;
  /** For `list`: the allowed values (comma-separated or repeated). */
  values?: readonly string[];
  /**
   * For `list`: only repeated, never split on commas, values kept verbatim.
   * For values that may contain a comma themselves (`filter=note:eq:a,b`).
   */
  repeatOnly?: boolean;
  /** For `string`: the allowed values. */
  enum?: readonly string[];
}

/** One `GET` route: the table both the router and the OpenAPI document are built from. */
export interface DataRoute {
  path: string;
  summary: string;
  description?: string;
  tag: string;
  /** The scope the route needs; `null`: any valid credential; `'public'`: no credential. */
  scope: Scope | null | 'public';
  /** The sharing group the route reads as a whole: `403 not_shared` or `403 insufficient_scope` when withheld. */
  group?: SharingGroup;
  query: readonly QueryParam[];
  pathParams?: readonly { name: string; description: string }[];
  response: TSchema;
  experimental?: boolean;
  handler: (input: RouteInput) => Promise<unknown>;
}

export interface RouteInput {
  c: Context;
  store: () => Promise<SqlClient>;
  query: Record<string, string | number | string[] | undefined>;
  principal: Principal | null;
  /** What this request may read (the user's sharing and the caller's scopes). */
  access: ReadAccess;
}

const LIMIT: QueryParam = {
  name: 'limit',
  kind: 'integer',
  description: `Page size, 1 to ${MAX_LIMIT} (default 100)`,
};
const CURSOR: QueryParam = {
  name: 'cursor',
  kind: 'string',
  description: 'The `nextCursor` of the previous page',
};
const ORDER: QueryParam = {
  name: 'order',
  kind: 'string',
  enum: ['desc', 'asc'],
  description: 'Sort direction (default `desc`, newest first)',
};
const dateRange = (key: string): QueryParam[] => [
  { name: 'from', kind: 'string', description: `First \`${key}\` (ISO date, inclusive)` },
  { name: 'to', kind: 'string', description: `Last \`${key}\` (ISO date, inclusive)` },
];
const instantRange = (key: string, required = false): QueryParam[] => [
  {
    name: 'from',
    kind: 'string',
    required,
    description: `Earliest \`${key}\` (inclusive): UTC ms or an ISO 8601 date-time with a zone`,
  },
  {
    name: 'to',
    kind: 'string',
    required,
    description: 'End of the range (exclusive): UTC ms or an ISO 8601 date-time with a zone',
  },
];
const ID_PARAM = [
  {
    name: 'id',
    description: 'The record id; all digits matches an integer id and the same text id',
  },
] as const;

interface ResourceDocs {
  summary: string;
  description?: string;
  schema: TSchema;
  query: QueryParam[];
  extra?: Record<string, TSchema>;
}

const RESOURCE_DOCS = new Map<string, ResourceDocs>([
  [
    'daily-metrics',
    {
      summary: 'Daily metrics',
      schema: S.DailyMetric,
      query: [
        ...dateRange('isoDate'),
        {
          name: 'metric',
          kind: 'list',
          description: 'Only these metric keys (repeatable or comma-separated)',
        },
      ],
    },
  ],
  [
    'weekly-metrics',
    {
      summary: 'Weekly metrics',
      schema: S.WeeklyMetric,
      query: [
        ...dateRange('weekStartIsoDate'),
        { name: 'metric', kind: 'list', description: 'Only these metric keys' },
      ],
    },
  ],
  [
    'sleep-sessions',
    {
      summary: 'Sleep sessions',
      schema: S.SleepSession,
      query: dateRange('isoDate'),
    },
  ],
  [
    'activities',
    {
      summary: 'Activities (without heart rate samples)',
      schema: S.Activity,
      query: instantRange('startedAtUtc'),
    },
  ],
  [
    'heart-rate',
    {
      summary: 'Heart rate per minute',
      schema: S.HeartRateMinute,
      query: [
        ...instantRange('minuteStartUtc', true),
        { name: 'deviceId', kind: 'string', description: 'Only this device' },
      ],
    },
  ],
  [
    'stress-burden',
    {
      summary: 'Daily stress summaries',
      schema: S.StressBurden,
      query: dateRange('isoDate'),
    },
  ],
  [
    'hr-zones',
    {
      summary: 'Heart rate zone history',
      schema: S.HrZones,
      query: dateRange('effectiveFromIsoDate'),
    },
  ],
  [
    'log-entries',
    {
      summary: 'Daily Log entries',
      schema: S.LogEntry,
      query: [
        ...dateRange('isoDate'),
        { name: 'definition', kind: 'string', description: 'Only this `definitionId`' },
        {
          name: 'include',
          kind: 'list',
          values: ['definitions'],
          description: '`definitions`: add the field metadata of the definitions the page names',
        },
      ],
      extra: { definitions: Type.Optional(S.LogDefinitions) },
    },
  ],
  [
    'body-state-events',
    {
      summary: 'Body state events',
      schema: S.BodyStateEvent,
      query: instantRange('startedAtUtc'),
    },
  ],
  [
    'vo2max-calibrations',
    {
      summary: 'VO₂max calibrations',
      schema: S.Vo2maxCalibration,
      query: instantRange('recordedAtUtc'),
    },
  ],
  [
    'instant-metrics',
    {
      summary: 'Single measurements (weight, blood pressure, …)',
      schema: S.InstantMetric,
      query: [
        ...instantRange('recordedAtUtc'),
        { name: 'kind', kind: 'string', description: 'Only this measurement kind (`metricKey`)' },
      ],
    },
  ],
  [
    'spo2-readings',
    {
      summary: 'Single SpO₂ readings, day and night',
      description:
        'Every reading of a Zyke Band. The nightly mean and low (`spo2`, `spo2_low`) and the values of the whole day (`spo2_day_avg`, `spo2_day_min`, `spo2_day_max`, automatic readings only) are daily metrics.',
      schema: S.Spo2Reading,
      query: [
        ...instantRange('measuredAtUtc'),
        { name: 'deviceId', kind: 'string', description: 'Only this device' },
        {
          name: 'source',
          kind: 'string',
          enum: SPO2_READING_SOURCES,
          description: 'Only automatic readings, or only those the user started',
        },
      ],
    },
  ],
  [
    'assessments',
    {
      summary: 'Weekly Assessment snapshots',
      schema: S.AssessmentSnapshot,
      query: dateRange('weekStartIsoDate'),
    },
  ],
  [
    'assessment-metrics',
    {
      summary: 'Per-metric rows of the weekly Assessment',
      description:
        'Raw rows, every computation as stored. Snapshots and metrics sync as separate collections, so a recompute of a week can land its snapshot before its metrics: pair a row with a snapshot only when both have the same `weekStartIsoDate` and the same `computedAtUtc`, and leave out rows with a missing or different `computedAtUtc`.',
      schema: S.AssessmentMetric,
      query: [
        ...dateRange('weekStartIsoDate'),
        { name: 'metric', kind: 'list', description: 'Only these Assessment metric keys' },
      ],
    },
  ],
  [
    'timezones',
    {
      summary: 'Timezone history',
      schema: S.Timezone,
      query: instantRange('effectiveFrom'),
    },
  ],
]);

function listParamsOf(query: RouteInput['query']): ListParams {
  const str = (k: string) => query[k] as string | undefined;
  const list = (k: string) => query[k] as string[] | undefined;
  return {
    from: str('from'),
    to: str('to'),
    limit: query.limit as number | undefined,
    order: str('order') as ListParams['order'],
    cursor: str('cursor'),
    metric: list('metric'),
    deviceId: str('deviceId'),
    definition: str('definition'),
    kind: str('kind'),
    source: str('source'),
    include: list('include'),
  };
}

/** Every `GET` route of the data API. */
export function dataRouteTable(): DataRoute[] {
  const routes: DataRoute[] = [
    {
      path: '/v1/whoami',
      summary: 'The caller: server kind and scopes',
      tag: 'Meta',
      scope: null,
      query: [],
      response: S.Whoami,
      handler: async () => {
        throw new Error('whoami is answered by the router');
      },
    },
    {
      path: '/v1/data/collections',
      summary: 'Collections with record counts',
      tag: 'Data',
      scope: 'data:read',
      query: [],
      response: S.CollectionsPage,
      handler: async ({ store, access, principal }) => ({
        data: await listCollections(await store(), access.effective),
        sharing: sharingSummary(access.manifest, principal?.scopes ?? []),
      }),
    },
  ];

  for (const def of LIST_RESOURCES) {
    const docs = RESOURCE_DOCS.get(def.name);
    if (!docs) throw new Error(`no docs for ${def.name}`);
    const group = collectionGroup(def.collection);
    routes.push({
      path: `/v1/data/${def.name}`,
      summary: docs.summary,
      ...(docs.description ? { description: docs.description } : {}),
      tag: 'Data',
      scope: 'data:read',
      ...(group ? { group } : {}),
      query: [...docs.query, ORDER, LIMIT, CURSOR],
      response: S.Page(docs.schema, docs.extra),
      handler: async ({ store, query, access }) =>
        listResource(await store(), def, listParamsOf(query), access.effective),
    });
    if (def.byId) {
      routes.push({
        path: `/v1/data/${def.name}/:id`,
        summary: `One of ${docs.summary.toLowerCase()}`,
        tag: 'Data',
        scope: 'data:read',
        ...(group ? { group } : {}),
        query: [],
        pathParams: ID_PARAM,
        response: S.Single(docs.schema),
        handler: async ({ store, c, access }) => ({
          data: await getResource(await store(), def, c.req.param('id') ?? '', access.effective),
        }),
      });
    }
  }

  routes.push(
    {
      path: '/v1/data/profile',
      summary: 'The user profile (null when none was synced)',
      tag: 'Data',
      scope: 'data:read',
      query: [],
      group: 'basics',
      response: S.Single(Type.Union([S.Profile, Type.Null()])),
      handler: async ({ store, access }) => ({
        data: await readProfile(await store(), access.effective),
      }),
    },
    {
      path: '/v1/data/preferences',
      summary: 'The user’s display preferences',
      tag: 'Data',
      scope: 'data:read',
      query: [],
      group: 'basics',
      response: S.Single(S.Preferences),
      handler: async ({ store }) => ({ data: await readPreferences(await store()) }),
    },
    {
      path: '/v1/data/records/:collection',
      summary: 'Raw records of a collection',
      description:
        'Records as the app stored them, ordered by id. Experimental: the payloads follow the app and may change with it. A collection of one sharing group the caller may not read answers 403 not_shared or insufficient_scope; the metric collections leave out the records of withheld groups and name them in `meta.withheld`.',
      tag: 'Raw records',
      scope: 'data:read',
      experimental: true,
      pathParams: [{ name: 'collection', description: 'A synced collection' }],
      query: [
        {
          name: 'filter',
          kind: 'list',
          repeatOnly: true,
          description: `Up to ${MAX_RAW_FILTERS} \`key:op:value\` filters on top-level payload keys, op one of eq, gt, gte, lt, lte; repeat the parameter for more than one (a comma is part of the value). A value that reads as a number compares as one, and only with numbers; quote it ("5") to compare as text, and only with text.`,
        },
        { ...ORDER, description: 'Sort direction by id (default `asc`)' },
        LIMIT,
        CURSOR,
      ],
      response: S.Page(S.RawRecord),
      handler: async ({ store, query, c, access }) => {
        const collection = c.req.param('collection') ?? '';
        assertCollectionReadable(collection, access);
        return listRawRecords(
          await store(),
          collection,
          {
            filter: query.filter as string[] | undefined,
            limit: query.limit as number | undefined,
            order: query.order as 'asc' | 'desc' | undefined,
            cursor: query.cursor as string | undefined,
          },
          access.effective,
        );
      },
    },
    {
      path: '/v1/data/records/:collection/:id',
      summary: 'One raw record, with its attachment',
      tag: 'Raw records',
      scope: 'data:read',
      experimental: true,
      pathParams: [{ name: 'collection', description: 'A synced collection' }, ...ID_PARAM],
      query: [],
      response: S.Single(S.RawRecord),
      handler: async ({ store, c, access }) => {
        const collection = c.req.param('collection') ?? '';
        assertCollectionReadable(collection, access);
        return {
          data: await getRawRecord(
            await store(),
            collection,
            c.req.param('id') ?? '',
            access.effective,
          ),
        };
      },
    },
    {
      path: '/v1/data/changes',
      summary: 'The change feed',
      description:
        'Every record that changed after the cursor, in change order. The feed promises the latest state, not every step: changes between two reads are coalesced, so treat an entry as "this key changed". Records and deletions of groups the caller may not read are left out (`meta.withheld` names those groups). 410 cursor_expired: read everything again without a cursor.',
      tag: 'Changes',
      scope: 'data:read',
      query: [
        CURSOR,
        {
          name: 'collections',
          kind: 'list',
          description: 'Only these collections (repeatable or comma-separated)',
        },
        {
          name: 'include',
          kind: 'list',
          values: ['records'],
          description: '`records`: add the raw record to each upsert (experimental)',
        },
        LIMIT,
      ],
      response: S.ChangesPage,
      handler: async ({ store, query, access }) =>
        readChanges(
          await store(),
          {
            cursor: query.cursor as string | undefined,
            collections: query.collections as string[] | undefined,
            include: query.include as string[] | undefined,
            limit: query.limit as number | undefined,
          },
          access.effective,
        ),
    },
  );
  return routes;
}

/** The query string checked against the route's parameters: unknown ones are refused. */
export function parseQuery(c: Context, params: readonly QueryParam[]): RouteInput['query'] {
  const out: RouteInput['query'] = {};
  const known = new Set(params.map((p) => p.name));
  for (const name of Object.keys(c.req.queries())) {
    if (!known.has(name)) throw badRequest(`unknown query parameter: ${name}`, { parameter: name });
  }
  for (const param of params) {
    const all = c.req.queries(param.name) ?? [];
    if (all.length === 0) {
      if (param.required) throw badRequest(`${param.name} is required`, { parameter: param.name });
      continue;
    }
    if (param.kind === 'list') {
      const values = param.repeatOnly
        ? all.filter((v) => v !== '')
        : all
            .flatMap((v) => v.split(','))
            .map((v) => v.trim())
            .filter(Boolean);
      if (param.values) {
        const bad = values.find((v) => !param.values!.includes(v));
        if (bad !== undefined) {
          throw badRequest(`${param.name} must be one of ${param.values.join(', ')}`, {
            parameter: param.name,
          });
        }
      }
      out[param.name] = values;
      continue;
    }
    if (all.length > 1) {
      throw badRequest(`${param.name} may be given once`, { parameter: param.name });
    }
    const raw = all[0]!;
    if (param.kind === 'integer') {
      if (!/^\d{1,9}$/.test(raw)) {
        throw badRequest(`${param.name} must be an integer`, { parameter: param.name });
      }
      out[param.name] = Number(raw);
      continue;
    }
    if (param.enum && !param.enum.includes(raw)) {
      throw badRequest(`${param.name} must be one of ${param.enum.join(', ')}`, {
        parameter: param.name,
      });
    }
    out[param.name] = raw;
  }
  return out;
}

const NO_STORE = { 'cache-control': 'no-store' };

function errorAnswer(c: Context, err: ApiError): Response {
  return c.json(err.toBody(), err.status as 400, NO_STORE);
}

export const PRINCIPAL_KEY = 'dataApiPrincipal';

/**
 * The data API router: `/v1/whoami`, `/v1/openapi.json` and every
 * `/v1/data/*` endpoint. Mount it at the root (`app.route('/', router)`); it
 * claims no path outside those.
 */
export function createDataRoutes<P extends Principal>(deps: DataRoutesDeps<P>) {
  type Env = { Variables: { [PRINCIPAL_KEY]: P } };
  const app = new Hono<Env>();
  const routes = dataRouteTable();

  const authorize =
    (scope: Scope | null): MiddlewareHandler<Env> =>
    async (c, next) => {
      const result = await deps.authorize(c, scope);
      if (result instanceof Response) return result;
      c.set(PRINCIPAL_KEY, result);
      await next();
    };

  app.get('/v1/openapi.json', (c) =>
    c.json(
      buildOpenApiDocument({
        server: deps.server,
        url: deps.publicUrl ?? new URL(c.req.url).origin,
        webhooks: deps.openApiWebhooks ?? false,
      }),
      200,
      NO_STORE,
    ),
  );

  const manifestOf = async (c: Context, principal: P): Promise<SharingManifest> =>
    deps.sharingOf ? await deps.sharingOf(c, principal) : SHARE_EVERYTHING;

  app.get('/v1/whoami', authorize(null), async (c) => {
    const principal = c.get(PRINCIPAL_KEY);
    return c.json(
      {
        server: deps.server,
        scopes: [...principal.scopes],
        ...(principal.keyId !== undefined ? { keyId: principal.keyId } : {}),
        sharing: sharingSummary(await manifestOf(c, principal), principal.scopes),
      },
      200,
      NO_STORE,
    );
  });

  app.use('/v1/data/*', authorize('data:read'), ...(deps.gates ?? []));

  for (const route of routes) {
    if (!route.path.startsWith('/v1/data/')) continue;
    app.get(route.path, async (c) => {
      try {
        const query = parseQuery(c, route.query);
        const principal = c.get(PRINCIPAL_KEY);
        const access = readAccessOf(await manifestOf(c, principal), principal.scopes);
        if (!access) {
          throw new ApiError(403, 'insufficient_scope', 'this endpoint needs a data:read scope');
        }
        if (route.group) assertGroupReadable(route.group, access);
        let opened: Promise<SqlClient> | null = null;
        const store = () => (opened ??= Promise.resolve(deps.openStore(c, principal)));
        const body = await route.handler({ c, store, query, principal, access });
        return c.json(body as object, 200, NO_STORE);
      } catch (err) {
        if (err instanceof ApiError) return errorAnswer(c, err);
        throw err;
      }
    });
  }

  app.all('/v1/data/*', (c) => errorAnswer(c, notFound(`no such endpoint: ${c.req.path}`)));
  return app;
}
