export const FILES_LOCK_LEASE_MS = 2 * 60_000;

export interface FilesHold {
  readonly id: string;
  readonly tookOver: boolean;
}

interface Waiter {
  done: boolean;
  readonly wake: () => void;
}

export const filesLock = (options: { readonly now: () => number; readonly id: () => string }) => {
  let holder: { readonly id: string; readonly at: number } | undefined;
  const waiting: Array<Waiter> = [];

  const wakeNext = () => {
    while (waiting.length > 0) {
      const next = waiting.shift();
      if (next !== undefined && !next.done) {
        next.done = true;
        next.wake();
        return;
      }
    }
  };

  const take = (tookOver: boolean): FilesHold => {
    holder = { id: options.id(), at: options.now() };
    return { id: holder.id, tookOver };
  };

  const acquire = async (): Promise<FilesHold> => {
    for (;;) {
      if (holder === undefined) return take(false);
      const left = holder.at + FILES_LOCK_LEASE_MS - options.now();
      if (left <= 0) return take(true);
      await new Promise<void>((resolve) => {
        const waiter: Waiter = { done: false, wake: resolve };
        waiting.push(waiter);
        setTimeout(() => {
          if (waiter.done) return;
          waiter.done = true;
          resolve();
        }, left);
      });
    }
  };

  const release = (id: string) => {
    if (holder?.id !== id) return;
    holder = undefined;
    wakeNext();
  };

  return { acquire, release };
};
