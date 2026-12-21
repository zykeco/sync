/**
 * The error shape every `/v1` endpoint answers with, on both servers:
 * `{ code, message, details? }` with the HTTP status.
 */
export const API_ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'insufficient_scope',
  'not_shared',
  'terms_not_accepted',
  'session_scope',
  'not_found',
  'managed_by_environment',
  'cursor_expired',
  'delivery_expired',
  'limit_exceeded',
  'account_deleting',
  'data_deleting',
  'sharing_conflict',
  'sharing_pending',
  'rate_limited',
  'sync_cold_unavailable',
  'internal_error',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorBody {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}

/** Thrown inside the read layer and the routes; the router turns it into the JSON error answer. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  toBody(): ApiErrorBody {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export const badRequest = (message: string, details?: unknown): ApiError =>
  new ApiError(400, 'bad_request', message, details);

export const notFound = (message = 'not found'): ApiError =>
  new ApiError(404, 'not_found', message);

/**
 * A ready-made error answer, for a server's `authorize` and gates: they answer
 * with the same shape and headers as the routes.
 */
export function apiErrorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(new ApiError(status, code, message, details).toBody()), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}
