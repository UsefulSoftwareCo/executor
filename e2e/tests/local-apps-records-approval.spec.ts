import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { readAppDirectory } from "../support/app-source.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      approval: Schema.NullOr(Schema.String),
    }),
  ),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

layer(TestLive, { excludeTestServices: true })("Local records of approvals", (it) => {
  it.effect(
    scenarios.localAppsRecordsApprovalRows.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Approval rows",
              files: yield* readAppDirectory("packages/apps-next/example"),
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const rows = (text: string) =>
            Effect.flatMap(
              session.send(
                "GET",
                `/api/apps/${app.id}/records/calls?kind=tool&name=add_note`,
                undefined,
                headers,
              ),
              (response) => body(Calls, response),
            ).pipe(
              Effect.map((page) =>
                page.calls.filter((call) =>
                  call.approval === null ? false : text === "*" || call.approval.length > 0,
                ),
              ),
            );
          const addNote = (client: Effect.Success<ReturnType<typeof mcp.connect>>, text: string) =>
            client.use(`add_note ${text}`, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].add_note`, input: { text } },
                  },
                },
                undefined,
                { signal },
              ),
            );

          const automatic = yield* mcp.connect(target.apiKey, "approval-automatic", {
            mode: "automatic",
          });
          yield* addNote(automatic, "automatic");
          const afterAutomatic = yield* rows("*").pipe(
            Effect.flatMap((calls) =>
              calls.some((call) => call.outcome === "ok")
                ? Effect.succeed(calls)
                : Effect.fail("no ok row yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          yield* evidence.json("automatic-rows.json", afterAutomatic);
          expect(
            afterAutomatic.map((call) => call.outcome),
            "in automatic mode: one ok row with its approval, and no wait that did not happen",
          ).toEqual(["ok"]);

          const asking = yield* mcp.connect(target.apiKey, "approval-ask", { mode: "model" });
          const asked = yield* addNote(asking, "asked");
          const pending = yield* Schema.decodeUnknownEffect(Pending)(asked.structuredContent);
          const waiting = yield* rows("*").pipe(
            Effect.map((calls) => calls.filter((call) => call.approval === pending.requestId)),
            Effect.flatMap((calls) =>
              calls.length > 0 ? Effect.succeed(calls) : Effect.fail("no row yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          yield* evidence.json("ask-rows.json", waiting);
          expect(
            waiting.map((call) => call.outcome),
            "in ask mode the wait is recorded while a person is asked",
          ).toEqual(["awaiting_approval"]);

          const resume = (requestId: string, action: "accept" | "decline") =>
            asking.use(`${action} ${requestId}`, (client, signal) =>
              client.callTool(
                {
                  name: "resume",
                  arguments: {
                    requestId,
                    response: action === "accept" ? { action, content: {} } : { action },
                  },
                },
                undefined,
                { signal },
              ),
            );
          const under = (requestId: string, ready: (outcomes: ReadonlyArray<string>) => boolean) =>
            rows("*").pipe(
              Effect.map((calls) => calls.filter((call) => call.approval === requestId)),
              Effect.flatMap((calls) =>
                ready(calls.map((call) => call.outcome))
                  ? Effect.succeed(calls)
                  : Effect.fail("not answered yet"),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
            );
          yield* resume(pending.requestId, "accept");
          const approved = yield* under(pending.requestId, (outcomes) => outcomes.includes("ok"));
          yield* evidence.json("approved-rows.json", approved);
          expect(
            approved.map((call) => call.outcome).sort(),
            "once approved, the wait says so beside the call that ran: nothing still reads as waiting",
          ).toEqual(["approved", "ok"]);

          const second = yield* Schema.decodeUnknownEffect(Pending)(
            (yield* addNote(asking, "declined")).structuredContent,
          );
          yield* resume(second.requestId, "decline");
          const declined = yield* under(second.requestId, (outcomes) =>
            outcomes.includes("denied"),
          );
          yield* evidence.json("declined-rows.json", declined);
          expect(
            declined.map((call) => call.outcome),
            "a declined attempt is one row: the wait, ended as denied",
          ).toEqual(["denied"]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
