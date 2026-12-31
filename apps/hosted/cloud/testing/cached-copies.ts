import { BuildId } from "@executor-js/sdk/core";
import { Effect, FiberSet, Option } from "effect";
import { HttpRouter } from "effect/http";
import type { SqlClient } from "effect/sql";
import { iconRoute, iconsPath } from "../../../../packages/apps-host/src/node/icons.ts";
import { cacheHeader } from "../../../../packages/apps-host/src/node/page-serve.ts";
import { cachedBuildAssets } from "../src/implementation/asset-cache.ts";
import { cacheRuntimeBuild } from "../src/implementation/runtime-build-cache.ts";

const origin = "https://executor.example";
const build = BuildId.make("bld_one");
const framework = { version: "2.0.0", sha256: "0".repeat(64) };

const recordedCaches = Effect.acquireRelease(
  Effect.sync(() => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "caches");
    const stored = new Map<string, Response>();
    const cache = {
      match: async (url: string) => stored.get(url)?.clone(),
      put: async (url: string, response: Response) => void stored.set(url, response),
    };
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: { open: async () => cache },
    });
    return { before, stored };
  }),
  ({ before }) =>
    Effect.sync(() => {
      if (before === undefined) Reflect.deleteProperty(globalThis, "caches");
      else Object.defineProperty(globalThis, "caches", before);
    }),
);

const oneIcon = (() =>
  Effect.succeed([
    { mime: "image/png", bytes: new Uint8Array([1]) },
  ])) as unknown as SqlClient.SqlClient;

const servedIcon = Effect.acquireUseRelease(
  Effect.sync(() => HttpRouter.toWebHandler(iconRoute(oneIcon), { disableLogger: true })),
  ({ handler }) =>
    Effect.promise(() => handler(new Request(`${origin}${iconsPath}/${"a".repeat(64)}`))),
  ({ dispose }) => Effect.promise(() => dispose()),
);

export const daysKept = Effect.scoped(
  Effect.gen(function* () {
    const { stored } = yield* recordedCaches;
    const writes = yield* FiberSet.make();
    yield* cacheRuntimeBuild(writes, origin, build, {
      record: {
        format: 2,
        mainModule: "app.js",
        modules: { "app.js": "export default {}" },
        framework,
        database: false,
        protocol: 1,
      } as unknown as Parameters<typeof cacheRuntimeBuild>[3]["record"],
      framework: { ...framework, modules: {} },
    });
    yield* FiberSet.awaitEmpty(writes);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const assets = yield* cachedBuildAssets(
          origin,
          () => Effect.succeed({ contentType: "text/html", body: new Uint8Array([1]) }),
          () => Effect.succeed(Option.none()),
        );
        yield* assets(build, "index.html");
      }),
    );
    const icon = yield* servedIcon;
    const days = (header: string | null) =>
      Number(/max-age=(\d+)/u.exec(header ?? "")?.[1]) / 86_400;
    return {
      ...Object.fromEntries(
        [...stored].map(([url, response]) => [
          new URL(url).pathname.split("/")[2],
          days(response.headers.get("cache-control")),
        ]),
      ),
      "public page file": days(cacheHeader("immutable", true)),
      "private page file": days(cacheHeader("immutable", false)),
      icon: days(icon.headers.get("cache-control")),
    };
  }),
);
