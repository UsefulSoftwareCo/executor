import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Effect, FileSystem, Path, Redacted, Ref } from "effect";
import {
  type AgentApprovalMode,
  type ElicitationAnswer,
  evidenceFiles,
  JourneyStepFailed,
  journeyDefaults,
  type McpCall,
  type McpCallOptions,
  type McpDriver,
} from "../contracts/journey.ts";
import { freshConnectionFetch } from "./fresh-connections.ts";
import type { Normaliser } from "./normalise.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";

const call = <A>(step: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      new JourneyStepFailed({
        surface: "mcp",
        step,
        detail: error instanceof Error ? error.message : String(error),
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        Effect.fail(
          new JourneyStepFailed({
            surface: "mcp",
            step,
            detail: `no answer within ${scaledText(journeyDefaults.stepWithinSeconds)}`,
          }),
        ),
    }),
  );

const indent = (value: unknown) =>
  JSON.stringify(value, null, 2)
    .split("\n")
    .map((line) => `  ${line}`);

export const structured = (result: Awaited<ReturnType<Client["callTool"]>>) => {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const content = Array.isArray(result.content) ? result.content : [];
  return content.map((part) => {
    if (part.type !== "text") return { type: part.type };
    try {
      return JSON.parse(part.text) as unknown;
    } catch {
      return part.text;
    }
  });
};

export const withUnsettled = (value: unknown, field: string): unknown =>
  Array.isArray(value)
    ? value.map((item) => withUnsettled(item, field))
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value).map(([key, item]) => [
            key,
            key === field ? "<unsettled>" : withUnsettled(item, field),
          ]),
        )
      : value;

export const callLines = (
  made: McpCall,
  answer: ElicitationAnswer | undefined,
  normaliser: Normaliser,
  unsettled?: { readonly field: string; readonly because: string },
) => [
  `→ tools/call ${made.tool}`,
  ...(unsettled === undefined
    ? []
    : [`(${unsettled.field} is shown as <unsettled>: ${unsettled.because})`]),
  ...indent(normaliser.value(made.input)),
  ...made.elicitations.flatMap((message) => [
    "← elicitation/create",
    ...indent(message),
    `→ ${answer?.action ?? "cancel"}`,
  ]),
  `← ${made.isError ? "error" : "ok"}`,
  ...indent(unsettled === undefined ? made.result : withUnsettled(made.result, unsettled.field)),
  "",
];

export const agentUrl = (mcpUrl: string, mode: AgentApprovalMode) => {
  if (mode === "model") return mcpUrl;
  const url = new URL(mcpUrl);
  url.searchParams.set("elicitation_mode", mode);
  return url.toString();
};

export const openAgent = (options: {
  readonly mcpUrl: string;
  readonly apiKey?: Redacted.Redacted<string>;
  readonly authProvider?: OAuthClientProvider;
  readonly directory: string;
  readonly normaliser: Normaliser;
  readonly mode?: AgentApprovalMode;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lines = yield* Ref.make<ReadonlyArray<string>>([]);
    const transcript = Ref.get(lines).pipe(Effect.map((all) => `${all.join("\n")}\n`));
    yield* fs.makeDirectory(options.directory, { recursive: true }).pipe(Effect.orDie);
    yield* Effect.addFinalizer(() =>
      transcript.pipe(
        Effect.flatMap((text) =>
          fs.writeFileString(path.join(options.directory, evidenceFiles.transcript), text),
        ),
        Effect.ignore,
      ),
    );
    const mode = options.mode ?? "model";
    const answering = yield* Ref.make<
      { readonly answer: ElicitationAnswer; readonly asked: Array<string> } | undefined
    >(undefined);
    const client = new Client(
      { name: "executor-journey", version: "0.0.0" },
      mode === "native" ? { capabilities: { elicitation: { form: {} } } } : {},
    );
    if (mode === "native")
      client.setRequestHandler(ElicitRequestSchema, (request) => {
        const current = Effect.runSync(Ref.get(answering));
        const asked = options.normaliser.text(request.params.message);
        if (current === undefined) {
          Effect.runSync(
            Ref.update(lines, (all) => [
              ...all,
              "← elicitation/create, outside a call that expects one",
              ...indent(asked),
              "→ cancel",
              "",
            ]),
          );
          return { action: "cancel" };
        }
        current.asked.push(asked);
        return current.answer.action === "accept"
          ? { action: "accept", content: { ...current.answer.content } }
          : { action: current.answer.action };
      });
    const transport = new StreamableHTTPClientTransport(
      new URL(agentUrl(options.mcpUrl, mode)),
      options.authProvider !== undefined
        ? { authProvider: options.authProvider, fetch: freshConnectionFetch }
        : {
            fetch: freshConnectionFetch,
            requestInit: {
              headers:
                options.apiKey === undefined
                  ? {}
                  : { authorization: `Bearer ${Redacted.value(options.apiKey)}` },
            },
          },
    );
    const connectable: Omit<StreamableHTTPClientTransport, "sessionId"> = transport;
    yield* Effect.acquireRelease(
      call("initialize", () => client.connect(connectable)),
      () => Effect.promise(() => client.close()),
    );
    yield* Ref.update(lines, (all) => [
      ...all,
      mode === "model" ? "→ initialize" : `→ initialize, approvals in ${mode} mode`,
      `← ${options.normaliser.text(JSON.stringify(client.getServerVersion() ?? {}))}`,
      "",
    ]);

    const tools = call("tools/list", () => client.listTools()).pipe(
      Effect.map((listed) => listed.tools.map((tool) => tool.name)),
      Effect.tap((names) =>
        Ref.update(lines, (all) => [...all, "→ tools/list", `← ${names.join(", ")}`, ""]),
      ),
    );

    const callTool = (tool: string, input: Record<string, unknown>, callOptions?: McpCallOptions) =>
      Effect.gen(function* () {
        const answer = callOptions?.elicitation;
        if (answer !== undefined && mode !== "native")
          return yield* new JourneyStepFailed({
            surface: "mcp",
            step: `tools/call ${tool}`,
            detail: `only an agent in native approval mode answers elicitations; this one is in ${mode} mode`,
          });
        const asked: Array<string> = [];
        yield* Ref.set(answering, answer === undefined ? undefined : { answer, asked });
        const result = yield* call(`tools/call ${tool}`, () =>
          client.callTool({ name: tool, arguments: input }),
        ).pipe(Effect.ensuring(Ref.set(answering, undefined)));
        const made: McpCall = {
          tool,
          input,
          elicitations: [...asked],
          isError: result.isError === true,
          result: options.normaliser.value(structured(result)),
          raw: structured(result),
        };
        yield* Ref.update(lines, (all) => [
          ...all,
          ...callLines(made, answer, options.normaliser, callOptions?.unsettled),
        ]);
        return made;
      });

    return {
      mode,
      instructions: client.getInstructions(),
      tools,
      call: callTool,
      transcript,
    } satisfies McpDriver;
  });
