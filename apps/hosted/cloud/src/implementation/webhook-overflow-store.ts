import type { DurableObjectStorage, SqlStorage } from "@cloudflare/workers-types";
import type {
  DeliveryToSave,
  SavedDeliveries,
  SaveOutcome,
  WebhookOverflowLimits,
} from "../contracts/webhook-overflow.ts";

export interface SavedDelivery extends DeliveryToSave {
  readonly seq: number;
}
type Ending = "handled" | "failed" | "unclear" | "expired";

const day = 24 * 60 * 60_000;

export const webhookOverflowStore = (
  storage: Pick<DurableObjectStorage, "transactionSync"> & {
    readonly sql: Pick<SqlStorage, "exec">;
  },
  limits: WebhookOverflowLimits,
) => {
  const { sql } = storage;
  let prepared = false;
  const prepare = () => {
    if (prepared) return;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS deliveries (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, app TEXT NOT NULL, subscription TEXT NOT NULL, sealed BLOB NOT NULL, bytes INTEGER NOT NULL, saved_at INTEGER NOT NULL, sent_at INTEGER, UNIQUE (subscription, id))",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS counts (day INTEGER NOT NULL, subscription TEXT NOT NULL, handled INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, unclear INTEGER NOT NULL DEFAULT 0, expired INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, subscription))",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS pace (one INTEGER PRIMARY KEY CHECK (one = 1), refusals INTEGER NOT NULL, resume_at INTEGER NOT NULL)",
    );
    prepared = true;
  };
  const exists = () =>
    prepared ||
    sql.exec("SELECT name FROM sqlite_master WHERE name = 'deliveries'").toArray().length > 0;
  const end = (now: number, ending: Ending, where: string, ...values: ReadonlyArray<number>) =>
    storage.transactionSync(() => {
      const ended = new Map<string, number>();
      for (const { subscription } of sql
        .exec<{ subscription: string }>(
          `DELETE FROM deliveries WHERE ${where} RETURNING subscription`,
          ...values,
        )
        .toArray())
        ended.set(subscription, (ended.get(subscription) ?? 0) + 1);
      for (const [subscription, deliveries] of ended)
        sql.exec(
          `INSERT INTO counts (day, subscription, ${ending}) VALUES (?, ?, ?) ON CONFLICT (day, subscription) DO UPDATE SET ${ending} = ${ending} + excluded.${ending}`,
          Math.floor(now / day),
          subscription,
          deliveries,
        );
    });
  const held = () =>
    sql
      .exec<{ deliveries: number; bytes: number; oldest: number | null }>(
        "SELECT count(*) AS deliveries, coalesce(sum(bytes), 0) AS bytes, min(saved_at) AS oldest FROM deliveries",
      )
      .one();
  return {
    prepare,
    waiting: (subscription: string, id: string, now: number) =>
      exists() &&
      sql
        .exec(
          "SELECT seq FROM deliveries WHERE subscription = ? AND id = ? AND (sent_at IS NOT NULL OR saved_at > ?)",
          subscription,
          id,
          now - limits.keepMs,
        )
        .toArray().length > 0,
    forget: () => {
      prepared = false;
    },
    save: (delivery: DeliveryToSave, now: number): SaveOutcome => {
      const known = sql
        .exec(
          "SELECT seq FROM deliveries WHERE subscription = ? AND id = ?",
          delivery.subscription,
          delivery.id,
        )
        .toArray();
      if (known.length > 0) return "already-saved";
      const bytes = delivery.sealed.byteLength;
      const before = held();
      if (before.deliveries >= limits.maxSaved || before.bytes + bytes > limits.maxSavedBytes)
        return "full";
      sql.exec(
        "INSERT INTO deliveries (id, app, subscription, sealed, bytes, saved_at) VALUES (?, ?, ?, ?, ?, ?)",
        delivery.id,
        delivery.app,
        delivery.subscription,
        delivery.sealed,
        bytes,
        now,
      );
      return "saved";
    },
    dropInterrupted: (now: number) => end(now, "unclear", "sent_at IS NOT NULL"),
    dropExpired: (now: number) =>
      end(now, "expired", "sent_at IS NULL AND saved_at <= ?", now - limits.keepMs),
    next: (most: number): ReadonlyArray<number> =>
      sql
        .exec<{ seq: number }>(
          "SELECT seq FROM deliveries WHERE sent_at IS NULL ORDER BY seq LIMIT ?",
          most,
        )
        .toArray()
        .map(({ seq }) => seq),
    claim: (seq: number, now: number): SavedDelivery | undefined => {
      const [row] = sql
        .exec<{
          seq: number;
          id: string;
          app: string;
          subscription: string;
          sealed: ArrayBuffer;
        }>(
          "UPDATE deliveries SET sent_at = ? WHERE seq = ? AND sent_at IS NULL AND saved_at > ? RETURNING seq, id, app, subscription, sealed",
          now,
          seq,
          now - limits.keepMs,
        )
        .toArray();
      return row === undefined ? undefined : { ...row, sealed: new Uint8Array(row.sealed) };
    },
    keep: (seq: number) => void sql.exec("UPDATE deliveries SET sent_at = NULL WHERE seq = ?", seq),
    end: (seq: number, ending: Exclude<Ending, "expired">, now: number) =>
      end(now, ending, "seq = ?", seq),
    pace: () =>
      sql
        .exec<{ refusals: number; resume_at: number }>("SELECT refusals, resume_at FROM pace")
        .toArray()[0] ?? { refusals: 0, resume_at: 0 },
    setPace: (refusals: number, resumeAt: number) =>
      void sql.exec(
        "INSERT INTO pace (one, refusals, resume_at) VALUES (1, ?, ?) ON CONFLICT (one) DO UPDATE SET refusals = excluded.refusals, resume_at = excluded.resume_at",
        refusals,
        resumeAt,
      ),
    isEmpty: () => held().deliveries === 0,
    report: (now: number): ReadonlyArray<SavedDeliveries> => {
      if (!exists()) return [];
      const waiting = new Map(
        sql
          .exec<{ subscription: string; waiting: number; oldest: number }>(
            "SELECT subscription, count(*) AS waiting, min(saved_at) AS oldest FROM deliveries GROUP BY subscription",
          )
          .toArray()
          .map((row) => [row.subscription, row]),
      );
      const ended = new Map(
        sql
          .exec<Record<"subscription", string> & Record<Ending, number>>(
            "SELECT subscription, sum(handled) AS handled, sum(failed) AS failed, sum(unclear) AS unclear, sum(expired) AS expired FROM counts WHERE day > ? GROUP BY subscription",
            Math.floor((now - limits.countsMs) / day),
          )
          .toArray()
          .map((row) => [row.subscription, row]),
      );
      return [...new Set([...waiting.keys(), ...ended.keys()])].map((subscription) => ({
        subscription,
        waiting: 0,
        oldest: null,
        handled: 0,
        failed: 0,
        unclear: 0,
        expired: 0,
        ...waiting.get(subscription),
        ...ended.get(subscription),
      }));
    },
  };
};
