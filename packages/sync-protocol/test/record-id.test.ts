import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Value } from '@sinclair/typebox/value';

import {
  DeletionsBatchAck,
  DeletionsBatchWrite,
  RECORD_ID_MAX_LENGTH,
  RecordId,
} from '../src/schemas/common.js';
import { RecordEnvelope, RecordsBatchAck } from '../src/schemas/record.js';

describe('RecordId', () => {
  it('accepts non-negative integers (an integer PK)', () => {
    for (const id of [0, 1, 12345, Number.MAX_SAFE_INTEGER])
      assert.ok(Value.Check(RecordId, id), String(id));
  });

  it('accepts strings of 1–128 characters (a UUID or a natural key)', () => {
    for (const id of [
      'a',
      '019a5e2c-7c1d-7b3e-9f00-1a2b3c4d5e6f',
      'rhr_7d:2026-11-08',
      'x'.repeat(RECORD_ID_MAX_LENGTH),
    ]) {
      assert.ok(Value.Check(RecordId, id), id);
    }
  });

  it('rejects everything else', () => {
    for (const id of ['', 'x'.repeat(RECORD_ID_MAX_LENGTH + 1), -1, 1.5, null, true, {}]) {
      assert.equal(Value.Check(RecordId, id), false, JSON.stringify(id));
    }
  });

  it('flows through the envelope, the deletions and both acks', () => {
    const uuid = '019a5e2c-7c1d-7b3e-9f00-1a2b3c4d5e6f';
    assert.ok(
      Value.Check(RecordEnvelope, { id: uuid, updatedAt: 1, payloadVersion: 7, payload: {} }),
    );
    assert.ok(Value.Check(DeletionsBatchWrite, { ids: [uuid, 7] }));
    assert.ok(Value.Check(RecordsBatchAck, { stored: [uuid, 7], serverNowMs: 1 }));
    assert.ok(Value.Check(DeletionsBatchAck, { deleted: [uuid, 7], serverNowMs: 1 }));
  });
});
