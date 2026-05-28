export type SyncClientErrorCode =
  | 'fetch_failed'
  | 'server_unreachable'
  | 'unauthorized'
  | 'bad_request'
  | 'server_error'
  | 'aborted';

export interface SyncClientErrorOptions {
  code: SyncClientErrorCode;
  message: string;
  status?: number;
  namespace?: SyncNamespace;
  cause?: unknown;
}

export type SyncNamespace =
  | 'dailyMetrics'
  | 'weeklyMetrics'
  | 'sleepSessions'
  | 'userTimezones'
  | 'userProfile'
  | 'dailyStressBurden'
  | 'heartRateMinute'
  | 'hrZoneHistory'
  | 'activities'
  | 'activityHeartRate';

export class SyncClientError extends Error {
  readonly code: SyncClientErrorCode;
  readonly status?: number;
  readonly namespace?: SyncNamespace;

  constructor(opts: SyncClientErrorOptions) {
    super(opts.message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'SyncClientError';
    this.code = opts.code;
    if (opts.status !== undefined) this.status = opts.status;
    if (opts.namespace !== undefined) this.namespace = opts.namespace;
  }
}

export function mapHttpStatus(status: number): SyncClientErrorCode {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 400 || status === 422) return 'bad_request';
  if (status >= 500) return 'server_error';
  return 'server_error';
}
