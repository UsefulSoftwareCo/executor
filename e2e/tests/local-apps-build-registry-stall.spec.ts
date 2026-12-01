import { expect, layer } from "@effect/vitest";
import { Duration, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  endlessPackage,
  slowPackage,
  slowPackageSeconds,
  stalledPackage,
  stalledTarballPackage,
} from "../support/npm-registry.ts";
import { readResponse } from "../support/request-failure.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});
const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  stage: Schema.String,
  message: Schema.String,
});

const hello = `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/hello"] });
export const app = HttpRouter.add("GET", "/hello", Effect.succeed(HttpServerResponse.text("hello")));
`;

layer(TestLive, { excludeTestServices: true })("Local build and a stalled registry", (it) => {
  it.effect(
    scenarios.localAppsBuildRegistryStall.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
            (file) => file.path === "package.json",
          );
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const pinned = JSON.parse(manifest.content) as {
            dependencies: Record<string, string>;
          };
          const deploy = (name: string, dependencies: Record<string, string>) =>
            Effect.gen(function* () {
              const sent = Date.now();
              const answer = yield* session.send(
                "POST",
                "/v1/apps/deploy",
                {
                  owner: "local",
                  name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
                  files: [
                    {
                      path: "package.json",
                      content: JSON.stringify({
                        ...pinned,
                        dependencies: { ...pinned.dependencies, ...dependencies },
                      }),
                    },
                    { path: "index.ts", content: hello },
                  ],
                },
                headers,
              );
              if (answer.status === 200) {
                const { app } = yield* body(Deployed, answer);
                yield* Effect.addFinalizer(() =>
                  session
                    .send("DELETE", `/v1/apps/${app.id}`, undefined, headers)
                    .pipe(Effect.orDie),
                );
              }
              return { status: answer.status, body: answer.body, ms: Date.now() - sent };
            });
          const [stalled, small] = yield* Effect.all(
            [
              deploy("Stalled dependency", { [stalledPackage]: "1.0.0" }),
              Effect.sleep("2 seconds").pipe(Effect.andThen(deploy("Small app", {}))),
            ],
            { concurrency: "unbounded" },
          );
          yield* evidence.json("stalled-registry-builds.json", { stalled, small });
          expect(stalled.status, JSON.stringify(stalled.body)).toBe(422);
          const refused = yield* Schema.decodeUnknownEffect(Refused)(stalled.body);
          expect(refused.message).toContain(
            "The registry sent nothing for 45 seconds while the build read the app's dependencies.",
          );
          expect(
            stalled.ms,
            "the stalled build is refused at its deadline, not left holding the build queue",
          ).toBeLessThan(55_000);
          expect(small.status, JSON.stringify(small.body)).toBe(200);
          expect(
            small.ms,
            "the build queued behind it runs once the stalled one is refused",
          ).toBeLessThan(stalled.ms + 30_000);
        }),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsBuildRegistrySlow.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const target = yield* Target,
            evidence = yield* Evidence,
            http = yield* HttpClient.HttpClient;
          const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
            (file) => file.path === "package.json",
          );
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const pinned = JSON.parse(manifest.content) as {
            dependencies: Record<string, string>;
          };
          const request = yield* HttpClientRequest.bodyJson(
            HttpClientRequest.post(new URL("/v1/apps/deploy", target.metadata.origin)).pipe(
              HttpClientRequest.bearerToken(Redacted.value(target.apiKey)),
            ),
            {
              owner: "local",
              name: `Slow registry ${crypto.randomUUID().slice(0, 8)}`,
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    ...pinned,
                    dependencies: { ...pinned.dependencies, [slowPackage]: "1.0.0" },
                  }),
                },
                { path: "index.ts", content: hello },
              ],
            },
          );
          const sent = Date.now();
          const { response, text } = yield* readResponse(http.execute(request), "200 seconds");
          const ms = Date.now() - sent;
          yield* evidence.json("slow-registry-build.json", { status: response.status, ms, text });
          expect(response.status, text).toBe(200);
          const { app } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(text);
          yield* Effect.addFinalizer(() =>
            http
              .execute(
                HttpClientRequest.delete(
                  new URL(`/v1/apps/${app.id}`, target.metadata.origin),
                ).pipe(HttpClientRequest.bearerToken(Redacted.value(target.apiKey))),
              )
              .pipe(Effect.scoped, Effect.ignore),
          );
          expect(
            ms,
            "a registry that keeps sending, slower than the silence limit allows in total, still builds",
          ).toBeGreaterThan(slowPackageSeconds * 1000);
        }),
      ),
    { timeout: 300_000 },
  );

  const longDeploy = (
    name: string,
    dependencies: Record<string, string>,
    timeout: Duration.Input,
  ) =>
    Effect.gen(function* () {
      const target = yield* Target,
        http = yield* HttpClient.HttpClient;
      const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
        (file) => file.path === "package.json",
      );
      if (manifest === undefined)
        return yield* Effect.die(new Error("The example has no package.json"));
      const pinned = JSON.parse(manifest.content) as { dependencies: Record<string, string> };
      const request = yield* HttpClientRequest.bodyJson(
        HttpClientRequest.post(new URL("/v1/apps/deploy", target.metadata.origin)).pipe(
          HttpClientRequest.bearerToken(Redacted.value(target.apiKey)),
        ),
        {
          owner: "local",
          name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
          files: [
            {
              path: "package.json",
              content: JSON.stringify({
                ...pinned,
                dependencies: { ...pinned.dependencies, ...dependencies },
              }),
            },
            { path: "index.ts", content: hello },
          ],
        },
      );
      const sent = Date.now();
      const { response, text } = yield* readResponse(http.execute(request), timeout);
      const ms = Date.now() - sent;
      if (response.status === 200) {
        const { app } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(text);
        yield* Effect.addFinalizer(() =>
          http
            .execute(
              HttpClientRequest.delete(new URL(`/v1/apps/${app.id}`, target.metadata.origin)).pipe(
                HttpClientRequest.bearerToken(Redacted.value(target.apiKey)),
              ),
            )
            .pipe(Effect.scoped, Effect.ignore),
        );
      }
      return { status: response.status, text, ms };
    });

  it.effect(
    scenarios.localAppsBuildRegistryEndless.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const evidence = yield* Evidence;
          const endless = yield* longDeploy(
            "Endless metadata",
            { [endlessPackage]: "1.0.0" },
            "200 seconds",
          );
          yield* evidence.json("endless-registry-build.json", endless);
          expect(endless.status, endless.text).toBe(422);
          expect(endless.text).toContain(
            "The registry was still sending the app's dependency metadata after 120 seconds.",
          );
          expect(
            endless.ms,
            "a registry that keeps sending without finishing is refused at the preflight's total deadline",
          ).toBeLessThan(150_000);
        }),
      ),
    { timeout: 300_000 },
  );

  it.effect(
    scenarios.localAppsBuildTarballStall.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const evidence = yield* Evidence;
          const [stalled, small] = yield* Effect.all(
            [
              longDeploy("Stalled tarball", { [stalledTarballPackage]: "1.0.0" }, "320 seconds"),
              Effect.sleep("2 seconds").pipe(
                Effect.andThen(longDeploy("Small app behind it", {}, "320 seconds")),
              ),
            ],
            { concurrency: "unbounded" },
          );
          yield* evidence.json("stalled-tarball-builds.json", { stalled, small });
          expect(stalled.status, stalled.text).toBe(422);
          expect(stalled.text).toContain(
            `Failed to install ${stalledTarballPackage}: the request timed out after 60000ms`,
          );
          expect(
            stalled.ms,
            "the installer's own request timeout ends the stalled tarball read and refuses the build",
          ).toBeLessThan(90_000);
          expect(small.status, small.text).toBe(200);
          expect(
            small.ms,
            "the build queued behind the stalled install runs once that install is refused",
          ).toBeLessThan(stalled.ms + 30_000);
        }),
      ),
    { timeout: 420_000 },
  );
});
