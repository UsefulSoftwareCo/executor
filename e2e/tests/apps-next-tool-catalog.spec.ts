import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Observed = Schema.Struct({
  perCaller: Schema.Struct({
    ada: Schema.Array(Schema.String),
    bea: Schema.Array(Schema.String),
    nobody: Schema.Array(Schema.String),
    adaCallsOwn: Schema.String,
    beaCallsAdas: Schema.NullOr(Schema.String),
    echoed: Schema.Unknown,
  }),
  unlisted: Schema.Struct({ ran: Schema.String, listings: Schema.Number }),
  shadowed: Schema.Struct({
    names: Schema.Array(Schema.String),
    echo: Schema.NullOr(Schema.String),
  }),
  refused: Schema.NullOr(Schema.String),
  catalogOnly: Schema.Struct({
    ttlMs: Schema.NullOr(Schema.Number),
    tools: Schema.Array(Schema.String),
    declared: Schema.Boolean,
    ran: Schema.String,
  }),
  mixed: Schema.NullOr(Schema.String),
  askingAndSkilled: Schema.Struct({
    askedType: Schema.NullOr(Schema.Unknown),
    asked: Schema.Array(Schema.String),
    answered: Schema.String,
    skills: Schema.Array(Schema.String),
    tools: Schema.Array(Schema.String),
  }),
  describedCatalog: Schema.Struct({
    host: Schema.Array(Schema.Unknown),
    outside: Schema.Array(Schema.Unknown),
    read: Schema.Struct({
      error: Schema.NullOr(Schema.Number),
      properties: Schema.Array(Schema.String),
    }),
    echo: Schema.Unknown,
    unknown: Schema.Unknown,
    broken: Schema.NullOr(Schema.Number),
    plainText: Schema.Number,
    describedAfterPlainText: Schema.Number,
  }),
  partsFailAlone: Schema.Struct({
    member: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        unavailable: Schema.Unknown,
      }),
    ),
    host: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        unavailable: Schema.Unknown,
      }),
    ),
    hostWithoutMarkers: Schema.NullOr(Schema.Number),
  }),
  resourcesPerCaller: Schema.Struct({
    ada: Schema.Array(Schema.String),
    bea: Schema.Array(Schema.String),
    adaRead: Schema.String,
    beaReadsAdas: Schema.NullOr(Schema.String),
    listsDuringReads: Schema.Number,
    templates: Schema.Array(Schema.String),
  }),
  builtTwice: Schema.Struct({
    first: Schema.Struct({
      skillsError: Schema.NullOr(Schema.Union([Schema.Number, Schema.String])),
      skills: Schema.Array(Schema.String),
      tools: Schema.Array(Schema.String),
      echoed: Schema.String,
    }),
    second: Schema.Struct({
      skillsError: Schema.NullOr(Schema.Union([Schema.Number, Schema.String])),
      skills: Schema.Array(Schema.String),
      tools: Schema.Array(Schema.String),
      echoed: Schema.String,
    }),
  }),
  promptFailure: Schema.Struct({
    broken: Schema.NullOr(Schema.Number),
    unknown: Schema.NullOr(Schema.Number),
  }),
  listedOnlyWhenAdmitted: Schema.Struct({
    refused: Schema.Struct({
      plainText: Schema.Number,
      jsonOnly: Schema.Number,
      foreignOrigin: Schema.Number,
    }),
    unversioned: Schema.NullOr(Schema.Number),
    listingsWhileRefused: Schema.Number,
    listingsAfterAdmitted: Schema.Number,
    admittedTools: Schema.Array(Schema.String),
  }),
  releasedPerRequest: Schema.Struct({
    listings: Schema.Number,
    listed: Schema.Array(Schema.String),
    whileResident: Schema.Struct({
      middlewareAcquired: Schema.Number,
      middlewareReleased: Schema.Number,
      catalogAcquired: Schema.Number,
      catalogReleased: Schema.Number,
    }),
  }),
  bySession: Schema.Struct({
    ada: Schema.Array(Schema.String),
    bea: Schema.Array(Schema.String),
    adaCallsOwn: Schema.String,
    beaCallsAdas: Schema.NullOr(Schema.String),
  }),
  wire: Schema.Struct({
    called: Schema.Struct({
      type: Schema.String,
      resultType: Schema.Unknown,
      serverName: Schema.Unknown,
    }),
    asked: Schema.Struct({ resultType: Schema.Unknown, requestState: Schema.Unknown }),
    failed: Schema.Struct({ isError: Schema.Unknown, text: Schema.String }),
    invalidInput: Schema.Struct({
      isError: Schema.Unknown,
      error: Schema.NullOr(Schema.Number),
    }),
    invalidContinuation: Schema.Struct({
      isError: Schema.Unknown,
      error: Schema.NullOr(Schema.Number),
    }),
    unversioned: Schema.Struct({ error: Schema.NullOr(Schema.Number) }),
    listed: Schema.Struct({
      type: Schema.String,
      resultType: Schema.Unknown,
      cacheScope: Schema.Unknown,
      names: Schema.Array(Schema.String),
    }),
    discovered: Schema.Struct({ tools: Schema.Boolean }),
  }),
});

const observe = Effect.gen(function* () {
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* processes.string(
    ChildProcess.make("bun", ["packages/apps-next/testing/tool-catalog.ts"]),
  );
  const last = output.trim().split("\n").at(-1) ?? "";
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))(last);
});

layer(NodeServices.layer, { excludeTestServices: true })(
  "McpServer.toolCatalog from the apps package, on stock Effect",
  (it) => {
    it.effect("two callers of one server each get the tools their own request lists", () =>
      Effect.gen(function* () {
        const { perCaller } = yield* observe;
        expect(perCaller.ada).toEqual(["echo", "only_ada", "shared"]);
        expect(perCaller.bea).toEqual(["echo", "only_bea", "shared"]);
        expect(perCaller.nobody).toEqual(["echo"]);
      }),
    );

    it.effect("Ask asks and resumes under the apps server, with a catalog beside it", () =>
      Effect.gen(function* () {
        const { askingAndSkilled } = yield* observe;
        expect(askingAndSkilled.askedType).toBe("input_required");
        expect(askingAndSkilled.asked).toEqual(["q0"]);
        expect(askingAndSkilled.answered).toBe(
          JSON.stringify([{ type: "text", text: '"confirmed"' }]),
        );
        expect(askingAndSkilled.tools).toEqual(["confirm", "me_ada"]);
      }),
    );

    it.effect(
      "wire: a catalog call's invalid input is an error result, and an invalid continuation is Effect's JSON-RPC error",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.invalidInput).toEqual({ isError: true, error: null });
          expect(wire.invalidContinuation).toEqual({ isError: null, error: -32602 });
        }),
    );

    it.effect(
      "wire: a prompt catalog's failure is an internal error, and an unknown prompt is not found",
      () =>
        Effect.gen(function* () {
          const { promptFailure } = yield* observe;
          expect(promptFailure).toEqual({ broken: -32603, unknown: -32602 });
        }),
    );

    it.effect(
      "a catalog with describe lists summaries to Executor and whole tools to others, and executor/describe answers one tool, no tool, or the catalog's failure",
      () =>
        Effect.gen(function* () {
          const { describedCatalog } = yield* observe;
          expect(describedCatalog.host).toEqual([
            {
              name: "echo",
              inputSchema: expect.objectContaining({ type: "object" }),
              readOnly: false,
              icons: null,
              describe: null,
              approval: null,
            },
            {
              name: "ledger.read",
              inputSchema: { type: "object" },
              readOnly: true,
              icons: [{ src: "https://icons.test/ledger.png" }],
              describe: "per-tool",
              approval: "per-call",
            },
            {
              name: "ledger.broken",
              inputSchema: { type: "object" },
              readOnly: null,
              icons: null,
              describe: "per-tool",
              approval: null,
            },
          ]);
          expect(
            describedCatalog.outside.map(
              (tool) => (tool as { readonly describe: unknown }).describe,
            ),
            "an outside client lists every tool whole",
          ).toEqual([null, null, null]);
          expect(describedCatalog.read).toEqual({ error: null, properties: ["month"] });
          expect(describedCatalog.echo, "a toolkit's tool is no catalog's to describe").toBeNull();
          expect(describedCatalog.unknown).toBeNull();
          expect(describedCatalog.broken, "a failing describe is an error, not no tool").toBe(
            -32603,
          );
          expect(describedCatalog.plainText).toBe(415);
          expect(describedCatalog.describedAfterPlainText).toBe(0);
        }),
    );

    it.effect(
      "a failing catalog fails alone: the rest still list, and Executor's own listing names it by name or position with a fixed sentence",
      () =>
        Effect.gen(function* () {
          const { partsFailAlone } = yield* observe;
          expect(partsFailAlone.member.map((tool) => tool.name)).toEqual([
            "echo",
            "shared",
            "only_ada",
          ]);
          expect(partsFailAlone.host.filter((tool) => tool.unavailable !== null)).toEqual([
            {
              name: "ledger.unavailable",
              description: "The tools named ledger did not list",
              unavailable: { prefix: "ledger", kind: "failed" },
            },
            {
              name: "catalog-3.unavailable",
              description: "The tools named catalog-3 did not list",
              unavailable: { prefix: "catalog-3", kind: "failed" },
            },
          ]);
          expect(JSON.stringify(partsFailAlone)).not.toContain("the ledger's own failure text");
          expect(
            partsFailAlone.hostWithoutMarkers,
            "a host that does not read markers gets the first failing catalog's error",
          ).toBe(-32603);
        }),
    );

    it.effect(
      "a resource catalog lists each caller's resources, reads one without listing, and another caller's URI is not found",
      () =>
        Effect.gen(function* () {
          const { resourcesPerCaller } = yield* observe;
          expect(resourcesPerCaller.ada).toEqual(["note://ada/today"]);
          expect(resourcesPerCaller.bea).toEqual(["note://bea/today"]);
          expect(resourcesPerCaller.adaRead).toContain("ada read note://ada/monday");
          expect(resourcesPerCaller.beaReadsAdas).toContain("not found");
          expect(resourcesPerCaller.listsDuringReads).toBe(0);
          expect(resourcesPerCaller.templates).toEqual(["note://ada/{day}"]);
        }),
    );

    it.effect(
      "the same app Layer built twice in one process serves each build its own registrations once",
      () =>
        Effect.gen(function* () {
          const { builtTwice } = yield* observe;
          const served = (round: number) => ({
            skillsError: null,
            skills: ["skill://rebuilt-guide/SKILL.md"],
            tools: ["echo", "only_ada", "shared"],
            echoed: JSON.stringify(`round ${round}`),
          });
          expect(builtTwice).toEqual({ first: served(1), second: served(2) });
        }),
    );

    it.effect(
      "a catalog lists only for a request Effect admits: wrong media type, Accept, origin or protocol metadata runs no listing",
      () =>
        Effect.gen(function* () {
          const { listedOnlyWhenAdmitted } = yield* observe;
          expect(listedOnlyWhenAdmitted.refused).toEqual({
            plainText: 415,
            jsonOnly: 406,
            foreignOrigin: 403,
          });
          expect(listedOnlyWhenAdmitted.unversioned).not.toBeNull();
          expect(listedOnlyWhenAdmitted.listingsWhileRefused).toBe(0);
          expect(listedOnlyWhenAdmitted.listingsAfterAdmitted).toBe(1);
          expect(listedOnlyWhenAdmitted.admittedTools).toEqual(["echo", "counted"]);
        }),
    );

    it.effect(
      "a replayed global middleware and a catalog's scoped resources are released when their request ends, while the app stays running",
      () =>
        Effect.gen(function* () {
          const { releasedPerRequest } = yield* observe;
          const counts = releasedPerRequest.whileResident;
          expect(releasedPerRequest.listed).toEqual(["scoped"]);
          expect(counts.middlewareAcquired).toBeGreaterThanOrEqual(releasedPerRequest.listings);
          expect(counts).toEqual({
            catalogAcquired: releasedPerRequest.listings,
            catalogReleased: releasedPerRequest.listings,
            middlewareAcquired: counts.middlewareAcquired,
            middlewareReleased: counts.middlewareAcquired,
          });
        }),
    );

    it.effect(
      "a skill registered with McpServer.skill, from options or from Skill.make with a registration, is served under the apps server",
      () =>
        Effect.gen(function* () {
          const { askingAndSkilled } = yield* observe;
          expect([...askingAndSkilled.skills].sort()).toEqual([
            "skill://made-guide/SKILL.md",
            "skill://probe-guide/SKILL.md",
          ]);
        }),
    );

    it.effect("inside a catalog, Session.current is the calling member", () =>
      Effect.gen(function* () {
        const { bySession } = yield* observe;
        expect(bySession.ada).toEqual(["echo", "me_ada"]);
        expect(bySession.bea).toEqual(["echo", "me_bea"]);
        expect(bySession.adaCallsOwn).toBe("you are ada");
        expect(bySession.beaCallsAdas).toContain("me_ada");
      }),
    );

    it.effect("a tool only one caller has runs for that caller and is unknown to the other", () =>
      Effect.gen(function* () {
        const { perCaller } = yield* observe;
        expect(perCaller.adaCallsOwn).toBe("ada ran only_ada with hi");
        expect(perCaller.beaCallsAdas).toContain("Tool 'only_ada' not found");
      }),
    );

    it.effect("a call reaches the catalog without the catalog listing", () =>
      Effect.gen(function* () {
        const { unlisted } = yield* observe;
        expect(unlisted).toEqual({ ran: "late ran", listings: 0 });
      }),
    );

    it.effect("a toolkit registered the ordinary way still lists, runs and keeps its name", () =>
      Effect.gen(function* () {
        const { perCaller, shadowed } = yield* observe;
        expect(perCaller.echoed).toBe("back");
        expect(shadowed).toEqual({ names: ["echo", "other"], echo: "Echo the text back" });
      }),
    );

    it.effect(
      "wire: a catalog call answers resultType complete and _meta io.modelcontextprotocol/serverInfo, as application/json",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.called).toEqual({
            type: expect.stringContaining("application/json"),
            resultType: "complete",
            serverName: "catalog-probe",
          });
        }),
    );

    it.effect(
      "wire: a catalog call asking for input answers resultType input_required with requestState",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.asked).toEqual({ resultType: "input_required", requestState: "state-1" });
        }),
    );

    it.effect(
      "wire: a failing catalog call answers isError true with its message as text content",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.failed).toEqual({
            isError: true,
            text: JSON.stringify([{ type: "text", text: "wire failed" }]),
          });
        }),
    );

    it.effect(
      "wire: a call without _meta io.modelcontextprotocol/protocolVersion goes to Effect, which refuses it",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.unversioned.error).toBe(-32602);
        }),
    );

    it.effect(
      "wire: tools/list keeps Effect's resultType and cacheScope and appends the catalog's encoded tools",
      () =>
        Effect.gen(function* () {
          const { wire } = yield* observe;
          expect(wire.listed).toEqual({
            type: expect.stringContaining("application/json"),
            resultType: "complete",
            cacheScope: "private",
            names: ["echo", "wire_ask", "wire_ok"],
          });
          expect(wire.discovered.tools).toBe(true);
        }),
    );

    it.effect(
      "wire: a catalog-only tools/list is written whole (ttlMs from cacheHints.tools, Effect's -32601 detected) and server/discover declares capabilities.tools",
      () =>
        Effect.gen(function* () {
          const { catalogOnly } = yield* observe;
          expect(catalogOnly).toEqual({
            ttlMs: 60_000,
            tools: ["alone"],
            declared: true,
            ran: "alone ran",
          });
        }),
    );

    it.effect(
      "a catalog under Effect's own layerHttpRequestScoped fails to start, saying why",
      () =>
        Effect.gen(function* () {
          const { mixed } = yield* observe;
          expect(mixed).toContain(
            "apps/McpServer/ToolCatalogs (provided by McpServer.layerHttpRequestScoped from apps)",
          );
        }),
    );

    it.effect("a catalog's listing failure is the listing's JSON-RPC error", () =>
      Effect.gen(function* () {
        const { refused } = yield* observe;
        expect(refused).toContain("who is asking? (code -32001)");
      }),
    );
  },
);
