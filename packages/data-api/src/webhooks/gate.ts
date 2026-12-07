/**
 * The send gate of one owner: a readers-writer lock between sending and the
 * changes that may make a send wrong.
 *
 * - Every attempt runs in a **shared** section: from its last check of the
 *   delivery, through the request, to recording the result.
 * - Every write that may make a prepared send wrong runs in an **exclusive**
 *   section: a wipe purge, every endpoint change (URL, records, collections,
 *   events, delete, disable) and every sync write to `user_profile` (it may
 *   hide the Ready Score). They wait for attempts in flight, and no attempt
 *   starts until they are done.
 *
 * A shared section holds only store reads, the server's hold (bounded), the
 * request (bounded by the send timeout; a request already sent cannot be
 * recalled) and the result write. The engine runs the target pre-check and
 * the disable notification outside it, so an exclusive section never waits
 * for them.
 *
 * Fair in arrival order: a waiting exclusive section holds back shared
 * sections that arrive after it, so a steady stream of attempts cannot starve
 * a purge. In-process: one server instance per owner (the plan's single
 * dispatcher); a second instance needs a lease first.
 */
export interface SendGate {
  shared<T>(fn: () => Promise<T>): Promise<T>;
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
}

export function createSendGate(): SendGate {
  let readers = 0;
  let writer = false;
  const queue: { exclusive: boolean; enter: () => void }[] = [];

  const pump = () => {
    while (queue.length > 0) {
      const head = queue[0]!;
      if (head.exclusive) {
        if (readers > 0 || writer) return;
        queue.shift();
        writer = true;
        head.enter();
        return;
      }
      if (writer) return;
      queue.shift();
      readers++;
      head.enter();
    }
  };

  const run = async <T>(exclusive: boolean, fn: () => Promise<T>): Promise<T> => {
    await new Promise<void>((enter) => {
      queue.push({ exclusive, enter });
      pump();
    });
    try {
      return await fn();
    } finally {
      if (exclusive) writer = false;
      else readers--;
      pump();
    }
  };

  return {
    shared: (fn) => run(false, fn),
    exclusive: (fn) => run(true, fn),
  };
}
