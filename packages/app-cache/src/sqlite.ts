export interface CacheSqlStorage {
  readonly sql: {
    readonly exec: (
      query: string,
      ...bindings: (string | number | null)[]
    ) => {
      readonly toArray: () => readonly unknown[];
      readonly one: () => unknown;
    };
  };
  readonly transactionSync: <A>(work: () => A) => A;
}
import { Effect, Schema } from "effect";
import { CacheCommand, CacheEntry, CacheError, cacheLimits } from "./contracts/cache.ts";

const Cleared = Schema.Struct({ until: Schema.NullOr(Schema.Number) });
const Row = Schema.Struct({
  value: Schema.NullOr(Schema.String),
  version: Schema.String,
  fresh: Schema.Number,
  stale: Schema.Number,
  lease: Schema.NullOr(Schema.String),
  lease_until: Schema.Number,
  bytes: Schema.Number,
});
const Usage = Schema.Struct({ bytes: Schema.Number, count: Schema.Number });
const expiryHeadroomMs = 60 * 60 * 1_000;
const shortestRetentionWithHeadroomMs = 24 * 60 * 60 * 1_000;
const catalogManifest = '{"revision":"*';
const crowdedShare = 0.9;
const shareLeftByEviction = 0.95;
const longestAheadOfPartsMs = expiryHeadroomMs + cacheLimits.loadTimeoutMs;
const Cutoff = Schema.Struct({ cutoff: Schema.NullOr(Schema.Number) });

const initialize = (storage: CacheSqlStorage) =>
  storage.transactionSync(() => {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS executor_cache (
      namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT, version TEXT NOT NULL,
      fresh REAL NOT NULL, stale REAL NOT NULL, lease TEXT, lease_until REAL NOT NULL,
      bytes INTEGER NOT NULL, touched REAL NOT NULL, PRIMARY KEY(namespace, key)
    )`);
    storage.sql.exec("CREATE INDEX IF NOT EXISTS executor_cache_expiry ON executor_cache(stale)");
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS executor_cache_usage (
      id INTEGER PRIMARY KEY CHECK (id = 0), bytes INTEGER NOT NULL, count INTEGER NOT NULL
    )`);
    if (storage.sql.exec("SELECT id FROM executor_cache_usage").toArray().length === 0)
      storage.sql.exec(
        "INSERT INTO executor_cache_usage SELECT 0, coalesce(sum(bytes), 0), count(*) FROM executor_cache",
      );
    storage.sql
      .exec(`CREATE TRIGGER IF NOT EXISTS executor_cache_inserted AFTER INSERT ON executor_cache
      BEGIN UPDATE executor_cache_usage SET bytes = bytes + NEW.bytes, count = count + 1 WHERE id = 0; END`);
    storage.sql
      .exec(`CREATE TRIGGER IF NOT EXISTS executor_cache_deleted AFTER DELETE ON executor_cache
      BEGIN UPDATE executor_cache_usage SET bytes = bytes - OLD.bytes, count = count - 1 WHERE id = 0; END`);
    storage.sql
      .exec(`CREATE TRIGGER IF NOT EXISTS executor_cache_resized AFTER UPDATE OF bytes ON executor_cache
      BEGIN UPDATE executor_cache_usage SET bytes = bytes - OLD.bytes + NEW.bytes WHERE id = 0; END`);
  });

export interface SqliteCacheResult {
  readonly reply: Schema.Json;
  readonly replaced: boolean;
  readonly expiredReadableUntil: number | null;
}

export const refusalOf = ({ reason, limit }: CacheError) =>
  limit === undefined ? reason : `${reason}:${limit}`;

export const sqliteCache = (storage: CacheSqlStorage) => {
  let initialized = false;
  return (namespace: string, input: unknown) =>
    Effect.try({
      try: (): SqliteCacheResult => {
        const command = Schema.decodeUnknownSync(CacheCommand)(input);
        if (namespace.length > 256) throw new CacheError({ reason: "invalid" });
        if (!initialized) {
          initialize(storage);
          initialized = true;
        }
        const now = Date.now();
        let replaced = false;
        let expiredReadableUntil: number | null = null;
        const reply = storage.transactionSync((): Schema.Json => {
          const sweep = () => {
            if (!replaced)
              expiredReadableUntil = Schema.decodeUnknownSync(Cleared)(
                storage.sql
                  .exec(
                    "SELECT max(max(stale, lease_until, touched)) AS until FROM executor_cache WHERE stale < ? AND lease_until < ? AND value IS NOT NULL",
                    now,
                    now,
                  )
                  .one(),
              ).until;
            storage.sql.exec(
              "DELETE FROM executor_cache WHERE stale < ? AND lease_until < ?",
              now,
              now,
            );
          };
          const read = (key: string) => {
            const row = storage.sql
              .exec(
                "SELECT value, version, fresh, stale, lease, lease_until, bytes FROM executor_cache WHERE namespace = ? AND key = ?",
                namespace,
                key,
              )
              .toArray()[0];
            if (row === undefined) return undefined;
            const decoded = Schema.decodeUnknownSync(Row)(row);
            return decoded.stale < now && decoded.lease_until < now ? undefined : decoded;
          };
          const entry = (row: typeof Row.Type | undefined): CacheEntry | null =>
            row === undefined || row.value === null
              ? null
              : {
                  value: JSON.parse(row.value) as Schema.Json,
                  version: row.version,
                  freshUntil: row.fresh,
                  staleUntil: row.stale,
                };
          const write = (key: string, entry: CacheEntry, headroom = 0) => {
            const value = JSON.stringify(entry.value);
            const bytes = new TextEncoder().encode(value).byteLength;
            if (bytes > cacheLimits.entryBytes)
              throw new CacheError({ reason: "capacity", limit: "entryBytes" });
            if (entry.freshUntil > entry.staleUntil) throw new CacheError({ reason: "capacity" });
            const latest = now + cacheLimits.retentionMs;
            const askedStale = Math.min(entry.staleUntil, latest);
            const askedFresh = Math.min(entry.freshUntil, askedStale);
            const extra = askedStale - now >= shortestRetentionWithHeadroomMs ? headroom : 0;
            const row = read(key);
            const covers = (kept: number, asked: number) => kept >= asked && kept <= asked + extra;
            if (
              extra > 0 &&
              row !== undefined &&
              row.value === value &&
              row.lease === null &&
              covers(row.stale, askedStale) &&
              covers(row.fresh, askedFresh)
            )
              return;
            const staleUntil = Math.min(askedStale + extra, latest);
            const freshUntil = Math.min(askedFresh + extra, staleUntil);
            const previous = row?.value ?? null;
            if (previous !== null && previous !== value) replaced = true;
            const resize = row?.bytes === bytes ? "" : "bytes=excluded.bytes, ";
            storage.sql.exec(
              `INSERT INTO executor_cache VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
            ON CONFLICT(namespace, key) DO UPDATE SET value=excluded.value, version=excluded.version,
            fresh=excluded.fresh, stale=excluded.stale, lease=NULL, lease_until=0, ${resize}touched=excluded.touched`,
              namespace,
              key,
              value,
              entry.version,
              freshUntil,
              staleUntil,
              bytes,
              now,
            );
          };
          const used = () =>
            Schema.decodeUnknownSync(Usage)(
              storage.sql.exec("SELECT bytes, count FROM executor_cache_usage WHERE id = 0").one(),
            );
          const exceeded = (share: number) => {
            const { bytes, count } = used();
            if (bytes > cacheLimits.totalBytes * share) return "totalBytes";
            if (count > cacheLimits.totalEntries * share) return "totalEntries";
            return undefined;
          };
          const evictOldest = () => {
            const { bytes, count } = used();
            const publishedBeforeItsParts = `touched - (fresh < stale OR ifnull(value GLOB '${catalogManifest}', 0)) * ${longestAheadOfPartsMs}`;
            const { cutoff } = Schema.decodeUnknownSync(Cutoff)(
              storage.sql
                .exec(
                  `SELECT max(age) AS cutoff FROM (
                    SELECT age, sum(bytes) OVER oldest - bytes AS freed, row_number() OVER oldest AS place
                    FROM (
                      SELECT ${publishedBeforeItsParts} AS age, bytes FROM executor_cache WHERE touched < ?
                    ) WINDOW oldest AS (ORDER BY age ROWS UNBOUNDED PRECEDING)
                  ) WHERE freed < ? OR place <= ?`,
                  now,
                  bytes - cacheLimits.totalBytes * shareLeftByEviction,
                  count - cacheLimits.totalEntries * shareLeftByEviction,
                )
                .one(),
            );
            if (cutoff === null) return;
            const evicted = `touched < ? AND ${publishedBeforeItsParts} <= ?`;
            storage.sql.exec(
              `DELETE FROM executor_cache WHERE ${evicted} AND lease_until <= ?`,
              now,
              cutoff,
              now,
            );
            storage.sql.exec(
              `UPDATE executor_cache SET value = NULL, bytes = 0, fresh = ?, stale = ? WHERE ${evicted} AND value IS NOT NULL`,
              now,
              now,
              now,
              cutoff,
            );
            replaced = true;
          };
          const bound = () => {
            if (exceeded(1) === undefined) return;
            evictOldest();
            const limit = exceeded(1);
            if (limit !== undefined) throw new CacheError({ reason: "capacity", limit });
          };
          const claim = (key: string) => {
            sweep();
            const lease = crypto.randomUUID();
            storage.sql.exec(
              `INSERT INTO executor_cache VALUES (?, ?, NULL, ?, 0, ?, ?, ?, 0, ?)
              ON CONFLICT(namespace, key) DO UPDATE SET lease=excluded.lease, lease_until=excluded.lease_until`,
              namespace,
              key,
              lease,
              now + cacheLimits.leaseMs,
              lease,
              now + cacheLimits.leaseMs,
              now,
            );
            bound();
            return lease;
          };
          switch (command.operation) {
            case "read": {
              if (command.keys.length > cacheLimits.batchEntries)
                throw new CacheError({ reason: "capacity", limit: "batchEntries" });
              let bytes = 0;
              return command.keys.map((key) => {
                const row = read(key);
                if (row === undefined || row.value === null) return null;
                bytes += row.bytes;
                if (bytes > cacheLimits.batchBytes)
                  throw new CacheError({ reason: "capacity", limit: "batchBytes" });
                return entry(row);
              });
            }
            case "acquire": {
              const row = read(command.key);
              const current = entry(row);
              const wanted =
                (command.version === undefined || (current?.version ?? null) === command.version) &&
                (command.refresh || current === null || now >= current.freshUntil);
              const lease =
                wanted && (row === undefined || row.lease_until <= now) ? claim(command.key) : null;
              if (command.reads === undefined || command.reads.length > cacheLimits.batchEntries)
                return { entry: current, lease };
              let bytes = 0;
              const reads: (CacheEntry | null)[] = [];
              for (const key of command.reads) {
                const found = read(key);
                if (found === undefined || found.value === null) {
                  reads.push(null);
                  continue;
                }
                bytes += found.bytes;
                if (bytes > cacheLimits.batchBytes) return { entry: current, lease };
                reads.push(entry(found));
              }
              return { entry: current, lease, reads };
            }
            case "claim": {
              const row = read(command.key);
              if (
                (row?.value === null ? null : (row?.version ?? null)) !== command.version ||
                (row !== undefined && row.lease_until > now)
              )
                return null;
              return claim(command.key);
            }
            case "publish": {
              const row = read(command.key);
              if (row?.lease !== command.lease || row.lease_until <= now) return false;
              write(command.key, command.entry);
              sweep();
              bound();
              return true;
            }
            case "write": {
              if (command.entries.length > cacheLimits.batchEntries)
                throw new CacheError({ reason: "capacity", limit: "batchEntries" });
              if (
                new TextEncoder().encode(JSON.stringify(command.entries)).byteLength >
                cacheLimits.batchBytes
              )
                throw new CacheError({ reason: "capacity", limit: "batchBytes" });
              sweep();
              const headroom = exceeded(crowdedShare) === undefined ? expiryHeadroomMs : 0;
              for (const { key, entry } of command.entries) write(key, entry, headroom);
              bound();
              return null;
            }
            case "invalidate":
              sweep();
              if (
                !replaced &&
                storage.sql
                  .exec(
                    "SELECT 1 FROM executor_cache WHERE namespace = ? AND key = ? AND value IS NOT NULL LIMIT 1",
                    namespace,
                    command.key,
                  )
                  .toArray().length > 0
              )
                replaced = true;
              storage.sql.exec(
                "DELETE FROM executor_cache WHERE namespace = ? AND key = ?",
                namespace,
                command.key,
              );
              return null;
            case "renew": {
              const row = read(command.key);
              if (row?.lease !== command.lease || row.lease_until <= now) return false;
              storage.sql.exec(
                "UPDATE executor_cache SET lease_until=? WHERE namespace=? AND key=? AND lease=?",
                now + cacheLimits.leaseMs,
                namespace,
                command.key,
                command.lease,
              );
              return true;
            }
            case "release":
              storage.sql.exec(
                "UPDATE executor_cache SET lease=NULL, lease_until=min(lease_until, ?) WHERE namespace=? AND key=? AND lease=?",
                now,
                namespace,
                command.key,
                command.lease,
              );
              return null;
          }
        });
        return { reply, replaced, expiredReadableUntil };
      },
      catch: (error) =>
        error instanceof CacheError ? error : new CacheError({ reason: "storage" }),
    });
};
