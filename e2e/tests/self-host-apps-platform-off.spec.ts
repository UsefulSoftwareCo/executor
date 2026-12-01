import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { serverControl } from "../support/server-control.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  hostProcesses,
  openFiles,
  processGroupPids,
  tcpListeners,
} from "../support/host-processes.ts";
import { serverProcessFile } from "../support/managed-server.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const switchedOff =
  "New-format apps are switched off on this Executor. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true.";

const newFormatApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "switched-off",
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
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "switched-off", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];

layer(HostedLive, { excludeTestServices: true })("Self-host with new-format apps off", (it) => {
  it.effect(scenarios.selfHostAppsPlatformOff.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const today = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Today off ${randomUUID().slice(0, 8)}`,
          files: todaysFormatPing("off"),
        });
        const todayId =
          today.status === 200 ? (today.body as { readonly id: string }).id : undefined;
        if (todayId !== undefined)
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${todayId}`).pipe(Effect.ignore),
          );
        const refusedName = `New format off ${randomUUID().slice(0, 8)}`;
        const refused = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: refusedName,
          files: newFormatApp,
        });
        const listed = yield* api.request(actors.owner, "GET", `${prefix}/apps`);
        const passThrough = yield* api.request(actors.owner, "POST", "/mcp/apps/anything", {});
        const appsHostData = yield* fs.exists(`${target.directory}/data/apps-host`);
        const { processGroup } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
        )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
        const ours = yield* processGroupPids(processGroup);
        const processes = (yield* hostProcesses).filter((entry) => ours.has(String(entry.pid)));
        const holdingAppsHost: Array<number> = [];
        for (const entry of processes)
          if ((yield* openFiles(entry.pid)).some((file) => file.includes("/data/apps-host/")))
            holdingAppsHost.push(entry.pid);
        const listeners = (yield* tcpListeners).filter((entry) => ours.has(entry.pid));
        yield* evidence.json("platform-off.json", {
          today: { status: today.status },
          refused: { status: refused.status, body: refused.body },
          listed: listed.body,
          passThrough: passThrough.status,
          appsHostData,
          processes: processes.map((entry) => entry.command).sort(),
          listeners: listeners.map((entry) => entry.command).sort(),
          holdingAppsHost,
        });
        expect(today.status, JSON.stringify(today.body)).toBe(200);
        expect(refused.status, JSON.stringify(refused.body)).toBe(422);
        expect(
          (refused.body as { readonly message?: string }).message,
          "a new-format deploy is refused with the operator's sentence",
        ).toBe(switchedOff);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(JSON.stringify(listed.body), "the refused app was never created").not.toContain(
          refusedName,
        );
        expect(passThrough.status, "the new format's MCP address is not mounted").toBe(404);
        expect(appsHostData, "nothing of the app host is created on disk").toBe(false);
        expect(holdingAppsHost, "no process holds the app host's data").toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.selfHostAppsPlatformOffAfterOn.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, agent } = yield* selfHostAppsHostSetup;
        const target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const files = yield* readAppDirectory("packages/apps-next/example");
        const app = yield* deploy(actors.owner, `Off after on ${randomUUID().slice(0, 8)}`, files);
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Called = Schema.Struct({
          execution: Schema.Struct({
            ok: Schema.Literal(true),
            value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
          }),
        });
        const before = yield* agent(actors.owner, "before");
        yield* before.tool(
          "Add a note with it on",
          "call",
          { calls: { path: path("add_note"), input: { text: "kept across off" } } },
          Called,
        );
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });

        yield* switchTo("false");
        const Listed = Schema.Array(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
        );
        const listed = yield* api.request(actors.owner, "GET", `${prefix}/apps`);
        const read = yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}`);
        const off = yield* agent(actors.owner, "off");
        const searched = yield* off.raw("Search the app with it off", "search", {
          namespace: app.slug,
          query: "",
        });
        const called = yield* off.raw("Call the app with it off", "call", {
          calls: { path: path("list_notes"), input: {} },
        });
        const { processGroup } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
        )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
        const ours = yield* processGroupPids(processGroup);
        const holdingAppsHost: Array<number> = [];
        for (const entry of (yield* hostProcesses).filter((entry) => ours.has(String(entry.pid))))
          if ((yield* openFiles(entry.pid)).some((file) => file.includes("/data/apps-host/")))
            holdingAppsHost.push(entry.pid);
        const redeployed = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/apps/${app.id}/deploy`,
          { files },
        );
        yield* evidence.json("off-after-on.json", {
          listed: listed.body,
          read: { status: read.status, body: read.body },
          holdingAppsHost,
          redeployed: { status: redeployed.status, body: redeployed.body },
        });
        expect(
          (yield* Schema.decodeUnknownEffect(Listed)(listed.body)).filter(
            (entry) => entry.id === app.id,
          ),
          "the app stays listed, with no active version",
        ).toEqual([{ id: app.id, activeVersion: null }]);
        expect(read.status, "its own read answers").toBe(200);
        expect((read.body as { readonly activeVersion: unknown }).activeVersion).toBeNull();
        expect(
          (searched.structuredContent as { readonly items: ReadonlyArray<unknown> }).items,
          "no tool of it is listed",
        ).toEqual([]);
        expect(
          Schema.decodeUnknownOption(Called)(called.structuredContent)._tag,
          "no tool of it is callable",
        ).toBe("None");
        expect(holdingAppsHost, "nothing runs its jobs: no process holds the app host").toEqual([]);
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(422);
        expect((redeployed.body as { readonly message?: string }).message).toBe(switchedOff);

        yield* switchTo("true");
        const after = yield* agent(actors.owner, "after");
        const notes = yield* after
          .tool(
            "List notes with it on again",
            "call",
            { calls: { path: path("list_notes"), input: {} } },
            Called,
          )
          .pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }));
        expect(
          notes.execution.value.value,
          "on again, the app answers with its rows",
        ).toMatchObject([{ text: "kept across off" }]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsFormatHeldAcrossTheSetting.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, agent } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const files = yield* readAppDirectory("packages/apps-next/example");
        const app = yield* deploy(actors.owner, `Format held ${randomUUID().slice(0, 8)}`, files);
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Called = Schema.Struct({
          execution: Schema.Struct({
            ok: Schema.Literal(true),
            value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
          }),
        });
        yield* (yield* agent(actors.owner, "before")).tool(
          "Add a note while new-format",
          "call",
          { calls: { path: path("add_note"), input: { text: "new-format row" } } },
          Called,
        );
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });
        yield* switchTo("false");
        const replaced = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/apps/${app.id}/deploy`,
          {
            files: todaysFormatPing("today"),
          },
        );
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        yield* switchTo("true");
        const Listed = Schema.Array(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
        );
        const listed = (yield* Schema.decodeUnknownEffect(Listed)(
          (yield* api.request(actors.owner, "GET", `${prefix}/apps`)).body,
        )).find((entry) => entry.id === app.id);
        const got = yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}`);
        const after = yield* agent(actors.owner, "after");
        const todaysTool = yield* after.raw("Call today's tool", "call", {
          calls: { path: path("ping"), input: {} },
        });
        const newFormatTool = yield* after.raw("Call the replaced new-format tool", "call", {
          calls: { path: path("list_notes"), input: {} },
        });
        const ownMcp = yield* api.request(
          actors.owner,
          "POST",
          `/mcp/apps/${app.slug}`,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "format-held", version: "1" },
            },
          },
          {
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            authorization: `Bearer ${Redacted.value(after.key.key)}`,
            "x-executor-organization": actors.organization.id,
          },
        );
        yield* evidence.json("format-held.json", {
          ownMcp: { status: ownMcp.status, body: ownMcp.body },
          listed,
          got: got.body,
          todaysTool: todaysTool.structuredContent,
          newFormatTool: newFormatTool.structuredContent,
        });
        const gotVersion = (got.body as { readonly activeVersion: string | null }).activeVersion;
        expect(gotVersion, "the app has today's active version").not.toBeNull();
        expect(listed?.activeVersion, "list and get name the same active version").toBe(gotVersion);
        expect(
          Schema.decodeUnknownOption(Called)(todaysTool.structuredContent)._tag,
          "MCP calls today's version",
        ).toBe("Some");
        expect(
          Schema.decodeUnknownOption(Called)(newFormatTool.structuredContent)._tag,
          "MCP no longer reaches the replaced new-format version",
        ).toBe("None");
        expect(
          ownMcp.status,
          `the app's own MCP address no longer serves the new-format version: ${JSON.stringify(ownMcp.body)}`,
        ).toBe(409);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsOffSourceRule.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const name = `Off source rule ${randomUUID().slice(0, 8)}`;
        const text = [
          {
            path: "index.ts",
            content: `import { Effect } from "effect";\nexport const app = Effect.void;\n`,
          },
          {
            path: "package.json",
            content: `${JSON.stringify({ dependencies: { apps: "2.0.0-next.4" } }, null, 2)}\n`,
          },
        ];
        const page = { path: "ui/dist/logo.png", content: "iVBORw0KGgo=", encoding: "base64" };
        const Listed = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));
        const listed = Effect.flatMap(
          api.request(actors.owner, "GET", `${prefix}/apps`),
          (response) => Schema.decodeUnknownEffect(Listed)(response.body),
        );

        const withPage = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name,
          files: [...text, page],
        });
        yield* evidence.json("create-with-page.json", withPage.body);
        expect(
          withPage.status,
          `a binary file under ui/dist/ is refused, as on the base: ${JSON.stringify(withPage.body)}`,
        ).toBe(400);
        expect(
          (yield* listed).some((app) => app.name === name),
          "and nothing is saved",
        ).toBe(false);

        const textOnly = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name,
          files: text,
        });
        expect(textOnly.status, JSON.stringify(textOnly.body)).toBe(200);
        const app = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          textOnly.body,
        );
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        const workspace = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) }),
        )((yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/workspace`)).body);
        const saved = yield* api.request(actors.owner, "POST", `${prefix}/apps/${app.id}/commits`, {
          expected: workspace.revision.commit,
          files: [...text, page],
          message: "add a built page",
        });
        yield* evidence.json("commit-with-page.json", saved.body);
        expect(
          saved.status,
          `a save with a binary file under ui/dist/ is refused too: ${JSON.stringify(saved.body)}`,
        ).toBe(400);
      }),
    ),
  );
});
