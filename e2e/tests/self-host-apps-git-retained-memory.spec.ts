import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Path, Redacted, Schedule, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomBytes, randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { hostProcesses, processGroupPids, residentBytes } from "../support/host-processes.ts";
import { serverProcessFile } from "../support/managed-server.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const retainedFiles = 4;
const retainedBytes = 30 * 1024 * 1024;

const source = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "retained",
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
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "retained", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
  { path: "ui/dist/index.html", content: '<!doctype html><div id="root">Built before</div>' },
];

layer(HostedLive, { excludeTestServices: true })("Self-host app host, retained files", (it) => {
  it.effect(
    scenarios.selfHostAppsGitRetainedMemory.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent } = yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem,
            path = yield* Path.Path,
            processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const app = yield* deploy(actors.owner, `Retained ${randomUUID().slice(0, 8)}`, source);
          const key = (yield* agent(actors.owner, "git")).key;
          const remote = (yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/git`))
            .body as { readonly path: string };
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-retained-" });
          const git = (args: ReadonlyArray<string>) =>
            Effect.scoped(
              Effect.gen(function* () {
                const child = yield* processes.spawn(
                  ChildProcess.make("git", [...args], {
                    cwd: directory,
                    extendEnv: true,
                    env: {
                      GIT_TERMINAL_PROMPT: "0",
                      GIT_CONFIG_NOSYSTEM: "1",
                      GIT_CONFIG_GLOBAL: "/dev/null",
                      GIT_CONFIG_COUNT: "1",
                      GIT_CONFIG_KEY_0: "http.extraHeader",
                      GIT_CONFIG_VALUE_0: `Authorization: Bearer ${Redacted.value(key.key)}`,
                      GIT_AUTHOR_NAME: "Retained check",
                      GIT_AUTHOR_EMAIL: "retained@example.test",
                      GIT_COMMITTER_NAME: "Retained check",
                      GIT_COMMITTER_EMAIL: "retained@example.test",
                    },
                    stderr: "inherit",
                    stdout: "pipe",
                  }),
                );
                const output = yield* child.stdout.pipe(Stream.decodeText, Stream.mkString);
                expect(Number(yield* child.exitCode), `git ${args[0]}`).toBe(0);
                return output.trim();
              }),
            );
          yield* git(["clone", "--quiet", `${target.metadata.origin}${remote.path}`, "."]);
          yield* fs.makeDirectory(path.join(directory, "ui/public"), { recursive: true });
          for (let index = 0; index < retainedFiles; index++)
            yield* fs.writeFile(
              path.join(directory, `ui/public/large-${index}.bin`),
              randomBytes(retainedBytes),
            );
          yield* git(["add", "ui/public"]);
          yield* git(["commit", "--quiet", "-m", "Retained public files"]);
          yield* git(["push", "--quiet", "origin", "HEAD:main"]);
          const commit = yield* git(["rev-parse", "HEAD"]);

          const { processGroup } = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
          )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
          const ours = yield* processGroupPids(processGroup);
          const server = (yield* hostProcesses).find(
            (entry) => entry.command === "bun" && ours.has(String(entry.pid)),
          );
          if (server === undefined)
            return yield* Effect.die(new Error("The self-host server's process was not found"));
          const before = yield* residentBytes(server.pid);
          let peak = before;
          const sampling = yield* residentBytes(server.pid).pipe(
            Effect.tap((bytes) =>
              Effect.sync(() => {
                peak = Math.max(peak, bytes);
              }),
            ),
            Effect.repeat(Schedule.spaced("50 millis")),
            Effect.forkChild,
          );
          const deployed = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/apps/${app.id}/deploy`,
            {
              commit,
            },
          );
          yield* Fiber.interrupt(sampling);
          const grown = peak - before;
          yield* evidence.json("retained-memory.json", {
            status: deployed.status,
            body: deployed.body,
            retained: retainedFiles * retainedBytes,
            before,
            peak,
            grown,
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          expect(
            grown,
            `the deploy reads only its page's files, not the ${retainedFiles * retainedBytes} bytes of retained public files`,
          ).toBeLessThan(retainedFiles * retainedBytes);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
