import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { createServer } from "node:http";
import { Api } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { packageTarball, registryInFront } from "../support/doctored-package.ts";
import { Evidence } from "../support/evidence.ts";
import { lockedNpmRegistry } from "../support/npm-registry.ts";
import { driver, Target } from "../support/platform.ts";
import { serverControl } from "../support/server-control.ts";
import { scenarios } from "../test-plan.ts";

const entry = {
  path: "index.ts",
  content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "bounded", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
};

const withDependency = (name: string, range: string) => ({
  path: "package.json",
  content: JSON.stringify({
    name: "bounded",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6", [name]: range },
  }),
});

const counter = driver(
  "start a listener that counts what reaches it",
  () =>
    new Promise<{
      readonly origin: string;
      readonly hits: () => number;
      readonly close: () => void;
    }>((resolve) => {
      let hits = 0;
      const server = createServer((_request, response) => {
        hits += 1;
        response.writeHead(404);
        response.end();
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resolve({
          origin: `http://127.0.0.1:${port}`,
          hits: () => hits,
          close: () => server.close(),
        });
      });
    }),
);

layer(TestLive, { excludeTestServices: true })("Local app host, install bounds", (it) => {
  it.effect(
    scenarios.localAppsHostInstallBounds.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const locked = yield* lockedNpmRegistry;
          const elsewhere = yield* Effect.acquireRelease(counter, (listener) =>
            Effect.sync(listener.close),
          );
          const manyEntries = Object.fromEntries(
            Array.from({ length: 50_001 }, (_, index) => [`f/${index}.js`, ""]),
          );
          const packages = [
            {
              name: "many-entries",
              tarball: yield* packageTarball({
                "package.json": JSON.stringify({ name: "many-entries", version: "1.0.0" }),
                ...manyEntries,
              }),
            },
            {
              name: "unpacks-large",
              tarball: yield* packageTarball({
                "package.json": JSON.stringify({ name: "unpacks-large", version: "1.0.0" }),
                "a.js": "0".repeat(180 * 1024 * 1024),
                "b.js": "0".repeat(180 * 1024 * 1024),
                "c.js": "0".repeat(180 * 1024 * 1024),
              }),
            },
            {
              name: "redirected-elsewhere",
              tarball: yield* packageTarball({
                "package.json": JSON.stringify({ name: "redirected-elsewhere", version: "1.0.0" }),
              }),
              redirect: elsewhere.origin,
            },
          ];
          const answers: Record<string, { status: number; message: string }> = {};
          for (const fixture of packages) {
            const front = yield* registryInFront(locked.url, {
              name: fixture.name,
              version: "1.0.0",
              dependencies: {},
              tarball: fixture.tarball,
              ...("redirect" in fixture ? { redirectMetadataTo: fixture.redirect } : {}),
            });
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: front.url });
            yield* serverControl("start");
            const answer = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${fixture.name} ${crypto.randomUUID().slice(0, 8)}`,
                files: [withDependency(fixture.name, "1.0.0"), entry],
              },
              headers,
            );
            answers[fixture.name] = {
              status: answer.status,
              message: String((answer.body as { message?: unknown } | null)?.message ?? ""),
            };
          }
          const badName = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Bad name ${crypto.randomUUID().slice(0, 8)}`,
              files: [withDependency("@scope/../../escape", "1.0.0"), entry],
            },
            headers,
          );
          answers["bad-name"] = {
            status: badName.status,
            message: String((badName.body as { message?: unknown } | null)?.message ?? ""),
          };
          yield* evidence.json("install-bounds.json", { answers, elsewhereHits: elsewhere.hits() });
          expect(answers["many-entries"]?.status).toBe(422);
          expect(answers["many-entries"]?.message).toContain("more than 50000 entries");
          expect(answers["unpacks-large"]?.status).toBe(422);
          expect(answers["unpacks-large"]?.message).toContain("unpacks more than");
          expect(answers["redirected-elsewhere"]?.status).toBe(422);
          expect(elsewhere.hits(), "nothing reached the other origin").toBe(0);
          expect(answers["bad-name"]?.status).toBe(422);
          expect(answers["bad-name"]?.message).toContain("is not a valid npm package name");
        }),
      ),
    600_000,
  );
});
