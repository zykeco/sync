# User preferences in MCP responses

Tool results are always canonical — metric, kcal, seconds, UTC. A client that
simply prints them ignores how the user actually configured their app. So the
user's display preferences ride along on **every** MCP response.

## Where they come from

The mobile app projects them onto the singleton `user_profile` record, which was
already a synced collection. Nothing here needed a new collection, table, route
or migration; the preference fields simply appear in the record's JSON payload.

| Field                                                               | Meaning                                                         |
| ------------------------------------------------------------------- | --------------------------------------------------------------- |
| `unitsMeasurement` / `unitsEnergy` / `unitsDuration` / `unitsClock` | The user's unit choices, already resolved by the writing device |
| `prefMeasurement` / `prefEnergy` / `prefDuration` / `prefClock`     | The same choices literally, `'default'` included                |
| `weekStartsOn`                                                      | `monday` / `sunday`                                             |
| `scoreDisplayMode`                                                  | `numbers` / `wording` / `hide`                                  |
| `language`, `regionLocale`                                          | App language (`de`) and device tag (`en-GB`)                    |

The `units*` four are a **snapshot**. Resolving `'default'` needs the device's
locale and ICU data, which no server has — so read `units*` and never attempt to
resolve `pref*` yourself.

## What a client receives

On `initialize`, an `instructions` string. Belt-and-braces only: hosts cache it
for the connection's lifetime, so a preference changed mid-session never arrives
through it.

On every `tools/call`:

- `structuredContent.userPreferences` — the narrowed object.
- A **second** `content` item carrying the same guidance as prose.

The two surfaces deliberately diverge: `content[0].text` is the tool result
alone, `structuredContent` is that result **plus** `userPreferences`. Before
this change they were identical, so folding the block into the result would have
serialized it into both and billed the client for it twice. And the prose has to
be in `content` at all because no tool declares an `outputSchema`, so a host is
free to ignore `structuredContent` entirely.

`get_user_preferences` returns the same block on demand, which is how a client
re-reads after a mid-session change.

## Two rules worth knowing

**Absent means unknown, not default.** A profile written before this feature
carries no preference fields. Those narrow to `null`, and their guidance line is
omitted — telling an agent "metric" about a user who is on imperial is worse than
saying nothing. `hasUserPreferences` reports whether anything was synced at all;
when nothing was, no block and no `instructions` are emitted.

**`hide` is enforced, not advertised.** Under `scoreDisplayMode: 'hide'` the app
suppresses the Ready Score everywhere, so `ready_score` rows are withheld from
tool results rather than merely accompanied by an instruction not to mention
them. The filter runs centrally in `mcp/server.ts`, not per handler, so a tool
added later cannot forget it. Note it applies _after_ a handler's `limit`, so a
hiding user can receive fewer rows than requested — backfilling would leak the
hidden rows' existence through the row count.

`'wording'` withholds nothing: the score is still shown in the app, just as a
band word, and naming the band needs the number.

## Implementation

- `src/mcp/preferences.ts` — the resolver. **Uncached on purpose:** this server
  is built once in `mcpRoutes()` and outlives every request, so a cache would
  pin preferences to whatever was true at boot. One indexed row read per call is
  cheap next to `tz.reload()`.
- `src/mcp/server.ts` — `initialize` instructions, per-call injection, filtering.
- `src/mcp/tools.ts` — `get_user_preferences`.
- Narrowing, filtering and the guidance text all live in
  `@zykeco/sync-protocol`, shared with the hosted server so the two cannot drift.
