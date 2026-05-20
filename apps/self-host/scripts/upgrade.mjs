#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

function sh(cmd) {
  execSync(cmd, { cwd: root, stdio: 'inherit' });
}

function parseTarget(argv) {
  // Supports `npm run upgrade -- --to <version>` or `npm run upgrade -- --to=<version>`.
  let i = argv.indexOf('--to');
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  const flag = argv.find((a) => a.startsWith('--to='));
  if (flag) return flag.slice('--to='.length);
  return 'latest';
}

const target = parseTarget(process.argv.slice(2));
console.info(`zyke-sync self-host: upgrading @zykeco/sync-server to ${target}...`);
sh(`npm install @zykeco/sync-server@${target}`);

console.info('zyke-sync self-host: running migrations...');
sh('npx zyke-sync-migrate');

console.info('zyke-sync self-host: upgrade complete.');
