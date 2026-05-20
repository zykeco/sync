#!/usr/bin/env node
import { execSync } from 'node:child_process';

const cwd = process.cwd();

function sh(cmd: string): void {
  execSync(cmd, { cwd, stdio: 'inherit' });
}

function parseTarget(argv: string[]): string {
  // Supports `npm run upgrade -- --to <version>` or `--to=<version>`.
  const i = argv.indexOf('--to');
  if (i >= 0 && argv[i + 1]) return argv[i + 1]!;
  const flag = argv.find((a) => a.startsWith('--to='));
  if (flag) return flag.slice('--to='.length);
  return 'latest';
}

const target = parseTarget(process.argv.slice(2));
console.info(`zyke-sync: upgrading @zykeco/sync-server to ${target}...`);
sh(`npm install @zykeco/sync-server@${target}`);

console.info('zyke-sync: running migrations...');
sh('npx zyke-sync-migrate');

console.info('zyke-sync: upgrade complete.');
