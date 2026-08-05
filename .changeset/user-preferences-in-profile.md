---
'@zykeco/sync-protocol': minor
'@zykeco/sync-server': minor
---

Expose the user's display preferences to MCP clients.

`user_profile` payloads now carry the preferences the mobile app previously kept
on-device only: unit choices (measurement system, energy unit, duration and
clock format), app language, week start, and the score display mode — which is
how a user opts out of seeing the Ready Score at all.

`@zykeco/sync-protocol` gains `UserProfilePayload`, `readUserPreferences`,
`renderPreferenceInstructions` and `hidesReadyScore`. This is the first typed
payload in the package, and it is deliberately **read-side only**: it is not
wired into `RecordsBatchWrite`, every field is optional, and an absent field
narrows to `null` rather than a default, so an older client is never
misrepresented.

The MCP server returns the preferences on every `tools/call` and in the
`initialize` instructions, and withholds `ready_score` rows entirely when the
user has hidden that score.
