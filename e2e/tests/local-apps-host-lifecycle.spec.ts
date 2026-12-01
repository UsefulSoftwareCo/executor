import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";
import { versionedApp } from "../support/lifecycle-apps.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Copied = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  activeVersion: Schema.NullOr(Schema.String),
  copiedFrom: Schema.NullOr(Schema.Unknown),
});
const Settings = Schema.Struct({
  settings: Schema.Array(Schema.Struct({ name: Schema.String, set: Schema.Boolean })),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

layer(TestLive, { excludeTestServices: true })("Local app host, an app's life cycle", (it) => {
  it.effect(scenarios.localAppsHostCopy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const retained = { path: "ui/public/kept.txt", content: "a retained public file" };
        const files = [...(yield* readAppDirectory("packages/apps-next/example")), retained];
        const parent = (yield* body(
          Deployed,
          yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: `Copied from ${crypto.randomUUID().slice(0, 8)}`, files },
            headers,
          ),
        )).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${parent.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-copy");
        const call = (slug: string, tool: string, input: unknown) =>
          Effect.gen(function* () {
            let answer = yield* client.use(`${tool} on ${slug}`, (c, signal) =>
              c.callTool(
                {
                  name: "call",
                  arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
                },
                undefined,
                { signal },
              ),
            );
            const pending = Schema.decodeUnknownOption(Pending)(answer.structuredContent);
            if (pending._tag === "Some")
              answer = yield* client.use(`approve ${tool} on ${slug}`, (c, signal) =>
                c.callTool(
                  {
                    name: "resume",
                    arguments: {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              );
            return yield* Schema.decodeUnknownEffect(Called)(answer.structuredContent);
          });
        yield* call(parent.slug, "add_note", { text: "the parent's own note" });
        const secret = yield* session.send(
          "PUT",
          `/dashboard/api/apps-host/apps/${parent.id}/settings/WEBHOOK_SECRET`,
          { value: "the parent's secret" },
          headers,
        );
        expect(secret.status, JSON.stringify(secret.body)).toBe(200);

        const copied = yield* session.send(
          "POST",
          "/v1/apps/copies",
          { owner: "local", name: `Copy ${crypto.randomUUID().slice(0, 8)}`, from: parent.id },
          headers,
        );
        expect(copied.status, JSON.stringify(copied.body)).toBe(200);
        const copy = yield* body(Copied, copied);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${copy.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const copyNotes = yield* call(copy.slug, "list_notes", {});
        const parentNotes = yield* call(parent.slug, "list_notes", {});
        const settings = yield* body(
          Settings,
          yield* session.send(
            "GET",
            `/dashboard/api/apps-host/apps/${copy.id}/settings`,
            undefined,
            headers,
          ),
        );
        const history = yield* session.send(
          "GET",
          `/api/apps/${copy.id}/history`,
          undefined,
          headers,
        );
        const source = yield* session.send(
          "GET",
          `/v1/apps/${copy.id}/workspace`,
          undefined,
          headers,
        );
        yield* evidence.json("copy.json", {
          copy,
          copyNotes: copyNotes.execution.value.value,
          parentNotes: parentNotes.execution.value.value,
          settings: settings.settings,
          history: history.body,
        });
        expect(copy.id).not.toBe(parent.id);
        expect(JSON.stringify(copy.copiedFrom), "the copy names its parent").toContain(parent.id);
        expect(copyNotes.execution.value.value, "the copy's database starts empty").toEqual([]);
        expect(parentNotes.execution.value.value, "the parent keeps its rows").toMatchObject([
          { text: "the parent's own note" },
        ]);
        expect(
          settings.settings.find((setting) => setting.name === "WEBHOOK_SECRET")?.set,
          "no setting value is copied",
        ).toBe(false);
        expect((history.body as ReadonlyArray<unknown>).length, "the copy's history is fresh").toBe(
          1,
        );
        expect(JSON.stringify(source.body), "retained public files are copied as source").toContain(
          retained.path,
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostActivateEarlier.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const Versioned = Schema.Struct({
          app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
          version: Schema.Struct({ id: Schema.String }),
        });
        const first = yield* body(
          Versioned,
          yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Versions ${crypto.randomUUID().slice(0, 8)}`,
              files: versionedApp(false),
            },
            headers,
          ),
        );
        const app = first.app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-activate");
        const call = (tool: string, input: unknown = {}) =>
          Effect.gen(function* () {
            let answer = yield* client.use(tool, (c, signal) =>
              c.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input },
                  },
                },
                undefined,
                { signal },
              ),
            );
            const pending = Schema.decodeUnknownOption(Pending)(answer.structuredContent);
            if (pending._tag === "Some")
              answer = yield* client.use(`approve ${tool}`, (c, signal) =>
                c.callTool(
                  {
                    name: "resume",
                    arguments: {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              );
            return answer.structuredContent;
          });
        const answered = (content: unknown) =>
          Schema.decodeUnknownOption(Called)(content).pipe((found) =>
            found._tag === "Some" ? found.value.execution.value.value : undefined,
          );
        yield* call("add_item", { text: "kept across versions" });
        const second = yield* body(
          Versioned,
          yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files: versionedApp(true) },
            headers,
          ),
        );
        const activated = yield* session.send(
          "POST",
          `/v1/apps/${app.id}/activate`,
          { version: first.version.id },
          headers,
        );
        const afterBack = {
          items: answered(yield* call("count_items")),
          tags: yield* call("count_tags"),
        };
        const forward = yield* session.send(
          "POST",
          `/v1/apps/${app.id}/activate`,
          { version: second.version.id },
          headers,
        );
        const afterForward = {
          items: answered(yield* call("count_items")),
          tags: answered(yield* call("count_tags")),
        };
        yield* evidence.json("activate-earlier.json", {
          first: first.version.id,
          second: second.version.id,
          activated: { status: activated.status, body: activated.body },
          afterBack,
          forward: { status: forward.status, body: forward.body },
          afterForward,
        });
        expect(activated.status, JSON.stringify(activated.body)).toBe(200);
        const warnings = (
          activated.body as { readonly warnings?: ReadonlyArray<{ code: string; message: string }> }
        ).warnings;
        expect(
          warnings?.find((warning) => warning.code === "UnknownMigrations")?.message,
          "the answer says the newer migration stays",
        ).toContain("0002_create_tags");
        expect(afterBack.items, "the earlier version answers with the rows the app had").toBe(1);
        expect(answered(afterBack.tags), "the later version's tool is gone").toBeUndefined();
        expect(forward.status, JSON.stringify(forward.body)).toBe(200);
        expect(
          (forward.body as { readonly warnings?: unknown }).warnings,
          "going forward again keeps every migration, so nothing to warn about",
        ).toBeUndefined();
        expect(afterForward).toEqual({ items: 1, tags: 0 });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
