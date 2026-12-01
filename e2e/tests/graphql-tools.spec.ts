import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Effect, Fiber, FileSystem, Layer, Redacted, Schedule, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FetchHttpClient } from "effect/http";
import {
  graphqlApp,
  graphqlUpstream,
  type GraphqlUpstream,
  type ListedTool,
} from "../support/graphql-app.ts";
import { redirectSink } from "../support/member-mcp-upstream.ts";

const started = (options?: Parameters<typeof graphqlUpstream>[0]) =>
  Effect.gen(function* () {
    const upstream = yield* graphqlUpstream(options);
    const app = yield* graphqlApp(upstream, {
      "tracker:ada": upstream.many,
      "tracker:bea": upstream.few,
    });
    return { upstream, app };
  });

const named = (tools: ReadonlyArray<ListedTool>, prefix: string) =>
  tools
    .map((tool) => tool.name)
    .filter((name) => name.startsWith(`${prefix}.`))
    .sort();

const Bundled = Schema.Struct({
  bytes: Schema.Number,
  graphqlPartBytes: Schema.Number,
  graphqlPackageBytes: Schema.Number,
});

const textOf = (result: { readonly content?: unknown }) => JSON.stringify(result.content ?? []);

layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(
  "GraphQl.tools in an app",
  (it) => {
    it.effect("each member lists the root fields their own credential introspects", () =>
      Effect.gen(function* () {
        const { upstream, app } = yield* started();
        const ada = yield* app.as("ada");
        const adaTools = yield* ada.list;
        expect(named(adaTools, "tracker")).toEqual([
          "tracker.mutation_createIssue",
          "tracker.mutation_deleteIssue",
          "tracker.query_issue",
          "tracker.query_issues",
          "tracker.query_viewer",
        ]);
        expect(named(adaTools, "open")).toEqual(
          named(adaTools, "tracker").map((name) => name.replace("tracker.", "open.")),
        );
        const bea = yield* app.as("bea");
        expect(named(yield* bea.list, "tracker")).toEqual([
          "tracker.query_assigned",
          "tracker.query_viewer",
        ]);
        const issues = adaTools.find((tool) => tool.name === "tracker.query_issues");
        expect(issues?.description).toBe("List issues.");
        expect(issues?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        expect(Object.keys(issues?.inputSchema.properties ?? {})).toEqual(["arguments", "select"]);
        const create = adaTools.find((tool) => tool.name === "tracker.mutation_createIssue");
        expect(create?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
        const introspected = (yield* upstream.received).filter((entry) => entry.introspection);
        expect(introspected.map((entry) => entry.member).sort()).toEqual([
          "few",
          "many",
          "open",
          "open",
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("a query and a mutation run as the caller, and a call never introspects", () =>
      Effect.gen(function* () {
        const { upstream, app } = yield* started();
        const ada = yield* app.as("ada");
        yield* ada.list;
        yield* upstream.forget;
        const listedIssues = yield* ada.call("tracker.query_issues", {
          arguments: { first: 1, filter: { state: "OPEN" } },
          select: "id title owner",
        });
        expect(listedIssues.isError ?? false).toBe(false);
        expect(listedIssues.structuredContent).toEqual({
          issues: [{ id: "1", title: "First", owner: "many" }],
        });
        const byDefault = yield* ada.call("tracker.query_issue", { arguments: { id: "2" } });
        expect(byDefault.structuredContent).toEqual({
          issue: { id: "2", title: "Second", state: "CLOSED", owner: "many", labels: [] },
        });
        const viewer = yield* ada.call("tracker.query_viewer");
        expect(viewer.structuredContent).toEqual({ viewer: "many" });
        const created = yield* ada.call("tracker.mutation_createIssue", {
          arguments: { input: { title: "Made by ada" } },
          select: "id title state",
        });
        expect(created.structuredContent).toEqual({
          createIssue: { id: "3", title: "Made by ada", state: "OPEN" },
        });
        const asked = yield* upstream.received;
        expect(asked.some((entry) => entry.introspection)).toBe(false);
        expect(asked.map((entry) => entry.authorization)).toEqual([
          "Bearer token-many",
          "Bearer token-many",
          "Bearer token-many",
          "Bearer token-many",
        ]);
        expect(asked[3]?.query).toContain("mutation ($input: CreateIssueInput!)");
        expect(asked[3]?.variables).toEqual({ input: { title: "Made by ada" } });
      }).pipe(Effect.scoped),
    );

    it.effect("a member's call reads their own catalog, not another member's", () =>
      Effect.gen(function* () {
        const { app } = yield* started();
        const bea = yield* app.as("bea");
        yield* bea.list;
        const refused = yield* bea.tried("tracker.mutation_createIssue", {
          arguments: { input: { title: "x" } },
        });
        expect(refused._tag).toBe("Failure");
        expect(
          String(refused._tag === "Failure" ? Redacted.value(refused.failure.cause) : ""),
        ).toContain("Tool 'tracker.mutation_createIssue' not found");
        const ada = yield* app.as("ada");
        const notListed = yield* ada.call("tracker.query_viewer");
        expect(notListed.isError).toBe(true);
        expect(textOf(notListed)).toContain("have not been listed for this caller yet");
        const assigned = yield* bea.call("tracker.query_assigned");
        expect(assigned.structuredContent).toEqual({
          assigned: [
            { id: "1", title: "First" },
            { id: "2", title: "Second" },
          ],
        });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "a member who has not linked the account sees none of its tools, and a call says so",
      () =>
        Effect.gen(function* () {
          const { app } = yield* started();
          const carl = yield* app.as("carl");
          const tools = yield* carl.list;
          expect(named(tools, "tracker")).toEqual([]);
          expect(named(tools, "open")).toContain("open.query_issues");
          const called = yield* carl.call("tracker.query_viewer");
          expect(called.isError).toBe(true);
          expect(called.structuredContent).toMatchObject({ _tag: "NotLinked", account: "tracker" });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "the endpoint's own errors reach the caller bounded, and an HTTP failure says only its kind",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* ada.list;
          yield* upstream.answerErrors(true);
          const locked = yield* ada.call("tracker.query_issue", { arguments: { id: "1" } });
          expect(locked.isError).toBe(true);
          expect(locked.structuredContent).toEqual({
            errors: [{ message: "Issue is locked", path: ["issue"], code: "LOCKED" }],
          });
          yield* upstream.answerErrors(false);
          yield* upstream.failWith(503);
          const failed = yield* ada.call("tracker.query_viewer");
          expect(failed.isError).toBe(true);
          expect(textOf(failed)).toContain(
            'The GraphQL endpoint under \\"tracker\\" did not run tracker.query_viewer (unavailable)',
          );
          expect(textOf(failed)).not.toContain("internal detail");
          yield* upstream.failWith(null);
          yield* upstream.forget;
          const wrong = yield* ada.call("tracker.query_viewer", { arguments: { nope: 1 } });
          expect(textOf(wrong)).toContain("has no argument nope");
          const injected = yield* ada.call("tracker.query_issues", {
            select: "id } } mutation { deleteIssue(id: 1) ",
          });
          expect(injected.isError).toBe(true);
          expect(yield* upstream.received).toEqual([]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "a redirect on the endpoint's origin is followed, and one to another origin is refused and receives no credential",
      () =>
        Effect.gen(function* () {
          const sink = yield* redirectSink;
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* upstream.redirectTo(`${upstream.origin}/graphql-moved`);
          expect(named(yield* ada.list, "tracker")).toContain("tracker.query_viewer");
          const moved = yield* ada.call("tracker.query_viewer");
          expect(moved.structuredContent).toEqual({ viewer: "many" });
          const followed = (yield* upstream.received).filter(
            (entry) => entry.path === "/graphql-moved",
          );
          expect(
            followed.every(
              (entry) => entry.authorization === "Bearer token-many" || entry.member === "open",
            ),
          ).toBe(true);
          yield* upstream.redirectTo(sink.url);
          const refused = yield* ada.call("tracker.query_viewer");
          expect(refused.isError).toBe(true);
          expect(textOf(refused)).toContain("(rejected)");
          const bea = yield* app.as("bea");
          const listing = yield* bea.listed;
          expect(listing._tag, "a part that cannot list fails alone, not the listing").toBe(
            "Success",
          );
          expect(
            listing._tag === "Success"
              ? named(listing.success.tools as ReadonlyArray<ListedTool>, "tracker")
              : ["not listed"],
            "the redirected part lists none of its tools",
          ).toEqual([]);
          expect(yield* sink.received).toEqual([]);
          expect(yield* app.logged).toContain(
            `GraphQl.tools: the server under "tracker" redirected to another origin, ${new URL(sink.url).origin}, which is not followed`,
          );
        }).pipe(Effect.scoped),
    );
    it.effect(
      "a listing within five minutes reads the kept catalog; after that it introspects again",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* ada.list;
          yield* upstream.forget;
          yield* app.advance(4 * 60 * 1000);
          expect(named(yield* ada.list, "tracker")).toHaveLength(5);
          expect((yield* upstream.received).filter((entry) => entry.introspection)).toEqual([]);
          yield* app.advance(2 * 60 * 1000);
          expect(named(yield* ada.list, "tracker")).toHaveLength(5);
          const again = (yield* upstream.received).filter((entry) => entry.introspection);
          expect(again.map((entry) => entry.member).sort()).toEqual(["many", "open", "open"]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "when introspecting again fails, a catalog under a day old still lists, and an older one does not",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* ada.list;
          yield* upstream.failWith(503);
          yield* app.advance(6 * 60 * 1000);
          expect(named(yield* ada.list, "tracker")).toHaveLength(5);
          expect(yield* app.logged).toContain(
            'GraphQl.tools: introspecting the endpoint under "tracker" failed (unavailable); listing the catalog kept from',
          );
          yield* upstream.failWith(null);
          const called = yield* ada.call("tracker.query_viewer");
          expect(called.structuredContent).toEqual({ viewer: "many" });
          yield* upstream.failWith(503, "many");
          yield* app.advance(24 * 60 * 60 * 1000);
          const failed = yield* ada.listed;
          expect(failed._tag, "a part that cannot list fails alone, not the listing").toBe(
            "Success",
          );
          expect(
            failed._tag === "Success"
              ? named(failed.success.tools as ReadonlyArray<ListedTool>, "tracker")
              : ["not listed"],
            "past a day, the kept catalog is not listed",
          ).toEqual([]);
          expect(
            failed._tag === "Success"
              ? named(failed.success.tools as ReadonlyArray<ListedTool>, "open")
              : [],
            "the parts that still introspect list",
          ).toHaveLength(5);
          yield* upstream.failWith(503);
          yield* app.advance(25 * 60 * 60 * 1000);
          const none = yield* ada.listed;
          expect(none._tag, "when every part fails, there is no rest to list").toBe("Failure");
          expect(
            none._tag === "Failure" ? Redacted.value(none.failure.cause) : undefined,
            "the listing fails with the first part's failure",
          ).toMatchObject({
            code: -32603,
            data: { reason: "remote-failed", kind: "unavailable", prefix: "tracker" },
          });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "an endpoint's own error text, a credential it echoes included, never reaches a part's unavailable marker or the listing's failure",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const echoed = `the key Bearer ${upstream.many} is not allowed to introspect`;
          yield* upstream.refuseIntrospection(echoed, "many");
          const ada = yield* app.asHost("ada");
          const tools = yield* ada.list;
          const marker = tools.find((tool) => tool.name === "tracker.unavailable");
          expect(marker, "the refused part is marked unavailable").toBeDefined();
          expect(marker?.description).toContain('The GraphQL endpoint under "tracker"');
          expect(JSON.stringify(tools), "no listed text repeats the endpoint's").not.toContain(
            upstream.many,
          );
          expect(JSON.stringify(tools)).not.toContain("is not allowed to introspect");
          expect(named(tools, "open"), "the other parts still list").toHaveLength(5);
          yield* upstream.refuseIntrospection(echoed);
          const bea = yield* app.asHost("bea");
          const failed = yield* bea.listed;
          const text = JSON.stringify(
            failed._tag === "Failure" ? Redacted.value(failed.failure.cause) : failed.success,
          );
          expect(text, "nor does the listing's failure, or its markers").not.toContain(
            "is not allowed to introspect",
          );
          expect(text).not.toContain(upstream.many);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "an endpoint that redirects to an address that is not a URL fails its own part alone",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          yield* upstream.redirectTo("http://[not a host", "many");
          const ada = yield* app.asHost("ada");
          const listed = yield* ada.listed;
          expect(listed._tag, "the listing still answers").toBe("Success");
          const tools =
            listed._tag === "Success" ? (listed.success.tools as ReadonlyArray<ListedTool>) : [];
          expect(
            tools.map((tool) => tool.name).filter((name) => name.endsWith(".unavailable")),
          ).toContain("tracker.unavailable");
        }).pipe(Effect.scoped),
    );

    for (const kind of ["deep", "wide", "huge"] as const)
      it.effect(
        `an introspection answer past the part's budget (${kind}) fails that part alone, without reading it all`,
        () =>
          Effect.gen(function* () {
            const { upstream, app } = yield* started();
            yield* upstream.hostileIntrospection(kind, "many");
            const listed = yield* (yield* app.asHost("ada")).listed;
            expect(listed._tag, "the listing still answers").toBe("Success");
            const tools =
              listed._tag === "Success" ? (listed.success.tools as ReadonlyArray<ListedTool>) : [];
            expect(tools.map((tool) => tool.name)).toContain("tracker.unavailable");
            expect(named(tools, "open"), "the other parts still list").toHaveLength(5);
          }).pipe(Effect.scoped),
        { timeout: 60_000 },
      );

    it.effect("with nobody signed in, a member's part fails the listing as needing a caller", () =>
      Effect.gen(function* () {
        const { upstream, app } = yield* started();
        const nobody = yield* app.withoutCaller;
        const failed = yield* nobody.listed;
        expect(failed._tag).toBe("Failure");
        expect(
          failed._tag === "Failure" ? Redacted.value(failed.failure.cause) : undefined,
        ).toMatchObject({
          code: -32001,
          data: { reason: "caller-required", prefix: "tracker" },
        });
        expect((yield* upstream.received).filter((entry) => entry.member === "many")).toEqual([]);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "a schema of 3,000 root fields lists in pages, and a call reads only its own field",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { upstream, app } = yield* started({ extraFields: 3_000 });
          const ada = yield* app.as("ada");
          const began = yield* Clock.currentTimeMillis;
          const tools = yield* ada.list;
          const firstListMs = (yield* Clock.currentTimeMillis) - began;
          expect(named(tools, "tracker")).toHaveLength(3_005);
          const again = yield* Clock.currentTimeMillis;
          expect(named(yield* ada.list, "tracker")).toHaveLength(3_005);
          const keptListMs = (yield* Clock.currentTimeMillis) - again;
          yield* upstream.forget;
          const called = yield* ada.call("tracker.query_field_2999", {
            arguments: { first: 1, filter: { state: "CLOSED" } },
            select: "id state",
          });
          expect(called.structuredContent).toEqual({ field_2999: [] });
          const asked = yield* upstream.received;
          expect(asked.map((entry) => entry.introspection)).toEqual([false]);
          expect(asked[0]?.query).toContain("field_2999(first: $first, filter: $filter)");
          yield* fs.makeDirectory(".local/member-tools", { recursive: true });
          yield* fs.writeFileString(
            ".local/member-tools/graphql-3000-fields.json",
            JSON.stringify({
              firstListMs,
              keptListMs,
              tools: tools.length,
              listedBytes: JSON.stringify(tools).length,
            }),
          );
        }).pipe(Effect.scoped),
    );
    it.effect(
      "operations leave a field out of the listing and the calls, provided arguments leave the schema and are filled as the app says, and names that match nothing are logged",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          const tools = yield* ada.list;
          expect(named(tools, "limited")).toEqual([
            "limited.mutation_createIssue",
            "limited.query_issue",
            "limited.query_issues",
          ]);
          const issues = tools.find((tool) => tool.name === "limited.query_issues");
          const argumentsSchema = issues?.inputSchema.properties?.["arguments"] as
            | { readonly properties?: Readonly<Record<string, unknown>> }
            | undefined;
          expect(Object.keys(argumentsSchema?.properties ?? {})).toEqual(["filter"]);
          yield* upstream.forget;
          const blocked = yield* ada.tried("limited.mutation_deleteIssue", {
            arguments: { id: "1" },
          });
          expect(blocked._tag).toBe("Failure");
          expect(
            String(blocked._tag === "Failure" ? Redacted.value(blocked.failure.cause) : ""),
          ).toContain("Tool 'limited.mutation_deleteIssue' not found");
          const one = yield* ada.call("limited.query_issues", {
            arguments: { first: 50 },
            select: "id",
          });
          expect(one.structuredContent).toEqual({ issues: [{ id: "1" }] });
          const asked = yield* upstream.received;
          expect(asked.map((entry) => entry.variables)).toEqual([{ first: 1 }]);
          const logged = yield* app.logged;
          expect(logged).toContain(
            'GraphQl.tools: the operations of the part under "limited" name query_nope, which the endpoint does not have',
          );
          expect(logged).toContain(
            'GraphQl.tools: the part under "limited" provides teamId, which no field of the endpoint takes',
          );
        }).pipe(Effect.scoped),
    );

    it.effect("each part's description heads its instructions on discovery", () =>
      Effect.gen(function* () {
        const { app } = yield* started();
        const ada = yield* app.as("ada");
        expect(ada.instructions).toBe(
          "## tracker\n\nThe tracker's issues, as each member sees them.\n\n## open\n\nThe tracker's public issues.\n\n## limited\n\nA few of the tracker's fields, with the page size set by the app.",
        );
      }).pipe(Effect.scoped),
    );
    const reached = (upstream: GraphqlUpstream, status: number) =>
      upstream.received.pipe(
        Effect.flatMap((all) =>
          all.some((entry) => !entry.introspection && entry.status === status)
            ? Effect.void
            : Effect.fail(new Error("the call has not reached the endpoint yet")),
        ),
        Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 400 }),
        Effect.orDie,
      );
    for (const [stalls, status] of [
      ["never answers", 0],
      ["answers 200 and then never finishes its body", 200],
    ] as const)
      it.effect(`a request the endpoint ${stalls} ends after 30 seconds as unavailable`, () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* ada.list;
          yield* status === 0 ? upstream.hang(true) : upstream.stallBody(true);
          const pending = yield* Effect.forkScoped(ada.call("tracker.query_viewer"));
          yield* reached(upstream, status);
          yield* app.advance(29_000);
          expect(pending.pollUnsafe(), "the call still waits before 30 seconds").toBeUndefined();
          yield* app.advance(2_000);
          const timedOut = yield* Fiber.join(pending);
          expect(timedOut.isError).toBe(true);
          expect(textOf(timedOut)).toContain("did not run tracker.query_viewer (unavailable)");
        }).pipe(Effect.scoped),
      );
    it.effect("an app that does not import apps/graphql carries none of it", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const measured = (app: string) =>
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const text = yield* spawner.string(
              ChildProcess.make("bun", ["packages/apps-next/testing/bundle/measure.ts", app]),
            );
            return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Bundled))(text.trim());
          }).pipe(Effect.orDie);
        const plain = yield* measured("plain-app");
        const withGraphql = yield* measured("graphql-app");
        expect(plain.graphqlPartBytes, "the part's own code").toBe(0);
        expect(plain.graphqlPackageBytes, "the graphql package").toBe(0);
        expect(withGraphql.graphqlPartBytes).toBeGreaterThan(0);
        expect(withGraphql.graphqlPackageBytes).toBeGreaterThan(0);
        yield* fs.makeDirectory(".local/member-tools", { recursive: true });
        yield* fs.writeFileString(
          ".local/member-tools/graphql-bundle.json",
          JSON.stringify({ plain, withGraphql }),
        );
      }).pipe(Effect.scoped),
    );
    it.effect(
      "a 200 whose errors carry UNAUTHENTICATED, FORBIDDEN or RATE_LIMITED fails as that kind, as today's format reads them",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          yield* ada.list;
          for (const [code, kind] of [
            ["UNAUTHENTICATED", "unauthorized"],
            ["FORBIDDEN", "forbidden"],
            ["RATE_LIMITED", "rate_limited"],
          ] as const) {
            yield* upstream.answerErrors(code);
            const failed = yield* ada.call("tracker.query_issue", { arguments: { id: "1" } });
            expect(failed.isError).toBe(true);
            expect(textOf(failed)).toContain(`did not run tracker.query_issue (${kind})`);
            expect(textOf(failed)).not.toContain("Issue is locked");
          }
        }).pipe(Effect.scoped),
    );
    it.effect(
      "a part's approval marks its tools per-call, and executor/approval answers its function for the caller, without the arguments the app provides and without asking the endpoint",
      () =>
        Effect.gen(function* () {
          const { upstream, app } = yield* started();
          const ada = yield* app.as("ada");
          const tools = yield* ada.list;
          for (const tool of tools.filter((each) => each.name.startsWith("limited.")))
            expect(tool._meta?.["io.executor/approval"], tool.name).toBe("per-call");
          for (const tool of tools.filter((each) => each.name.startsWith("tracker.")))
            expect(tool._meta?.["io.executor/approval"], tool.name).toBeUndefined();
          yield* upstream.forget;
          expect(yield* app.approvalOf("ada", "limited.mutation_createIssue")).toBe("ask");
          expect(yield* app.approvalOf("ada", "limited.query_issues")).toBe("allow");
          expect(yield* app.approvalOf("ada", "limited.query_issue")).toBeNull();
          expect(
            yield* app.approvalOf("ada", "limited.query_issue", { arguments: { first: 99 } }),
            "the function never sees an argument the app provides in place of the caller's",
          ).toBeNull();
          expect(yield* app.approvalOf("ada", "tracker.mutation_createIssue")).toBeNull();
          expect(yield* upstream.received, "asking runs no request to the endpoint").toEqual([]);
        }).pipe(Effect.scoped),
    );
  },
);
