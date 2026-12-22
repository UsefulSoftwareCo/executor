import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright";
import { packCache, unpackCache, type CacheFiles } from "./cache-files.ts";

export type State = Awaited<ReturnType<BrowserContext["storageState"]>> & {
  browserMajor?: number;
  nativeFiles?: Files;
};

// external: Chromium must close its LevelDB files before copying site storage. Playwright JSON loses native IndexedDB values.
const siteStorage = {
  directories: ["IndexedDB", "Local Storage", "File System", "WebStorage"],
  limit: 47 * 1024 * 1024,
};
export const httpCacheBytes = 32 * 1024 * 1024;
const httpCache = { directories: ["Cache", "Code Cache"], limit: 2 * httpCacheBytes };
type Files = Array<{ path: string; data: string }>;
const maxFiles = 4096;
const nativeLimit = 64 * 1024 * 1024;
const cacheDownloadMs = 5000;
const cacheUploadMs = 10_000;
const storagePath = (profile: string, path: string, { directories } = siteStorage) => {
  const parts = path.split("/");
  if (
    parts.length < 2 ||
    !directories.includes(parts[0] ?? "") ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\:\0]/u.test(part))
  )
    throw new Error("Invalid browser storage path");
  return join(profile, ...parts);
};
export const restoreFiles = async (
  profile: string,
  files: Files | CacheFiles,
  storage = siteStorage,
) => {
  if (files.length > maxFiles) throw new Error("Too many storage files");
  for (const { path, data } of files) {
    const file = storagePath(profile, path, storage);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const bytes = typeof data === "string" ? Buffer.from(data, "base64") : data;
    await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  }
};
const collectFiles = async (profile: string, storage: typeof siteStorage) => {
  const files: CacheFiles = [];
  let size = 0;
  const collect = async (dir: string): Promise<void> => {
    const items = await readdir(join(profile, dir), { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && storage.directories.includes(dir)) return [];
        throw error;
      },
    );
    for (const item of items) {
      const path = dir + "/" + item.name;
      const file = storagePath(profile, path, storage);
      if (item.isDirectory()) await collect(path);
      else if (item.isFile() && !["LOCK", "LOG", "LOG.old"].includes(item.name)) {
        size += (await stat(file)).size;
        if (size > storage.limit || files.length >= maxFiles)
          throw new Error("Browser storage limit exceeded");
        files.push({ path, data: await readFile(file) });
      }
    }
  };
  for (const dir of storage.directories) await collect(dir);
  return files;
};
export const captureFiles = async (profile: string): Promise<Files> =>
  (await collectFiles(profile, siteStorage)).map(({ path, data }) => ({
    path,
    data: data.toString("base64"),
  }));
export const restoreCache = (profile: string, files: CacheFiles) =>
  restoreFiles(profile, files, httpCache);
export const captureCache = (profile: string) => collectFiles(profile, httpCache);
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const maxStateBytes = 8 * 1024 * 1024;

export const snapshots = (
  root: string,
  masterKey: string,
  remote?: { url: string; secret: string; send?: (request: Request) => Promise<Response> },
) => {
  if (!/^[0-9a-f]{64}$/u.test(masterKey)) throw new Error("Expected a 256-bit hex snapshot key");
  const key = Buffer.from(masterKey, "hex");
  const limit = nativeLimit;
  const versions = new Map<string, string>();
  const marker = (scope: string) => join(root, ".erased-" + scope);
  const exists = async (path: string) =>
    stat(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
  const erasing = new Set<string>();
  const operations = new Map<Promise<unknown>, string>();
  const blocked = async (id: string) => {
    const scope = id.split(".")[0] ?? id;
    return (
      erasing.has("all") ||
      erasing.has(scope) ||
      (await exists(marker("all"))) ||
      (await exists(marker(scope)))
    );
  };
  const run = async <A>(id: string, work: () => Promise<A>) => {
    const operation = (async () => {
      if (await blocked(id)) throw new Error("Deleted browser profile");
      return work();
    })();
    operations.set(operation, id);
    try {
      return await operation;
    } finally {
      operations.delete(operation);
    }
  };
  const send = async (name: string, ms: number, body?: Buffer, headers = {}) => {
    if (!remote || new URL(remote.url).protocol !== "https:")
      throw new Error("Invalid snapshot service");
    return (remote.send ?? fetch)(
      new Request(remote.url + "/" + name, {
        redirect: "error",
        signal: AbortSignal.timeout(ms),
        headers: {
          authorization: "Bearer " + remote.secret,
          ...(body ? { "content-length": String(body.length) } : {}),
          ...headers,
        },
        ...(body ? { method: "PUT", body: new Uint8Array(body) } : {}),
      }),
    );
  };
  const request = async (
    id: string,
    body?: Buffer,
    expected?: string,
  ): Promise<Buffer | undefined> => {
    const response = await send(
      id,
      15000,
      body,
      body ? { "x-snapshot-version": expected ?? "absent" } : {},
    );
    if (response.status === 410) {
      versions.delete(id);
      await rm(pending(id), { force: true });
      throw new Conflict("Deleted browser profile");
    }
    if (body && response.status === 412) {
      const existing = await request(id);
      if (existing?.equals(body)) return existing;
      throw new Conflict("Browser snapshot changed");
    }
    if (!body && response.status === 404) {
      versions.delete(id);
      return undefined;
    }
    if (!response.ok) throw new Error("Snapshot service unavailable");
    const version = response.headers.get("x-snapshot-version");
    if (!version) throw new Error("Missing browser snapshot version");
    versions.set(id, version);
    return Buffer.from(await response.arrayBuffer());
  };
  class Conflict extends Error {}
  const pending = (id: string) => join(root, id + ".pending");
  const cached = (id: string) => join(root, id + ".cache");
  const readPending = (id: string) =>
    readFile(pending(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  const flush = async (id: string, record: Buffer, recover = false) => {
    const split = record.indexOf(10);
    if (split < 1 || split > 256) throw new Error("Invalid checkpoint version");
    const expected = record.toString("utf8", 0, split);
    const bytes = record.subarray(split + 1);
    if (recover) decrypt(id, bytes);

    for (let attempt = 0; ; attempt++) {
      try {
        await request(id, bytes, expected);
        break;
      } catch (error) {
        if (error instanceof Conflict || attempt >= 2) throw error;
        await delay(100 * 2 ** attempt);
      }
    }
    await rm(pending(id));
  };
  const encrypt = (id: string, content: Buffer | string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(content), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  };
  const replace = async (path: string, id: string, bytes: Buffer) => {
    const temp = join(root, id + "." + randomBytes(12).toString("hex"));
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: "wx", flush: true });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    if (await blocked(id)) {
      await rm(path, { force: true });
      throw new Error("Deleted browser profile");
    }
  };
  const decrypt = (id: string, bytes: Buffer) => {
    if (bytes.length < 28 || bytes.length > limit) throw new Error("Invalid snapshot size");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  };
  const load = async (id: string): Promise<State | undefined> => {
    const record = remote && (await readPending(id));
    if (record) await flush(id, record, true);
    const bytes = remote
      ? await request(id)
      : await readFile(join(root, id)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
    return bytes && JSON.parse(decrypt(id, bytes).toString("utf8"));
  };
  const uploadCache = (id: string, bytes: Buffer) =>
    run(id, async () => {
      const response = await send(id + ".cache", cacheUploadMs, bytes);
      await response.body?.cancel();
    }).catch(() => undefined);
  const downloadCache = async (id: string) => {
    const response = await send(id + ".cache", cacheDownloadMs);
    if (!response.ok) throw new Error("Missing browser cache");
    return Buffer.from(await response.arrayBuffer());
  };
  return {
    async erase(scope?: string) {
      erasing.add(scope ?? "all");
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(marker(scope ?? "all"), "", { mode: 0o600, flush: true });
      const matches = (id: string) => !scope || id.split(".")[0] === scope;
      await Promise.allSettled(
        [...operations].filter(([, id]) => matches(id)).map(([operation]) => operation),
      );
      for (const id of versions.keys()) if (matches(id)) versions.delete(id);
      for (const file of await readdir(root)) {
        if (
          /^[a-f0-9]{64}(?:\.[a-f0-9]{64})?(?:\.(?:pending|cache|[a-f0-9]{24}))?$/u.test(file) &&
          matches(file)
        ) {
          await rm(join(root, file), { force: true });
        }
      }
    },
    load(id: string) {
      return run(id, () => load(id));
    },
    async loadCache(id: string): Promise<CacheFiles> {
      return run(id, async () => {
        const decode = (bytes: Buffer) =>
          unpackCache(decrypt(id + ".cache", bytes), httpCache.limit);
        try {
          return await decode(await readFile(cached(id)));
        } catch {
          await rm(cached(id), { force: true });
        }
        if (!remote) return [];
        return downloadCache(id)
          .then(decode)
          .catch(() => []);
      });
    },
    async saveCache(id: string, files: CacheFiles) {
      if (!files.length) return;
      const bytes = encrypt(id + ".cache", await packCache(files));
      if (bytes.length > limit) throw new Error("Browser cache exceeded storage limit");
      await run(id, async () => {
        await mkdir(root, { recursive: true, mode: 0o700 });
        await replace(cached(id), id, bytes);
      });
      if (remote) void uploadCache(id, bytes);
    },
    async settled() {
      await Promise.allSettled(operations.keys());
    },
    async save(id: string, state: State, interim = false) {
      return run(id, async () => {
        if ((state.nativeFiles?.length ?? 0) > maxFiles) throw new Error("Too many storage files");
        const bytes = encrypt(id, JSON.stringify(state));
        if (bytes.length > (state.nativeFiles ? limit : maxStateBytes))
          throw new Error("Snapshot exceeded storage limit");
        await mkdir(root, { recursive: true, mode: 0o700 });
        const previous = remote && (await readPending(id));
        if (previous) await flush(id, previous, true);
        const record = remote
          ? Buffer.concat([Buffer.from((versions.get(id) ?? "absent") + "\n"), bytes])
          : bytes;
        await replace(remote ? pending(id) : join(root, id), id, record);
        if (remote) {
          await flush(id, record);
          if (!interim) versions.delete(id);
        }
      });
    },
  };
};
