#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { updateEnvFile } from './env-file.js';

const cwd = process.cwd();
const envPath = resolve(cwd, '.env');

function sh(cmd: string): void {
  execSync(cmd, { cwd, stdio: 'inherit' });
}

function genSecret(): string {
  return randomBytes(32).toString('hex');
}

console.info('zyke-sync: installing dependencies...');
sh('npm install');

// Fill in only the keys this CLI owns; every other line (`API_KEYS`, `MCP_*`,
// comments) is kept as it is.
const created = !existsSync(envPath);
const update = updateEnvFile(created ? null : readFileSync(envPath, 'utf8'), genSecret);
const env = update.values;

if (update.changed) {
  writeFileSync(envPath, update.text, { mode: 0o600 });
  console.info(
    created
      ? 'zyke-sync: created .env with generated secrets'
      : `zyke-sync: updated .env (filled in ${update.filled.join(', ')})`,
  );
} else {
  console.info('zyke-sync: .env already has secrets, leaving it untouched');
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
