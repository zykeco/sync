import { describe, it } from 'node:test';

import { runDataApiConformance } from '../src/conformance/index.js';
import { createConformanceHarness } from './harness.js';

runDataApiConformance({ describe, it }, () => createConformanceHarness());
