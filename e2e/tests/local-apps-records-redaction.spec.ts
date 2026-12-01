import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { redactionApp } from "../support/redaction-app.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      trace: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      error: Schema.optional(Schema.NullOr(Schema.Unknown)),
    }),
  ),
});
const RunDetail = Schema.Struct({ status: Schema.String, generation: Schema.Number });
const Runs = Schema.Struct({
  runs: Schema.Array(Schema.Struct({ run: Schema.String, status: Schema.String })),
});

layer(TestLive, { excludeTestServices: true })("Local records redaction", (it) => {
  it.effect(scenarios.localAppsRecordsRedactCredentials.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Leaky",
          files: [manifest, { path: "index.ts", content: redactionApp }],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));

        const token = `leaky-key-${randomUUID()}`;
        const connection = yield* body(
          Created,
          yield* send("POST", "/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "work", scope: "user" },
          }),
        );
        const submitted = yield* send("POST", "/v1/account-connections/submit", {
          connection: connection.id,
          owner: "local",
          method: "key",
          label: "Leaky",
          fields: { api_key: token },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

        const secret = `zq${randomUUID()
          .replace(/[^0-9]/gu, "")
          .slice(0, 5)}`;
        const set = yield* send(
          "PUT",
          `/dashboard/api/apps-host/apps/${app.id}/settings/LEAK_SECRET`,
          { value: secret },
        );
        expect(set.status, JSON.stringify(set.body)).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-records-redaction");
        const answered = yield* client.use("The tool spills its key", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: { calls: { path: `tools[${JSON.stringify(app.slug)}].spill`, input: {} } },
            },
            undefined,
            { signal },
          ),
        );

        yield* client.use("The tool answers a declared failure", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: {
                calls: { path: `tools[${JSON.stringify(app.slug)}].refuse`, input: {} },
              },
            },
            undefined,
            { signal },
          ),
        );
        yield* client.use(
          "The tool answers a declared failure too large to check",
          (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].overflow`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
        );

        const records = (path: string) =>
          Effect.map(send("GET", `/api/apps/${app.id}${path}`), (response) => response.body);
        const settled = yield* Effect.gen(function* () {
          const calls = yield* records("/records/calls?kind=tool");
          const call = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
            (row) => row.name === "spill",
          );
          const runs = yield* Schema.decodeUnknownEffect(Runs)(yield* records("/runs?name=Leak"));
          const run = runs.runs[0];
          const refusal = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
            (row) => row.name === "refuse",
          );
          const overflow = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
            (row) => row.name === "overflow",
          );
          if (
            call?.trace == null ||
            refusal === undefined ||
            overflow === undefined ||
            run === undefined ||
            run.status !== "failed"
          )
            return yield* Effect.fail(new Error("the calls or the run are not recorded yet"));
          return { calls, trace: call.trace, run: run.run, overflow };
        }).pipe(Effect.retry(Schedule.spaced("1 second")), Effect.timeout("90 seconds"));
        const trace = yield* records(`/records/traces/${settled.trace}`);
        const run = yield* records(`/runs/${encodeURIComponent(settled.run)}`);
        const rerun = yield* send(
          "POST",
          `/api/apps/${app.id}/runs/${encodeURIComponent(settled.run)}/rerun`,
        );
        expect(rerun.status, JSON.stringify(rerun.body)).toBe(200);
        const again = yield* records(`/runs/${encodeURIComponent(settled.run)}`).pipe(
          Effect.flatMap((found) =>
            Schema.decodeUnknownEffect(RunDetail)(found).pipe(
              Effect.flatMap((detail) =>
                detail.status === "failed" && detail.generation === 2
                  ? Effect.succeed(found)
                  : Effect.fail(new Error(`the rerun is ${detail.status}`)),
              ),
            ),
          ),
          Effect.retry(Schedule.spaced("1 second")),
          Effect.timeout("90 seconds"),
        );
        const read = {
          calls: JSON.stringify(settled.calls),
          trace: JSON.stringify(trace),
          run: JSON.stringify(run),
          rerun: JSON.stringify(again),
        };
        yield* evidence.json("records.json", { answered: answered.structuredContent, ...read });

        for (const [name, text] of Object.entries(read)) {
          expect(text.includes(token), `the ${name} records never hold the key`).toBe(false);
          expect(text.includes(secret), `the ${name} records never hold the secret`).toBe(false);
        }
        expect(read.calls, "the call's error").toContain(
          "upstream echoed <redacted> and <redacted>",
        );
        expect(read.trace, "the log line").toContain("the token is <redacted>");
        expect(read.trace, "the setting's log line").toContain("the secret is <redacted>");
        expect(read.trace, "the span attribute").toMatch(/leak\.token\\?":\\?"<redacted>/u);
        expect(read.run, "the run's payload").toMatch(/"?token\\?":\\?"<redacted>/u);
        expect(read.run, "the run's error").toContain("the run saw <redacted> (46 characters)");
        expect(read.run, "the run's error tag, from its Error.name").toContain("Leaked <redacted>");
        expect(secret.length, "the secret is seven characters").toBe(7);
        expect(
          `${read.calls}${read.trace}`,
          "the tool defect's _tag, on its call or its span",
        ).toContain("Echoed <redacted>");
        expect(
          read.calls,
          "a declared failure raised in a forked fiber is a tool error, redacted",
        ).toContain("refused with <redacted> and <redacted>");
        expect(
          { outcome: settled.overflow.outcome, error: settled.overflow.error },
          "a declared failure over 1 MiB is a tool error that keeps no text",
        ).toEqual({
          outcome: "tool_error",
          error: {
            tag: "Error",
            message:
              "Not kept: the answer was too large or too late to check for credentials the app was handed.",
          },
        });
        expect(
          read.rerun,
          "the rerun got the stored key itself, not the record's <redacted>",
        ).toContain("the run saw <redacted> (46 characters)");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
