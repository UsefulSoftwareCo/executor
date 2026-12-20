import { expect } from "@effect/vitest";
import { gitClient, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect } from "effect";
import declarations from "./app-sources.verifies.ts";

const greeter = (greeting: string) =>
  [
    `import { defineApp, object, string, query, router } from "apps";`,
    `const hello = query({ input: object({ name: string() }) }, async (_ctx, input) => ({ greeting: "${greeting} " + input.name }));`,
    `export default defineApp({}, { tools: router({ hello }) });`,
    "",
  ].join("\n");

tests(declarations, {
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
