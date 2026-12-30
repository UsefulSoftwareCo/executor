/**
 * The stub host's `files` capability, kept in the host Durable Object's own
 * SQLite storage in 1 MiB chunks, so a file never has to be whole in memory
 * on either side: a write reads its stream chunk by chunk, a stream reads
 * the rows one at a time.
 */
import type { FileInfo, Result } from "../src/contract.ts";

const CHUNK = 1024 * 1024;

const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const fail = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

interface Entry extends Record<string, SqlStorageValue> {
  readonly type: "File" | "Directory";
  readonly size: number;
}

export class FileStore {
  /** The largest single chunk a write received, for tests that check streaming. */
  largestChunk = 0;

  constructor(private readonly sql: SqlStorage) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS host_entries (path TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS host_chunks (path TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, seq))",
    );
    sql.exec("INSERT OR IGNORE INTO host_entries VALUES ('/', 'Directory', 0)");
  }

  #entry(path: string): Entry | undefined {
    return this.sql
      .exec<Entry>("SELECT type, size FROM host_entries WHERE path = ?", path)
      .toArray()[0];
  }

  #chunks(path: string, from: number) {
    return this.sql
      .exec<{ seq: number; data: ArrayBuffer }>(
        "SELECT seq, data FROM host_chunks WHERE path = ? AND seq >= ? ORDER BY seq",
        path,
        from,
      )
      .toArray();
  }

  read(path: string): Result<Uint8Array> {
    const entry = this.#entry(path);
    if (entry?.type !== "File") return fail("NotFound", path);
    const out = new Uint8Array(entry.size);
    let at = 0;
    for (const { data } of this.#chunks(path, 0)) {
      out.set(new Uint8Array(data), at);
      at += data.byteLength;
    }
    return ok(out);
  }

  stream(
    path: string,
    options?: { offset?: number; length?: number },
  ): Result<ReadableStream<Uint8Array>> {
    const entry = this.#entry(path);
    if (entry?.type !== "File") return fail("NotFound", path);
    const start = options?.offset ?? 0;
    const end = Math.min(
      entry.size,
      options?.length === undefined ? entry.size : start + options.length,
    );
    let seq = Math.floor(start / CHUNK);
    const sql = this.sql;
    return ok(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          const row = sql
            .exec<{ data: ArrayBuffer }>(
              "SELECT data FROM host_chunks WHERE path = ? AND seq = ?",
              path,
              seq,
            )
            .toArray()[0];
          const base = seq * CHUNK;
          if (row === undefined || base >= end) return controller.close();
          const bytes = new Uint8Array(row.data);
          controller.enqueue(
            bytes.slice(Math.max(0, start - base), Math.min(bytes.length, end - base)),
          );
          seq += 1;
        },
      }),
    );
  }

  async write(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { append?: boolean; exclusive?: boolean },
  ): Promise<Result<null>> {
    if (this.#entry(parent(path))?.type !== "Directory") return fail("NotFound", parent(path));
    const existing = this.#entry(path);
    if (existing?.type === "Directory") return fail("BadResource", path);
    if (options?.exclusive === true && existing !== undefined) return fail("AlreadyExists", path);
    const append = options?.append === true && existing !== undefined;
    let size = append ? existing.size : 0;
    let seq = 0;
    let pending = new Uint8Array(0);
    if (append) {
      const last = this.sql
        .exec<{ seq: number; data: ArrayBuffer }>(
          "SELECT seq, data FROM host_chunks WHERE path = ? ORDER BY seq DESC LIMIT 1",
          path,
        )
        .toArray()[0];
      if (last !== undefined) {
        seq = last.seq;
        pending = new Uint8Array(last.data);
      }
    }
    const temp = `${path}\u0000writing`;
    const target = append ? path : temp;
    this.sql.exec("DELETE FROM host_chunks WHERE path = ?", temp);
    const flush = (all: boolean) => {
      while (pending.length >= CHUNK || (all && pending.length > 0)) {
        const piece = pending.slice(0, CHUNK);
        this.sql.exec("INSERT OR REPLACE INTO host_chunks VALUES (?, ?, ?)", target, seq, piece);
        pending = pending.slice(piece.length);
        if (piece.length === CHUNK) seq += 1;
      }
    };
    const take = (bytes: Uint8Array) => {
      this.largestChunk = Math.max(this.largestChunk, bytes.length);
      size += bytes.length;
      const next = new Uint8Array(pending.length + bytes.length);
      next.set(pending);
      next.set(bytes, pending.length);
      pending = next;
      flush(false);
    };
    if (data instanceof Uint8Array) take(data);
    else {
      const reader = data.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(value);
      }
    }
    flush(true);
    if (!append) {
      this.sql.exec("DELETE FROM host_chunks WHERE path = ?", path);
      this.sql.exec("UPDATE host_chunks SET path = ? WHERE path = ?", path, temp);
    }
    this.sql.exec("INSERT OR REPLACE INTO host_entries VALUES (?, 'File', ?)", path, size);
    return ok(null);
  }

  stat(path: string): Result<FileInfo> {
    const entry = this.#entry(path);
    return entry === undefined
      ? fail("NotFound", path)
      : ok({ type: entry.type, size: entry.size, mtime: null });
  }

  list(path: string): Result<ReadonlyArray<string>> {
    if (this.#entry(path)?.type !== "Directory") return fail("NotFound", path);
    const prefix = path === "/" ? "/" : `${path}/`;
    const names = this.sql
      .exec<{ path: string }>(
        "SELECT path FROM host_entries WHERE path > ? AND path < ?",
        prefix,
        `${prefix}￿`,
      )
      .toArray()
      .map((row) => row.path.slice(prefix.length))
      .filter((rest) => rest !== "" && !rest.includes("/"));
    return ok(names.sort());
  }

  makeDirectory(path: string, options?: { recursive?: boolean }): Result<null> {
    if (options?.recursive !== true && this.#entry(parent(path))?.type !== "Directory")
      return fail("NotFound", parent(path));
    let current = "";
    for (const part of path.split("/").filter(Boolean)) {
      current += `/${part}`;
      if (this.#entry(current)?.type === "File") return fail("AlreadyExists", current);
      this.sql.exec("INSERT OR IGNORE INTO host_entries VALUES (?, 'Directory', 0)", current);
    }
    return ok(null);
  }

  copy(from: string, to: string): Result<null> {
    const entry = this.#entry(from);
    if (entry?.type !== "File") return fail("NotFound", from);
    this.sql.exec("DELETE FROM host_chunks WHERE path = ?", to);
    this.sql.exec(
      "INSERT INTO host_chunks SELECT ?, seq, data FROM host_chunks WHERE path = ?",
      to,
      from,
    );
    this.sql.exec("INSERT OR REPLACE INTO host_entries VALUES (?, 'File', ?)", to, entry.size);
    return ok(null);
  }

  rename(from: string, to: string): Result<null> {
    const entry = this.#entry(from);
    if (entry?.type !== "File") return fail("NotFound", from);
    this.sql.exec("DELETE FROM host_chunks WHERE path = ?", to);
    this.sql.exec("UPDATE host_chunks SET path = ? WHERE path = ?", to, from);
    this.sql.exec("DELETE FROM host_entries WHERE path = ?", from);
    this.sql.exec("INSERT OR REPLACE INTO host_entries VALUES (?, 'File', ?)", to, entry.size);
    return ok(null);
  }

  remove(path: string, options?: { recursive?: boolean }): Result<null> {
    const entry = this.#entry(path);
    if (entry === undefined || path === "/") return fail("NotFound", path);
    const inside = `${path}/`;
    const children = this.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM host_entries WHERE path > ? AND path < ?",
        inside,
        `${inside}￿`,
      )
      .toArray()[0]!.n;
    if (children > 0 && options?.recursive !== true)
      return fail("BadResource", `${path} is not empty`);
    for (const table of ["host_chunks", "host_entries"]) {
      this.sql.exec(
        `DELETE FROM ${table} WHERE path = ? OR (path > ? AND path < ?)`,
        path,
        inside,
        `${inside}￿`,
      );
    }
    return ok(null);
  }
}
