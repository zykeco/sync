import { randomBytes } from 'node:crypto';

import type { Scope } from '@zykeco/data-api';

export interface RegisteredClient {
  clientId: string;
  redirectUris: string[];
  clientName: string | null;
  createdAt: number;
}

export interface AuthCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  /** The scopes the owner approved on the consent page; null = full access. */
  scopes: Scope[] | null;
  expiresAt: number;
}

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;

export interface AuthStore {
  bootstrap(clientId: string): void;
  registerClient(
    input: { redirectUris: string[]; clientName?: string | null },
    nowMs?: number,
  ): RegisteredClient;
  getClient(clientId: string): RegisteredClient | undefined;
  issueCode(rec: Omit<AuthCodeRecord, 'expiresAt'>, nowMs?: number): string;
  consumeCode(code: string, nowMs?: number): AuthCodeRecord | null;
  clear(): void;
}

export function createAuthStore(): AuthStore {
  const clients = new Map<string, RegisteredClient>();
  const codes = new Map<string, AuthCodeRecord>();

  return {
    bootstrap(clientId) {
      if (!clients.has(clientId)) {
        clients.set(clientId, {
          clientId,
          redirectUris: [],
          clientName: 'bootstrap (client_credentials only)',
          createdAt: Date.now(),
        });
      }
    },
    registerClient({ redirectUris, clientName = null }, nowMs = Date.now()) {
      const clientId = `mcp_${randomBytes(18).toString('base64url')}`;
      const client: RegisteredClient = {
        clientId,
        redirectUris: [...redirectUris],
        clientName,
        createdAt: nowMs,
      };
      clients.set(clientId, client);
      return client;
    },
    getClient(clientId) {
      return clients.get(clientId);
    },
    issueCode(rec, nowMs = Date.now()) {
      const code = randomBytes(32).toString('base64url');
      codes.set(code, { ...rec, expiresAt: nowMs + AUTH_CODE_TTL_MS });
      return code;
    },
    consumeCode(code, nowMs = Date.now()) {
      const rec = codes.get(code);
      if (!rec) return null;
      codes.delete(code); // single-use
      if (nowMs >= rec.expiresAt) return null;
      return rec;
    },
    clear() {
      clients.clear();
      codes.clear();
    },
  };
}
