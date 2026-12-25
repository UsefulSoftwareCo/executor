import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
import { digest, snapshots, type State } from "../../packages/browser/src/state.ts";
import { cookie, url } from "./direct-site.ts";

const account = digest("acc_one");
const id = account + "." + digest("site");
const profile = (value: string, data = Buffer.from(value)): State => ({
  cookies: [cookie("session", value, ".example.com")],
  origins: [{ origin: "https://example.com", localStorage: [{ name: "token", value }] }],
  browserMajor: 146,
  nativeFiles: [{ path: "IndexedDB/data", data }],
});

const hosted = async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-snapshots-"));
  const key = randomBytes(32).toString("hex");
  const objects = new Map<string, { bytes: ArrayBuffer; etag: string }>();
  const listed: string[] = [];
  const calls: { method: string; name: string; size: number }[] = [];
  let version = 0;
  let offline = async (_name: string) => false;
  const bucket: SnapshotBucket = {
    head: async (name) => objects.get(name) ?? null,
    get: async (name) => {
      const found = objects.get(name);
      const body = found && new Response(found.bytes).body;
      return found && body ? { etag: found.etag, body } : null;
    },
    put: async (name, body, options) => {
      const bytes = await new Response(body).arrayBuffer();
      const current = objects.get(name)?.etag;
      const only = options?.onlyIf;
      if (only && ("etagMatches" in only ? only.etagMatches !== current : current)) return null;
      const etag = "v" + ++version;
      objects.set(name, { bytes, etag });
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
          if (request.method === "PUT" && (await offline(name)))
            return new Response(null, { status: 503 });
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
    cloud.fail(async () => true);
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
