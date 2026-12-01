import { Effect, FileSystem, Path } from "effect";
import { gunzipSync, strFromU8 } from "fflate";
import { chromium } from "playwright";

const profiles = {
  fast4g: {
    latency: 60,
    downloadThroughput: (9 * 1024 * 1024) / 8,
    uploadThroughput: (1.5 * 1024 * 1024) / 8,
  },
  slow4g: {
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (0.75 * 1024 * 1024) / 8,
  },
} as const;

export const runs = 3;

export const todayDist = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bytes = yield* fs.readFile(path.resolve("e2e/fixtures/page-first-load-today/dist.json.gz"));
  return JSON.parse(strFromU8(gunzipSync(bytes))) as Record<string, string>;
});

interface Load {
  readonly usableMs: number;
  readonly requests: number;
  readonly assetRequests: number;
  readonly transferredBytes: number;
  readonly protocols: ReadonlyArray<string>;
}

const coldLoad = (
  browser: import("playwright").Browser,
  url: string,
  conditions: (typeof profiles)[keyof typeof profiles],
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => browser.newContext()),
    (context) =>
      Effect.gen(function* () {
        const page = yield* Effect.promise(() => context.newPage());
        const cdp = yield* Effect.promise(() => context.newCDPSession(page));
        yield* Effect.promise(() => cdp.send("Network.enable"));
        yield* Effect.promise(() => cdp.send("Network.setCacheDisabled", { cacheDisabled: true }));
        yield* Effect.promise(() =>
          cdp.send("Network.emulateNetworkConditions", { offline: false, ...conditions }),
        );
        const counted = { requests: 0, assetRequests: 0, transferredBytes: 0 };
        const protocols = new Set<string>();
        cdp.on("Network.requestWillBeSent", (event) => {
          counted.requests++;
          if (new URL(event.request.url).pathname.startsWith("/assets/")) counted.assetRequests++;
        });
        cdp.on("Network.responseReceived", (event) =>
          protocols.add(event.response.protocol ?? "unknown"),
        );
        cdp.on("Network.loadingFinished", (event) => {
          counted.transferredBytes += event.encodedDataLength;
        });
        const started = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        yield* Effect.promise(() => page.goto(url, { waitUntil: "commit" }));
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Add" }).waitFor({ state: "visible", timeout: 120_000 }),
        );
        const usable = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        return { usableMs: usable - started, ...counted, protocols: [...protocols] } satisfies Load;
      }),
    (context) => Effect.promise(() => context.close()),
  );

export const coldLoads = (url: string) =>
  Effect.acquireUseRelease(
    Effect.promise(() => chromium.launch()),
    (browser) =>
      Effect.gen(function* () {
        const loads: Record<string, Array<Load>> = {};
        for (const [profile, conditions] of Object.entries(profiles))
          for (let run = 0; run < runs; run++)
            (loads[profile] ??= []).push(yield* coldLoad(browser, url, conditions));
        return loads;
      }),
    (browser) => Effect.promise(() => browser.close()),
  );

export const median = (values: ReadonlyArray<number>) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
