import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { Committed, Workspace } from "../support/app-authoring.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { consentTo } from "../support/mcp-connections.ts";
import { authorizeAnswer } from "../support/authorize-answer.ts";
import { Target } from "../support/platform.ts";
import { targetHosts } from "../support/role-hosts.ts";

const hostApps = "2.0.0-next.4";

const newFormatApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "switched-off",
      private: true,
      type: "module",
      dependencies: { apps: hostApps, effect: "4.1.6" },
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

const OFF = "New-format apps are switched off on this Executor.";

const Read = Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) });
const Listed = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));

const answered = (response: { readonly status: number; readonly body: unknown }) => ({
  status: response.status,
  body: response.body,
});

layer(HostedLive, { excludeTestServices: true })("Cloud with new-format apps off", (it) => {
  it.effect(scenarios.cloudAppsOAuthAppResourceOff.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const actors = yield* Actors;
        const mcp = targetHosts(yield* Target).mcp;
        const plain = yield* consentTo(actors.owner, `${mcp}/mcp`);
        expect(plain.refused, "authorize answers for Executor's own MCP URL").toBeNull();
        const named = yield* consentTo(
          actors.owner,
          `${mcp}/mcp/apps/named-${randomUUID().slice(0, 8)}`,
        );
        expect(
          named.refused,
          "with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
        const signedOut = yield* authorizeAnswer(
          yield* (yield* Api).session(),
          `${mcp}/mcp/apps/named-${randomUUID().slice(0, 8)}`,
          "named",
        );
        expect(
          signedOut.error,
          "before sign-in too, with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
      }),
    ),
  );

  it.effect(scenarios.cloudAppsOffRefusalChangesNothing.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Off refusal ${randomUUID().slice(0, 8)}`,
          files: todaysFormatPing("off-refusal"),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(Read, deployed);
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        const path = `${prefix}/apps/${app.id}`;
        const state = Effect.gen(function* () {
          const read = yield* body(Read, yield* api.request(actors.owner, "GET", path));
          const versions = yield* api.request(actors.owner, "GET", `${path}/versions`);
          return { activeVersion: read.activeVersion, versions: versions.body };
        });

        const beforeFiles = yield* state;
        const byFiles = yield* api.request(actors.owner, "POST", `${path}/deploy`, {
          files: newFormatApp,
        });
        const afterFiles = yield* state;

        const workspace = yield* body(
          Workspace,
          yield* api.request(actors.owner, "GET", `${path}/workspace`),
        );
        const saved = yield* api.request(actors.owner, "POST", `${path}/commits`, {
          expected: workspace.revision.commit,
          files: newFormatApp,
          message: "Save a new-format source",
        });
        const beforeCommit = yield* state;
        const byCommit =
          saved.status === 200
            ? yield* api.request(actors.owner, "POST", `${path}/deploy`, {
                commit: (yield* body(Committed, saved)).revision.commit,
              })
            : undefined;
        const afterCommit = yield* state;

        yield* evidence.json("off-refusal.json", {
          byFiles: answered(byFiles),
          saved: answered(saved),
          byCommit: byCommit === undefined ? null : answered(byCommit),
          beforeFiles,
          afterFiles,
          beforeCommit,
          afterCommit,
        });
        expect(byFiles.status, "a new-format redeploy by files is refused").not.toBe(200);
        expect(
          JSON.stringify(byFiles.body),
          "with the off sentence, as on local and self-host, before anything is built",
        ).toContain(OFF);
        expect(afterFiles, "and the refusal by files changes nothing of the app").toEqual(
          beforeFiles,
        );
        expect(
          byCommit === undefined ? saved.status : byCommit.status,
          "a new-format redeploy by a saved commit is refused",
        ).not.toBe(200);
        expect(
          JSON.stringify(byCommit?.body ?? saved.body),
          "the refusal by commit names the off sentence too",
        ).toContain(OFF);
        expect(afterCommit, "and the refusal by commit changes nothing of the app").toEqual(
          beforeCommit,
        );
      }),
    ),
  );

  it.effect(scenarios.cloudAppsOffSourceRule.title, (context) =>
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
            content: `${JSON.stringify({ dependencies: { apps: hostApps } }, null, 2)}\n`,
          },
        ];
        const page = { path: "ui/dist/logo.png", content: "iVBORw0KGgo=", encoding: "base64" };
        const listed = Effect.flatMap(
          api.request(actors.owner, "GET", `${prefix}/apps`),
          (response) => body(Listed, response),
        );

        const withPage = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name,
          files: [...text, page],
        });
        yield* evidence.json("create-with-page.json", answered(withPage));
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
        const app = yield* body(Read, textOnly);
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        const path = `${prefix}/apps/${app.id}`;
        const workspace = yield* body(
          Workspace,
          yield* api.request(actors.owner, "GET", `${path}/workspace`),
        );
        const saved = yield* api.request(actors.owner, "POST", `${path}/commits`, {
          expected: workspace.revision.commit,
          files: [...text, page],
          message: "add a built page",
        });
        yield* evidence.json("commit-with-page.json", answered(saved));
        expect(
          saved.status,
          `a save with a binary file under ui/dist/ is refused too: ${JSON.stringify(saved.body)}`,
        ).toBe(400);
      }),
    ),
  );
});
