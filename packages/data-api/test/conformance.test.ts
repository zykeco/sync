import { describe, it } from 'node:test';

import { runDataApiConformance } from '../src/conformance/index.js';
import { createConformanceHarness } from './harness.js';

runDataApiConformance({ describe, it }, () => createConformanceHarness());

describe('with webhooks managed through the API (Zyke Cloud)', () => {
  runDataApiConformance({ describe, it }, () =>
    createConformanceHarness({ server: 'zyke-cloud', webhooks: 'api' }),
  );
});

describe('with webhooks configured in the environment (self-hosted)', () => {
  runDataApiConformance({ describe, it }, () =>
    createConformanceHarness({ server: 'self-hosted', webhooks: 'environment' }),
  );
});
