import { expect } from "@effect/vitest";
import { gitClient, localHost, tests } from "@executor-js/lab";
import { LocalAppManagementApi, LocalFrameworkApi } from "@executor-js/local-server/app-management";
import { Effect, Exit } from "effect";
import declarations from "./app-git-environment.verifies.ts";

const source = (greeting: string) =>
  `import { defineApp, router } from "apps";\nexport const greeting = "${greeting}";\nexport default defineApp({}, { tools: router({}) });\n`;

const failingPackHook = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "uploadpack.packObjectsHook",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_PARAMETERS: "'uploadpack.packObjectsHook'='false'",
};

tests(declarations, {
  "git-ignores-host-git-variables": () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const previous = Object.keys(failingPackHook).map(
              (name) => [name, process.env[name]] as const,
            );
            Object.assign(process.env, failingPackHook);
            return previous;
          }),
          (previous) =>
            Effect.sync(() => {
              for (const [name, value] of previous)
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }),
        );
        const host = yield* localHost;
        const api = yield* host.api(LocalAppManagementApi);
        const framework = yield* host.api(LocalFrameworkApi);
        const { version } = yield* framework.framework.release({ params: {} });
        const app = yield* api.appManagement.create({
          params: {},
          payload: {
            name: "Notes",
            files: [
              { path: "index.ts", content: source("Hello") },
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "notes",
                  type: "module",
                  dependencies: { apps: version },
                }),
              },
            ],
          },
        });
        const remote = yield* api.appManagement.git({ params: { app: app.id } });
        const client = yield* gitClient({
          user: "lab",
          password: host.administratorCredential,
          author: { name: "Lab Pusher", email: "pusher@example.com" },
        });
        const cloned = yield* Effect.exit(
          client.run(".", ["clone", "--quiet", remote.url, "clone"]),
        );
        expect(Exit.isSuccess(cloned)).toBe(true);
        expect(yield* client.read("clone/index.ts")).toBe(source("Hello"));
        yield* client.write("clone/index.ts", source("Hola"));
        yield* client.run("clone", ["commit", "--quiet", "--all", "--message", "Greet in Spanish"]);
        yield* client.run("clone", ["push", "--quiet", "origin", "HEAD:main"]);
        const pushed = (yield* client.run("clone", ["rev-parse", "HEAD"])).trim();
        const after = yield* api.appManagement.source({ params: { app: app.id } });
        expect(after.revision.commit).toBe(pushed);
      }),
    ),
});
