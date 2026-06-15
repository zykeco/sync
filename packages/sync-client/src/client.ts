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
  | { phase: 'wiped'; deleted: WipeResult['deleted'] }
  | { phase: 'done'; stored: PushResult['stored']; deleted: PushResult['deleted'] };

export interface SyncOptions {
  /** Optional when defaults are set via `setDefaultOptions`. */
  url?: string;
  /** Write-secret for self-hosted sync. Optional when set via defaults. */
  secret?: string;
  /** Reserved for future SaaS auth — not yet supported. */
  token?: string;
  data?: SyncData;
  /** Hard-delete by id, per namespace. Executed before upserts. */
  deletions?: SyncDeletions;
  onProgress?: (event: SyncProgressEvent) => void;
}

export interface WipeOptions {
  url?: string;
  secret?: string;
  token?: string;
  onProgress?: (event: SyncProgressEvent) => void;
}

export interface DefaultOptions {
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
  sync(options?: SyncOptions): Promise<PushResult>;
  /**
   * Destructive: deletes every row in dailyMetrics, weeklyMetrics, and
   * sleepSessions on the server. Requires the write secret.
   */
  wipe(options?: WipeOptions): Promise<WipeResult>;
  /**
   * Pin defaults for `url` and credentials so subsequent `sync()` / `wipe()`
   * calls can omit them. Runs the health + auth handshake immediately to
   * validate the inputs — throws `SyncClientError` if they fail.
   */
  setDefaultOptions(options: DefaultOptions): Promise<void>;
  /** Returns the currently pinned defaults (excludes credentials in `defaults`). */
  readonly defaults: { url: string | null };
}

export function createSyncClient(options: CreateSyncClientOptions = {}): SyncClient {
  const fetchAdapter: FetchAdapter = options.fetch ?? globalThis.fetch.bind(globalThis);

  let state: SyncState = 'idle';
  let lastUrl: string | null = null;
  let lastCredential: string | null = null;
  let inflight: Promise<unknown> | null = null;

  let defaultUrl: string | null = null;
  let defaultSecret: string | null = null;
  let defaultToken: string | null = null;
  let defaultOnProgress: ((event: SyncProgressEvent) => void) | null = null;

  function normalizeUrl(url: string): string {
    return url.replace(/\/$/, '');
  }

  function resolveUrl(opts: { url?: string }): string {
    const raw = opts.url ?? defaultUrl;
    if (!raw) {
      throw new SyncClientError({
        code: 'fetch_failed',
        message: '`url` is required (pass it or call setDefaultOptions first).',
      });
    }
    return normalizeUrl(raw);
  }

  function resolveCredential(opts: { secret?: string; token?: string }): string {
    const token = opts.token ?? defaultToken ?? undefined;
    const secret = opts.secret ?? defaultSecret ?? undefined;
    if (token !== undefined && secret === undefined) {
      throw new SyncClientError({
        code: 'unauthorized',
        message: 'Token-based auth is not yet supported; pass `secret`.',
      });
    }
    if (!secret) {
      throw new SyncClientError({
        code: 'unauthorized',
        message: '`secret` is required (pass it or call setDefaultOptions first).',
      });
    }
    return secret;
  }

  function resolveOnProgress(opts: {
    onProgress?: (event: SyncProgressEvent) => void;
  }): ((event: SyncProgressEvent) => void) | undefined {
    return opts.onProgress ?? defaultOnProgress ?? undefined;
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
    const baseUrl = resolveUrl(opts);
    const onProgress = resolveOnProgress(opts);

    try {
      await ensureHandshake(baseUrl, credential, onProgress);
      state = 'syncing';
      const result = await pushAll(
        fetchAdapter,
        baseUrl,
        credential,
        opts.data ?? {},
        opts.deletions ?? {},
        (e) => onProgress?.(e),
      );
      state = 'ready';
      onProgress?.({ phase: 'done', stored: result.stored, deleted: result.deleted });
      return result;
    } catch (err) {
      wrapError(err);
    }
  }

  async function doWipe(opts: WipeOptions): Promise<WipeResult> {
    const credential = resolveCredential(opts);
    const baseUrl = resolveUrl(opts);
    const onProgress = resolveOnProgress(opts);

    try {
      await ensureHandshake(baseUrl, credential, onProgress);
      state = 'syncing';
      onProgress?.({ phase: 'wiping' });
      const result = await wipeAll(fetchAdapter, baseUrl, credential);
      state = 'ready';
      onProgress?.({ phase: 'wiped', deleted: result.deleted });
      return result;
    } catch (err) {
      wrapError(err);
    }
  }

  async function doSetDefaultOptions(opts: DefaultOptions): Promise<void> {
    // Validate the inputs through the same handshake path used by sync/wipe.
    const credential = resolveCredential(opts);
    const baseUrl = resolveUrl(opts);
    const onProgress = opts.onProgress;

    try {
      await ensureHandshake(baseUrl, credential, onProgress);
      // Only commit the defaults after the probes succeed.
      defaultUrl = baseUrl;
      defaultSecret = opts.secret ?? null;
      defaultToken = opts.token ?? null;
      defaultOnProgress = opts.onProgress ?? null;
      state = 'ready';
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
    get defaults() {
      return { url: defaultUrl };
    },
    sync(opts: SyncOptions = {}): Promise<PushResult> {
      return serialize(() => doSync(opts));
    },
    wipe(opts: WipeOptions = {}): Promise<WipeResult> {
      return serialize(() => doWipe(opts));
    },
    setDefaultOptions(opts: DefaultOptions): Promise<void> {
      return serialize(() => doSetDefaultOptions(opts));
    },
  };
}
