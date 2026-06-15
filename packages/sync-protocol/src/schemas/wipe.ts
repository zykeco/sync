import { Type, type Static } from '@sinclair/typebox';

/**
 * Destructive: deletes every row in every synced namespace. Requires the
 * write secret and an explicit confirmation string in the body so accidental
 * requests cannot trigger it.
 */
export const WIPE_CONFIRM_TOKEN = 'wipe-all-data' as const;

export const WipeRequest = Type.Object(
  {
    confirm: Type.Literal(WIPE_CONFIRM_TOKEN),
  },
  { additionalProperties: false },
);
export type WipeRequest = Static<typeof WipeRequest>;

export const WipeAck = Type.Object({
  /** Total number of records deleted across every collection. */
  deleted: Type.Integer({ minimum: 0 }),
  serverNowMs: Type.Integer(),
});
export type WipeAck = Static<typeof WipeAck>;
