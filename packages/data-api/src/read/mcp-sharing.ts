import {
  allowsGroup,
  groupsInCollection,
  SHARING_GROUPS,
  sharedGroups,
  type Collection,
  type GroupAccess,
  type SharingGroup,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import { readableCollections } from './sharing.js';

/**
 * Data sharing for the MCP servers: which tool reads which groups, which
 * tools a connection sees, and what its instructions say about the rest.
 */

const metricGroups = (collection: Collection): readonly SharingGroup[] =>
  groupsInCollection(collection);

/**
 * The groups each MCP tool reads, by the tool names both servers use. A tool
 * is listed under the group of its records, never under the groups embedded in
 * them: `list_sleep_sessions` reads `sleep` (a reader without `stress` gets
 * the sessions without their stress values). The metric tools read every
 * group a metric key belongs to; `query_collection` reads any collection.
 */
export const MCP_TOOL_GROUPS: Readonly<Record<string, readonly SharingGroup[]>> = Object.freeze({
  query_collection: SHARING_GROUPS,
  list_user_timezones: ['basics'],
  get_user_profile: ['basics'],
  get_user_preferences: ['basics'],
  list_daily_metrics: metricGroups('daily_metrics'),
  list_weekly_metrics: metricGroups('weekly_metrics'),
  list_daily_stress_burden: ['stress'],
  list_heart_rate_minute: ['heart_rate_minute'],
  list_spo2_readings: ['body'],
  list_sleep_sessions: ['sleep'],
  list_hr_zone_history: ['heart'],
  list_activities: ['activity'],
  get_activity: ['activity'],
  list_log_entries: ['logs'],
  list_assessments: ['assessment'],
});

/**
 * Whether a connection with `access` sees the tool in `tools/list`: when it
 * may read at least one of the tool's groups. Tools that read only `basics`
 * are always visible (every data scope implies `basics`), and so is a tool
 * this table does not name (not a data tool).
 */
export function mcpToolVisible(name: string, access: GroupAccess): boolean {
  const groups = Object.hasOwn(MCP_TOOL_GROUPS, name) ? MCP_TOOL_GROUPS[name] : undefined;
  if (!groups) return true;
  return groups.some((g) => allowsGroup(access, g));
}

/**
 * The collections `query_collection` accepts for a connection with `access`:
 * for the `collection` enum of the tool's input schema. A metric collection
 * is listed while at least one of its key groups is readable.
 */
export function mcpQueryCollections(access: GroupAccess): Collection[] {
  return readableCollections(access);
}

const GROUP_LABELS: Record<SharingGroup, string> = {
  basics: 'basics (profile, units, time zones)',
  scores: 'scores (Ready Score, Sleep Score, Load)',
  heart: 'heart (resting heart rate, HRV, VO2max, heart rate zones)',
  heart_rate_minute: 'heart rate per minute',
  sleep: 'sleep',
  stress: 'stress',
  activity: 'activity (steps, calories, workouts)',
  body: 'body (measurements, respiratory rate, skin temperature, SpO2, body states)',
  logs: 'Daily Log',
  assessment: 'weekly Assessment',
};

const list = (groups: readonly SharingGroup[]): string =>
  groups.map((g) => GROUP_LABELS[g]).join('; ');

/**
 * The part of a connection's instructions about data sharing, or `null` when
 * the connection may read everything. Names the groups it may read, those the
 * user does not share and those shared but not granted to this connection,
 * and tells the agent to say so rather than report missing data.
 */
export function renderSharingInstructions(
  manifest: SharingManifest,
  access: GroupAccess,
): string | null {
  const shared = new Set(sharedGroups(manifest));
  const readable = SHARING_GROUPS.filter((g) => shared.has(g) && allowsGroup(access, g));
  const notShared = SHARING_GROUPS.filter((g) => !shared.has(g));
  const notGranted = SHARING_GROUPS.filter((g) => shared.has(g) && !allowsGroup(access, g));
  if (notShared.length === 0 && notGranted.length === 0) return null;
  const lines = [
    'Data sharing: this connection reads only part of the user’s data.',
    `- Readable: ${list(readable)}.`,
  ];
  if (notShared.length > 0) lines.push(`- Not shared by the user: ${list(notShared)}.`);
  if (notGranted.length > 0) {
    lines.push(`- Shared, but not granted to this connection: ${list(notGranted)}.`);
  }
  lines.push(
    'When a question needs data of a group this connection cannot read, say that the data is not shared (or not granted to this connection) instead of saying there is no data, and do not guess it from other values. A result with `withheld` left out records or fields of those groups.',
  );
  return lines.join('\n');
}
