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

export type SyncState = 'idle' | 'verifying' | 'authenticating' | 'syncing' | 'ready' | 'error';

export type SyncProgressEvent =
  | { phase: 'verifying' }
  | { phase: 'authenticating' }
  | PushProgress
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

export interface CreateSyncClientOptions {
  fetch?: FetchAdapter;
}

export interface SyncClient {
  readonly state: SyncState;
  sync(options: SyncOptions): Promise<PushResult>;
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

  async function doSync(opts: SyncOptions): Promise<PushResult> {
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
    const baseUrl = normalizeUrl(opts.url);

    try {
      if (lastUrl !== baseUrl) {
        state = 'verifying';
        opts.onProgress?.({ phase: 'verifying' });
        await verifyServer(fetchAdapter, baseUrl);
        lastUrl = baseUrl;
        // url changed → must re-auth too
        lastCredential = null;
      }

      if (lastCredential !== credential) {
        state = 'authenticating';
        opts.onProgress?.({ phase: 'authenticating' });
        await verifyCredential(fetchAdapter, baseUrl, credential);
        lastCredential = credential;
      }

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
      state = 'error';
      if (err instanceof SyncClientError) throw err;
      throw new SyncClientError({
        code: 'fetch_failed',
        message: err instanceof Error ? err.message : String(err),
        cause: err,
      });
    }
  }

  return {
    get state() {
      return state;
    },
    async sync(opts: SyncOptions): Promise<PushResult> {
      const prior = inflight;
      const run: Promise<PushResult> = (async () => {
        if (prior) {
          try {
            await prior;
          } catch {
            // prior failure doesn't block subsequent calls
          }
        }
        return doSync(opts);
      })();
      inflight = run;
      try {
        return await run;
      } finally {
        if (inflight === run) inflight = null;
      }
    },
  };
}
