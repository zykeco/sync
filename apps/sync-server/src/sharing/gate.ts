/** What {@link WriteGate} answers instead of running a request it refuses. */
export const GATE_BUSY = Symbol('gate-busy');

/**
 * The server's write gate: sync writes (batch, delete) run shared, a sharing
 * change and a wipe run exclusive.
 *
 * - A shared request is refused while an exclusive one runs or waits, so no
 *   write can read the old policy and land after the new one is enforced.
 * - An exclusive request is refused while another exclusive one runs, and
 *   otherwise waits for the shared requests already admitted to finish.
 *
 * One server process owns its store, so the gate lives in memory. Callers
 * answer {@link GATE_BUSY} with `423 data_deleting`.
 */
export interface WriteGate {
  shared<T>(fn: () => Promise<T>): Promise<T | typeof GATE_BUSY>;
  exclusive<T>(fn: () => Promise<T>): Promise<T | typeof GATE_BUSY>;
}

export function createWriteGate(): WriteGate {
  let inFlight = 0;
  let closed = false;
  let drained: (() => void) | null = null;

  return {
    async shared(fn) {
      if (closed) return GATE_BUSY;
      inFlight++;
      try {
        return await fn();
      } finally {
        inFlight--;
        if (inFlight === 0 && drained) drained();
      }
    },
    async exclusive(fn) {
      if (closed) return GATE_BUSY;
      closed = true;
      try {
        if (inFlight > 0) {
          await new Promise<void>((resolve) => {
            drained = resolve;
          });
          drained = null;
        }
        return await fn();
      } finally {
        closed = false;
      }
    },
  };
}

/** The answer body of a request the gate refused. */
export const DATA_DELETING = {
  code: 'data_deleting',
  message: 'data on this server is being changed or deleted, retry later',
} as const;
