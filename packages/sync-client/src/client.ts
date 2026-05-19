import { verifyCredential } from './auth.js';
import { SyncClientError } from './errors.js';
import type { FetchAdapter } from './http.js';
import {
  pushAll,
  type PushProgress,
  type PushResult,
  type SyncData,
  type SyncDeletions,
} from './push.js';
import { verifyServer } from './setup.js';
import { wipeAll, type WipeResult } from './wipe.js';

export type SyncState = 'idle' | 'verifying' | 'authenticating' | 'syncing' | 'ready' | 'error';

export type SyncProgressEvent =
  | { phase: 'verifying' }
  | { phase: 'authenticating' }
  | PushProgress
  | { phase: 'wiping' }
  | { phase: 'wiped'; wiped: WipeResult['wiped'] }
  | { phase: 'done'; stored: PushResult['stored']; deleted: PushResult['deleted'] };

export interface SyncOptions {
  url: string;
  /** Write-secret for self-hosted sync. */
  secret?: string;
  /** Reserved for future SaaS auth — not yet supported. */
  token?: string;
  data?: SyncData;
  /** Hard-delete by id, per namespace. Executed before upserts. */
  deletions?: SyncDeletions;
  onProgress?: (event: SyncProgressEvent) => void;
}

export interface WipeOptions {
  url: string;
  secret?: string;
  token?: string;
  onProgress?: (event: SyncProgressEvent) => void;
}

export interface CreateSyncClientOptions {
  fetch?: FetchAdapter;
}

export interface SyncClient {
  readonly state: SyncState;
  sync(options: SyncOptions): Promise<PushResult>;
  /**
   * Destructive: deletes every row in dailyMetrics, weeklyMetrics, and
   * sleepSessions on the server. Requires the write secret.
   */
  wipe(options: WipeOptions): Promise<WipeResult>;
}

export function createSyncClient(options: CreateSyncClientOptions = {}): SyncClient {
  const fetchAdapter: FetchAdapter = options.fetch ?? globalThis.fetch.bind(globalThis);

  let state: SyncState = 'idle';
  let lastUrl: string | null = null;
  let lastCredential: string | null = null;
  let inflight: Promise<unknown> | null = null;

  function normalizeUrl(url: string): string {
    return url.replace(/\/$/, '');
  }

  function resolveCredential(opts: { secret?: string; token?: string }): string {
    if (opts.token !== undefined && opts.secret === undefined) {
      throw new SyncClientError({
        code: 'unauthorized',
        message: 'Token-based auth is not yet supported; pass `secret`.',
      });
    }
    const credential = opts.secret;
    if (!credential) {
      throw new SyncClientError({
        code: 'unauthorized',
        message: '`secret` is required.',
      });
    }
    return credential;
  }

  async function ensureHandshake(
    baseUrl: string,
    credential: string,
    onProgress?: (event: SyncProgressEvent) => void,
  ): Promise<void> {
    if (lastUrl !== baseUrl) {
      state = 'verifying';
      onProgress?.({ phase: 'verifying' });
      await verifyServer(fetchAdapter, baseUrl);
      lastUrl = baseUrl;
      lastCredential = null;
    }
    if (lastCredential !== credential) {
      state = 'authenticating';
      onProgress?.({ phase: 'authenticating' });
      await verifyCredential(fetchAdapter, baseUrl, credential);
      lastCredential = credential;
    }
  }

  function wrapError(err: unknown): never {
    state = 'error';
    if (err instanceof SyncClientError) throw err;
    throw new SyncClientError({
      code: 'fetch_failed',
      message: err instanceof Error ? err.message : String(err),
      cause: err,
    });
  }

  async function doSync(opts: SyncOptions): Promise<PushResult> {
    const credential = resolveCredential(opts);
    const baseUrl = normalizeUrl(opts.url);

    try {
      await ensureHandshake(baseUrl, credential, opts.onProgress);
      state = 'syncing';
      const result = await pushAll(
        fetchAdapter,
        baseUrl,
        credential,
        opts.data ?? {},
        opts.deletions ?? {},
        (e) => opts.onProgress?.(e),
      );
      state = 'ready';
      opts.onProgress?.({ phase: 'done', stored: result.stored, deleted: result.deleted });
      return result;
    } catch (err) {
      wrapError(err);
    }
  }

  async function doWipe(opts: WipeOptions): Promise<WipeResult> {
    const credential = resolveCredential(opts);
    const baseUrl = normalizeUrl(opts.url);

    try {
      await ensureHandshake(baseUrl, credential, opts.onProgress);
      state = 'syncing';
      opts.onProgress?.({ phase: 'wiping' });
      const result = await wipeAll(fetchAdapter, baseUrl, credential);
      state = 'ready';
      opts.onProgress?.({ phase: 'wiped', wiped: result.wiped });
      return result;
    } catch (err) {
      wrapError(err);
    }
  }

  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const prior = inflight;
    const next: Promise<T> = (async () => {
      if (prior) {
        try {
          await prior;
        } catch {
          // prior failure doesn't block subsequent calls
        }
      }
      return run();
    })();
    inflight = next;
    return (async () => {
      try {
        return await next;
      } finally {
        if (inflight === next) inflight = null;
      }
    })();
  }

  return {
    get state() {
      return state;
    },
    sync(opts: SyncOptions): Promise<PushResult> {
      return serialize(() => doSync(opts));
    },
    wipe(opts: WipeOptions): Promise<WipeResult> {
      return serialize(() => doWipe(opts));
    },
  };
}
