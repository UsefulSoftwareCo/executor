import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "@effect/vitest";
import {
  eraseSnapshots,
  snapshotRequest,
  snapshotTarget,
  type SnapshotBucket,
} from "../../apps/hosted/cloud/browser/snapshots.ts";
import {
  declaredGrant,
  profileDescriptor,
  profileGrant,
} from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { captureFiles, digest, snapshots, type State } from "../../packages/browser/src/state.ts";
import { cookie, url } from "./direct-site.ts";

const account = digest("acc_one");
const id = account + "." + digest("site");
const profile = (value: string, data: Buffer = Buffer.from(value)): State => ({
  cookies: [cookie("session", value, ".example.com")],
  origins: [{ origin: "https://example.com", localStorage: [{ name: "token", value }] }],
  browserMajor: 146,
  nativeFiles: [{ path: "IndexedDB/data", data }],
});

const hosted = async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-snapshots-"));
  const key = randomBytes(32).toString("hex");
  const objects = new Map<
    string,
    { bytes: ArrayBuffer; etag: string; customMetadata: Record<string, string> }
  >();
  const listed: string[] = [];
  const calls: { method: string; name: string; size: number }[] = [];
  let version = 0;
  let offline = async (_name: string, _method: string) => false;
  const bucket: SnapshotBucket = {
    head: async (name) => objects.get(name) ?? null,
    get: async (name) => {
      const found = objects.get(name);
      const body = found && new Response(found.bytes).body;
      return found && body ? { ...found, body } : null;
    },
    put: async (name, body, options) => {
      const bytes = await new Response(body).arrayBuffer();
      const current = objects.get(name)?.etag;
      const only = options?.onlyIf;
      if (only && ("etagMatches" in only ? only.etagMatches !== current : current)) return null;
      const etag = "v" + ++version;
      const { customMetadata = {} } = options ?? {};
      objects.set(name, { bytes, etag, customMetadata });
      return { etag };
    },
    delete: async (names) => {
      for (const name of [names].flat()) objects.delete(name);
    },
    list: async ({ prefix }) => {
      listed.push(prefix);
      return {
        objects: [...objects.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ key: name })),
      };
    },
  };
  return {
    dir,
    objects,
    bucket,
    calls,
    listed,
    fail: (matches: typeof offline) => {
      offline = matches;
    },
    store: (container = "container") =>
      snapshots(join(dir, container), key, {
        url: "https://storage.invalid/state/org",
        secret: "secret",
        send: async (request) => {
          const name = new URL(request.url).pathname.split("/").pop() ?? "";
          const size = Number(request.headers.get("content-length"));
          calls.push({ method: request.method, name, size });
          if (await offline(name, request.method)) return new Response(null, { status: 503 });
          const target = snapshotTarget(name);
          return target
            ? snapshotRequest(bucket, request, "org", target)
            : new Response(null, { status: 403 });
        },
      }),
    files: async (container = "container") =>
      (await readdir(join(dir, container))).filter((file) => !file.startsWith(".")).sort(),
    close: () => rm(dir, { recursive: true, force: true }),
  };
};

it("answers requests for a closed profile without touching its site files", async () => {
  const cloud = await hosted();
  const options = {
    organization: "local",
    executablePath: "/no/browser/may/start",
    profileRoot: cloud.dir,
    maxContexts: 1,
    tabMs: 30_000,
    send: async () => {
      const answer = new IncomingMessage(new Socket());
      answer.statusCode = 200;
      answer.headers = {
        "set-cookie": ["session=renewed; Domain=example.com; Path=/; Secure; HttpOnly"],
      };
      answer.push("ok");
      answer.push(null);
      return answer;
    },
  };
  const store = cloud.store();
  const pool = sessions(createRuntime(options), store, options);
  try {
    const tenant = { organization: "local", snapshotKey: "a".repeat(64) };
    const grant = profileGrant(declaredGrant(tenant, "app_site", url), "acc_one");
    if (!grant) throw new Error("Missing grant");
    const key = account + "." + digest(profileDescriptor("local", grant));
    const saved = profile("first", randomBytes(5 * 1024 * 1024));
    const expired = { ...cookie("old", "expired", ".example.com"), expires: 1 };
    await store.save(key, { ...saved, cookies: [...saved.cookies, expired] });
    cloud.calls.length = 0;

    await pool.request(grant, { request: { method: "GET", headers: {}, url } });
    expect(await pool.storage(grant, { key: "token" })).toMatchObject({ value: "first" });
    expect(new Set(cloud.calls.map(({ name }) => name))).toEqual(new Set([key + ".session"]));
    const writes = cloud.calls.filter(({ method }) => method === "PUT");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.size).toBeLessThan(1000);
    expect(await store.load(key)).toEqual({
      ...saved,
      cookies: [cookie("session", "renewed", ".example.com")],
    });
  } finally {
    await pool.close();
    await cloud.close();
  }
});

it("opens profiles that have only one of the two objects", async () => {
  const cloud = await hosted();
  const store = cloud.store();
  const state = profile("first");
  const { nativeFiles: _, ...session } = state;
  try {
    await store.save(id, state);
    cloud.objects.delete("org/" + id + ".session");
    expect(await store.load(id)).toEqual(state);
    cloud.fail(async (_, method) => method === "PUT");
    expect(await cloud.store("offline").session(id)).toEqual(session);
    cloud.fail(async () => false);
    expect(await store.session(id)).toEqual(session);
    cloud.objects.delete("org/" + id);
    expect(await store.session(id)).toEqual(session);
    expect(await store.load(id)).toEqual({ ...session, nativeFiles: [] });
    expect(await store.session(account + "." + digest("other"))).toBeUndefined();
  } finally {
    await cloud.close();
  }
});

it("recovers when either upload fails, after both have finished", async () => {
  const names = [id, id + ".session"];
  for (const broken of names) {
    const cloud = await hosted();
    try {
      await cloud.store().save(id, profile("first"));
      const store = cloud.store();
      await store.load(id);
      let finished = false;
      cloud.fail(async (name) => {
        if (name === broken) return true;
        expect(await cloud.files()).toEqual(names.map((item) => item + ".pending"));
        await delay(1000);
        finished = true;
        return false;
      });
      await expect(store.save(id, profile("second"))).rejects.toThrow("unavailable");
      expect(finished).toBe(true);
      expect(await cloud.files()).toEqual([broken + ".pending"]);
      cloud.fail(async () => false);
      expect(await cloud.store().load(id)).toEqual(profile("second"));
      expect(await cloud.files()).toEqual([]);
    } finally {
      await cloud.close();
    }
  }
});

it("opens the newer version after a conflicting save", async () => {
  const cloud = await hosted();
  try {
    const [first, second] = [cloud.store("first"), cloud.store("second")];
    await first.save(id, profile("shared"));
    await first.load(id);
    await second.load(id);
    await second.save(id, profile("newer"));
    await expect(first.save(id, profile("stale"))).rejects.toThrow("changed");
    expect(await cloud.files("first")).toEqual([]);
    await expect(first.save(id, profile("stale"))).rejects.toThrow("changed");
    expect(await first.load(id)).toEqual(profile("newer"));

    cloud.fail(async () => true);
    await expect(first.save(id, profile("stranded"))).rejects.toThrow("unavailable");
    cloud.fail(async () => false);
    await second.load(id);
    await second.save(id, profile("newest"));
    expect(await cloud.store("first").load(id)).toEqual(profile("newest"));
    expect(await cloud.files("first")).toEqual([]);
  } finally {
    await cloud.close();
  }
});

it("erases saved sessions and refuses later ones", async () => {
  const cloud = await hosted();
  const { nativeFiles: _, ...session } = profile("late");
  try {
    const store = cloud.store();
    await store.save(id, profile("first"));
    expect(cloud.listed).toEqual(["org/" + id + ".part."]);
    await store.load(id);
    await eraseSnapshots(cloud.bucket, "org", account);
    expect([...cloud.objects.keys()]).toEqual(["!erased/org/" + account]);
    await expect(store.saveSession(id, session)).rejects.toThrow("Deleted");
    await expect(store.session(id)).rejects.toThrow("Deleted");
    expect([...cloud.objects.keys()]).toEqual(["!erased/org/" + account]);

    const root = join(cloud.dir, "local");
    const local = snapshots(root, "a".repeat(64));
    await local.save(id, profile("first"));
    expect(await cloud.files("local")).toEqual([id, id + ".session"]);
    await writeFile(join(root, id + ".session.pending"), "");
    await writeFile(join(root, id + ".session." + "a".repeat(24)), "");
    await local.erase(account);
    expect(await cloud.files("local")).toEqual([]);
    await expect(local.saveSession(id, session)).rejects.toThrow("Deleted");
    expect(await cloud.files("local")).toEqual([]);
  } finally {
    await cloud.close();
  }
});

it("recovers encrypted writes after restart and refuses stale or conflicting snapshots", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-checkpoint-"));
  const key = randomBytes(32).toString("hex");
  const id = digest("profile");
  let mode: "offline" | "online" | "conflict" | "lost" | "deleted" = "offline";
  const objects = new Map<string, Buffer>();
  let writes = 0;
  const store = () =>
    snapshots(dir, key, {
      url: "https://storage.invalid",
      secret: "test",
      send: async (request) => {
        if (mode === "deleted") return new Response(null, { status: 410 });
        if (request.method === "PUT") {
          writes++;
          if (mode === "offline") return new Response(null, { status: 503 });
          const body = Buffer.from(await request.arrayBuffer());
          if (mode === "conflict" || objects.get(request.url)?.equals(body))
            return new Response(null, { status: 412 });
          objects.set(request.url, body);
          if (mode === "lost") throw new Error("Response lost");
          return new Response(null, { status: 204, headers: { "x-snapshot-version": "v1" } });
        }
        const stored = objects.get(request.url);
        return stored
          ? new Response(new Uint8Array(stored), { headers: { "x-snapshot-version": "v1" } })
          : new Response(null, { status: 404 });
      },
    });
  const state = {
    cookies: [],
    origins: [
      {
        origin: "https://example.org",
        localStorage: [{ name: "name", value: "private-value" }],
      },
    ],
    nativeFiles: [],
  };
  try {
    await expect(store().save(id, state)).rejects.toThrow();
    expect(writes).toBe(6);
    const files = await readdir(dir);
    expect(files.sort()).toEqual([id + ".pending", id + ".session.pending"]);
    for (const file of files)
      expect((await readFile(join(dir, file))).includes("private-value")).toBe(false);
    mode = "conflict";
    await expect(store().load(id)).rejects.toThrow();
    mode = "online";
    expect(await store().load(id)).toEqual(state);
    expect(await readdir(dir)).toEqual([]);
    const active = store();
    await active.load(id);
    mode = "lost";
    await active.save(id, state);
    expect(await readdir(dir)).toEqual([]);
    expect(await active.load(id)).toEqual(state);
    mode = "offline";
    await expect(active.save(id, state)).rejects.toThrow();
    mode = "deleted";
    await expect(store().load(id)).rejects.toThrow("Deleted");
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("packs saved site files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-format-"));
  const id = digest("account") + "." + digest("site");
  const data = randomBytes(300_000);
  const file = { path: "IndexedDB/https_site_0.indexeddb.leveldb/000003.log", data };
  const state = { cookies: [], origins: [], browserMajor: 146, nativeFiles: [file] };
  try {
    const store = snapshots(dir, randomBytes(32).toString("hex"));
    await store.save(id, state);
    expect((await readFile(join(dir, id))).length).toBeLessThan(data.length * 1.05);
    expect(await store.load(id)).toEqual(state);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reports the size of site storage it cannot save, without naming the site", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-limit-"));
  const database = join(dir, "IndexedDB", "https_private.example_0.indexeddb.leveldb");
  try {
    await mkdir(database, { recursive: true });
    await writeFile(join(database, "000003.log"), "");
    await truncate(join(database, "000003.log"), 257 * 1024 * 1024);
    await expect(captureFiles(dir)).rejects.toThrow(
      /^Browser storage limit exceeded: 257 MiB of 256 MiB in 1 of 4096 files$/u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("erases every policy of one account and fences late saves across store restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-erase-"));
  const key = randomBytes(32).toString("hex");
  const account = digest("acc_first");
  const first = account + "." + digest("site");
  const second = account + "." + digest("new-policy");
  const sibling = digest("acc_second") + "." + digest("other");
  const state = { cookies: [], origins: [], nativeFiles: [] };
  const store = snapshots(dir, key);
  try {
    await store.save(first, state);
    await store.save(second, state);
    await store.save(sibling, state);
    const late = store.save(first, state);
    const cleanup = snapshots(dir, key).erase(account);
    await Promise.all([late.catch(() => undefined), cleanup]);
    await expect(store.save(second, state)).rejects.toThrow("Deleted");
    const fresh = snapshots(dir, key);
    await expect(fresh.load(first)).rejects.toThrow("Deleted");
    expect(await fresh.load(sibling)).toEqual(state);
    expect((await readdir(dir)).filter((file) => !file.startsWith(".")).sort()).toEqual([
      sibling,
      sibling + ".session",
    ]);
    await fresh.erase();
    await expect(store.save(sibling, state)).rejects.toThrow("Deleted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("saves a large hosted profile in parts and never exposes a half-finished upload", async () => {
  const cloud = await hosted();
  const { bucket, objects, store: container } = cloud;
  const saved = (data: Buffer) => profile("large", data);
  const parts = () => [...objects.keys()].filter((key) => key.includes(".part."));
  const same = (left: Buffer | undefined, right: Buffer) => left?.equals(right) === true;
  const file = async (name: string) => (await container(name).load(id))?.nativeFiles[0]?.data;
  const first = randomBytes(70 * 1024 * 1024);
  const second = randomBytes(first.length);
  try {
    const active = container("active");
    await active.save(id, saved(first));
    expect(parts()).toHaveLength(2);
    expect(same(await file("reader"), first)).toBe(true);
    const stale = container("stale");
    await stale.load(id);

    await active.load(id);
    cloud.fail(async (name, method) => {
      if (method === "PUT" && name.endsWith(".2")) throw new Error("Offline");
      return false;
    });
    await expect(active.save(id, saved(second))).rejects.toThrow("Offline");
    cloud.fail(async () => false);
    expect(same(await file("during"), first)).toBe(true);
    expect(same(await file("active"), second)).toBe(true);
    expect(parts()).toHaveLength(2);

    await expect(stale.save(id, saved(first))).rejects.toThrow("changed");
    expect(same(await file("after-conflict"), second)).toBe(true);

    const kept = parts().find((key) => objects.get(key)?.bytes.byteLength !== 64 * 1024 * 1024)!;
    const tail = objects.get(kept)!;
    for (const key of parts().filter((key) => key.endsWith(".2"))) objects.delete(key);
    await expect(file("missing-part")).rejects.toThrow();
    objects.set(kept, tail);

    const last = container("last");
    await last.load(id);
    await last.save(id, saved(Buffer.from("small")));
    expect([...objects.keys()].sort()).toEqual(["org/" + id, "org/" + id + ".session"]);
    await last.load(id);
    await last.save(id, saved(first));
    await eraseSnapshots(bucket, "org", account);
    expect([...objects.keys()].filter((key) => key.startsWith("org/"))).toEqual([]);
  } finally {
    await cloud.close();
  }
});

it("restores the browser cache from hosted storage after the container disk is wiped", async () => {
  const cloud = await hosted();
  const { bucket, objects, store: container } = cloud;
  const files = [
    { path: "Cache/Cache_Data/index", data: Buffer.from([0, 255, 128]) },
    { path: "Code Cache/js/empty", data: Buffer.alloc(0) },
    { path: "Code Cache/js/script", data: Buffer.from("compiled".repeat(1000)) },
  ];
  const state = { cookies: [], origins: [], nativeFiles: [] };
  try {
    const first = container("first");
    expect(await first.loadCache(id)).toEqual([]);
    await first.save(id, state);
    await first.saveCache(id, files.slice(0, 1));
    await first.saveCache(id, files);
    await first.settled();
    expect([...objects.keys()].sort()).toEqual([
      "org/" + id,
      "org/" + id + ".cache",
      "org/" + id + ".session",
    ]);
    const stored = Buffer.from(objects.get("org/" + id + ".cache")?.bytes ?? new ArrayBuffer(0));
    expect(stored.includes("compiled")).toBe(false);
    expect(stored.length).toBeLessThan(1000);

    const second = container("second");
    expect(await second.load(id)).toEqual(state);
    expect(await second.loadCache(id)).toEqual(files);
    cloud.fail(async (name) => {
      if (name.endsWith(".cache")) throw new Error("Offline");
      return false;
    });
    expect(await container("offline").loadCache(id)).toEqual([]);
    await second.saveCache(id, files);
    await second.save(id, state);
    await second.settled();
    expect(await second.loadCache(id)).toEqual(files);
    cloud.fail(async () => false);

    const swapped = account + "." + digest("other");
    objects.set("org/" + swapped + ".cache", objects.get("org/" + id + ".cache")!);
    expect(await container("swapped").loadCache(swapped)).toEqual([]);

    await eraseSnapshots(bucket, "org", account);
    await second.saveCache(id, files);
    await second.settled();
    expect([...objects.keys()].filter((key) => key.startsWith("org/"))).toEqual([]);
  } finally {
    await cloud.close();
  }
});

it("fences a hosted upload that finishes after the deletion sweep", async () => {
  const account = digest("acc_first");
  const policyId = digest("policyId");
  const sibling = "org/" + digest("sibling") + "." + digest("site");
  const other = "org_two/" + account + "." + policyId;
  const objects = new Set(["org/" + account + "." + digest("other-site"), sibling, other]);
  const bucket: SnapshotBucket = {
    head: async (key) => (objects.has(key) ? {} : null),
    get: async () => null,
    put: async (key, body) => {
      if (typeof body !== "string") await eraseSnapshots(bucket, "org", account);
      objects.add(key);
      return { etag: "v1" };
    },
    delete: async (keys) => {
      for (const key of [keys].flat()) objects.delete(key);
    },
    list: async ({ prefix, limit }) => ({
      objects: [...objects]
        .filter((key) => key.startsWith(prefix))
        .slice(0, limit)
        .map((key) => ({ key })),
    }),
  };
  const upload = () =>
    snapshotRequest(
      bucket,
      new Request("https://storage.invalid/", {
        method: "PUT",
        body: new Uint8Array(28),
        headers: { "content-length": "28", "x-snapshot-version": "absent" },
      }),
      "org",
      { scope: account, policy: policyId, sibling: undefined, part: undefined },
    );
  expect((await upload()).status).toBe(410);
  expect((await upload()).status).toBe(410);
  expect([...objects].filter((key) => key.startsWith("org/"))).toEqual([sibling]);
  await eraseSnapshots(bucket, "org");
  expect(objects.has(sibling)).toBe(false);
  expect(objects.has(other)).toBe(true);
  expect(
    (
      await snapshotRequest(bucket, new Request("https://storage.invalid/"), "org", {
        scope: digest("fresh"),
        policy: undefined,
        sibling: undefined,
        part: undefined,
      })
    ).status,
  ).toBe(410);
});
