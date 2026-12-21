import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parse } from 'dotenv';

import { updateEnvFile } from '../src/env-file.js';

/** A deterministic secret generator: s1, s2, … */
function secrets(): () => string {
  let n = 0;
  return () => `s${++n}`;
}

describe('updateEnvFile (zyke-sync-startup)', () => {
  it('creates the four keys when there is no file', () => {
    const update = updateEnvFile(null, secrets());
    assert.equal(
      update.text,
      'PORT=3000\nDATABASE_URL=file:./data/sync.db\nREAD_SECRET=s1\nWRITE_SECRET=s2\n',
    );
    assert.equal(update.changed, true);
    assert.deepEqual(update.filled, ['PORT', 'DATABASE_URL', 'READ_SECRET', 'WRITE_SECRET']);
    assert.equal(update.values.DATABASE_URL, 'file:./data/sync.db');
  });

  it('keeps API_KEYS, MCP settings, comments and order untouched', () => {
    const existing = [
      '# my server',
      'PORT=8080',
      'API_KEYS=grafana:' + 'a'.repeat(32) + ',backup:' + 'b'.repeat(40),
      '',
      'MCP_CLIENT_ID=me',
      'DATABASE_URL=file:/srv/zyke/sync.db',
      'READ_SECRET=r',
      'WRITE_SECRET=w',
      'REST_API_ENABLED=true',
      '',
    ].join('\n');
    const update = updateEnvFile(existing, secrets());
    assert.equal(update.changed, false);
    assert.equal(update.text, existing);
    assert.deepEqual(update.filled, []);
  });

  it('adds only what is missing and keeps every other line', () => {
    const existing = '# keys\nAPI_KEYS=grafana:' + 'a'.repeat(32) + '\nMCP_ENABLED=false';
    const update = updateEnvFile(existing, secrets());
    assert.equal(
      update.text,
      [
        '# keys',
        'API_KEYS=grafana:' + 'a'.repeat(32),
        'MCP_ENABLED=false',
        'PORT=3000',
        'DATABASE_URL=file:./data/sync.db',
        'READ_SECRET=s1',
        'WRITE_SECRET=s2',
        '',
      ].join('\n'),
    );
    assert.equal(update.changed, true);
    assert.equal(update.values.API_KEYS, 'grafana:' + 'a'.repeat(32));
  });

  it('keeps the groups of a scoped API_KEYS entry while filling in the secrets', () => {
    const keys = 'coach:' + 'c'.repeat(40) + ':sleep|activity,grafana:' + 'a'.repeat(32);
    const update = updateEnvFile(`API_KEYS=${keys}\nREAD_SECRET=\n`, secrets());
    assert.equal(update.changed, true);
    assert.equal(update.values.API_KEYS, keys);
    assert.ok(update.text.startsWith(`API_KEYS=${keys}\n`), update.text);
    assert.equal(parse(update.text).API_KEYS, keys);
  });

  it('fills an empty secret on its own line instead of adding a second one', () => {
    const existing =
      'READ_SECRET=\nAPI_KEYS=x:' + 'c'.repeat(32) + '\nWRITE_SECRET=""\nPORT=3000\n';
    const update = updateEnvFile(existing, secrets());
    assert.equal(
      update.text,
      'READ_SECRET=s1\nAPI_KEYS=x:' +
        'c'.repeat(32) +
        '\nWRITE_SECRET=s2\nPORT=3000\nDATABASE_URL=file:./data/sync.db\n',
    );
    assert.deepEqual(update.filled, ['DATABASE_URL', 'READ_SECRET', 'WRITE_SECRET']);
  });

  it('never replaces an existing secret or an empty PORT', () => {
    const existing = 'PORT=\nDATABASE_URL=libsql://x\nREAD_SECRET=keep-r\nWRITE_SECRET=keep-w\n';
    const update = updateEnvFile(existing, secrets());
    assert.equal(update.changed, false);
    assert.equal(update.values.READ_SECRET, 'keep-r');
    assert.equal(update.values.WRITE_SECRET, 'keep-w');
  });

  it('keeps Windows line endings', () => {
    const update = updateEnvFile(
      'API_KEYS=k:' + 'd'.repeat(32) + '\r\nREAD_SECRET=r\r\n',
      secrets(),
    );
    assert.equal(
      update.text,
      'API_KEYS=k:' +
        'd'.repeat(32) +
        '\r\nREAD_SECRET=r\r\nPORT=3000\r\nDATABASE_URL=file:./data/sync.db\r\nWRITE_SECRET=s1\r\n',
    );
  });

  it('recognises an exported key', () => {
    const update = updateEnvFile(
      'export PORT=1\nexport DATABASE_URL=file:a.db\nexport READ_SECRET=\nWRITE_SECRET=w\n',
      secrets(),
    );
    assert.equal(
      update.text,
      'export PORT=1\nexport DATABASE_URL=file:a.db\nREAD_SECRET=s1\nWRITE_SECRET=w\n',
    );
  });

  it('keeps an unrelated multiline value that contains an owned key, and fills the real one', () => {
    const cert = '"-----BEGIN-----\nREAD_SECRET=not-an-assignment\nWRITE_SECRET=\n-----END-----"';
    const existing = `PORT=3000\nDATABASE_URL=file:a.db\nCERT=${cert}\nREAD_SECRET=\nWRITE_SECRET=w\n`;
    const update = updateEnvFile(existing, secrets());
    assert.equal(
      update.text,
      `PORT=3000\nDATABASE_URL=file:a.db\nCERT=${cert}\nREAD_SECRET=s1\nWRITE_SECRET=w\n`,
    );
    assert.equal(update.values.CERT, cert.slice(1, -1));
    assert.equal(update.values.READ_SECRET, 's1');
    assert.equal(update.values.WRITE_SECRET, 'w');
  });

  it('appends when the only assignment of a missing key is inside a multiline value', () => {
    const block = "'line one\nREAD_SECRET=inside\nline three'";
    const existing = `NOTE=${block}\nPORT=1\nDATABASE_URL=file:a.db\nWRITE_SECRET=w\n`;
    const update = updateEnvFile(existing, secrets());
    assert.equal(update.text, `${existing}READ_SECRET=s1\n`);
    assert.equal(update.values.NOTE, block.slice(1, -1));
    assert.equal(update.values.READ_SECRET, 's1');
  });

  it('appends instead of replacing an empty secret whose quote opens a multiline value', () => {
    const existing =
      'PORT=1\nDATABASE_URL=file:a.db\nWRITE_SECRET=w\nREAD_SECRET="\nREAD_SECRET=x"\n';
    const update = updateEnvFile(existing, secrets());
    // dotenv reads READ_SECRET as the two-line quoted value: it is set, nothing to fill.
    assert.equal(update.changed, false);
    assert.equal(update.text, existing);
  });

  it('appends when a multiline quote opens on the line after KEY= and an inner line looks owned', () => {
    // dotenv reads NOTE as "line one\nREAD_SECRET=inner": the quote opens on the next line.
    // READ_SECRET is set nowhere else, so the inner line is the only one that looks like it.
    const existing =
      'PORT=1\nDATABASE_URL=file:a.db\nWRITE_SECRET=w\nNOTE=\n"line one\nREAD_SECRET=inner"\n';
    const before = parse(existing);
    assert.equal(before.NOTE, 'line one\nREAD_SECRET=inner');
    assert.equal(before.READ_SECRET, undefined);

    const update = updateEnvFile(existing, secrets());
    assert.equal(update.values.NOTE, 'line one\nREAD_SECRET=inner');
    assert.equal(update.values.READ_SECRET, 's1');
    assert.equal(update.values.WRITE_SECRET, 'w');
    assert.ok(update.text.startsWith(existing.replace(/\n$/, '')));
    assert.deepEqual(Object.keys(update.values).sort(), [
      'DATABASE_URL',
      'NOTE',
      'PORT',
      'READ_SECRET',
      'WRITE_SECRET',
    ]);
  });
});
