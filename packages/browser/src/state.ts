import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright";

export type State = Awaited<ReturnType<BrowserContext["storageState"]>> & {
  browserMajor?: number;
  nativeFiles?: Array<{ path: string; data: string }>;
};

// external: Chromium must close its LevelDB files before copying site storage. Playwright JSON loses native IndexedDB values.
const directories = ["IndexedDB", "Local Storage", "File System", "WebStorage"];
const maxFiles = 4096;
const nativeLimit = 64 * 1024 * 1024;
const storagePath = (profile: string, path: string) => {
  const parts = path.split("/");
  if (
    parts.length < 2 ||
    !directories.includes(parts[0] ?? "") ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\:\0]/u.test(part))
  )
    throw new Error("Invalid browser storage path");
  return join(profile, ...parts);
};
export const restoreFiles = async (profile: string, files: NonNullable<State["nativeFiles"]>) => {
  if (files.length > maxFiles) throw new Error("Too many storage files");
  for (const { path, data } of files) {
    const file = storagePath(profile, path);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, Buffer.from(data, "base64"), { flag: "wx", mode: 0o600 });
  }
};
export const captureFiles = async (profile: string) => {
  const files: NonNullable<State["nativeFiles"]> = [];
  let size = 0;
  const collect = async (dir: string): Promise<void> => {
    const items = await readdir(join(profile, dir), { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && directories.includes(dir)) return [];
        throw error;
      },
    );
    for (const item of items) {
      const path = dir + "/" + item.name;
      const file = storagePath(profile, path);
      if (item.isDirectory()) await collect(path);
      else if (item.isFile() && !["LOCK", "LOG", "LOG.old"].includes(item.name)) {
        size += (await stat(file)).size;
        if (size > 47 * 1024 * 1024 || files.length >= maxFiles)
          throw new Error("Browser storage limit exceeded");
        files.push({ path, data: await readFile(file, "base64") });
      }
    }
  };
  for (const dir of directories) await collect(dir);
  return files;
};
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
  const request = async (
    id: string,
    body?: Buffer,
    expected?: string,
  ): Promise<Buffer | undefined> => {
    if (!remote || new URL(remote.url).protocol !== "https:")
      throw new Error("Invalid snapshot service");
    const response = await (remote.send ?? fetch)(
      new Request(remote.url + "/" + id, {
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          authorization: "Bearer " + remote.secret,
          ...(body
            ? {
                "content-length": String(body.length),
                "x-snapshot-version": expected ?? "absent",
              }
            : {}),
        },
        ...(body ? { method: "PUT", body: new Uint8Array(body) } : {}),
      }),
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
  const decrypt = (id: string, bytes: Buffer): State => {
    if (bytes.length < 28 || bytes.length > limit) throw new Error("Invalid snapshot size");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"),
    );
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
    return bytes && decrypt(id, bytes);
  };
  return {
    async erase(scope?: string, legacy: readonly string[] = []) {
      const keys = scope ? [scope, ...legacy] : ["all"];
      for (const key of keys) erasing.add(key);
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(marker(scope ?? "all"), "", { mode: 0o600, flush: true });
      const matches = (id: string) => !scope || keys.includes(id.split(".")[0] ?? id);
      await Promise.allSettled(
        [...operations].filter(([, id]) => matches(id)).map(([operation]) => operation),
      );
      for (const id of versions.keys()) if (matches(id)) versions.delete(id);
      for (const file of await readdir(root)) {
        if (
          /^[a-f0-9]{64}(?:\.[a-f0-9]{64})?(?:\.(?:pending|[a-f0-9]{24}))?$/u.test(file) &&
          matches(file)
        ) {
          const old = file.split(".")[0];
          if (scope && old && old !== scope)
            await writeFile(marker(old), "", { mode: 0o600, flush: true });
          await rm(join(root, file), { force: true });
        }
      }
    },
    load(id: string) {
      return run(id, async () => {
        const state = await load(id);
        const legacy = id.split(".")[1];
        return state ?? (legacy ? load(legacy) : undefined);
      });
    },
    async save(id: string, state: State, interim = false) {
      return run(id, async () => {
        if ((state.nativeFiles?.length ?? 0) > maxFiles) throw new Error("Too many storage files");
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(id));
        const data = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
        const bytes = Buffer.concat([iv, cipher.getAuthTag(), data]);
        if (bytes.length > (state.nativeFiles ? limit : maxStateBytes))
          throw new Error("Snapshot exceeded storage limit");
        await mkdir(root, { recursive: true, mode: 0o700 });
        const previous = remote && (await readPending(id));
        if (previous) await flush(id, previous, true);
        const record = remote
          ? Buffer.concat([Buffer.from((versions.get(id) ?? "absent") + "\n"), bytes])
          : bytes;
        const temp = join(root, id + "." + randomBytes(12).toString("hex"));
        try {
          await writeFile(temp, record, { mode: 0o600, flag: "wx", flush: true });
          await rename(temp, remote ? pending(id) : join(root, id));
        } finally {
          await rm(temp, { force: true });
        }
        if (await blocked(id)) {
          await rm(remote ? pending(id) : join(root, id), { force: true });
          throw new Error("Deleted browser profile");
        }
        if (remote) {
          await flush(id, record);
          if (!interim) versions.delete(id);
        } else {
          const legacy = id.split(".")[1];
          if (legacy) await rm(join(root, legacy), { force: true });
        }
      });
    },
  };
};
