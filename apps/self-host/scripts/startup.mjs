#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const envPath = resolve(root, '.env');

function sh(cmd) {
  execSync(cmd, { cwd: root, stdio: 'inherit' });
}

function genSecret() {
  return randomBytes(32).toString('hex');
}

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function serializeEnv(obj) {
  return (
    Object.entries(obj)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}

console.info('zyke-sync self-host: installing dependencies...');
sh('npm install');

const existing = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const env = {
  PORT: existing.PORT ?? '3000',
  DATABASE_URL: existing.DATABASE_URL ?? 'file:./data/sync.db',
  READ_SECRET: existing.READ_SECRET || genSecret(),
  WRITE_SECRET: existing.WRITE_SECRET || genSecret(),
};
const created = !existsSync(envPath);
const changed =
  created || env.READ_SECRET !== existing.READ_SECRET || env.WRITE_SECRET !== existing.WRITE_SECRET;

if (changed) {
  writeFileSync(envPath, serializeEnv(env), { mode: 0o600 });
  console.info(
    `zyke-sync self-host: ${created ? 'created' : 'updated'} .env with generated secrets`,
  );
} else {
  console.info('zyke-sync self-host: .env already has secrets, leaving them untouched');
}

// Ensure the data dir exists for file-backed libsql databases (e.g. `file:./data/sync.db`).
const fileMatch = /^file:(.*)$/.exec(env.DATABASE_URL);
if (fileMatch) {
  const dbPath = resolve(root, fileMatch[1]);
  mkdirSync(dirname(dbPath), { recursive: true });
}

console.info('zyke-sync self-host: running migrations...');
sh('npx zyke-sync-migrate');

console.info('zyke-sync self-host: startup complete. Run `npm run start` to launch.');
