import { createHmac, randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { startWatcher } from "./watchers.ts";

export const registration = Schema.decodeUnknownSync(
  Schema.Struct({
    subscription: Schema.String.check(Schema.isPattern(/^whk_[a-zA-Z0-9_-]{1,128}$/u)),
    key: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  }),
);
type Registration = ReturnType<typeof registration>;
export interface WatcherTarget {
  origin: string;
  authorization?: string;
}
export const watcherTarget = (origin: string, authorization?: string): WatcherTarget => {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Invalid Executor webhook origin");
  return { origin, ...(authorization ? { authorization } : {}) };
};

type Watcher = Awaited<ReturnType<typeof startWatcher>>;
export function deliverActivity(
  target: WatcherTarget,
  app: string,
  hook: Registration,
  watch: Watcher,
  valid: () => boolean,
  expired: () => void,
) {
  if (!/^app_[a-zA-Z0-9_-]{1,124}$/u.test(app)) throw new Error("Invalid app");
  const endpoint = target.origin + "/api/webhooks/" + app + "/" + hook.subscription;
  let resumed = true;
  let next = 0;
  let cursor: string | undefined;
  let batch: ReturnType<Watcher["read"]> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let sending = false;
  let claimed = false;
  let nonce: string | undefined;
  let failures = 0;
  const stop = new AbortController();
  const schedule = (delay = 120) => {
    if (timer || sending || stop.signal.aborted) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        void send();
      },
      Math.max(delay, next - Date.now()),
    );
    timer.unref();
  };
  const send = async () => {
    if (!valid() || stop.signal.aborted) return;
    batch ??= watch.read(cursor);
    if (resumed) batch.gap = true;
    if (!batch.events.length && !batch.gap) {
      batch = undefined;
      return;
    }
    sending = true;
    next = Date.now() + 1000;
    claimed = false;
    nonce = randomUUID();
    const signature = createHmac("sha256", hook.key)
      .update(hook.subscription + "." + nonce)
      .digest("hex");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(47000)]),
        headers: {
          "content-type": "text/plain",
          "x-executor-watcher": signature,
          ...(target.authorization ? { authorization: target.authorization } : {}),
        },
        body: nonce,
      });
      await response.body?.cancel();
      if (!valid() || stop.signal.aborted) return;
      if (response.status === 404 || response.status === 410) {
        expired();
        return;
      }
      if (response.status !== 204 || !claimed) throw new Error("Watcher delivery failed");
      cursor = batch.cursor;
      batch = undefined;
      resumed = false;
      failures = 0;
    } catch {
      failures++;
    } finally {
      sending = false;
      nonce = undefined;
      if (valid() && !stop.signal.aborted && (batch || watch.read(cursor).events.length))
        schedule(failures ? Math.min(30000, 500 * 2 ** Math.min(6, failures - 1)) : 1000);
    }
  };
  watch.onActivity(schedule);
  schedule();
  return {
    subscription: hook.subscription,
    claim(token: unknown) {
      if (!valid() || !batch || !nonce || nonce !== token || claimed || stop.signal.aborted)
        throw new Error("Unknown watcher delivery");
      claimed = true;
      return batch;
    },
    canInspect(token: unknown) {
      return valid() && !!nonce && token === nonce && claimed && !stop.signal.aborted;
    },
    close() {
      clearTimeout(timer);
      stop.abort();
    },
  };
}
