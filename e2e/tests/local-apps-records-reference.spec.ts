import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { readAppDirectory } from "../support/app-source.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});
const Row = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String),
  outcome: Schema.String,
});
const Calls = Schema.Struct({ calls: Schema.Array(Row) });
const PendingApproval = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

const toolSource = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Crashes = Tool.make("crashes", { description: "Dies", success: Schema.String }).annotate(Tool.Readonly, true);
const Fine = Tool.make("fine", { description: "Answers", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Crashes, Fine);
export const app = McpServer.layerHttpRequestScoped({
  name: "reference",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        crashes: () => Effect.die(new Error("the tool crashed")),
        fine: () => Effect.succeed("fine"),
      }),
    ),
  ),
});
`;

const printedReferences = (answer: unknown) => {
  const text = JSON.stringify(answer);
  return [
    ...new Set(
      [...text.matchAll(/"reference":"([0-9a-f]{32})"|Reference: ([0-9a-f]{32})/gu)].map(
        (match) => match[1] ?? match[2] ?? "",
      ),
    ),
  ];
};

layer(TestLive, { excludeTestServices: true })("Local records by reference", (it) => {
  it.effect(
    scenarios.localAppsRecordsReference.title,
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
          const example = yield* readAppDirectory("packages/apps-next/example");
          const manifest = example.find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Reference tools",
              files: [manifest, { path: "index.ts", content: toolSource }],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-records-reference");
          const call = (label: string, tool: string) =>
            Effect.gen(function* () {
              const args = {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
              };
              let result = yield* client.use(label, (client, signal) =>
                client.callTool({ name: "call", arguments: args }, undefined, { signal }),
              );
              for (let round = 1; round <= 5; round++) {
                const pending = Schema.decodeUnknownOption(PendingApproval)(
                  result.structuredContent,
                );
                if (pending._tag === "None") break;
                const requestId = pending.value.requestId;
                result = yield* client.use(`${label}: approve`, (client, signal) =>
                  client.callTool(
                    {
                      name: "resume",
                      arguments: { requestId, response: { action: "accept", content: {} } },
                    },
                    undefined,
                    { signal },
                  ),
                );
              }
              yield* evidence.json(`${tool}-answer.json`, result.structuredContent);
              return result.structuredContent;
            });
          const calls = (query: string) =>
            Effect.flatMap(
              session.send("GET", `/api/apps/${app.id}/records/calls?${query}`, undefined, headers),
              (response) => body(Calls, response),
            ).pipe(Effect.map((page) => page.calls));
          const settled = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
            read.pipe(
              Effect.flatMap((value) =>
                ready(value) ? Effect.succeed(value) : Effect.fail("not recorded yet"),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
            );

          const crashed = yield* call("Call a tool that dies", "crashes");
          const printed = printedReferences(crashed);
          expect(printed, "the dying call's answer prints one reference").toHaveLength(1);
          const reference = printed[0] ?? "";
          const found = yield* settled(calls(`reference=${reference}`), (rows) =>
            rows.some((row) => row.kind === "tool"),
          );
          yield* evidence.json("by-printed-reference.json", found);
          expect(
            found.every((row) => row.reference === reference),
            `every row the printed reference finds is that request's: ${JSON.stringify(found)}`,
          ).toBe(true);
          const dying = yield* calls(`reference=${reference}&kind=tool`);
          expect(dying, "with kind=tool it finds the dying call alone").toHaveLength(1);
          expect(dying[0]).toMatchObject({ kind: "tool", name: "crashes", reference });
          expect(dying[0]?.outcome).not.toBe("ok");

          yield* call("Call a tool that answers", "fine");
          const toolRows = yield* settled(calls("kind=tool"), (rows) =>
            rows.some((row) => row.name === "fine"),
          );
          const fine = toolRows.find((row) => row.name === "fine");
          expect(fine?.outcome).toBe("ok");
          expect(fine?.reference, "a call that answers has its reference too").toMatch(
            /^[0-9a-f]{32}$/u,
          );
          expect(fine?.reference, "each call has its own reference").not.toBe(reference);
          const byFine = yield* calls(`reference=${fine?.reference ?? ""}&kind=tool`);
          yield* evidence.json("by-good-call-reference.json", byFine);
          expect(byFine.map((row) => row.id)).toEqual([fine?.id]);

          const none = yield* calls(`reference=${"0".repeat(32)}`);
          expect(none, "a reference no call has finds nothing").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
