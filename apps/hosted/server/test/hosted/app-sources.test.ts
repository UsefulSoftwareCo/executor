import { expect } from "@effect/vitest";
import { answerWhen, gitClient, hostedAppTestHost, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { SourceFiles } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import declarations from "./app-sources.verifies.ts";

const greeter = (greeting: string) =>
  [
    `import { defineApp, object, string, query, router } from "apps";`,
    `const hello = query({ input: object({ name: string() }) }, async (_ctx, input) => ({ greeting: "${greeting} " + input.name }));`,
    `export default defineApp({}, { tools: router({ hello }) });`,
    "",
  ].join("\n");

const Found = Schema.Struct({
  structuredContent: Schema.Struct({
    items: Schema.Array(Schema.Struct({ path: Schema.String, description: Schema.String })),
  }),
});

const Installed = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    activeVersion: Schema.NullOr(Schema.String),
    copiedFrom: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  }),
);
const Linked = Schema.Array(Schema.Struct({ account: Schema.Struct({ id: Schema.String }) }));
const isReady = ({ activeVersion, copiedFrom }: (typeof Installed.Type)[number]) =>
  copiedFrom?.name === "executor" && activeVersion !== null;

tests(declarations, {
  "exact-source-beside-formatted": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const http = yield* host.http();
      const apps = `/api/organizations/${host.organization.id}/apps`;
      const installed = yield* answerWhen(http, apps, Installed, (all) => all.some(isReady));
      const builtIn = installed.find(isReady)?.id;
      yield* answerWhen(http, `${apps}/${builtIn}/accounts/user`, Linked, (all) => all.length > 0);

      const mcp = yield* host.mcp;
      const searched = yield* mcp.callTool("search", { query: "read app source text", limit: 50 });
      const { items } = (yield* Schema.decodeUnknownEffect(Found)(searched)).structuredContent;
      const shown = (call: string) =>
        items.find((item) => item.path === `tools.executor.apps.${call}`)?.description;
      expect(shown("source")).toMatch(
        /exact source text.*before editing.*appManagement\.source\.$/u,
      );
      for (const call of ["sourceDisplay", "sourceDisplayFile"])
        expect(shown(call), call).toMatch(
          /Not for editing: apps\.source.*appManagement\.source the saved files to edit\.$/u,
        );

      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const files = (greeting: string) =>
        SourceFiles.make([
          { path: "index.ts", content: greeter(greeting) },
          {
            path: "package.json",
            content: JSON.stringify({
              name: "greeter",
              type: "module",
              dependencies: { apps: release.version },
            }),
          },
        ]);
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: { name: "Greeter", files: files("Hello") },
      });
      const params = { organization, app: app.id };
      yield* api.appManagement.deploy({ params, payload: { files: files("Hi") } });

      const saved = yield* api.appManagement.source({ params });
      const exact = yield* api.apps.source({ params, query: {} });
      const formatted = yield* api.apps.sourceDisplay({ params, query: {} });
      const formattedFile = yield* api.apps.sourceDisplayFile({
        params: { ...params, version: exact.id },
        query: { path: "index.ts" },
      });
      const index = (content: unknown) => expect.objectContaining({ path: "index.ts", content });
      expect(saved.files).toContainEqual(index(greeter("Hello")));
      expect(exact.files).toContainEqual(index(greeter("Hi")));
      expect(formatted.files).toContainEqual(index(expect.stringContaining("Hi")));
      expect(formatted.files).not.toContainEqual(index(greeter("Hi")));
      expect(formattedFile.content).toContain("Hi");
      expect(formattedFile.content).not.toBe(greeter("Hi"));
    }),
  "keeps-commits-through-api-and-git": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const release = yield* api.framework.release({ params: { organization } });
      const manifest = JSON.stringify({
        name: "greeter",
        type: "module",
        dependencies: { apps: release.version },
      });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Greeter",
          files: [
            { path: "index.ts", content: greeter("Hello") },
            { path: "package.json", content: manifest },
          ],
        },
      });
      const params = { organization, app: app.id };

      const created = yield* api.appManagement.history({ params });
      expect(created).toHaveLength(1);

      const workspace = yield* api.appManagement.source({ params });
      const saved = yield* api.appManagement.commit({
        params,
        payload: {
          expected: workspace.revision.commit,
          message: "Greet in French",
          files: [
            { path: "index.ts", content: greeter("Bonjour") },
            { path: "package.json", content: manifest },
          ],
        },
      });
      const committed = yield* api.appManagement.history({ params });
      expect(committed.map((entry) => entry.message)).toEqual([
        "Greet in French",
        created[0]!.message,
      ]);
      expect(committed[0]!.commit).toBe(saved.revision.commit);

      const remote = yield* api.appManagement.git({ params });
      const client = yield* gitClient({
        user: "lab",
        password: host.administratorCredential,
        author: { name: "Lab Pusher", email: "pusher@example.com" },
      });
      yield* client.run(".", ["clone", "--quiet", remote.url, "clone"]);
      expect(yield* client.read("clone/index.ts")).toBe(greeter("Bonjour"));
      yield* client.write("clone/index.ts", greeter("Hola"));
      yield* client.run("clone", ["commit", "--quiet", "--all", "--message", "Greet in Spanish"]);
      yield* client.run("clone", ["push", "--quiet", "origin", "HEAD:main"]);
      const pushed = (yield* client.run("clone", ["rev-parse", "HEAD"])).trim();

      const history = yield* api.appManagement.history({ params });
      expect(
        history.map(({ commit, author, message }) => ({
          commit: commit === pushed ? "pushed" : "earlier",
          author,
          message,
        })),
      ).toEqual([
        { commit: "pushed", author: "Lab Pusher", message: "Greet in Spanish" },
        { commit: "earlier", author: committed[0]!.author, message: "Greet in French" },
        { commit: "earlier", author: created[0]!.author, message: created[0]!.message },
      ]);
      const after = yield* api.appManagement.source({ params });
      expect(after.revision.commit).toBe(pushed);
      expect(after.files.find((file) => file.path === "index.ts")).toMatchObject({
        content: greeter("Hola"),
      });
    }),
});
