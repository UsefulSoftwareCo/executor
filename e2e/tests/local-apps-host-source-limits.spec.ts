import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { Api } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "too-many-files",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

const entry = {
  path: "index.ts",
  content: `import { Layer } from "effect"
export const app = Layer.empty
`,
};

layer(TestLive, { excludeTestServices: true })("Local app host, source limits", (it) => {
  it.effect(scenarios.localAppsHostSourceLimits.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const name = `Too many files ${crypto.randomUUID().slice(0, 8)}`;
        const extra = Array.from({ length: 4096 }, (_, index) => ({
          path: `lib/file-${index}.ts`,
          content: `export const value${index} = ${index};\n`,
        }));
        const deployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: [manifest, entry, ...extra] },
          headers,
        );
        const listed = yield* session.send("GET", "/v1/apps", undefined, headers);
        yield* evidence.json("source-limits.json", {
          status: deployed.status,
          body: deployed.body,
          created: JSON.stringify(listed.body).includes(name),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).not.toBe(200);
        expect(JSON.stringify(deployed.body), "refused as over the source limit").toMatch(/limit/u);
        expect(JSON.stringify(listed.body), "no app was created").not.toContain(name);
      }),
    ),
  );
});
