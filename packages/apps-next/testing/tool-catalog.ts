import { Cause, Effect, Exit, Layer, Option, Predicate, Schema } from "effect";
import {
  McpClient,
  McpProtocol,
  McpSchema,
  McpServer as EffectMcpServer,
  Skill,
  Tool,
  Toolkit,
} from "effect/ai";
import * as McpServer from "../src/McpServer.ts";
import * as Session from "../src/Session.ts";
import * as Ask from "../src/Ask.ts";
import { IDENTITY_HEADER } from "../src/contract.ts";
import { FetchHttpClient, HttpRouter, HttpServerRequest } from "effect/http";
import { KeyValueStore } from "effect/persistence";

const toolsByCaller: Readonly<Record<string, ReadonlyArray<string>>> = {
  ada: ["shared", "only_ada"],
  bea: ["shared", "only_bea"],
};

const callerOf = Effect.map(Effect.serviceOption(HttpServerRequest.HttpServerRequest), (request) =>
  Option.match(request, {
    onNone: () => "",
    onSome: (found) => found.headers["x-caller"] ?? "",
  }),
);

const describedTool = (name: string) =>
  new McpSchema.Tool({
    name,
    description: `The ${name} tool`,
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
  });

const textResult = (text: string) =>
  McpSchema.CallToolResult.make({ content: [McpSchema.TextContent.make({ type: "text", text })] });

const CallerTools = McpServer.toolCatalog({
  list: Effect.map(callerOf, (caller) => (toolsByCaller[caller] ?? []).map(describedTool)),
  call: (name, args) =>
    Effect.map(callerOf, (caller) =>
      (toolsByCaller[caller] ?? []).includes(name)
        ? textResult(`${caller} ran ${name} with ${String(args.text)}`)
        : undefined,
    ),
});

const Echo = Tool.make("echo", {
  description: "Echo the text back",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
});
const EchoTools = Toolkit.make(Echo);
const EchoToolsLive = EchoTools.toLayer({ echo: ({ text }) => Effect.succeed(text) });

const served = <A, E>(
  catalogs: Layer.Layer<never, never, McpServer.ToolCatalogs>,
  observe: (handler: (request: Request) => Promise<Response>) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        Layer.mergeAll(
          McpServer.toolkit(EchoTools).pipe(Layer.provide(EchoToolsLive)),
          catalogs,
        ).pipe(
          Layer.provide(
            McpServer.layerHttpRequestScoped({
              name: "catalog-probe",
              version: "1.0.0",
              path: "/mcp",
              protocols: [McpProtocol.v2026_07_28],
            }),
          ),
        ),
        { disableLogger: true },
      ),
    ),
    ({ handler }) => observe(handler),
    ({ dispose }) => Effect.promise(dispose),
  );

const asCaller = <A, E>(
  handler: (request: Request) => Promise<Response>,
  caller: string,
  work: (client: McpClient.McpClient) => Effect.Effect<A, E>,
) =>
  Effect.flatMap(McpClient.McpClient, work).pipe(
    Effect.provide(
      McpClient.layerHttp({
        name: "catalog-probe-client",
        version: "1.0.0",
        url: "http://server.test/mcp",
        protocol: McpProtocol.v2026_07_28,
        headers: {
          "x-caller": caller,
          [IDENTITY_HEADER]: JSON.stringify({
            user: { id: caller },
            organization: { id: "local" },
          }),
        },
      }).pipe(
        Layer.provide(
          Layer.fresh(FetchHttpClient.layer).pipe(
            Layer.provide(
              Layer.succeed(FetchHttpClient.Fetch, ((
                input: RequestInfo | URL,
                init?: RequestInit,
              ) => handler(new Request(input, init))) as typeof globalThis.fetch),
            ),
          ),
        ),
      ),
    ),
    Effect.scoped,
  );

const names = (tools: ReadonlyArray<McpSchema.Tool>) => tools.map((tool) => tool.name).sort();

const callText = (client: McpClient.McpClient, name: string, text: string) =>
  client
    .callTool({ tool: describedTool(name), arguments: { text } })
    .pipe(
      Effect.map((result) =>
        result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
      ),
    );

const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onFailure: (error) => String(error), onSuccess: () => null });

const perCaller = served(CallerTools, (handler) =>
  Effect.all({
    ada: Effect.map(
      asCaller(handler, "ada", (client) => client.listTools()),
      names,
    ),
    bea: Effect.map(
      asCaller(handler, "bea", (client) => client.listTools()),
      names,
    ),
    nobody: Effect.map(
      asCaller(handler, "nobody", (client) => client.listTools()),
      names,
    ),
    adaCallsOwn: asCaller(handler, "ada", (client) => callText(client, "only_ada", "hi")),
    beaCallsAdas: failureOf(
      asCaller(handler, "bea", (client) => callText(client, "only_ada", "hi")),
    ),
    echoed: asCaller(handler, "nobody", (client) =>
      Effect.flatMap(client.listTools(), (tools) =>
        client.callTool({
          tool: tools.find((tool) => tool.name === "echo")!,
          arguments: { text: "back" },
        }),
      ),
    ).pipe(Effect.map((result) => result.structuredContent ?? null)),
  }),
);

const unlisted = Effect.gen(function* () {
  let listings = 0;
  const counted = McpServer.toolCatalog({
    list: Effect.sync(() => {
      listings += 1;
      return [describedTool("late")];
    }),
    call: (name) => Effect.succeed(name === "late" ? textResult("late ran") : undefined),
  });
  const ran = yield* served(counted, (handler) =>
    asCaller(handler, "ada", (client) => callText(client, "late", "x")),
  );
  return { ran, listings };
});

const shadowed = served(
  McpServer.toolCatalog({
    list: Effect.succeed([describedTool("echo"), describedTool("other")]),
    call: () => Effect.succeed(undefined),
  }),
  (handler) =>
    Effect.map(
      asCaller(handler, "ada", (client) => client.listTools()),
      (tools) => ({
        names: names(tools),
        echo: tools.find((tool) => tool.name === "echo")?.description ?? null,
      }),
    ),
);

const refused = served(
  McpServer.toolCatalog({
    list: Effect.fail(
      new McpSchema.McpErrorBase({
        code: -32001,
        message: "who is asking?",
        data: { reason: "caller-required" },
      }),
    ),
    call: () => Effect.succeed(undefined),
  }),
  (handler) => failureOf(asCaller(handler, "ada", (client) => client.listTools())),
);

const catalogOnly = Effect.acquireUseRelease(
  Effect.sync(() =>
    HttpRouter.toWebHandler(
      McpServer.toolCatalog({
        list: Effect.succeed([describedTool("alone")]),
        call: (name) => Effect.succeed(name === "alone" ? textResult("alone ran") : undefined),
      }).pipe(
        Layer.provide(
          McpServer.layerHttpRequestScoped({
            name: "catalog-only",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
            cacheHints: { tools: { ttl: "1 minute", cacheScope: "private" } },
          }),
        ),
      ),
      { disableLogger: true },
    ),
  ),
  ({ handler }) =>
    asCaller(handler, "ada", (client) =>
      Effect.all({
        ttlMs: Effect.promise(() =>
          handler(
            new Request("http://server.test/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "tools/list",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/list",
                params: {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                  },
                },
              }),
            }),
          ).then((response) => response.json()),
        ).pipe(
          Effect.map((answer) =>
            Predicate.isReadonlyObject(answer) &&
            Predicate.isReadonlyObject(answer.result) &&
            typeof answer.result.ttlMs === "number"
              ? answer.result.ttlMs
              : null,
          ),
        ),
        tools: Effect.map(client.listTools(), names),
        declared: Effect.succeed(client.capabilities.tools !== undefined),
        ran: callText(client, "alone", "x"),
      }),
    ),
  ({ dispose }) => Effect.promise(dispose),
);

const mixed = Layer.build(
  (
    McpServer.toolCatalog({
      list: Effect.succeed([]),
      call: () => Effect.succeed(undefined),
    }) as unknown as Layer.Layer<never, never, EffectMcpServer.McpServer>
  ).pipe(
    Layer.provide(
      EffectMcpServer.layerHttpRequestScoped({
        name: "mixed",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
    Layer.provide(HttpRouter.layer),
  ),
).pipe(
  Effect.scoped,
  Effect.exit,
  Effect.map((exit) =>
    Exit.isSuccess(exit) ? null : (Cause.pretty(exit.cause).split("\n")[0] ?? ""),
  ),
);

const wired = McpServer.toolCatalog({
  list: Effect.succeed([describedTool("wire_ok"), describedTool("wire_ask")]),
  call: (name) =>
    name === "wire_ok"
      ? Effect.succeed(textResult("wire ran"))
      : name === "wire_ask"
        ? Effect.succeed(new McpSchema.InputRequired({ requestState: "state-1" }))
        : name === "wire_fail"
          ? Effect.fail(new McpSchema.InternalError({ message: "wire failed" }))
          : name === "wire_invalid"
            ? Effect.fail(new McpSchema.InvalidParams({ message: "wire answers do not fit" }))
            : Effect.succeed(undefined),
});

const rpcMeta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

const WireAnswer = Schema.Struct({
  result: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  error: Schema.optional(Schema.Struct({ code: Schema.Number })),
});

const lastEvent = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .at(-1) ?? "null";

const raw = (
  handler: (request: Request) => Promise<Response>,
  method: string,
  params: Readonly<Record<string, unknown>>,
  caller?: string,
  extra?: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://server.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
            ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
            ...(caller === undefined ? {} : { "x-caller": caller }),
            ...extra,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
        }),
      ),
    );
    const type = response.headers.get("content-type") ?? "";
    const text = yield* Effect.promise(() => response.text());
    const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WireAnswer))(
      type.includes("text/event-stream") ? lastEvent(text) : text,
    ).pipe(Effect.orDie);
    return { type, result: body.result ?? {}, error: body.error?.code ?? null };
  });

const field = (value: unknown, ...path: ReadonlyArray<string>): unknown =>
  path.reduce<unknown>(
    (at, key) =>
      Predicate.isReadonlyObject(at) ? (at as Record<string, unknown>)[key] : undefined,
    value,
  );

const wire = served(wired, (handler) =>
  Effect.gen(function* () {
    const called = yield* raw(handler, "tools/call", {
      name: "wire_ok",
      arguments: {},
      _meta: rpcMeta,
    });
    const asked = yield* raw(handler, "tools/call", {
      name: "wire_ask",
      arguments: {},
      _meta: rpcMeta,
    });
    const failed = yield* raw(handler, "tools/call", {
      name: "wire_fail",
      arguments: {},
      _meta: rpcMeta,
    });
    const invalidInput = yield* raw(handler, "tools/call", {
      name: "wire_invalid",
      arguments: {},
      _meta: rpcMeta,
    });
    const invalidContinuation = yield* raw(handler, "tools/call", {
      name: "wire_invalid",
      arguments: {},
      _meta: rpcMeta,
      requestState: "state-1",
      inputResponses: {},
    });
    const unversioned = yield* raw(handler, "tools/call", { name: "wire_ok", arguments: {} });
    const listed = yield* raw(handler, "tools/list", { _meta: rpcMeta });
    const discovered = yield* raw(handler, "server/discover", { _meta: rpcMeta });
    const tools = field(listed.result, "tools");
    return {
      called: {
        type: called.type,
        resultType: field(called.result, "resultType") ?? null,
        serverName:
          field(called.result, "_meta", "io.modelcontextprotocol/serverInfo", "name") ?? null,
      },
      asked: {
        resultType: field(asked.result, "resultType") ?? null,
        requestState: field(asked.result, "requestState") ?? null,
      },
      failed: {
        isError: field(failed.result, "isError") ?? null,
        text: JSON.stringify(field(failed.result, "content") ?? []),
      },
      invalidInput: {
        isError: field(invalidInput.result, "isError") ?? null,
        error: invalidInput.error,
      },
      invalidContinuation: {
        isError: field(invalidContinuation.result, "isError") ?? null,
        error: invalidContinuation.error,
      },
      unversioned: { error: unversioned.error },
      listed: {
        type: listed.type,
        resultType: field(listed.result, "resultType") ?? null,
        cacheScope: field(listed.result, "cacheScope") ?? null,
        names: (Array.isArray(tools) ? tools : [])
          .map((tool) => String(field(tool, "name")))
          .sort(),
      },
      discovered: {
        tools: Predicate.isReadonlyObject(field(discovered.result, "capabilities", "tools")),
      },
    };
  }),
);

const SessionTools = McpServer.toolCatalog({
  list: Session.current.pipe(
    Effect.map((session) => [describedTool(`me_${session.user.id}`)]),
    Effect.catchTag("NoSession", (error) =>
      Effect.fail(new McpSchema.McpErrorBase({ code: -32001, message: error.message })),
    ),
  ),
  call: (name) =>
    Session.current.pipe(
      Effect.map((session) =>
        name === `me_${session.user.id}` ? textResult(`you are ${session.user.id}`) : undefined,
      ),
      Effect.catchTag("NoSession", (error) =>
        Effect.fail(new McpSchema.InternalError({ message: error.message })),
      ),
    ),
});

const bySession = served(SessionTools, (handler) =>
  Effect.all({
    ada: Effect.map(
      asCaller(handler, "ada", (client) => client.listTools()),
      names,
    ),
    bea: Effect.map(
      asCaller(handler, "bea", (client) => client.listTools()),
      names,
    ),
    adaCallsOwn: asCaller(handler, "ada", (client) => callText(client, "me_ada", "x")),
    beaCallsAdas: failureOf(asCaller(handler, "bea", (client) => callText(client, "me_ada", "x"))),
  }),
);

const Confirm = Tool.make("confirm", {
  description: "Asks the person, then answers",
  success: Schema.String,
});
const AskTools = Toolkit.make(Confirm);
const AskToolsLive = AskTools.toLayer({
  confirm: () =>
    Ask.ask({ message: "Really?", schema: Schema.Struct({ confirm: Schema.Boolean }) }).pipe(
      Effect.map(({ confirm }) => (confirm ? "confirmed" : "kept")),
      Effect.orDie,
    ),
});

const askingAndSkilled = Effect.acquireUseRelease(
  Effect.sync(() =>
    HttpRouter.toWebHandler(
      Layer.mergeAll(
        McpServer.toolkit(AskTools).pipe(Layer.provide(AskToolsLive)),
        Ask.layer,
        McpServer.skill({
          uri: "skill://probe-guide/SKILL.md",
          files: {
            "SKILL.md":
              "---\nname: probe-guide\ndescription: How to use the probe\n---\n\nAsk first.\n",
          },
        }),
        McpServer.skill(
          Skill.make({
            frontmatter: { name: "made-guide", description: "A skill made with Skill.make" },
            instructions: "Made, then registered.",
          }),
          { uri: "skill://made-guide/SKILL.md" },
        ),
        SessionTools,
      ).pipe(
        Layer.provide(
          McpServer.layerHttpRequestScoped({
            name: "ask-probe",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
          }),
        ),
        Layer.provide(KeyValueStore.layerMemory),
      ),
      { disableLogger: true },
    ),
  ),
  ({ handler }) =>
    Effect.gen(function* () {
      const askingMeta = {
        ...rpcMeta,
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
      };
      const asked = yield* raw(handler, "tools/call", {
        name: "confirm",
        arguments: {},
        _meta: askingMeta,
      });
      const requestState = field(asked.result, "requestState");
      const answered = yield* raw(handler, "tools/call", {
        name: "confirm",
        arguments: {},
        _meta: askingMeta,
        requestState,
        inputResponses: { q0: { action: "accept", content: { confirm: true } } },
      });
      const skills = yield* raw(handler, "skills/list", { _meta: rpcMeta });
      const listedSkills = field(skills.result, "skills");
      const catalogTools = yield* asCaller(handler, "ada", (client) => client.listTools());
      return {
        askedType: field(asked.result, "resultType") ?? null,
        asked: Object.keys(
          (field(asked.result, "inputRequests") as Record<string, unknown> | undefined) ?? {},
        ),
        answered: JSON.stringify(field(answered.result, "content") ?? []),
        skills: (Array.isArray(listedSkills) ? listedSkills : []).map((entry) =>
          String(field(entry, "uri")),
        ),
        tools: names(catalogTools),
      };
    }),
  ({ dispose }) => Effect.promise(dispose),
);

const BrokenPrompts = McpServer.promptCatalog({
  list: Effect.succeed([new McpSchema.Prompt({ name: "brief" })]),
  get: (name) =>
    name === "brief"
      ? Effect.fail(new McpSchema.InternalError({ message: "the prompt could not be built" }))
      : Effect.succeed(undefined),
  complete: () => Effect.succeed(undefined),
});

const promptFailure = served(BrokenPrompts, (handler) =>
  Effect.gen(function* () {
    const broken = yield* raw(handler, "prompts/get", { name: "brief", _meta: rpcMeta });
    const unknown = yield* raw(handler, "prompts/get", { name: "nothing", _meta: rpcMeta });
    return { broken: broken.error, unknown: unknown.error };
  }),
);

const Rebuilt = Layer.mergeAll(
  McpServer.toolkit(EchoTools).pipe(Layer.provide(EchoToolsLive)),
  McpServer.skill({
    uri: "skill://rebuilt-guide/SKILL.md",
    files: {
      "SKILL.md": "---\nname: rebuilt-guide\ndescription: Built twice\n---\n\nStill one.\n",
    },
  }),
  CallerTools,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "rebuilt-probe",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const buildOf = (round: number) =>
  Effect.acquireUseRelease(
    Effect.sync(() => HttpRouter.toWebHandler(Rebuilt, { disableLogger: true })),
    ({ handler }) =>
      Effect.gen(function* () {
        const skills = yield* Effect.exit(raw(handler, "skills/list", { _meta: rpcMeta }));
        const listedSkills = Exit.isSuccess(skills) ? field(skills.value.result, "skills") : [];
        const tools = yield* Effect.exit(asCaller(handler, "ada", (client) => client.listTools()));
        const echoed = yield* Effect.exit(
          asCaller(handler, "ada", (client) => callText(client, "echo", `round ${round}`)),
        );
        return {
          skillsError: Exit.isSuccess(skills)
            ? skills.value.error
            : (Cause.pretty(skills.cause).split("\n")[0] ?? ""),
          skills: (Array.isArray(listedSkills) ? listedSkills : []).map((entry) =>
            String(field(entry, "uri")),
          ),
          tools: Exit.isSuccess(tools) ? names(tools.value) : [],
          echoed: Exit.isSuccess(echoed)
            ? echoed.value
            : (Cause.pretty(echoed.cause).split("\n")[0] ?? ""),
        };
      }),
    ({ dispose }) => Effect.promise(dispose),
  );

const builtTwice = Effect.all({ first: buildOf(1), second: buildOf(2) });

const resourceReads = { lists: 0, reads: 0 };

const CallerResources = McpServer.resourceCatalog({
  list: Effect.map(callerOf, (caller) => {
    resourceReads.lists += 1;
    return (toolsByCaller[caller] ?? []).length === 0
      ? []
      : [new McpSchema.Resource({ uri: `note://${caller}/today`, name: `${caller}'s note` })];
  }),
  templates: Effect.map(callerOf, (caller) =>
    caller === ""
      ? []
      : [
          new McpSchema.ResourceTemplate({
            uriTemplate: `note://${caller}/{day}`,
            name: `${caller}'s notes by day`,
          }),
        ],
  ),
  read: (uri) =>
    Effect.map(callerOf, (caller) => {
      resourceReads.reads += 1;
      return caller !== "" && uri.startsWith(`note://${caller}/`)
        ? McpSchema.ReadResourceResult.make({
            contents: [{ uri, mimeType: "text/plain", text: `${caller} read ${uri}` }],
          })
        : undefined;
    }),
});

const resourcesPerCaller = served(CallerResources, (handler) =>
  Effect.gen(function* () {
    const adaListed = yield* asCaller(handler, "ada", (client) => client.listResources());
    const beaListed = yield* asCaller(handler, "bea", (client) => client.listResources());
    const listsBeforeReads = resourceReads.lists;
    const adaRead = yield* asCaller(handler, "ada", (client) =>
      client.readResource({ uri: "note://ada/monday" }),
    );
    const beaReadsAdas = yield* failureOf(
      asCaller(handler, "bea", (client) => client.readResource({ uri: "note://ada/monday" })),
    );
    const templates = yield* raw(handler, "resources/templates/list", { _meta: rpcMeta }, "ada");
    const listedTemplates = field(templates.result, "resourceTemplates");
    return {
      ada: adaListed.map((resource) => resource.uri),
      bea: beaListed.map((resource) => resource.uri),
      adaRead: JSON.stringify(adaRead.contents),
      beaReadsAdas,
      listsDuringReads: resourceReads.lists - listsBeforeReads,
      templates: (Array.isArray(listedTemplates) ? listedTemplates : []).map((entry) =>
        String(field(entry, "uriTemplate")),
      ),
    };
  }),
);

const failingCatalog = (name?: string) =>
  McpServer.toolCatalog({
    ...(name === undefined ? {} : { name }),
    list: Effect.fail(
      new McpSchema.McpErrorBase({ code: -32603, message: "the ledger's own failure text" }),
    ),
    call: () => Effect.succeed(undefined),
  });

const partsFailAlone = served(
  Layer.mergeAll(CallerTools, failingCatalog("ledger"), failingCatalog()),
  (handler) =>
    Effect.gen(function* () {
      const asMember = yield* raw(handler, "tools/list", { _meta: rpcMeta }, "ada");
      const listingCall = {
        invocation: "inv_listing",
        via: "internal",
        reference: null,
        kind: "internal",
        name: "tools/list",
      };
      const asHost = yield* raw(handler, "tools/list", { _meta: rpcMeta }, "ada", {
        "x-executor-call": JSON.stringify({ ...listingCall, readsUnavailableParts: true }),
      });
      const asHostWithoutMarkers = yield* raw(handler, "tools/list", { _meta: rpcMeta }, "ada", {
        "x-executor-call": JSON.stringify(listingCall),
      });
      const toolsOf = (answer: { readonly result: Readonly<Record<string, unknown>> }) => {
        const tools = field(answer.result, "tools");
        return (Array.isArray(tools) ? tools : []).map((tool) => ({
          name: String(field(tool, "name")),
          description: String(field(tool, "description") ?? ""),
          unavailable: field(tool, "_meta", "io.executor/unavailable") ?? null,
        }));
      };
      return {
        member: toolsOf(asMember),
        host: toolsOf(asHost),
        hostWithoutMarkers: asHostWithoutMarkers.error,
      };
    }),
);

const describeCalls = { count: 0 };

const LedgerTools = McpServer.toolCatalog({
  list: Effect.succeed([
    new McpSchema.Tool({
      name: "ledger.read",
      description: "Read the ledger",
      inputSchema: { type: "object", properties: { month: { type: "string" } } },
      annotations: { readOnlyHint: true },
      icons: [{ src: "https://icons.test/ledger.png" }],
      _meta: { "io.executor/approval": "per-call" },
    }),
    describedTool("ledger.broken"),
  ]),
  call: () => Effect.succeed(undefined),
  describe: (name) =>
    Effect.suspend(() => {
      describeCalls.count += 1;
      return name === "ledger.read"
        ? Effect.succeed(
            new McpSchema.Tool({
              name: "ledger.read",
              description: "Read the ledger",
              inputSchema: { type: "object", properties: { month: { type: "string" } } },
              annotations: { readOnlyHint: true },
            }),
          )
        : name === "ledger.broken"
          ? Effect.fail(new McpSchema.InternalError({ message: "the ledger's store failed" }))
          : Effect.succeed(undefined);
    }),
});

const hostCall = {
  "x-executor-call": JSON.stringify({
    invocation: "inv_listing",
    via: "internal",
    reference: null,
    kind: "internal",
    name: "tools/list",
  }),
};

const describedCatalog = served(LedgerTools, (handler) =>
  Effect.gen(function* () {
    const toolsOf = (answer: { readonly result: Readonly<Record<string, unknown>> }) => {
      const tools = field(answer.result, "tools");
      return (Array.isArray(tools) ? tools : []).map((tool) => ({
        name: String(field(tool, "name")),
        inputSchema: field(tool, "inputSchema"),
        readOnly: field(tool, "annotations", "readOnlyHint") ?? null,
        icons: field(tool, "icons") ?? null,
        describe: field(tool, "_meta", "io.executor/describe") ?? null,
        approval: field(tool, "_meta", "io.executor/approval") ?? null,
      }));
    };
    const host = toolsOf(yield* raw(handler, "tools/list", { _meta: rpcMeta }, "ada", hostCall));
    const outside = toolsOf(yield* raw(handler, "tools/list", { _meta: rpcMeta }, "ada"));
    const describedAs = (name: string) =>
      raw(handler, "executor/describe", { name, _meta: rpcMeta }, "ada", hostCall);
    const read = yield* describedAs("ledger.read");
    const echo = yield* describedAs("echo");
    const unknown = yield* describedAs("ledger.nothing");
    const broken = yield* describedAs("ledger.broken");
    const before = describeCalls.count;
    const plainText = yield* Effect.map(
      Effect.promise(() =>
        handler(
          new Request("http://server.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "text/plain",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "executor/describe",
              "mcp-name": "ledger.read",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 9,
              method: "executor/describe",
              params: { name: "ledger.read", _meta: rpcMeta },
            }),
          }),
        ),
      ),
      (response) => response.status,
    );
    return {
      host,
      outside,
      read: {
        error: read.error,
        properties: Object.keys(
          (field(read.result, "tool", "inputSchema", "properties") as object | undefined) ?? {},
        ),
      },
      echo: field(echo.result, "tool") ?? null,
      unknown: field(unknown.result, "tool") ?? null,
      broken: broken.error,
      plainText,
      describedAfterPlainText: describeCalls.count - before,
    };
  }),
);

const admissionListings = { tools: 0 };

const CountedTools = McpServer.toolCatalog({
  list: Effect.sync(() => {
    admissionListings.tools += 1;
    return [describedTool("counted")];
  }),
  call: () => Effect.succeed(undefined),
});

const bare = (
  handler: (request: Request) => Promise<Response>,
  headers: Readonly<Record<string, string>>,
  params: Readonly<Record<string, unknown>>,
) =>
  Effect.map(
    Effect.promise(() =>
      handler(
        new Request("http://server.test/mcp", {
          method: "POST",
          headers: { ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list", params }),
        }),
      ),
    ),
    (response) => response.status,
  );

const listedOnlyWhenAdmitted = served(CountedTools, (handler) =>
  Effect.gen(function* () {
    const proper = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    };
    const refused = {
      plainText: yield* bare(
        handler,
        { ...proper, "content-type": "text/plain" },
        { _meta: rpcMeta },
      ),
      jsonOnly: yield* bare(handler, { ...proper, accept: "application/json" }, { _meta: rpcMeta }),
      foreignOrigin: yield* bare(
        handler,
        { ...proper, origin: "https://elsewhere.test" },
        { _meta: rpcMeta },
      ),
    };
    const unversioned = yield* raw(handler, "tools/list", {});
    const listingsWhileRefused = admissionListings.tools;
    const admitted = yield* raw(handler, "tools/list", { _meta: rpcMeta });
    const tools = field(admitted.result, "tools");
    return {
      refused,
      unversioned: unversioned.error,
      listingsWhileRefused,
      listingsAfterAdmitted: admissionListings.tools,
      admittedTools: (Array.isArray(tools) ? tools : []).map((tool) => String(field(tool, "name"))),
    };
  }),
);

const resources = {
  middlewareAcquired: 0,
  middlewareReleased: 0,
  catalogAcquired: 0,
  catalogReleased: 0,
};

const CountingMiddleware = McpServer.middleware(
  Effect.acquireRelease(
    Effect.sync(() => void (resources.middlewareAcquired += 1)),
    () => Effect.sync(() => void (resources.middlewareReleased += 1)),
  ).pipe(
    Effect.map(
      () =>
        <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect,
    ),
  ),
  { global: true },
);

const ScopedTools = McpServer.toolCatalog({
  list: Effect.acquireRelease(
    Effect.sync(() => void (resources.catalogAcquired += 1)),
    () => Effect.sync(() => void (resources.catalogReleased += 1)),
  ).pipe(Effect.as([describedTool("scoped")])),
  call: () => Effect.succeed(undefined),
});

const releasedPerRequest = Effect.acquireUseRelease(
  Effect.sync(() =>
    HttpRouter.toWebHandler(
      Layer.mergeAll(ScopedTools, CountingMiddleware).pipe(
        Layer.provide(
          McpServer.layerHttpRequestScoped({
            name: "release-probe",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
          }),
        ),
      ),
      { disableLogger: true },
    ),
  ),
  ({ handler }) =>
    Effect.gen(function* () {
      const listings = 5;
      const listed = yield* Effect.forEach(
        Array.from({ length: listings }, () => "ada"),
        (caller) =>
          Effect.map(
            asCaller(handler, caller, (client) => client.listTools()),
            names,
          ),
      );
      return { listings, listed: listed[0] ?? [], whileResident: { ...resources } };
    }),
  ({ dispose }) => Effect.promise(dispose),
);

const observed = await Effect.runPromise(
  Effect.all({
    perCaller,
    unlisted,
    shadowed,
    refused,
    catalogOnly,
    mixed,
    wire,
    bySession,
    askingAndSkilled,
    releasedPerRequest,
    listedOnlyWhenAdmitted,
    promptFailure,
    builtTwice,
    resourcesPerCaller,
    partsFailAlone,
    describedCatalog,
  }),
);
console.log(JSON.stringify(observed));
