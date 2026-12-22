export class ProfileBusy extends Error {}

const maxWaiting = 32;
const settled = () => undefined;

interface Place {
  ready: boolean;
  notify?: () => void;
}

export const turns = () => {
  const tails = new Map<string, Promise<void>>();
  const lines = new Map<string, Place[]>();
  const call = (place: Place | undefined) => {
    if (!place) return;
    place.ready = true;
    place.notify?.();
  };
  const wake = (key: string) => call(lines.get(key)?.[0]);
  return {
    held: (key: string) => tails.has(key),
    keys: () => [...tails.keys()],
    wake,
    wakeAll() {
      for (const line of lines.values()) line.forEach(call);
    },
    run<T>(key: string, operation: () => Promise<T>): Promise<T> {
      const result = (tails.get(key) ?? Promise.resolve()).then(operation);
      const tail = result.then(settled, settled).then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      tails.set(key, tail);
      return result;
    },
    async whenFree<T>(
      key: string,
      limit: { ms: number; signal?: AbortSignal | undefined },
      attempt: () => Promise<T | undefined>,
    ): Promise<T> {
      const line = lines.get(key) ?? [];
      if (line.length >= maxWaiting) throw new ProfileBusy("Too many waiting calls");
      const place: Place = { ready: true };
      line.push(place);
      lines.set(key, line);
      const deadline = AbortSignal.timeout(limit.ms);
      const ended = limit.signal ? AbortSignal.any([deadline, limit.signal]) : deadline;
      const stop = () => place.notify?.();
      ended.addEventListener("abort", stop, { once: true });
      try {
        for (;;) {
          if (place.ready) {
            const value = await this.run(key, async () => {
              place.ready = false;
              return line[0] === place && !limit.signal?.aborted ? attempt() : undefined;
            });
            if (value !== undefined) return value;
          }
          if (ended.aborted) throw new ProfileBusy("Profile still in use");
          if (!place.ready)
            await new Promise<void>((resolve) => {
              place.notify = resolve;
            });
        }
      } finally {
        ended.removeEventListener("abort", stop);
        line.splice(line.indexOf(place), 1);
        if (line.length) wake(key);
        else if (lines.get(key) === line) lines.delete(key);
      }
    },
  };
};
