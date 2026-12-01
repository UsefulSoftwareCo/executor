import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Redacted, Schedule, Schema } from "effect";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { driver, Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const slowMachineDeploy = 300_000;

const source = (marker: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "own-vendor-set",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed(${JSON.stringify(marker)}) })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "own-vendor-set", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });

const buildLines = (log: string) =>
  [...log.matchAll(/\[apps-host build\] (vendor set [^"(\\]*)/gu)].map((match) =>
    (match[1] ?? "").trim(),
  );

layer(TestLive, { excludeTestServices: true })("Local app host, its own vendor set", (it) => {
  it.effect(
    scenarios.localAppsHostBuildsItsOwnVendorSet.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const target = yield* Target,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem;
          const deploy = (body: unknown) =>
            driver("deploy, waiting as long as a slow machine's first vendor build", () =>
              fetch(`${target.metadata.origin}/v1/apps/deploy`, {
                method: "POST",
                headers: {
                  authorization: `Bearer ${Redacted.value(target.apiKey)}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(slowMachineDeploy),
              }),
            ).pipe(
              Effect.flatMap((response) =>
                driver("read the deploy's answer", () => response.text()).pipe(
                  Effect.map((text) => ({ status: response.status, text })),
                ),
              ),
            );
          const log = `${target.directory}/server.log`;
          const doneLines = (count: number) =>
            fs.readFileString(log).pipe(
              Effect.map(buildLines),
              Effect.flatMap((lines) =>
                lines.filter((line) => line.endsWith("; done")).length >= count
                  ? Effect.succeed(lines)
                  : Effect.fail(
                      "the build's last line has not reached the server log yet" as const,
                    ),
              ),
              Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
            );
          const first = yield* deploy({
            owner: "local",
            name: `Own vendor set ${crypto.randomUUID().slice(0, 8)}`,
            files: source("first"),
          });
          expect(first.status, first.text).toBe(200);
          const { app } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(
            first.text,
          );
          const afterFirst = yield* doneLines(1);
          const second = yield* deploy({ owner: "local", app: app.id, files: source("second") });
          expect(second.status, second.text).toBe(200);
          const afterSecond = (yield* doneLines(2)).slice(afterFirst.length);
          yield* evidence.json("vendor-build-lines.json", {
            first: afterFirst,
            second: afterSecond,
          });
          expect(
            afterFirst.some((line) => line.includes("not stored yet")),
            "the first deploy finds no vendor set: this server was handed none",
          ).toBe(true);
          expect(
            afterFirst.some((line) => line.startsWith("vendor set built")),
            "the first deploy builds the vendor set itself",
          ).toBe(true);
          expect(
            afterFirst.some((line) => line.endsWith(" stored; done") && !line.includes("already")),
            "and stores it",
          ).toBe(true);
          expect(
            afterSecond.some((line) => line.includes("already stored")),
            "the second deploy finds the set it built stored",
          ).toBe(true);
          expect(
            afterSecond.some((line) => line.startsWith("vendor set built")),
            "and builds nothing again",
          ).toBe(false);
        }),
      ),
    slowMachineDeploy * 2 + 60_000,
  );
});
