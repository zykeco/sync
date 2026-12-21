import { Type, type TSchema } from '@sinclair/typebox';

import { dataRouteTable, type DataRoute, type QueryParam } from './routes/data.js';
import { webhookRouteTable, type WebhookRoute } from './routes/webhooks.js';
import { ErrorBody, WEBHOOK_EVENT_SCHEMAS } from './schemas/index.js';
import type { ServerKind } from './scopes.js';

/** The API version in the OpenAPI document; follows the package version's minor. */
export const DATA_API_VERSION = '1.0.0';

/** A TypeBox schema as plain JSON Schema (TypeBox's symbol keys do not serialize). */
const plain = (schema: TSchema): unknown => JSON.parse(JSON.stringify(schema));

function querySchema(param: QueryParam): unknown {
  if (param.kind === 'integer') return { type: 'integer', minimum: 1 };
  if (param.kind === 'list') {
    return {
      type: 'array',
      items: param.values ? { type: 'string', enum: [...param.values] } : { type: 'string' },
    };
  }
  return param.enum ? { type: 'string', enum: [...param.enum] } : { type: 'string' };
}

const ERROR_RESPONSES: Record<number, string> = {
  400: 'bad_request: invalid parameters, body or cursor',
  401: 'unauthorized: no valid credential',
  403: 'insufficient_scope (or a server-specific refusal)',
  404: 'not_found',
  405: 'managed_by_environment: this server configures webhook endpoints in its environment',
  409: 'limit_exceeded',
  410: 'cursor_expired: the data or its visibility changed under the cursor (a wipe, pruned deletions, a change of the hidden score, of sharing or of the scopes); read again without a cursor',
  423: 'account_deleting or data_deleting',
  429: 'rate_limited (with Retry-After)',
  503: 'sync_cold_unavailable: the store is being restored, retry later',
};

/** The data routes' error statuses (every one but those of webhook management). */
const DATA_ERRORS = [400, 401, 403, 404, 410, 423, 429, 503];

/** One operation of the document, from the data or the webhook route table. */
interface OperationDoc {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  summary: string;
  description?: string | undefined;
  tag: string;
  scope: string | null;
  query: readonly QueryParam[];
  pathParams: readonly { name: string; description: string }[];
  body?: TSchema;
  status: number;
  response?: TSchema;
  errors: readonly number[];
  /** Descriptions that replace the default for a status (`410 delivery_expired`). */
  errorDescriptions?: Record<number, string>;
  experimental?: boolean | undefined;
}

function operation(op: OperationDoc): Record<string, unknown> {
  const parameters = [
    ...op.pathParams.map((p) => ({
      name: p.name,
      in: 'path',
      required: true,
      description: p.description,
      schema: { type: 'string' },
    })),
    ...op.query.map((p) => ({
      name: p.name,
      in: 'query',
      required: p.required ?? false,
      description: p.description,
      schema: querySchema(p),
      ...(p.kind === 'list' ? { style: 'form', explode: true } : {}),
    })),
  ];
  const errors = Object.fromEntries(
    op.errors.map((status) => [
      status,
      {
        description: op.errorDescriptions?.[status] ?? ERROR_RESPONSES[status] ?? 'error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    ]),
  );
  const success =
    op.response === undefined
      ? { description: op.status === 204 ? 'No content' : 'OK' }
      : {
          description: op.status === 201 ? 'Created' : op.status === 202 ? 'Accepted' : 'OK',
          content: { 'application/json': { schema: plain(op.response) } },
        };
  return {
    summary: op.summary,
    ...(op.description ? { description: op.description } : {}),
    tags: [op.tag],
    operationId: operationId(op.method, op.path),
    ...(op.scope === 'public' ? { security: [] } : {}),
    ...(op.scope !== null && op.scope !== 'public' ? { 'x-required-scope': op.scope } : {}),
    ...(op.experimental ? { 'x-stability': 'experimental' } : {}),
    parameters,
    ...(op.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: plain(op.body) } },
          },
        }
      : {}),
    responses: { [op.status]: success, ...errors },
  };
}

const fromDataRoute = (route: DataRoute): OperationDoc => ({
  ...(route.group && route.group !== 'basics'
    ? {
        errorDescriptions: {
          403: `not_shared: the user does not share ${route.group} data; insufficient_scope: the scopes grant neither data:read nor data:read:${route.group} (or a server-specific refusal)`,
        },
      }
    : {}),
  method: 'get',
  path: route.path,
  summary: route.summary,
  description: route.description,
  tag: route.tag,
  scope: route.scope,
  query: route.query,
  pathParams: route.pathParams ?? [],
  status: 200,
  response: route.response,
  errors: route.scope === 'public' ? [429] : DATA_ERRORS,
  experimental: route.experimental,
});

const fromWebhookRoute = (route: WebhookRoute): OperationDoc => ({
  ...route,
  tag: 'Webhooks',
  errorDescriptions: {
    410: 'delivery_expired: the body is gone, the configuration changed, the data was wiped or the score it names is hidden',
  },
});

const METHOD_VERBS: Record<OperationDoc['method'], string> = {
  get: 'get',
  post: 'post',
  patch: 'update',
  delete: 'delete',
};

function operationId(method: OperationDoc['method'], path: string): string {
  const words = path
    .replace(/^\/v1\//, '')
    .split(/[/-]/)
    .filter(Boolean)
    .map((w) => (w.startsWith(':') ? `by_${w.slice(1)}` : w));
  return [METHOD_VERBS[method], ...words]
    .map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('')
    .replace(/_(\w)/g, (_, ch: string) => ch.toUpperCase());
}

/** The Standard Webhooks headers every event is sent with. */
const SIGNATURE_HEADERS = [
  {
    name: 'webhook-id',
    in: 'header',
    required: true,
    description: 'The delivery id; a retry sends the same one, so deduplicate on it',
    schema: { type: 'string' },
  },
  {
    name: 'webhook-timestamp',
    in: 'header',
    required: true,
    description: 'When this attempt was signed (UTC seconds); refuse one older than 5 minutes',
    schema: { type: 'string', pattern: '^\\d+$' },
  },
  {
    name: 'webhook-signature',
    in: 'header',
    required: true,
    description:
      'Space separated `v1,<base64 HMAC-SHA256(secret, "{webhook-id}.{webhook-timestamp}.{body}")>`; two while a rotated secret is still valid',
    schema: { type: 'string' },
  },
];

const toOpenApiPath = (path: string) => path.replace(/:([A-Za-z]+)/g, '{$1}');

/** `/v1/openapi.json`: identical on both servers but for the server URL. */
export function buildOpenApiDocument(options: {
  server: ServerKind;
  url: string;
  /** Whether `/v1/webhooks` and the webhook events are documented (default true). */
  webhooks?: boolean;
}) {
  const withWebhooks = options.webhooks ?? true;
  const operations = [
    ...dataRouteTable().map(fromDataRoute),
    ...(withWebhooks ? webhookRouteTable().map(fromWebhookRoute) : []),
  ];
  const paths: Record<string, unknown> = {
    '/v1/openapi.json': {
      get: {
        summary: 'This document',
        tags: ['Meta'],
        operationId: 'getOpenapi',
        security: [],
        responses: { 200: { description: 'OpenAPI 3.1 document' } },
      },
    },
  };
  for (const op of operations) {
    const path = toOpenApiPath(op.path);
    paths[path] = { ...(paths[path] as object | undefined), [op.method]: operation(op) };
  }
  const webhooks = withWebhooks
    ? Object.fromEntries(
        Object.entries(WEBHOOK_EVENT_SCHEMAS).map(([type, schema]) => [
          type,
          {
            post: {
              summary: type,
              // Signed, not authorized with a bearer token.
              security: [],
              parameters: SIGNATURE_HEADERS,
              description:
                'Sent to your endpoint with the Standard Webhooks headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. Answer 2xx within 10 s.',
              requestBody: {
                required: true,
                content: { 'application/json': { schema: plain(schema) } },
              },
              responses: { 200: { description: 'Any 2xx answer marks the delivery as succeeded' } },
            },
          },
        ]),
      )
    : undefined;
  return {
    openapi: '3.1.0',
    info: {
      title: 'Zyke API',
      version: DATA_API_VERSION,
      description:
        'Read access to the data the Zyke app syncs. The same API on Zyke Cloud and on a self-hosted Zyke sync server. All times are as stored (UTC ms, ISO dates) plus `*Tz` fields in the user’s timezone of the time.',
    },
    servers: [{ url: options.url, description: options.server }],
    security: [{ bearer: [] }],
    tags: [
      { name: 'Meta' },
      { name: 'Data' },
      { name: 'Raw records' },
      { name: 'Changes' },
      ...(withWebhooks ? [{ name: 'Webhooks' }] : []),
    ],
    paths,
    ...(webhooks ? { webhooks } : {}),
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'An API key (Zyke Cloud) or a configured secret (self-hosted)',
        },
      },
      schemas: { Error: plain(Type.Omit(ErrorBody, [])) },
    },
  };
}
