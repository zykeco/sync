import { Type, type Static } from '@sinclair/typebox';

import { type Collection } from './collections.js';

/**
 * Data sharing: which kinds of synced data the user shares with a sync server,
 * and which of them a reader (an API key, an MCP connection) may see.
 *
 * The unit is a **group**, a kind of data a person recognises ("Sleep",
 * "Stress"). Every collection, every metric key and every embedded field
 * belongs to exactly one group, or to none: a metric key this package does not
 * know (a legacy key, a metric added later) has no group and is shared only
 * while the user shares everything.
 *
 * The rules below are data ({@link SHARING_RULES}): the servers render them as
 * SQL and as payload projections, and the mobile app keeps a copy of the same
 * JSON (`sharingRulesJson()`), checked by a test on both sides.
 */

/** Every group, in display order. `basics` is always shared. */
export const SHARING_GROUPS = [
  'basics',
  'scores',
  'heart',
  'heart_rate_minute',
  'sleep',
  'stress',
  'activity',
  'body',
  'logs',
  'assessment',
] as const;

export type SharingGroup = (typeof SHARING_GROUPS)[number];

/** The groups a user can turn off. */
export const OPTIONAL_SHARING_GROUPS = SHARING_GROUPS.filter(
  (g): g is Exclude<SharingGroup, 'basics'> => g !== 'basics',
);

const GROUP_SET: ReadonlySet<string> = new Set(SHARING_GROUPS);

export function isSharingGroup(value: unknown): value is SharingGroup {
  return typeof value === 'string' && GROUP_SET.has(value);
}

// ── manifest and policy ──────────────────────────────────────────────────────

/**
 * What the user shares. `all` also shares groups a later version adds;
 * `custom` shares exactly the listed groups plus `basics` (a group added later
 * is not shared until the user turns it on).
 *
 * On the wire `groups` is a plain string list, so an older server or app keeps
 * a manifest that names a group it does not know; {@link readSharing} drops
 * those names when it reads one.
 */
export const SharingManifestSchema = Type.Union([
  Type.Object({ v: Type.Literal(1), mode: Type.Literal('all') }, { additionalProperties: false }),
  Type.Object(
    {
      v: Type.Literal(1),
      mode: Type.Literal('custom'),
      groups: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 64 }),
    },
    { additionalProperties: false },
  ),
]);

export type SharingManifest =
  | { v: 1; mode: 'all' }
  | { v: 1; mode: 'custom'; groups: readonly SharingGroup[] };

export const SHARE_EVERYTHING: SharingManifest = Object.freeze({
  v: 1,
  mode: 'all',
}) as SharingManifest;

/** The server's accepted policy. No stored policy reads as revision 0, everything shared. */
export const SharingPolicySchema = Type.Object(
  {
    manifest: SharingManifestSchema,
    revision: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export interface SharingPolicy {
  manifest: SharingManifest;
  revision: number;
}

export const DEFAULT_SHARING_POLICY: SharingPolicy = Object.freeze({
  manifest: SHARE_EVERYTHING,
  revision: 0,
}) as SharingPolicy;

/**
 * `PUT /api/v1/sync/sharing` (Zyke Cloud) and `PUT /v1/sync/sharing`
 * (self-hosted). `baseRevision` must be the stored revision, otherwise the
 * server answers `409 sharing_conflict` with the current policy.
 */
export const SharingPutBodySchema = Type.Object(
  {
    manifest: SharingManifestSchema,
    baseRevision: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export type SharingPutBody = Static<typeof SharingPutBodySchema>;

/** `409 sharing_conflict` answer body: the error plus the current policy. */
export const SHARING_CONFLICT_CODE = 'sharing_conflict';

/**
 * Narrows anything to a manifest, or `null` when it is not one. Unknown group
 * names in a `custom` manifest are dropped, `basics` is implied and never
 * listed, and duplicates are removed (in {@link SHARING_GROUPS} order).
 * Never throws.
 */
export function readSharing(value: unknown): SharingManifest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.v !== 1) return null;
  if (v.mode === 'all') return SHARE_EVERYTHING;
  if (v.mode !== 'custom' || !Array.isArray(v.groups)) return null;
  const listed = new Set(v.groups.filter((g) => typeof g === 'string'));
  return { v: 1, mode: 'custom', groups: OPTIONAL_SHARING_GROUPS.filter((g) => listed.has(g)) };
}

/** Narrows a stored or received policy; `null` when it is not one. */
export function readSharingPolicy(value: unknown): SharingPolicy | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const manifest = readSharing(v.manifest);
  const revision = v.revision;
  if (!manifest || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    return null;
  return { manifest, revision };
}

/** The groups a manifest shares, `basics` included. `all` lists every known group. */
export function sharedGroups(manifest: SharingManifest): SharingGroup[] {
  if (manifest.mode === 'all') return [...SHARING_GROUPS];
  const set = new Set<SharingGroup>(['basics', ...manifest.groups]);
  return SHARING_GROUPS.filter((g) => set.has(g));
}

/**
 * The manifest that shares only what both share: used by a self-hosted
 * reconciliation, which may only ever narrow.
 */
export function intersectManifests(a: SharingManifest, b: SharingManifest): SharingManifest {
  if (a.mode === 'all') return b;
  if (b.mode === 'all') return a;
  const other = new Set(b.groups);
  return { v: 1, mode: 'custom', groups: a.groups.filter((g) => other.has(g)) };
}

/** Whether `next` shares something `prev` does not (a widening needs the user's own decision). */
export function widens(prev: SharingManifest, next: SharingManifest): boolean {
  if (prev.mode === 'all') return false;
  if (next.mode === 'all') return true;
  const before = new Set(prev.groups);
  return next.groups.some((g) => !before.has(g));
}

export function sameManifest(a: SharingManifest, b: SharingManifest): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === 'all' || b.mode === 'all') return true;
  const x = sharedGroups(a);
  const y = sharedGroups(b);
  return x.length === y.length && x.every((g, i) => g === y[i]);
}

// ── access: what one reader may see ──────────────────────────────────────────

/**
 * What a reader may see. `all: true` sees every group and the records that
 * have none (unknown metric keys); otherwise only the listed groups, always
 * with `basics`.
 */
export type GroupAccess = { all: true } | { all: false; groups: ReadonlySet<SharingGroup> };

export const FULL_ACCESS: GroupAccess = Object.freeze({ all: true }) as GroupAccess;

export function accessOfManifest(manifest: SharingManifest): GroupAccess {
  if (manifest.mode === 'all') return FULL_ACCESS;
  return { all: false, groups: new Set(sharedGroups(manifest)) };
}

/** Access from a list of groups (a scoped key or connection); `basics` is implied. */
export function accessOfGroups(groups: Iterable<SharingGroup>): GroupAccess {
  return { all: false, groups: new Set<SharingGroup>(['basics', ...groups]) };
}

/** What two restrictions leave together: the stored manifest and a reader's scopes. */
export function intersectAccess(a: GroupAccess, b: GroupAccess): GroupAccess {
  if (a.all) return b;
  if (b.all) return a;
  return { all: false, groups: new Set([...a.groups].filter((g) => b.groups.has(g))) };
}

/** Whether a record or field of `group` passes. A record without a group passes only full access. */
export function allowsGroup(access: GroupAccess, group: SharingGroup | null): boolean {
  if (access.all) return true;
  return group !== null && access.groups.has(group);
}

/** The groups a reader with `access` may see, `basics` included, in display order. */
export function accessibleGroups(access: GroupAccess): SharingGroup[] {
  return access.all ? [...SHARING_GROUPS] : SHARING_GROUPS.filter((g) => access.groups.has(g));
}

// ── rules ────────────────────────────────────────────────────────────────────

/** Fields of one record that belong to another group than the record itself. */
export interface EmbeddedRule {
  group: SharingGroup;
  /** Payload fields set to `null` when the group is withheld. */
  fields: readonly string[];
  /** The record's attachment belongs to this group (set to `null` when withheld). */
  attachment?: boolean;
}

/**
 * How a collection's records map to groups: one group for the whole
 * collection, or per record by its metric key (`daily_metrics`,
 * `weekly_metrics`).
 */
export type CollectionRule =
  | { group: SharingGroup; embedded?: readonly EmbeddedRule[] }
  | { byMetricKey: true; embedded?: readonly EmbeddedRule[] };

/** Metric keys to groups: exact keys first, then the first matching prefix. */
export interface MetricKeyRules {
  keys: Readonly<Record<string, SharingGroup>>;
  prefixes: readonly (readonly [prefix: string, group: SharingGroup])[];
  /** Suffixes of baseline records (`hrv_rmssd_7d`), stripped before the lookup. */
  baselineSuffixes: readonly string[];
}

export interface SharingRules {
  version: 1;
  collections: Readonly<Record<Collection, CollectionRule>>;
  metricKeys: MetricKeyRules;
}

export const SHARING_RULES: SharingRules = {
  version: 1,
  collections: {
    user_profile: {
      group: 'basics',
      embedded: [{ group: 'logs', fields: ['customLogDefinitions', 'favoriteLogDefinitions'] }],
    },
    user_timezones: { group: 'basics' },
    daily_metrics: { byMetricKey: true },
    weekly_metrics: { byMetricKey: true },
    sleep_sessions: {
      group: 'sleep',
      embedded: [
        { group: 'stress', fields: ['sleepMeanStress', 'sleepStressBurden'] },
        {
          group: 'scores',
          fields: [
            'sleepScore',
            'sleepScoreConfidence',
            'sleepScoreActiveComponents',
            'sleepScoreValidNights',
          ],
        },
      ],
    },
    activities: {
      group: 'activity',
      embedded: [
        { group: 'scores', fields: ['cardioLoad', 'movementLoad', 'loadScore'] },
        { group: 'heart_rate_minute', fields: [], attachment: true },
      ],
    },
    daily_stress_burden: { group: 'stress' },
    heart_rate_minute: { group: 'heart_rate_minute' },
    hr_zone_history: { group: 'heart' },
    instant_metrics: { group: 'body' },
    spo2_readings: { group: 'body' },
    vo2max_calibrations: { group: 'heart' },
    body_state_events: { group: 'body' },
    log_entries: { group: 'logs' },
    log_types: { group: 'logs' },
    assessment_snapshots: { group: 'assessment' },
    assessment_metrics: { group: 'assessment' },
  },
  metricKeys: {
    keys: {
      ready_score: 'scores',
      sleep_score: 'scores',
      load_score: 'scores',
      sleep_stress: 'stress',
      hrv: 'heart',
      hrv_rmssd: 'heart',
      hrv_sdnn: 'heart',
      rhr: 'heart',
      lhr: 'heart',
      avg_sleep_hr: 'heart',
      avg_hr: 'heart',
      hr_max: 'heart',
      hr_min: 'heart',
      vo2max: 'heart',
      steps: 'activity',
      distance_m: 'activity',
      calories: 'activity',
      active_calories: 'activity',
      active_minutes: 'activity',
      intense_minutes: 'activity',
      avg_met: 'activity',
      hr_zones: 'activity',
      body_snapshot: 'body',
      respiratory_rate: 'body',
      skin_temp: 'body',
      spo2: 'body',
      spo2_low: 'body',
      spo2_day_avg: 'body',
      spo2_day_min: 'body',
      spo2_day_max: 'body',
      mood: 'logs',
    },
    prefixes: [
      ['load_', 'scores'],
      // The old app's and early new-app rows of the Load parts (`body_load_score`).
      ['body_load_', 'scores'],
      ['sleep_', 'sleep'],
      ['stress_', 'stress'],
      ['hr_zone_', 'activity'],
    ],
    baselineSuffixes: ['_7d', '_30d', '_90d'],
  },
};

/** The rules as plain JSON, for the mobile app's copy and its parity test. */
export function sharingRulesJson(rules: SharingRules = SHARING_RULES): string {
  return `${JSON.stringify(rules, null, 2)}\n`;
}

/** The metric key without a baseline suffix (`hrv_rmssd_7d` → `hrv_rmssd`). */
export function baseMetricKey(key: string, rules: SharingRules = SHARING_RULES): string {
  for (const suffix of rules.metricKeys.baselineSuffixes) {
    if (key.length > suffix.length && key.endsWith(suffix)) return key.slice(0, -suffix.length);
  }
  return key;
}

/** The group of a daily or weekly metric key (baselines included), or `null` for an unknown key. */
export function metricKeyGroup(
  key: string,
  rules: SharingRules = SHARING_RULES,
): SharingGroup | null {
  const base = baseMetricKey(key, rules);
  const exact = rules.metricKeys.keys[base];
  if (exact) return exact;
  for (const [prefix, group] of rules.metricKeys.prefixes) {
    if (base.startsWith(prefix)) return group;
  }
  return null;
}

/**
 * The metric key a daily or weekly record id names (`hrv_rmssd_7d:2026-12-01`
 * → `hrv_rmssd_7d`), or `null` for an id that names none (an integer id of the
 * deprecated app). Deletions carry no payload, so the id is all there is.
 */
export function metricKeyOfRecordId(id: string | number | bigint): string | null {
  if (typeof id !== 'string') return null;
  const at = id.lastIndexOf(':');
  return at > 0 ? id.slice(0, at) : null;
}

/**
 * The group of one record: from its collection, or from its metric key
 * (payload `metricKey`, else the id). `null` when nothing names a group.
 */
export function groupOfRecord(
  collection: string,
  id: string | number | bigint,
  payload: unknown,
  rules: SharingRules = SHARING_RULES,
): SharingGroup | null {
  const rule = (rules.collections as Record<string, CollectionRule | undefined>)[collection];
  if (!rule) return null;
  if ('group' in rule) return rule.group;
  const fromPayload =
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as Record<string, unknown>).metricKey === 'string'
      ? ((payload as Record<string, unknown>).metricKey as string)
      : null;
  const key = fromPayload ?? metricKeyOfRecordId(id);
  return key === null ? null : metricKeyGroup(key, rules);
}

/** A record as the sharing rules see it. */
export interface ShareableRecord<P = unknown, A = unknown> {
  payload: P;
  attachment?: A | null;
}

/**
 * The record as a reader with `access` may see it: `null` when its whole group
 * is withheld, otherwise a copy with the withheld embedded fields (and the
 * attachment, when its group is withheld) set to `null`. Returns the input
 * object itself when nothing is withheld, so callers can cheaply detect "no
 * change" by identity. Never throws.
 */
export function applySharing<R extends ShareableRecord>(
  collection: string,
  id: string | number | bigint,
  record: R,
  access: GroupAccess,
  rules: SharingRules = SHARING_RULES,
): R | null {
  if (!allowsGroup(access, groupOfRecord(collection, id, record.payload, rules))) return null;
  if (access.all) return record;
  const rule = (rules.collections as Record<string, CollectionRule | undefined>)[collection];
  const embedded = rule?.embedded ?? [];
  let out: R = record;
  for (const part of embedded) {
    if (allowsGroup(access, part.group)) continue;
    const payload = out.payload;
    if (
      part.fields.length > 0 &&
      typeof payload === 'object' &&
      payload !== null &&
      !Array.isArray(payload)
    ) {
      const source = payload as Record<string, unknown>;
      if (part.fields.some((f) => source[f] !== undefined && source[f] !== null)) {
        const next: Record<string, unknown> = { ...source };
        for (const f of part.fields) if (f in next) next[f] = null;
        out = { ...out, payload: next };
      }
    }
    if (part.attachment && out.attachment !== undefined && out.attachment !== null) {
      out = { ...out, attachment: null };
    }
  }
  return out;
}

/** The groups whose data a record of `collection` can carry: its own (or every metric group) and the embedded ones. */
export function groupsInCollection(
  collection: Collection,
  rules: SharingRules = SHARING_RULES,
): SharingGroup[] {
  const rule = rules.collections[collection];
  const set = new Set<SharingGroup>();
  if ('group' in rule) set.add(rule.group);
  else {
    for (const g of Object.values(rules.metricKeys.keys)) set.add(g);
    for (const [, g] of rules.metricKeys.prefixes) set.add(g);
  }
  for (const part of rule.embedded ?? []) set.add(part.group);
  return SHARING_GROUPS.filter((g) => set.has(g));
}

/** Collections whose records must be rendered again when `group` becomes shared (whole or embedded). */
export function collectionsTouchingGroup(
  group: SharingGroup,
  rules: SharingRules = SHARING_RULES,
): Collection[] {
  return (Object.keys(rules.collections) as Collection[]).filter((c) =>
    groupsInCollection(c, rules).includes(group),
  );
}
