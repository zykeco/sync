import { enforceSharingStatements } from '@zykeco/server-core';
import {
  DEFAULT_SHARING_POLICY,
  readSharingPolicy,
  type SharingPolicy,
} from '@zykeco/sync-protocol';

import type { Db } from '../db/client.js';

/**
 * The `store_meta` key of the server's sharing policy: JSON text
 * `{ manifest, revision }`. `store_meta` is outside `records`, so a wipe (every
 * new binding) keeps it. `value` is declared integer, but SQLite keeps text
 * that does not look like a number as text, so the JSON survives as written;
 * it is only ever read and written here, with raw SQL on this key.
 */
export const STORE_META_SHARING = 'sharing';

const READ_SQL = `SELECT value FROM store_meta WHERE key = '${STORE_META_SHARING}'`;
const WRITE_SQL =
  `INSERT INTO store_meta (key, value) VALUES ('${STORE_META_SHARING}', ?) ` +
  'ON CONFLICT (key) DO UPDATE SET value = excluded.value';

/**
 * The stored sharing policy; everything shared at revision 0 when none is
 * stored. A stored value that is not a policy fails the read (never read as
 * "everything shared", which could widen what the user chose).
 */
export async function readSharingPolicyOf(db: Db): Promise<SharingPolicy> {
  const result = await db.$client.execute(READ_SQL);
  const value = result.rows[0]?.value;
  if (value === undefined || value === null) return DEFAULT_SHARING_POLICY;
  const policy = typeof value === 'string' ? readSharingPolicy(parseJson(value)) : null;
  if (!policy) throw new Error(`store_meta ${STORE_META_SHARING} does not hold a sharing policy`);
  return policy;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Stores `policy` and enforces its manifest on the whole store, in ONE write
 * batch: the policy row, then `enforceSharingStatements` of
 * `@zykeco/server-core` (withheld records deleted, the change feed triggers
 * writing their tombstones; withheld embedded fields and attachments set to
 * null in place). Policy and data live in the one SQLite file, so the change
 * commits whole or not at all: no fence, nothing to recover after a crash.
 * Full enforcement, not a diff, so it also removes what reached the server
 * before it enforced anything.
 */
export async function storeSharingPolicy(db: Db, policy: SharingPolicy): Promise<void> {
  const { deletes, rewrites } = enforceSharingStatements(policy.manifest);
  await db.$client.batch(
    [
      { sql: WRITE_SQL, args: [JSON.stringify(policy)] },
      ...deletes.map((s) => ({ sql: s.sql, args: s.args })),
      ...rewrites.map((s) => ({ sql: s.sql, args: s.args })),
    ],
    'write',
  );
}
