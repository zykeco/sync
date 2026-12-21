import {
  accessOfManifest,
  allowsGroup,
  applySharing,
  SHARING_RULES,
  type CollectionRule,
  type GroupAccess,
  type RecordWrite,
  type SharingGroup,
  type SharingManifest,
  type SharingRules,
} from '@zykeco/sync-protocol';

/**
 * Data sharing on a `records` store: the sharing rules of
 * `@zykeco/sync-protocol` rendered as SQL (read conditions, the enforcement of
 * a policy change) and applied to incoming writes.
 *
 * Every SQL text here is built from the rules alone: collection names, metric
 * keys, prefixes and field names are checked against a strict character set
 * and inlined as literals, so a condition carries no bound arguments and can
 * be repeated in several arms of one query.
 */

/** A SQL fragment with its bound arguments. */
export interface SharingSql {
  sql: string;
  args: (string | number)[];
}

/** Column expressions of the `records` (or `record_tombstones`) table a condition reads. */
export interface SharingColumns {
  /** Default `collection`; `+collection` keeps the term out of index selection. */
  collection?: string;
  /** Default `id`. */
  id?: string;
  /** Default `payload`; pass `NULL` for a table without one (tombstones): the id decides alone. */
  payload?: string;
  /**
   * A column that stores the metric key itself (`record_tombstones.metric_key`):
   * when not NULL it decides, `''` meaning the row named no key; when NULL
   * (a tombstone written before the column existed) the payload and the id
   * decide as without it. Default: none.
   */
  metricKey?: string;
}

const LITERAL = /^[a-z0-9_]+$/;
const FIELD = /^[A-Za-z0-9_]+$/;

function lit(value: string): string {
  if (!LITERAL.test(value)) throw new Error(`sharing rules: not a plain name: ${value}`);
  return `'${value}'`;
}

function field(name: string): string {
  if (!FIELD.test(name)) throw new Error(`sharing rules: not a plain field name: ${name}`);
  return name;
}

const inList = (values: readonly string[]): string => values.map(lit).join(', ');

function ruleOf(rules: SharingRules, collection: string): CollectionRule | undefined {
  return (rules.collections as Record<string, CollectionRule | undefined>)[collection];
}

/**
 * The metric key of a record as SQL: the payload's `metricKey` when it is
 * text, else the text id up to its last `:` (`hrv_rmssd_7d:2026-12-01`), else
 * NULL. Mirrors `groupOfRecord` and `metricKeyOfRecordId`. With
 * `cols.metricKey`, a stored key comes first (see {@link SharingColumns}).
 */
export function metricKeySql(cols: SharingColumns = {}): string {
  const id = cols.id ?? 'id';
  const payload = cols.payload ?? 'payload';
  // `rtrim(id, <id without colons>)` strips every trailing character that is
  // not a colon: what remains ends at the last colon.
  const head = `rtrim(${id}, replace(${id}, ':', ''))`;
  const fromId =
    `CASE WHEN typeof(${id}) = 'text' AND length(${head}) > 1 ` +
    `THEN substr(${head}, 1, length(${head}) - 1) END`;
  const derived =
    payload.trim().toUpperCase() === 'NULL'
      ? `(${fromId})`
      : `(CASE WHEN json_type(${payload}, '$.metricKey') = 'text' ` +
        `THEN json_extract(${payload}, '$.metricKey') ELSE ${fromId} END)`;
  if (cols.metricKey === undefined) return derived;
  const stored = cols.metricKey;
  return `(CASE WHEN ${stored} IS NULL THEN ${derived} ELSE nullif(${stored}, '') END)`;
}

/**
 * The group of a metric key expression as SQL (a group name or NULL for an
 * unknown key). Mirrors `metricKeyGroup`: one baseline suffix is stripped
 * (only from a key longer than the suffix), exact keys win over prefixes, and
 * the first matching prefix decides. Prefixes match with GLOB (`_` is literal
 * there, unlike LIKE).
 */
export function metricKeyGroupSql(keyExpr: string, rules: SharingRules = SHARING_RULES): string {
  const k = `(${keyExpr})`;
  const stripped = rules.metricKeys.baselineSuffixes.map((suffix) => {
    if (!LITERAL.test(suffix)) throw new Error(`sharing rules: not a plain suffix: ${suffix}`);
    return (
      `WHEN length(${k}) > ${suffix.length} AND ${k} GLOB '*${suffix}' ` +
      `THEN substr(${k}, 1, length(${k}) - ${suffix.length})`
    );
  });
  const base = stripped.length > 0 ? `(CASE ${stripped.join(' ')} ELSE ${k} END)` : k;
  const exact = Object.entries(rules.metricKeys.keys).map(
    ([key, group]) => `WHEN ${lit(key)} THEN ${lit(group)}`,
  );
  const prefixes = rules.metricKeys.prefixes.map(
    ([prefix, group]) => `WHEN b GLOB '${lit(prefix).slice(1, -1)}*' THEN ${lit(group)}`,
  );
  // The base key is computed once per row in a scalar subquery, not once per
  // branch of the CASE.
  return (
    `(SELECT CASE b ${exact.join(' ')} ELSE (CASE ${prefixes.join(' ')} END) END ` +
    `FROM (SELECT ${base} AS b))`
  );
}

/**
 * A SQL condition over `records` columns that keeps only the records `access`
 * allows (whole collections by their group, metric records by their key's
 * group), or `null` when `access` restricts nothing. A record no rule names a
 * group for (an unknown collection, an unknown metric key) passes only full
 * access, so the condition is false for it, never NULL.
 */
export function sharingRowCondition(
  access: GroupAccess,
  cols: SharingColumns = {},
  rules: SharingRules = SHARING_RULES,
): SharingSql | null {
  if (access.all) return null;
  const collection = cols.collection ?? 'collection';
  const whole: string[] = [];
  const byKey: string[] = [];
  for (const [name, rule] of Object.entries(rules.collections) as [string, CollectionRule][]) {
    if ('group' in rule) {
      if (allowsGroup(access, rule.group)) whole.push(name);
    } else {
      byKey.push(name);
    }
  }
  const groups = [...access.groups];
  const parts: string[] = [];
  if (whole.length > 0) parts.push(`${collection} IN (${inList(whole)})`);
  if (byKey.length > 0 && groups.length > 0) {
    parts.push(
      `(${collection} IN (${inList(byKey)}) AND ` +
        `coalesce(${metricKeyGroupSql(metricKeySql(cols), rules)} IN (${inList(groups)}), 0))`,
    );
  }
  return { sql: parts.length > 0 ? `(${parts.join(' OR ')})` : '0', args: [] };
}

/** What one collection loses under `access`: payload fields and whether the attachment goes. */
interface Withheld {
  collection: string;
  fields: string[];
  attachment: boolean;
}

function withheldEmbedded(access: GroupAccess, rules: SharingRules): Withheld[] {
  const out: Withheld[] = [];
  for (const [collection, rule] of Object.entries(rules.collections) as [
    string,
    CollectionRule,
  ][]) {
    const fields: string[] = [];
    let attachment = false;
    for (const part of rule.embedded ?? []) {
      if (allowsGroup(access, part.group)) continue;
      fields.push(...part.fields.map(field));
      if (part.attachment) attachment = true;
    }
    if (fields.length > 0 || attachment) out.push({ collection, fields, attachment });
  }
  return out;
}

/** The statement that sets one collection's withheld fields (and attachment) to null in place. */
function rewriteStatement(w: Withheld): string {
  const sets: string[] = [];
  if (w.fields.length > 0) {
    sets.push(
      `payload = json_replace(payload, ${w.fields.map((f) => `'$.${f}', NULL`).join(', ')})`,
    );
  }
  if (w.attachment) sets.push('attachment = NULL');
  const carries = [
    ...w.fields.map((f) => `json_extract(payload, '$.${f}') IS NOT NULL`),
    ...(w.attachment ? ['attachment IS NOT NULL'] : []),
  ];
  return (
    `UPDATE records SET ${sets.join(', ')} ` +
    `WHERE collection = ${lit(w.collection)} AND (${carries.join(' OR ')})`
  );
}

/** A statement as libsql's `batch` takes it. */
export interface SharingStatement {
  sql: string;
  args: (string | number)[];
}

/**
 * What {@link enforceSharing} needs from a store: a libsql-style `batch` that
 * runs its statements in one write transaction and reports `rowsAffected` per
 * statement. A `@libsql/client` `Client` satisfies it as is.
 */
export interface SharingWriteClient {
  batch(
    statements: SharingStatement[],
    mode: 'write',
  ): Promise<ArrayLike<{ rowsAffected: number }>>;
}

/** The statements of {@link enforceSharing}: deletions first, then one rewrite per collection. */
export function enforceSharingStatements(
  manifest: SharingManifest,
  rules: SharingRules = SHARING_RULES,
): { deletes: SharingStatement[]; rewrites: SharingStatement[] } {
  const access = accessOfManifest(manifest);
  const keep = sharingRowCondition(access, {}, rules);
  if (!keep) return { deletes: [], rewrites: [] };
  return {
    // coalesce: a condition that came out NULL must delete, never keep.
    deletes: [{ sql: `DELETE FROM records WHERE coalesce(${keep.sql}, 0) = 0`, args: keep.args }],
    rewrites: withheldEmbedded(access, rules).map((w) => ({ sql: rewriteStatement(w), args: [] })),
  };
}

/**
 * Enforces a sharing manifest on a whole store, in one write transaction:
 * deletes every record whose group the manifest withholds (the change feed
 * triggers write the tombstones) and sets every withheld embedded field, and a
 * withheld attachment, to null in place. `updated_at` is never touched, so a
 * later client write still wins and the change feed's update trigger reports
 * the rewrite. Full enforcement, not a diff: running it twice, or on a store
 * that never saw the previous manifest, gives the same store, and the second
 * run changes nothing (`{ deleted: 0, rewritten: 0 }`).
 */
export async function enforceSharing(
  client: SharingWriteClient,
  manifest: SharingManifest,
  rules: SharingRules = SHARING_RULES,
): Promise<{ deleted: number; rewritten: number }> {
  const { deletes, rewrites } = enforceSharingStatements(manifest, rules);
  if (deletes.length === 0 && rewrites.length === 0) return { deleted: 0, rewritten: 0 };
  const results = Array.from(await client.batch([...deletes, ...rewrites], 'write'));
  const sum = (from: number, to: number) =>
    results.slice(from, to).reduce((n, r) => n + Number(r.rowsAffected ?? 0), 0);
  return {
    deleted: sum(0, deletes.length),
    rewritten: sum(deletes.length, deletes.length + rewrites.length),
  };
}

/**
 * Write-time sharing: a batch of one collection as the server may store it.
 * Rows whose whole group is withheld are dropped; rows carrying withheld
 * embedded fields (or a withheld attachment) are kept with those set to null.
 * `filtered` counts the dropped and the stripped rows. Rows the manifest
 * allows as they are come back as the same objects.
 */
export function filterBatchForSharing(
  collection: string,
  rows: readonly RecordWrite[],
  manifest: SharingManifest,
  rules: SharingRules = SHARING_RULES,
): { rows: RecordWrite[]; filtered: number } {
  const access = accessOfManifest(manifest);
  if (access.all) return { rows: [...rows], filtered: 0 };
  const out: RecordWrite[] = [];
  let filtered = 0;
  for (const row of rows) {
    const shared = applySharing(collection, row.id, row, access, rules);
    if (shared === null) {
      filtered++;
      continue;
    }
    if (shared !== row) filtered++;
    out.push(shared);
  }
  return { rows: out, filtered };
}

/** The group of each whole-group collection, for callers that branch on one collection. */
export function collectionGroup(
  collection: string,
  rules: SharingRules = SHARING_RULES,
): SharingGroup | null {
  const rule = ruleOf(rules, collection);
  return rule && 'group' in rule ? rule.group : null;
}
