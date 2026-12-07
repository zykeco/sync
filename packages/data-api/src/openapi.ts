import { Type, type TSchema } from '@sinclair/typebox';

import { dataRouteTable, type DataRoute, type QueryParam } from './routes/data.js';
import { ErrorBody } from './schemas/index.js';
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

const ERROR_RESPONSES: Record<string, string> = {
  400: 'bad_request: invalid parameters or cursor',
  401: 'unauthorized: no valid credential',
  403: 'insufficient_scope (or a server-specific refusal)',
  404: 'not_found',
  410: 'cursor_expired: the data changed under the cursor (a wipe, or pruned deletions); read again without a cursor',
  423: 'account_deleting or data_deleting',
  429: 'rate_limited (with Retry-After)',
  503: 'sync_cold_unavailable: the store is being restored, retry later',
};

function operation(route: DataRoute): Record<string, unknown> {
  const parameters = [
    ...(route.pathParams ?? []).map((p) => ({
      name: p.name,
      in: 'path',
      required: true,
      description: p.description,
      schema: { type: 'string' },
    })),
    ...route.query.map((p) => ({
      name: p.name,
      in: 'query',
      required: p.required ?? false,
      description: p.description,
      schema: querySchema(p),
      ...(p.kind === 'list' ? { style: 'form', explode: true } : {}),
    })),
  ];
  const errors = Object.fromEntries(
    Object.entries(ERROR_RESPONSES)
      .filter(([status]) => route.scope !== 'public' || status === '429')
      .map(([status, description]) => [
        status,
        {
          description,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      ]),
  );
  return {
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    tags: [route.tag],
    operationId: operationId(route.path),
    ...(route.scope === 'public' ? { security: [] } : {}),
    ...(typeof route.scope === 'string' && route.scope !== 'public'
      ? { 'x-required-scope': route.scope }
      : {}),
    ...(route.experimental ? { 'x-stability': 'experimental' } : {}),
    parameters,
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: plain(route.response) } },
      },
      ...errors,
    },
  };
}

function operationId(path: string): string {
  const words = path
    .replace(/^\/v1\//, '')
    .split(/[/-]/)
    .filter(Boolean)
    .map((w) => (w.startsWith(':') ? `by_${w.slice(1)}` : w));
  return ['get', ...words]
    .map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('')
    .replace(/_(\w)/g, (_, ch: string) => ch.toUpperCase());
}

const toOpenApiPath = (path: string) => path.replace(/:([A-Za-z]+)/g, '{$1}');

/** `/v1/openapi.json`: identical on both servers but for the server URL. */
export function buildOpenApiDocument(options: { server: ServerKind; url: string }) {
  const routes = dataRouteTable();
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
  for (const route of routes) paths[toOpenApiPath(route.path)] = { get: operation(route) };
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
    tags: [{ name: 'Meta' }, { name: 'Data' }, { name: 'Raw records' }, { name: 'Changes' }],
    paths,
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
