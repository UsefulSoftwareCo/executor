import { Effect, Schema } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAppsHost } from "../src/node/host-process.ts";

const endless = "@executor-fixture/endless-package";
const vendorDirectory = path.resolve(".local/test-runtime/apps-host/vendor");
const vendorManifest = path.join(vendorDirectory, "supported.json");
const missingVendor = `The builder harness needs the shipped vendor sets at ${vendorManifest}, so that no build of it reaches a registry: run bun run e2e:vendor (part of bun run e2e:prepare) first.`;
const ShippedSets = Schema.NonEmptyArray(
  Schema.Struct({ apps: Schema.String, effect: Schema.String }),
);

const registry = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ readonly url: string; readonly close: () => void }>((resolve) => {
        const server = createServer((request, response) => {
          const asked = decodeURIComponent(request.url ?? "/").toLowerCase();
          if (asked === `/${endless}` || asked.startsWith(`/${endless}/`)) {
            response.writeHead(200, { "content-type": "application/json" });
            response.write("{");
            const drip = setInterval(() => {
              if (response.destroyed) return clearInterval(drip);
              response.write(" ");
            }, 5_000);
            return;
          }
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: `the builder harness serves only ${endless}` }));
        });
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          const port = typeof address === "object" && address !== null ? address.port : 0;
          resolve({
            url: `http://127.0.0.1:${port}/`,
            close: () => {
              server.closeAllConnections();
              server.close();
            },
          });
        });
      }),
  ),
  (served) => Effect.sync(served.close),
);

const files = (
  shipped: { readonly apps: string; readonly effect: string },
  dependencies: Readonly<Record<string, string>>,
) => ({
  "package.json": JSON.stringify({
    name: "builder-fairness",
    private: true,
    type: "module",
    dependencies: { apps: shipped.apps, effect: shipped.effect, ...dependencies },
  }),
  "index.ts": `import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
});

const fairness = Effect.gen(function* () {
  if (!existsSync(vendorManifest)) return yield* Effect.fail(new Error(missingVendor));
  const [shipped] = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ShippedSets))(
    readFileSync(vendorManifest, "utf8"),
  );
  const served = yield* registry;
  const host = yield* startAppsHost({
    directory: mkdtempSync(path.join(tmpdir(), "builder-fairness-")),
    npmRegistry: served.url,
    shippedVendor: vendorDirectory,
  });
  const started = Date.now();
  const timed = (label: string, owner: string, after: number, deps: Record<string, string>) =>
    Effect.sleep(after).pipe(
      Effect.andThen(Effect.result(host.build(files(shipped, deps), owner))),
      Effect.map((answered) => ({
        label,
        owner,
        ms: Date.now() - started - after,
        answer:
          answered._tag === "Failure" ? "unavailable" : answered.success.ok ? "built" : "refused",
        message:
          answered._tag === "Failure"
            ? answered.failure.message.slice(0, 160)
            : answered.success.ok
              ? ""
              : answered.success.error.message,
      })),
    );
  return yield* Effect.all(
    [
      timed("hung 1", "org_a", 0, { [endless]: "1.0.0" }),
      timed("hung 2", "org_a", 1_000, { [endless]: "1.0.0" }),
      timed("hung 3", "org_a", 2_000, { [endless]: "1.0.0" }),
      timed("ordinary", "org_b", 5_000, {}),
    ],
    { concurrency: "unbounded" },
  );
});

Effect.runPromise(
  Effect.scoped(fairness).pipe(
    Effect.provide(NodeServices.layer),
    Effect.timeout("540 seconds"),
  ) as never,
).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 4000));
    process.exit(1);
  },
);
