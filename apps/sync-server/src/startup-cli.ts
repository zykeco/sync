#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const cwd = process.cwd();
const envPath = resolve(cwd, '.env');

function sh(cmd: string): void {
  execSync(cmd, { cwd, stdio: 'inherit' });
}

function genSecret(): string {
  return randomBytes(32).toString('hex');
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

function serializeEnv(obj: Record<string, string>): string {
  return (
    Object.entries(obj)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}

console.info('zyke-sync: installing dependencies...');
sh('npm install');

const existing: Record<string, string> = existsSync(envPath)
  ? parseEnv(readFileSync(envPath, 'utf8'))
  : {};
const env: Record<string, string> = {
  PORT: existing.PORT ?? '3000',
  DATABASE_URL: existing.DATABASE_URL ?? 'file:./data/sync.db',
  READ_SECRET: existing.READ_SECRET || genSecret(),
  WRITE_SECRET: existing.WRITE_SECRET || genSecret(),
};
const created = !existsSync(envPath);
const secretsChanged =
  env.READ_SECRET !== existing.READ_SECRET || env.WRITE_SECRET !== existing.WRITE_SECRET;

if (created || secretsChanged) {
  writeFileSync(envPath, serializeEnv(env), { mode: 0o600 });
  console.info(`zyke-sync: ${created ? 'created' : 'updated'} .env with generated secrets`);
} else {
  console.info('zyke-sync: .env already has secrets, leaving them untouched');
}

// Ensure the data dir exists for file-backed libsql databases.
const fileMatch = /^file:(.*)$/.exec(env.DATABASE_URL!);
if (fileMatch) {
  const dbPath = resolve(cwd, fileMatch[1]!);
  mkdirSync(dirname(dbPath), { recursive: true });
}

console.info('zyke-sync: running migrations...');
sh('npx zyke-sync-migrate');

console.info('zyke-sync: startup complete. Run `npm run start` to launch.');
