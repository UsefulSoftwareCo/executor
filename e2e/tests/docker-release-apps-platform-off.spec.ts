import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Effect, FileSystem, Schedule, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { containerNpmRegistry } from "../support/npm-registry.ts";
import { driver } from "../support/platform.ts";

const switchedOff =
  "New-format apps are switched off on this Executor. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true.";

const newFormatApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "switched",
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
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "switched", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];

const freePort = driver(
  "allocate a port",
  () =>
    new Promise<number>((resolve, reject) => {
      const listener = createServer();
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        const address = listener.address();
        listener.close(() =>
          address === null || typeof address === "string"
            ? reject(new Error("No port"))
            : resolve(address.port),
        );
      });
    }),
);

const imageRun = (setting: ReadonlyArray<string>, evidence: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const image = yield* Config.String("EXECUTOR_E2E_DOCKER_IMAGE");
      yield* fs.makeDirectory(evidence, { recursive: true });
      const docker = (args: ReadonlyArray<string>) =>
        processes.string(ChildProcess.make("docker", args, { extendEnv: true, stderr: "pipe" }), {
          includeStderr: true,
        });
      const registry = yield* containerNpmRegistry;
      const id = `executor-apps-platform-${randomBytes(4).toString("hex")}`;
      const port = yield* freePort;
      const address = `http://127.0.0.1:${port}`;
      const origin = `http://localhost:${port}`;
      yield* Effect.acquireRelease(docker(["volume", "create", id]), () =>
        docker(["volume", "rm", "--force", id]).pipe(Effect.ignore),
      );
      yield* Effect.acquireRelease(
        docker([
          "run",
          "--detach",
          "--name",
          id,
          "--init",
          "--network",
          "host",
          "--volume",
          `${id}:/app/data`,
          "--env",
          `PORT=${port}`,
          "--env",
          "HOST=127.0.0.1",
          "--env",
          `BETTER_AUTH_URL=${origin}`,
          "--env",
          `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
          "--env",
          `EXECUTOR_ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`,
          "--env",
          "DO_NOT_TRACK=1",
          ...registry.docker,
          ...setting,
          image,
        ]),
        () =>
          Effect.gen(function* () {
            const logs = yield* docker(["logs", id]).pipe(Effect.orElseSucceed(() => ""));
            yield* fs.writeFileString(`${evidence}/container.log`, logs).pipe(Effect.ignore);
            yield* docker(["rm", "--force", id]).pipe(Effect.ignore);
          }),
      );
      let cookie = "";
      const request = (method: string, route: string, data?: unknown) =>
        driver(`${method} ${route}`, () =>
          fetch(`${address}${route}`, {
            method,
            headers: {
              origin,
              "content-type": "application/json",
              ...(cookie === "" ? {} : { cookie }),
            },
            ...(data === undefined ? {} : { body: JSON.stringify(data) }),
          }),
        ).pipe(
          Effect.flatMap((response) =>
            driver(`read ${route}`, () => response.text()).pipe(
              Effect.map((text) => ({
                status: response.status,
                body: Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text).pipe(
                  (found) => (found._tag === "Some" ? found.value : text),
                ),
                setCookie: response.headers.getSetCookie(),
              })),
            ),
          ),
        );
      yield* request("GET", "/health").pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? Effect.void : Effect.fail("not ready" as const),
        ),
        Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 360 }),
      );
      const setup = yield* request("POST", "/api/auth/self-host/setup", {
        name: "Switch Owner",
        email: "switch-owner@example.test",
        password: "Synthetic-release-password-123!",
        organizationName: "Switch lab",
      });
      expect(setup.status, JSON.stringify(setup.body)).toBe(200);
      cookie = setup.setCookie.map((part) => part.split(";")[0]).join("; ");
      const organization = (
        (yield* request("GET", "/api/auth/organization/list")).body as Array<{ id: string }>
      )[0]!;
      const prefix = `/api/organizations/${organization.id}`;
      const today = yield* request("POST", `${prefix}/apps/deploy`, {
        name: "Today",
        files: todaysFormatPing("image"),
      });
      const newFormat = yield* request("POST", `${prefix}/apps/deploy`, {
        name: "Switched",
        files: newFormatApp,
      });
      const listed = yield* request("GET", `${prefix}/apps`);
      const copied = yield* fs.makeTempDirectoryScoped();
      yield* docker(["cp", `${id}:/app/data`, copied]);
      const data = yield* fs.readDirectory(`${copied}/data`);
      const top = yield* docker(["top", id]);
      const answers = {
        today: { status: today.status, body: today.body },
        newFormat: { status: newFormat.status, body: newFormat.body },
        listed: listed.body,
        data,
        processes: top
          .split("\n")
          .slice(1)
          .filter((line) => line !== ""),
      };
      yield* fs.writeFileString(`${evidence}/answers.json`, JSON.stringify(answers, null, 2));
      return answers;
    }),
  );

it.live(
  "the released image with EXECUTOR_APPS_PLATFORM unset makes no app-host directory and gives workerd none, deploys a today's app and refuses a new-format one with the operator's sentence; with it true, the same image deploys the new-format app",
  () =>
    Effect.gen(function* () {
      const root = yield* Config.String("EXECUTOR_E2E_APPS_PLATFORM_EVIDENCE").pipe(
        Config.withDefault(`/tmp/executor-apps-platform-${randomBytes(4).toString("hex")}`),
      );
      const off = yield* imageRun([], `${root}/off`);
      expect(off.today.status, "a today's app deploys with it off").toBe(200);
      expect(off.newFormat.status, JSON.stringify(off.newFormat.body)).toBe(422);
      expect((off.newFormat.body as { readonly message?: string }).message).toBe(switchedOff);
      expect(JSON.stringify(off.listed), "the refused app was never created").not.toContain(
        "Switched",
      );
      expect(off.data, "nothing of the app host is made in the data volume").not.toContain(
        "apps-host",
      );
      expect(
        off.processes.some((line) => line.includes("workerd")),
        "workerd runs",
      ).toBe(true);
      expect(
        off.processes.filter((line) => line.includes("workerd")).join("\n"),
        "workerd is given no app-host directory",
      ).not.toContain("apps-host");
      const on = yield* imageRun(["--env", "EXECUTOR_APPS_PLATFORM=true"], `${root}/on`);
      expect(on.today.status, "a today's app deploys with it on").toBe(200);
      expect(on.newFormat.status, JSON.stringify(on.newFormat.body)).toBe(200);
      expect(on.data, "the app host's directory is made when it is on").toContain("apps-host");
      expect(
        on.processes.filter((line) => line.includes("workerd")).join("\n"),
        "workerd is given the app host's directories",
      ).toContain("apps-host");
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);
