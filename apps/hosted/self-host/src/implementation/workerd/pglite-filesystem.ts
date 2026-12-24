import { BaseFilesystem, ERRNO_CODES, type FsStats } from "@electric-sql/pglite/basefs";
import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { posix } from "node:path";

const blockSize = 8192;
const heldBlocksLimit = (32 * 1024 * 1024) / blockSize;
const directoryMode = 0o040000;
const fileMode = 0o100000;
const Entry = Schema.Struct({
  inode: Schema.Int,
  path: Schema.NullOr(Schema.String),
  mode: Schema.Int,
  size: Schema.Int,
  atime: Schema.Number,
  mtime: Schema.Number,
  ctime: Schema.Number,
});
const decodeEntry = Schema.decodeUnknownSync(Entry);
const Block = Schema.Struct({
  data: Schema.declare((value): value is ArrayBuffer => value instanceof ArrayBuffer),
});
const decodeBlock = Schema.decodeUnknownSync(Block);

interface File {
  readonly inode: number;
  path: string | null;
  mode: number;
  size: number;
  atime: number;
  mtime: number;
  ctime: number;
  readonly held: Map<number, Uint8Array>;
  storedBlocksEnd: number;
}

class FilesystemError extends Error {
  readonly code: number;
  constructor(code: number) {
    super("PostgreSQL filesystem operation failed");
    this.code = code;
  }
}
const fail = (code: number): never => {
  throw new FilesystemError(code);
};
const normalize = (path: string) => posix.resolve("/", path);
const isDirectory = (entry: File) => (entry.mode & 0o170000) === directoryMode;
const checkInteger = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) fail(ERRNO_CODES.EINVAL);
};

export class PgliteFilesystem extends BaseFilesystem {
  readonly #storage: DurableObjectStorage;
  readonly #descriptors = new Map<number, File>();
  readonly #files = new Map<string, File>();
  readonly #changed = new Set<File>();
  readonly #removed = new Set<number>();
  #heldBlocks = 0;
  #nextInode = 1;
  #nextDescriptor = 3;

  constructor(storage: DurableObjectStorage) {
    super();
    this.#storage = storage;
    storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS executor_pg_files (
        inode INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT UNIQUE,
        mode INTEGER NOT NULL,
        size INTEGER NOT NULL,
        atime REAL NOT NULL,
        mtime REAL NOT NULL,
        ctime REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS executor_pg_blocks (
        inode INTEGER NOT NULL,
        block INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (inode, block)
      );
    `);
    storage.transactionSync(() => {
      storage.sql.exec(`DELETE FROM executor_pg_blocks WHERE inode IN
        (SELECT inode FROM executor_pg_files WHERE path IS NULL)`);
      storage.sql.exec("DELETE FROM executor_pg_files WHERE path IS NULL");
    });
    for (const row of storage.sql.exec("SELECT * FROM executor_pg_files").toArray()) {
      const entry = decodeEntry(row);
      if (entry.path === null) continue;
      this.#files.set(entry.path, { ...entry, held: new Map(), storedBlocksEnd: Infinity });
      this.#nextInode = Math.max(this.#nextInode, entry.inode + 1);
    }
    this.mkdir("/", { recursive: true });
  }

  resetBootstrap(): void {
    if (this.#descriptors.size !== 0) throw new Error("Cannot reset an open PostgreSQL filesystem");
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec("DELETE FROM executor_pg_blocks; DELETE FROM executor_pg_files;");
    });
    this.#files.clear();
    this.#changed.clear();
    this.#removed.clear();
    this.#heldBlocks = 0;
    this.mkdir("/", { recursive: true });
  }

  #flush(): void {
    if (this.#changed.size === 0 && this.#removed.size === 0) return;
    const sql = this.#storage.sql;
    this.#storage.transactionSync(() => {
      for (const inode of this.#removed) {
        sql.exec("DELETE FROM executor_pg_blocks WHERE inode = ?", inode);
        sql.exec("DELETE FROM executor_pg_files WHERE inode = ?", inode);
      }
      for (const { inode } of this.#changed)
        sql.exec("UPDATE executor_pg_files SET path = NULL WHERE inode = ?", inode);
      for (const file of this.#changed) {
        sql.exec(
          `INSERT INTO executor_pg_files(inode, path, mode, size, atime, mtime, ctime)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(inode) DO UPDATE SET path = excluded.path, mode = excluded.mode,
              size = excluded.size, atime = excluded.atime, mtime = excluded.mtime,
              ctime = excluded.ctime`,
          file.inode,
          file.path,
          file.mode,
          file.size,
          file.atime,
          file.mtime,
          file.ctime,
        );
        if (file.storedBlocksEnd !== Infinity)
          sql.exec(
            "DELETE FROM executor_pg_blocks WHERE inode = ? AND block >= ?",
            file.inode,
            file.storedBlocksEnd,
          );
        for (const [block, data] of file.held)
          sql.exec(
            "INSERT OR REPLACE INTO executor_pg_blocks VALUES (?, ?, ?)",
            file.inode,
            block,
            data,
          );
      }
    });
    for (const file of this.#changed) {
      file.held.clear();
      file.storedBlocksEnd = Infinity;
    }
    this.#changed.clear();
    this.#removed.clear();
    this.#heldBlocks = 0;
  }

  #file(path: string): File {
    return this.#files.get(normalize(path)) ?? fail(ERRNO_CODES.ENOENT);
  }
  #descriptor(descriptor: number): File {
    return this.#descriptors.get(descriptor) ?? fail(ERRNO_CODES.EBADF);
  }
  #parent(path: string): void {
    if (!isDirectory(this.#file(posix.dirname(normalize(path))))) fail(ERRNO_CODES.ENOTDIR);
  }
  #create(path: string, mode: number): File {
    const now = Date.now();
    const file: File = {
      inode: this.#nextInode++,
      path: normalize(path),
      mode,
      size: 0,
      atime: now,
      mtime: now,
      ctime: now,
      held: new Map(),
      storedBlocksEnd: Infinity,
    };
    this.#files.set(normalize(path), file);
    this.#changed.add(file);
    return file;
  }
  #block(file: File, block: number): Uint8Array | undefined {
    const held = file.held.get(block);
    if (held !== undefined || block >= file.storedBlocksEnd) return held;
    const row = this.#storage.sql
      .exec("SELECT data FROM executor_pg_blocks WHERE inode = ? AND block = ?", file.inode, block)
      .toArray()[0];
    return row === undefined ? undefined : new Uint8Array(decodeBlock(row).data);
  }
  #hold(file: File, block: number, whole: boolean): Uint8Array {
    const held = file.held.get(block);
    if (held !== undefined) return held;
    const data = (whole ? undefined : this.#block(file, block)) ?? new Uint8Array(blockSize);
    file.held.set(block, data);
    this.#heldBlocks++;
    this.#changed.add(file);
    return data;
  }
  #release(file: File, from: number): void {
    for (const block of file.held.keys())
      if (block >= from && file.held.delete(block)) this.#heldBlocks--;
  }
  #remove(file: File): void {
    if (file.path !== null) this.#files.delete(file.path);
    file.path = null;
    if ([...this.#descriptors.values()].includes(file)) {
      this.#changed.add(file);
      return;
    }
    this.#release(file, 0);
    this.#changed.delete(file);
    this.#removed.add(file.inode);
  }
  #stats(file: File): FsStats {
    return {
      dev: 1,
      ino: file.inode,
      mode: file.mode,
      nlink: file.path === null ? 0 : 1,
      uid: 1000,
      gid: 1000,
      rdev: 0,
      size: file.size,
      blksize: blockSize,
      blocks: Math.ceil(file.size / 512),
      atime: file.atime,
      mtime: file.mtime,
      ctime: file.ctime,
    };
  }

  override chmod(path: string, mode: number): void {
    const file = this.#file(path);
    file.mode = (file.mode & 0o170000) | (mode & 0o7777);
    file.ctime = Date.now();
    this.#changed.add(file);
  }
  override close(descriptor: number): void {
    const file = this.#descriptor(descriptor);
    this.#descriptors.delete(descriptor);
    if (file.path === null) this.#remove(file);
  }
  override fstat(descriptor: number): FsStats {
    return this.#stats(this.#descriptor(descriptor));
  }
  override lstat(path: string): FsStats {
    return this.#stats(this.#file(path));
  }

  override mkdir(path: string, options: { recursive?: boolean; mode?: number } = {}): void {
    const normalized = normalize(path);
    const existing = this.#files.get(normalized);
    if (existing !== undefined) {
      if (!isDirectory(existing)) fail(ERRNO_CODES.ENOTDIR);
      if (!options.recursive) fail(ERRNO_CODES.EEXIST);
      return;
    }
    if (normalized !== "/") {
      if (options.recursive) this.mkdir(posix.dirname(normalized), options);
      this.#parent(normalized);
    }
    this.#create(normalized, directoryMode | (options.mode ?? 0o700));
  }

  override open(path: string, flags = "r+", mode = 0o600): number {
    let file = this.#files.get(normalize(path));
    if (file === undefined) {
      if (!/^[wa]/.test(flags)) return fail(ERRNO_CODES.ENOENT);
      this.#parent(path);
      file = this.#create(path, fileMode | mode);
    } else if (flags.includes("x")) return fail(ERRNO_CODES.EEXIST);
    if (isDirectory(file)) return fail(ERRNO_CODES.EISDIR);
    if (flags.startsWith("w")) this.truncate(path, 0);
    const descriptor = this.#nextDescriptor++;
    this.#descriptors.set(descriptor, file);
    return descriptor;
  }

  override readdir(path: string): string[] {
    const normalized = normalize(path);
    if (!isDirectory(this.#file(normalized))) return fail(ERRNO_CODES.ENOTDIR);
    const prefix = normalized === "/" ? "/" : `${normalized}/`;
    const names: string[] = [];
    for (const file of this.#files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const relative = file.slice(prefix.length);
      if (relative.length > 0 && !relative.includes("/")) names.push(relative);
    }
    return names;
  }

  override read(
    descriptor: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number {
    const file = this.#descriptor(descriptor);
    for (const value of [offset, length, position]) checkInteger(value);
    if (offset + length > buffer.byteLength) return fail(ERRNO_CODES.EINVAL);
    const count = Math.max(0, Math.min(length, file.size - position));
    for (let read = 0; read < count;) {
      const location = position + read;
      const within = location % blockSize;
      const size = Math.min(blockSize - within, count - read);
      const data = this.#block(file, Math.floor(location / blockSize));
      if (data === undefined) buffer.fill(0, offset + read, offset + read + size);
      else buffer.set(data.subarray(within, within + size), offset + read);
      read += size;
    }
    return count;
  }

  override write(
    descriptor: number,
    input: Uint8Array | ArrayBuffer,
    offset: number,
    length: number,
    position: number,
  ): number {
    const file = this.#descriptor(descriptor);
    const buffer = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    for (const value of [offset, length, position, position + length]) checkInteger(value);
    if (offset + length > buffer.byteLength) return fail(ERRNO_CODES.EINVAL);
    if (length === 0) return 0;
    for (let written = 0; written < length;) {
      const location = position + written;
      const within = location % blockSize;
      const size = Math.min(blockSize - within, length - written);
      this.#hold(file, Math.floor(location / blockSize), size === blockSize).set(
        buffer.subarray(offset + written, offset + written + size),
        within,
      );
      written += size;
    }
    file.size = Math.max(file.size, position + length);
    file.mtime = file.ctime = Date.now();
    this.#changed.add(file);
    if (this.#heldBlocks > heldBlocksLimit) this.#flush();
    return length;
  }

  override writeFile(
    path: string,
    data: string | Uint8Array,
    options: { encoding?: string; mode?: number; flag?: string } = {},
  ): void {
    if (options.encoding !== undefined && !["utf8", "utf-8"].includes(options.encoding))
      fail(ERRNO_CODES.EINVAL);
    const buffer = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const descriptor = this.open(path, options.flag ?? "w", options.mode);
    try {
      this.write(
        descriptor,
        buffer,
        0,
        buffer.byteLength,
        options.flag?.startsWith("a") ? this.fstat(descriptor).size : 0,
      );
    } finally {
      this.close(descriptor);
    }
  }

  override truncate(path: string, length: number): void {
    checkInteger(length);
    const file = this.#file(path);
    if (isDirectory(file)) fail(ERRNO_CODES.EISDIR);
    if (length < file.size) {
      const kept = Math.ceil(length / blockSize);
      this.#release(file, kept);
      file.storedBlocksEnd = Math.min(file.storedBlocksEnd, kept);
      if (length % blockSize !== 0)
        this.#hold(file, Math.floor(length / blockSize), false).fill(0, length % blockSize);
    }
    file.size = length;
    file.mtime = file.ctime = Date.now();
    this.#changed.add(file);
  }

  override rename(from: string, to: string): void {
    const source = normalize(from),
      destination = normalize(to);
    const file = this.#file(source);
    if (source === destination) return;
    if (source === "/" || destination === "/" || destination.startsWith(`${source}/`))
      fail(ERRNO_CODES.EINVAL);
    this.#parent(destination);
    const existing = this.#files.get(destination);
    if (existing !== undefined) {
      if (isDirectory(existing) !== isDirectory(file))
        fail(isDirectory(existing) ? ERRNO_CODES.EISDIR : ERRNO_CODES.ENOTDIR);
      if (isDirectory(existing) && this.readdir(destination).length > 0)
        fail(ERRNO_CODES.ENOTEMPTY);
      this.#remove(existing);
    }
    const moved = [...this.#files].filter(
      ([path]) => path === source || path.startsWith(`${source}/`),
    );
    for (const [path, entry] of moved) {
      this.#files.delete(path);
      entry.path = destination + path.slice(source.length);
      entry.ctime = Date.now();
      this.#files.set(entry.path, entry);
      this.#changed.add(entry);
    }
  }

  override rmdir(path: string): void {
    const file = this.#file(path);
    if (normalize(path) === "/") fail(ERRNO_CODES.EINVAL);
    if (this.readdir(path).length > 0) fail(ERRNO_CODES.ENOTEMPTY);
    this.#remove(file);
  }
  override unlink(path: string): void {
    const file = this.#file(path);
    if (isDirectory(file)) fail(ERRNO_CODES.EISDIR);
    this.#remove(file);
  }
  override utimes(path: string, atime: number, mtime: number): void {
    const file = this.#file(path);
    file.atime = atime;
    file.mtime = mtime;
    file.ctime = Date.now();
    this.#changed.add(file);
  }

  // external: a Durable Object syncs to disk, on its only thread, after each turn that wrote storage,
  // and its output gate holds every response and outgoing request until that sync is done.
  override async syncToFs(): Promise<void> {
    if (this.pg?.isInTransaction() !== true) this.#flush();
  }
  override async closeFs(): Promise<void> {
    this.#flush();
    await this.#storage.sync();
  }
}
