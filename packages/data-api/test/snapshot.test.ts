import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Hono } from 'hono';

import { createDataRoutes, type Principal, type SqlClient } from '../src/index.js';
import { createTestStore, pushRecords } from './harness.js';

const T0 = Date.UTC(2026, 11, 1);

/**
 * Every data read of a request runs in one read transaction: the preference
 * that decides score hiding, the rows it filters and the cursor state must
 * come from one snapshot, or a profile write between two reads could pair a
 * page of one visibility with a cursor of the other.
 */
describe('read snapshots', () => {
  it('reads each endpoint in exactly one batch', async () => {
    const store = await createTestStore();
    try {
      await pushRecords(store.client, 'user_profile', [
        { id: 1, updatedAt: T0, payloadVersion: 1, payload: { scoreDisplayMode: 'hide' } },
      ] as never);
      await pushRecords(store.client, 'daily_metrics', [
        {
          id: 'rhr:2026-12-01',
          updatedAt: T0,
          payloadVersion: 1,
          payload: { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 },
        },
      ] as never);
      await pushRecords(store.client, 'activities', [
        { id: 'a1', updatedAt: T0, payloadVersion: 1, payload: { startedAtUtc: T0 } },
      ] as never);

      let batches = 0;
      const counting: SqlClient = {
        batch(statements, mode) {
          batches++;
          return store.client.batch(statements, mode);
        },
      };
      const app = new Hono();
      app.route(
        '/',
        createDataRoutes<Principal>({
          server: 'self-hosted',
          authorize: () => ({ scopes: ['data:read'] }),
          openStore: () => counting,
        }),
      );

      for (const path of [
        '/v1/data/profile',
        '/v1/data/preferences',
        '/v1/data/collections',
        '/v1/data/daily-metrics',
        '/v1/data/daily-metrics?limit=1',
        '/v1/data/activities',
        '/v1/data/activities/a1',
        '/v1/data/heart-rate?from=0&to=60000',
        '/v1/data/timezones',
        '/v1/data/records/daily_metrics',
        '/v1/data/records/daily_metrics/rhr:2026-12-01',
        '/v1/data/changes',
        '/v1/data/changes?include=records',
      ]) {
        batches = 0;
        const res = await app.request(path);
        assert.equal(res.status, 200, `${path}: ${await res.text()}`);
        assert.equal(batches, 1, path);
      }
    } finally {
      store.close();
    }
  });
});
