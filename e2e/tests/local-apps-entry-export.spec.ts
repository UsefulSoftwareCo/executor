import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { newFormatPing } from "../support/call-time-apps.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const refusal =
  "index.ts has a default export and no `app`. A new-format app exports its Layer by name: replace `export default` with `export const app =`.";

layer(TestLive, { excludeTestServices: true })("A new-format app's entry", (it) => {
  it.effect(scenarios.localAppsEntryExport.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const name = `Entry export ${randomUUID().slice(0, 8)}`;
        const removeAll = Effect.gen(function* () {
          const listed = yield* send("GET", "/v1/apps?owner=local");
          const apps =
            (listed.body as { apps?: ReadonlyArray<{ id: string; name: string }> }).apps ?? [];
          yield* Effect.forEach(
            apps.filter((app) => app.name.startsWith(name)),
            (app) => send("DELETE", `/v1/apps/${app.id}?owner=local`).pipe(Effect.ignore),
          );
        });
        yield* Effect.addFinalizer(() => removeAll.pipe(Effect.ignore));
        const named = newFormatPing("named");
        const defaultExported = named.map((file) =>
          file.path === "index.ts"
            ? { ...file, content: file.content.replace("export const app =", "export default") }
            : file,
        );
        expect(defaultExported[0]?.content).toContain("export default McpServer.toolkit(Tools)");

        const refused = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: `${name} default`,
          files: defaultExported,
        });
        yield* evidence.json("default-export-deploy.json", {
          status: refused.status,
          body: refused.body,
        });
        expect(refused.status, JSON.stringify(refused.body)).not.toBe(200);
        expect(JSON.stringify(refused.body)).toContain(refusal);

        const listed = yield* send("GET", "/v1/apps?owner=local");
        const left = (
          (listed.body as { apps?: ReadonlyArray<{ name: string; hostDeployment?: unknown }> })
            .apps ?? []
        ).filter((app) => app.name === `${name} default`);
        yield* evidence.json("after-refusal.json", left);
        for (const app of left) expect(app.hostDeployment ?? null).toBeNull();

        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: `${name} named`,
          files: named,
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
      }),
    ),
  );
});
