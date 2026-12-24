import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "effect";
import type { CDPSession, Page } from "playwright";
import { bypassServiceWorkers } from "./http-cache.ts";
import type { PartitionDriver } from "./partitions.ts";
import { wildcardOrigin } from "./policy.ts";
import { captureFiles, type State } from "./state.ts";

const Bucket = Schema.Struct({
  checkpointId: Schema.String.check(Schema.isUUID(4)),
  identifier: Schema.String,
  populated: Schema.Boolean,
});
const offline = async (page: Page, session: CDPSession, origin: string) => {
  const url = origin + "/.executor-local-" + randomUUID();
  await page.route(/.*/, (route) =>
    route.request().url() === url
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Storage</title>" })
      : route.abort(),
  );
  await bypassServiceWorkers(session);
  const response = await page.goto(url, { timeout: 5000 });
  if (!response?.ok() || page.url() !== url) throw new Error("Unexpected storage origin");
};

export const hydrate = async (
  driver: PartitionDriver,
  contextId: string,
  origins: State["origins"],
) => {
  for (const { origin, localStorage: items } of origins) {
    const page = await driver.page(contextId);
    try {
      await offline(page, await page.context().newCDPSession(page), origin);
      await page.evaluate((entries) => {
        for (const { name, value } of entries) localStorage.setItem(name, value);
      }, items);
    } finally {
      await page.close();
    }
  }
};

export const checkpoint = async (
  driver: PartitionDriver,
  member: { path: string; contextId: string; sites: readonly string[] },
): Promise<State> => {
  const { contextId, sites } = member;
  const root = join(member.path, "ExecutorCheckpoints");
  const origins: State["origins"] = [];
  const directories = new Map<string, string>();
  const pending = new Set<string>();
  try {
    for (const origin of sites.filter((site) => !wildcardOrigin(site))) {
      const page = await driver.page(contextId);
      try {
        const session = await page.context().newCDPSession(page);
        await offline(page, session, origin);
        const localStorage = await page.evaluate(() =>
          Object.entries(window.localStorage).map(([name, value]) => ({ name, value })),
        );
        if (localStorage.length) origins.push({ origin, localStorage });
        // external: The managed Browse build adds this asynchronous Storage command.
        const send = session.send.bind(session) as (
          method: string,
          params: object,
        ) => Promise<unknown>;
        const snapshot = () => send("Storage.checkpointExecutorBucket", { contextId, origin });
        const result = await snapshot().catch(async (error: unknown) => {
          if (!(error instanceof Error) || !error.message.endsWith("Bucket is busy")) throw error;
          await delay(100);
          return snapshot();
        });
        const { checkpointId, identifier, populated } = Schema.decodeUnknownSync(Bucket)(result);
        if (!populated) continue;
        if (identifier !== "https_" + new URL(origin).hostname + "_0")
          throw new Error("Invalid snapshot origin");
        pending.add(checkpointId);
        directories.set(checkpointId + "/leveldb", identifier + ".indexeddb.leveldb");
        directories.set(checkpointId + "/blob", identifier + ".indexeddb.blob");
        directories.set(checkpointId + "/sqlite", identifier);
      } finally {
        await page.close();
      }
    }
    const nativeFiles = (await captureFiles(root)).map(({ path, data }) => {
      const [, id, role, ...tail] = path.split("/");
      const directory = directories.get(id + "/" + role);
      if (!id || !directory || !tail.length) throw new Error("Unexpected checkpoint file");
      pending.delete(id);
      return { path: ["IndexedDB", directory, ...tail].join("/"), data };
    });
    if (pending.size) throw new Error("Missing checkpoint files");
    if (new Set(nativeFiles.map((f) => f.path)).size !== nativeFiles.length)
      throw new Error("Conflicting checkpoint files");
    return { cookies: await driver.cookies(contextId), origins, nativeFiles };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
