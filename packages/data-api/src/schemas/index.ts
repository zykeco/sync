import { Type, type TSchema } from '@sinclair/typebox';
import {
  ASSESSMENT_BANDS,
  ASSESSMENT_DIRECTIONS,
  ASSESSMENT_DOMAINS,
  ASSESSMENT_TRENDS,
  COLLECTIONS,
  joinOr,
  RECORD_ID_MAX_LENGTH,
  SHARING_GROUPS,
} from '@zykeco/sync-protocol';

import { API_ERROR_CODES } from '../errors.js';
import { METRIC_VALUE_TYPES } from '../read/metric-types.js';
import { SCOPES } from '../scopes.js';
import { RESYNC_REASONS, WEBHOOK_EVENT_TYPES } from '../webhooks/model.js';

/**
 * TypeBox schemas of every response: the source of `/v1/openapi.json`.
 *
 * Typed resources list the fields the API documents. Objects stay open
 * (`additionalProperties`), because the payload schema is the app's: a field a
 * newer app adds reaches clients without a server release. Within `/v1`
 * documented fields are only ever added, never removed, renamed or retyped.
 */

const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const Opt = <T extends TSchema>(schema: T) => Type.Optional(Nullable(schema));
const Open = (properties: Parameters<typeof Type.Object>[0], description?: string) =>
  Type.Object(properties, {
    additionalProperties: true,
    ...(description ? { description } : {}),
  });

export const IsoDate = Type.String({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const UtcMs = Type.Number({ description: 'UTC milliseconds since the epoch' });
export const UnixSeconds = Type.Number({ description: 'UTC seconds since the epoch' });
export const TzIso = Nullable(
  Type.String({
    description:
      'The instant as ISO 8601 with the UTC offset the user was in then (from their timezone history); null without a history',
  }),
);
export const RecordIdSchema = Type.Union(
  [Type.Integer({ minimum: 0 }), Type.String({ minLength: 1, maxLength: RECORD_ID_MAX_LENGTH })],
  { description: 'The record id: an integer (old app rows) or a string' },
);
export const CollectionName = Type.Union(
  COLLECTIONS.map((c) => Type.Literal(c)),
  { description: 'A synced collection' },
);

const Envelope = {
  id: RecordIdSchema,
  updatedAt: Type.Number({ description: 'When the app last changed the record (UTC ms)' }),
};

export const ErrorBody = Type.Object(
  {
    code: Type.Union(API_ERROR_CODES.map((c) => Type.Literal(c))),
    message: Type.String(),
    details: Type.Optional(Type.Unknown()),
  },
  { $id: 'Error' },
);

export const SharingGroupName = Type.Union(
  SHARING_GROUPS.map((g) => Type.Literal(g)),
  { description: 'A sharing group: a kind of data the user shares or not' },
);

/** `meta` of an answer some of whose data this caller may not see. */
export const WithheldMeta = Type.Optional(
  Type.Object(
    {
      withheld: Type.Array(SharingGroupName, {
        description:
          'The groups this resource can carry that the caller may not see (not shared by the user, or not granted by the scopes): their records are left out and their fields are null',
      }),
    },
    { description: 'Present only when something is withheld' },
  ),
);

export const Page = <T extends TSchema>(item: T, extra: Parameters<typeof Type.Object>[0] = {}) =>
  Type.Object({
    data: Type.Array(item),
    nextCursor: Nullable(
      Type.String({ description: 'Pass as `cursor` for the next page; null on the last page' }),
    ),
    ...extra,
    meta: WithheldMeta,
  });

export const Single = <T extends TSchema>(item: T) => Type.Object({ data: item });

export const DailyMetric = Open(
  {
    ...Envelope,
    isoDate: IsoDate,
    metricKey: Type.String({
      description:
        'The metric. The composite scores are `ready_score`, `sleep_score` and `load_score`; the Load parts use `load_*` keys (stored `body_load_*` keys are renamed). Baselines are `<metric>_7d`, `_30d`, `_90d`. `ready_score`, `load_score`, `load_target`, `load_cardio`, `load_movement` and `load_from_activities` (any spelling, baselines included) are stored at ten times the value the app shows (71 is shown as 7.1); every other metric is as stored, other `load_*` keys and `sleep_score` (already on the app scale) included.',
    }),
    value: Type.Number(),
    valueType: Type.Union(
      METRIC_VALUE_TYPES.map((v) => Type.Literal(v)),
      { description: 'How to read `value`, inferred from the key' },
    ),
    createdAt: Type.Optional(Type.Number()),
  },
  'One metric of one day',
);

export const WeeklyMetric = Open(
  {
    ...Envelope,
    weekStartIsoDate: IsoDate,
    metricKey: Type.String(),
    value: Type.Number(),
    valueType: Type.Union(METRIC_VALUE_TYPES.map((v) => Type.Literal(v))),
    metadata: Type.Optional(Type.Unknown()),
    createdAt: Type.Optional(Type.Number()),
  },
  'One metric of one week',
);

const Span = Open({
  startS: UnixSeconds,
  endS: UnixSeconds,
  startTz: Type.Optional(TzIso),
  endTz: Type.Optional(TzIso),
});

export const SleepSession = Open(
  {
    ...Envelope,
    isoDate: Type.String({ description: 'The day the sleep is attributed to' }),
    type: Opt(Type.Union([Type.Literal('night'), Type.Literal('nap')])),
    sleepOnsetS: UnixSeconds,
    sleepOnsetTz: TzIso,
    wakeTimeS: Opt(UnixSeconds),
    wakeTimeTz: TzIso,
    totalInBedS: Opt(Type.Number()),
    totalSleepS: Opt(Type.Number()),
    wasoS: Opt(Type.Number()),
    wasoR: Nullable(Type.String({ description: '`wasoS` as hh:mm:ss' })),
    sleepEfficiency: Opt(Type.Number({ description: 'Ratio 0..1' })),
    restorativeSleepS: Opt(Type.Number()),
    restorativeSleepR: Nullable(Type.String()),
    sleepDeficitS: Opt(Type.Number()),
    sleepDeficitR: Nullable(Type.String()),
    cycles: Type.Array(
      Open({
        startS: UnixSeconds,
        endS: UnixSeconds,
        stage: Type.String({ description: 'wake, light, deep or rem' }),
        startTz: Type.Optional(TzIso),
        endTz: Type.Optional(TzIso),
      }),
    ),
    disturbances: Type.Array(Span),
    isManual: Opt(Type.Boolean()),
    sleepConsistencyPct: Opt(Type.Number()),
    sleepMeanStress: Opt(Type.Number()),
    sleepStressBurden: Opt(Type.Number()),
    sleepScore: Opt(
      Type.Number({
        description: '0..100, ten times the value the app shows (71 is shown as 7.1)',
      }),
    ),
    sleepScoreConfidence: Opt(Type.String()),
    sleepScoreValidNights: Opt(Type.Number()),
    binaryModelVersion: Opt(Type.String()),
    stagesModelVersion: Opt(Type.String()),
  },
  'A night or a nap',
);

export const Activity = Open(
  {
    ...Envelope,
    type: Opt(Type.String()),
    source: Opt(Type.String()),
    startedAtUtc: UtcMs,
    startedAtTz: TzIso,
    endedAtUtc: Opt(UtcMs),
    endedAtTz: TzIso,
    title: Opt(Type.String()),
    notes: Opt(Type.String()),
    sRpe: Opt(Type.Number()),
    avgBpm: Opt(Type.Number()),
    maxBpm: Opt(Type.Number()),
    minBpm: Opt(Type.Number()),
    calories: Opt(Type.Number({ description: 'kcal' })),
    distanceMeters: Opt(Type.Number()),
    elevationGainMeters: Opt(Type.Number()),
    loadScore: Opt(
      Type.Number({ description: 'Ten times the value the app shows (71 is shown as 7.1)' }),
    ),
    cardioLoad: Opt(Type.Number({ description: 'Ten times the value the app shows' })),
    movementLoad: Opt(Type.Number({ description: 'Ten times the value the app shows' })),
    trimp: Opt(Type.Number()),
    hrZoneDistribution: Type.Optional(Type.Unknown()),
    recoveryMinutes: Type.Optional(Type.Unknown()),
    paceMinutes: Type.Optional(Type.Unknown()),
    isLive: Opt(Type.Boolean()),
    draftDetected: Opt(Type.Boolean()),
    isDeleted: Opt(Type.Boolean()),
    attachment: Type.Optional(
      Nullable(
        Open({
          heartRate: Type.Optional(
            Type.Array(Type.Object({ offsetMs: Type.Number(), bpm: Type.Number() })),
          ),
        }),
      ),
    ),
  },
  'An activity. `attachment` (the heart rate samples) only on `/activities/{id}`.',
);

export const HeartRateMinute = Open(
  {
    ...Envelope,
    minuteStartUtc: UtcMs,
    minuteStartTz: TzIso,
    bpmMean: Opt(Type.Number()),
    bpmMin: Opt(Type.Number()),
    bpmMax: Opt(Type.Number()),
    sampleCount: Opt(Type.Number()),
    deviceId: Opt(Type.Union([Type.String(), Type.Number()])),
  },
  'Heart rate aggregated over one minute',
);

export const StressBurden = Open(
  {
    ...Envelope,
    isoDate: IsoDate,
    meanScore: Opt(Type.Number()),
    peakScore: Opt(Type.Number()),
    peakScoreUtc: Opt(UtcMs),
    peakScoreTz: TzIso,
    stressBurden: Opt(Type.Number()),
    intervalsRelaxed: Opt(Type.Number()),
    intervalsBalanced: Opt(Type.Number()),
    intervalsElevated: Opt(Type.Number()),
    intervalsHigh: Opt(Type.Number()),
    intervalsScored: Opt(Type.Number()),
    timezone: Opt(Type.String()),
  },
  'The stress summary of one day',
);

export const HrZones = Open(
  {
    ...Envelope,
    effectiveFromIsoDate: IsoDate,
    zone1: Opt(Type.Number()),
    zone2: Opt(Type.Number()),
    zone3: Opt(Type.Number()),
    zone4: Opt(Type.Number()),
    zone5: Opt(Type.Number()),
  },
  'Heart rate zone lower bounds (bpm), effective from a day',
);

const LogField = Open({});

export const LogEntry = Open(
  {
    ...Envelope,
    definitionId: Type.String({
      description: 'A catalog slug (`magnesium`) or a user definition id (`usr_…`)',
    }),
    definitionLabel: Nullable(
      Type.String({ description: 'The wording of a user definition; null for catalog entries' }),
    ),
    isoDate: IsoDate,
    recordedAt: Nullable(UtcMs),
    recordedAtTz: TzIso,
    values: Type.Record(Type.String(), Type.Unknown()),
    source: Opt(Type.String()),
    createdAt: Opt(Type.Number()),
  },
  'One thing the user logged for a day',
);

export const LogDefinitions = Type.Record(
  Type.String(),
  Type.Object({
    label: Nullable(Type.String()),
    fields: Nullable(Type.Array(LogField)),
  }),
  {
    description:
      'With `include=definitions`: field metadata of the user definitions the page names, by `definitionId`. Catalog entries are not on the server.',
  },
);

export const BodyStateEvent = Open(
  {
    ...Envelope,
    type: Opt(Type.String()),
    source: Opt(Type.String()),
    severity: Opt(Type.Number()),
    halfLifeDays: Opt(Type.Number()),
    note: Opt(Type.String()),
    startedAtUtc: UtcMs,
    startedAtTz: TzIso,
    endedAtUtc: Opt(UtcMs),
    endedAtTz: TzIso,
    confirmedAtUtc: Opt(UtcMs),
    metadata: Type.Optional(Type.Unknown()),
  },
  'A body state event (illness, travel, heat stress, …)',
);

export const Vo2maxCalibration = Open(
  {
    ...Envelope,
    recordedAtUtc: UtcMs,
    recordedAtTz: TzIso,
    weekStartIsoDate: Opt(IsoDate),
    source: Opt(Type.String()),
    entryMode: Opt(Type.String()),
    calibratedValue: Opt(Type.Number({ description: 'ml/kg/min' })),
    estimatedAtCalibration: Opt(Type.Number()),
    offsetValue: Opt(Type.Number()),
    confidence: Opt(Type.Number()),
    activityId: Opt(Type.String()),
    note: Opt(Type.String()),
  },
  'A VO₂max calibration',
);

const Num = Opt(Type.Number());
const Str = Opt(Type.String());

/** "`a`, `b` or `c`": a vocabulary from `@zykeco/sync-protocol`, so the docs never drift from it. */
function oneOf(values: readonly string[]): string {
  return joinOr(values.map((v) => `\`${v}\``));
}

export const AssessmentSnapshot = Open(
  {
    ...Envelope,
    weekStartIsoDate: IsoDate,
    computedAtUtc: Opt(
      Type.Number({
        description:
          'When the app computed this snapshot (UTC ms); the metric rows of the same computation carry the same value',
      }),
    ),
    algoVersion: Opt(Type.Union([Type.String(), Type.Number()])),
    referenceVersion: Opt(Type.Union([Type.String(), Type.Number()])),
    daysOfData: Num,
    longWindowDays: Num,
    ageYears: Num,
    sex: Str,
    score: Opt(
      Type.Number({
        description:
          '-5.0 to +5.0, unrounded: 0 meets the reference for age and sex, positive is rated more favourably than the reference, negative less favourably',
      }),
    ),
    scoreShort: Opt(Type.Number({ description: 'The same score over the last 28 days' })),
    scorePrev: Opt(Type.Number({ description: 'The same score over the weeks before them' })),
    band: Opt(
      Type.String({
        description: oneOf(ASSESSMENT_BANDS),
      }),
    ),
    trendState: Opt(Type.String({ description: oneOf(ASSESSMENT_TRENDS) })),
    calibrating: Opt(Type.Boolean({ description: 'True while the score is provisional' })),
    bodyTier: Num,
  },
  'One weekly Assessment snapshot (one row per Monday)',
);

const AssessmentAnchors = Open(
  { mLow: Num, zLow: Num, pLow: Num, pHigh: Num, zHigh: Num, mHigh: Num },
  'The raw values at -5 (`mLow`), 0 (`zLow`) and +5 (`pLow`); a `band` metric also has the high side',
);

export const AssessmentMetric = Open(
  {
    ...Envelope,
    weekStartIsoDate: IsoDate,
    metricKey: Type.String(),
    computedAtUtc: Opt(
      Type.Number({
        description:
          'The `computedAtUtc` of the snapshot this row was computed with (UTC ms). Snapshots and metrics sync separately, so a row belongs to a snapshot of the same week only when the two values are equal; a missing or different value is another computation of that week',
      }),
    ),
    domain: Opt(Type.String({ description: oneOf(ASSESSMENT_DOMAINS) })),
    direction: Opt(Type.String({ description: oneOf(ASSESSMENT_DIRECTIONS) })),
    rawLong: Num,
    rawShort: Num,
    rawPrev: Num,
    ratingLong: Num,
    ratingShort: Num,
    ratingPrev: Num,
    coverageLong: Num,
    coverageShort: Num,
    method: Str,
    confidence: Num,
    weight: Num,
    anchors: Opt(AssessmentAnchors),
    source: Str,
  },
  'One metric of one weekly Assessment',
);

export const InstantMetric = Open(
  {
    ...Envelope,
    metricKey: Type.String({ description: 'The measurement kind (`weight`, `blood_pressure`, …)' }),
    recordedAtUtc: UtcMs,
    recordedAtTz: TzIso,
    value: Opt(Type.Number()),
    details: Type.Optional(Type.Unknown()),
    source: Opt(Type.String()),
  },
  'A single measurement',
);

export const Spo2Reading = Open(
  {
    ...Envelope,
    measuredAtUtc: UtcMs,
    measuredAtTz: TzIso,
    value: Opt(Type.Number({ description: 'Blood oxygen saturation in percent' })),
    source: Opt(
      Type.String({
        description:
          '`automatic` (the band measured on its own, day or night) or `on_demand` (the user started it)',
      }),
    ),
    deviceId: Opt(Type.String({ description: 'Serial of the band, as text' })),
  },
  'A single SpO₂ reading',
);

export const Timezone = Open(
  {
    ...Envelope,
    timezone: Type.String({ description: 'IANA zone' }),
    type: Opt(Type.String({ description: 'initial, travel or dst' })),
    utcOffsetMinutes: Type.Number(),
    effectiveFrom: UtcMs,
  },
  'A timezone that became active at `effectiveFrom`',
);

export const Profile = Open(
  {
    ...Envelope,
    name: Opt(Type.String()),
    birthDate: Opt(Type.String()),
    biologicalGender: Opt(Type.String()),
    maxHeartRate: Opt(Type.Number()),
    maxHeartRateManually: Opt(Type.Boolean()),
    heartRateZonesManually: Opt(Type.Boolean()),
    sleepGoalMinutes: Opt(Type.Number()),
    pinnedMetrics: Type.Optional(Type.Unknown()),
    customLogDefinitions: Type.Optional(Type.Unknown()),
    favoriteLogDefinitions: Type.Optional(Type.Unknown()),
    sleepPlan: Type.Optional(Type.Unknown()),
  },
  'The user profile',
);

const NullableEnum = (values: readonly string[]) =>
  Nullable(Type.Union(values.map((v) => Type.Literal(v))));

export const Preferences = Type.Object({
  units: Type.Object({
    measurement: NullableEnum(['metric', 'imperial']),
    energy: NullableEnum(['kcal', 'cal', 'kj']),
    duration: NullableEnum(['unit', 'clock']),
    clock: NullableEnum(['12h', '24h']),
  }),
  weekStartsOn: NullableEnum(['monday', 'sunday']),
  scoreDisplayMode: NullableEnum(['numbers', 'wording', 'hide']),
  language: Nullable(Type.String()),
  regionLocale: Nullable(Type.String()),
  pinnedMetrics: Nullable(Type.Array(Type.String())),
  synced: Type.Boolean({
    description: 'False while the app has sent no preferences; every field is then null (unknown)',
  }),
});

export const RawRecord = Type.Object(
  {
    collection: CollectionName,
    id: RecordIdSchema,
    updatedAt: Type.Number(),
    payloadVersion: Type.Integer(),
    payload: Type.Record(Type.String(), Type.Unknown()),
    attachment: Type.Optional(Type.Unknown()),
  },
  { description: 'A record as the app stored it (experimental: follows the app)' },
);

export const Change = Type.Object({
  collection: CollectionName,
  id: RecordIdSchema,
  op: Type.Union([Type.Literal('upsert'), Type.Literal('delete')]),
  changeSeq: Type.Integer(),
  updatedAt: Type.Number({
    description: 'The record time of an upsert, the deletion time of a delete',
  }),
  record: Type.Optional(RawRecord),
});

export const ChangesPage = Type.Object({
  data: Type.Array(Change),
  nextCursor: Type.String({ description: 'Always set: continue from here, now or later' }),
  hasMore: Type.Boolean(),
  meta: WithheldMeta,
});

export const CollectionInfo = Type.Object({
  name: CollectionName,
  count: Type.Integer({ description: 'The records this caller may see' }),
  path: Type.String(),
});

export const SharingSummary = Type.Object(
  {
    mode: Type.Union([Type.Literal('all'), Type.Literal('custom')], {
      description:
        '`all`: the user shares everything, groups added later included; `custom`: only the groups marked shared',
    }),
    groups: Type.Array(
      Type.Object({
        id: SharingGroupName,
        shared: Type.Boolean({ description: 'Whether the user shares this group' }),
        accessible: Type.Boolean({
          description: 'Whether this caller may read it: shared, and granted by its scopes',
        }),
      }),
    ),
  },
  {
    description:
      'What the user shares and what this caller may read. Data of a group that is not accessible is not shared or not granted: it is not missing.',
  },
);

export const CollectionsPage = Type.Object({
  data: Type.Array(CollectionInfo),
  sharing: SharingSummary,
});

export const Whoami = Type.Object({
  server: Type.Union([Type.Literal('zyke-cloud'), Type.Literal('self-hosted')]),
  scopes: Type.Array(Type.Union(SCOPES.map((s) => Type.Literal(s)))),
  keyId: Type.Optional(Nullable(Type.String())),
  sharing: SharingSummary,
});

// Webhooks (`/v1/webhooks` and the events sent to endpoints).

export const WebhookEventTypeName = Type.Union(
  WEBHOOK_EVENT_TYPES.map((t) => Type.Literal(t)),
  { description: 'A webhook event type' },
);
/** The event types an endpoint can subscribe to; `webhook.test` is sent when asked for. */
export const SubscribableEventType = Type.Union(
  WEBHOOK_EVENT_TYPES.filter((t) => t !== 'webhook.test').map((t) => Type.Literal(t)),
);

export const WebhookEndpoint = Type.Object({
  id: Type.String(),
  url: Type.String(),
  description: Nullable(Type.String()),
  collections: Nullable(Type.Array(CollectionName, { description: 'null: all collections' })),
  events: Nullable(Type.Array(SubscribableEventType, { description: 'null: all event types' })),
  includeRecords: Type.Boolean({
    description: 'Whether `records.changed` carries the records (health data), up to 100',
  }),
  enabled: Type.Boolean(),
  disabledReason: Nullable(
    Type.String({ description: '`failing` (after 5 days of failures), `user`, `admin`' }),
  ),
  createdAt: UtcMs,
  updatedAt: UtcMs,
  lastSuccessAt: Nullable(UtcMs),
  lastFailureAt: Nullable(UtcMs),
});

export const CreatedWebhookEndpoint = Type.Intersect([
  WebhookEndpoint,
  Type.Object({
    secret: Type.String({
      description: 'The signing secret (`whsec_…`), shown only in this answer',
    }),
  }),
]);

export const RotatedSecret = Type.Object({
  secret: Type.String({ description: 'The new signing secret, shown only in this answer' }),
  previousValidUntil: Type.Number({
    description: 'Until then (UTC ms) deliveries are also signed with the previous secret',
  }),
});

export const WebhookDelivery = Type.Object({
  id: Type.String({ description: 'The `webhook-id`; a retry sends the same id and body' }),
  endpointId: Type.String(),
  eventType: WebhookEventTypeName,
  status: Type.Union(['pending', 'succeeded', 'failed', 'cancelled'].map((s) => Type.Literal(s))),
  attempts: Type.Integer(),
  holdsRecords: Type.Boolean({ description: 'Whether the body holds records (health data)' }),
  createdAt: UtcMs,
  nextAttemptAt: Nullable(UtcMs),
  lastAttemptAt: Nullable(UtcMs),
  lastStatusCode: Nullable(Type.Integer()),
  lastError: Nullable(Type.String()),
  deliveredAt: Nullable(UtcMs),
  body: Nullable(
    Type.Unknown({
      description:
        'The event sent (see the `webhooks` section); only with `data:read`, null once purged (7 days, a wipe or a configuration change)',
    }),
  ),
  responseExcerpt: Nullable(
    Type.String({ description: 'Up to 4 KiB of the last response; only with `data:read`' }),
  ),
});

const EndpointFields = {
  url: Type.String({
    minLength: 1,
    maxLength: 2048,
    description: 'Where events are sent (Zyke Cloud: HTTPS, public addresses only)',
  }),
  description: Nullable(Type.String({ maxLength: 500 })),
  collections: Nullable(
    Type.Array(CollectionName, { minItems: 1, description: 'Only these collections; null: all' }),
  ),
  events: Nullable(
    Type.Array(SubscribableEventType, { minItems: 1, description: 'Only these events; null: all' }),
  ),
  includeRecords: Type.Boolean({
    description:
      'Send the records (health data) with `records.changed`: needs `data:read` as well as `webhooks:write`',
  }),
};

export const CreateWebhookBody = Type.Object(
  {
    url: EndpointFields.url,
    description: Type.Optional(EndpointFields.description),
    collections: Type.Optional(EndpointFields.collections),
    events: Type.Optional(EndpointFields.events),
    includeRecords: Type.Optional(EndpointFields.includeRecords),
  },
  { additionalProperties: false },
);

export const PatchWebhookBody = Type.Object(
  {
    url: Type.Optional(EndpointFields.url),
    description: Type.Optional(EndpointFields.description),
    collections: Type.Optional(EndpointFields.collections),
    events: Type.Optional(EndpointFields.events),
    includeRecords: Type.Optional(EndpointFields.includeRecords),
    enabled: Type.Optional(
      Type.Boolean({
        description: 'false disables; true re-enables and clears the failure streak',
      }),
    ),
  },
  { additionalProperties: false },
);

const EventEnvelope = <T extends TSchema>(type: string, data: T, description: string) =>
  Type.Object(
    {
      type: Type.Literal(type),
      timestamp: Type.String({ format: 'date-time', description: 'When the event was built' }),
      data,
    },
    { description },
  );

const FeedCursor = Type.String({ description: 'A `/v1/data/changes` cursor' });

/** The bodies sent to endpoints: OpenAPI's top-level `webhooks`. */
export const WEBHOOK_EVENT_SCHEMAS: Record<string, TSchema> = {
  'records.changed': EventEnvelope(
    'records.changed',
    Type.Object({
      collection: CollectionName,
      upserted: Type.Array(RecordIdSchema),
      deleted: Type.Array(RecordIdSchema),
      cursor: Type.Object(
        { from: FeedCursor, to: FeedCursor },
        {
          description:
            'The change feed range the event covers: read `/v1/data/changes?cursor=<from>` to reconcile',
        },
      ),
      records: Type.Optional(
        Type.Array(RawRecord, {
          description: 'Only for an `includeRecords` endpoint; at most 100',
        }),
      ),
      recordsTruncated: Type.Optional(Type.Boolean()),
    }),
    'Records of one collection changed (coalesced per dispatch, at most 500 ids per event)',
  ),
  'data.wiped': EventEnvelope(
    'data.wiped',
    Type.Object({ wipeId: Type.String() }),
    'The synced data was wiped (sync turned off): delete your copy',
  ),
  'data.resync_required': EventEnvelope(
    'data.resync_required',
    Type.Object({
      reason: Type.Union(RESYNC_REASONS.map((r) => Type.Literal(r))),
    }),
    'Events can no longer keep your copy current: read everything again through `/v1/data`',
  ),
  'webhook.test': EventEnvelope(
    'webhook.test',
    Type.Object({ endpointId: Type.String() }),
    'Sent by `POST /v1/webhooks/{id}/test`',
  ),
};
