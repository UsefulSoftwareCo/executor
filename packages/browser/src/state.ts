import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
  remote?: { url: string; secret: string },
) => {
  if (!/^[0-9a-f]{64}$/u.test(masterKey)) throw new Error("Expected a 256-bit hex snapshot key");
  const key = Buffer.from(masterKey, "hex");
  const limit = nativeLimit;
  const versions = new Map<string, string>();
  const request = async (id: string, body?: Buffer) => {
    if (!remote || new URL(remote.url).protocol !== "https:")
      throw new Error("Invalid snapshot service");
    const response = await fetch(remote.url + "/" + id, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: "Bearer " + remote.secret,
        ...(body
          ? {
              "content-length": String(body.length),
              "x-snapshot-version": versions.get(id) ?? "absent",
            }
          : {}),
      },
      ...(body ? { method: "PUT", body: new Uint8Array(body) } : {}),
    });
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
  return {
    async load(id: string): Promise<State | undefined> {
      const bytes = remote
        ? await request(id)
        : await readFile(join(root, id)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
      if (!bytes) return undefined;
      if (bytes.length < 28 || bytes.length > limit) throw new Error("Invalid snapshot size");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(id));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"),
      );
    },
    async save(id: string, state: State, interim = false) {
      if ((state.nativeFiles?.length ?? 0) > maxFiles) throw new Error("Too many storage files");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(id));
      const data = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
      const bytes = Buffer.concat([iv, cipher.getAuthTag(), data]);
      if (bytes.length > (state.nativeFiles ? limit : maxStateBytes))
        throw new Error("Snapshot exceeded storage limit");
      if (remote) {
        await request(id, bytes);
        if (!interim) versions.delete(id);
        return;
      }
      await mkdir(root, { recursive: true, mode: 0o700 });
      const temp = join(root, id + "." + randomBytes(12).toString("hex"));
      try {
        await writeFile(temp, bytes, { mode: 0o600, flag: "wx", flush: true });
        await rename(temp, join(root, id));
      } finally {
        await rm(temp, { force: true });
      }
    },
  };
};
