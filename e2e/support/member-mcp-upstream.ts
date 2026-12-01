import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { Deferred, Effect, Layer, Option, Predicate, Ref, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { driver } from "./platform.ts";

export const memberUpstreamProtocol = "2025-11-25";

export type UpstreamAnswer = "json" | "stream" | "stream-left-open";

export interface UpstreamTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
  };
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface UpstreamSkill {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export interface UpstreamMember {
  readonly label: string;
  readonly token: string;
}

export type UpstreamRevision = "2025-11-25" | "2026-07-28";

export const modernRevision = "2026-07-28";

export interface Received {
  readonly member: string | null;
  readonly httpMethod: string;
  readonly method: string | null;
  readonly session: string | null;
  readonly tool: string | null;
  readonly cursor: string | null;
  readonly responseTo: string | null;
  readonly status: number;
}

export const mcpAppMimeType = "text/html;profile=mcp-app";
export const uiExtension = "io.modelcontextprotocol/ui";

export const upstreamIcon = {
  src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  mimeType: "image/png",
  sizes: ["1x1"],
};
export const slowToolName = "slow_report";
export const askingToolName = "confirm_archive";

export const boardUri = (area: string) => `ui://${area}-board/board.html`;
export const notesUri = (area: string) => `memo://${area}/notes`;
export const noteTemplate = (area: string) => `memo://${area}/notes/{id}`;
export const boardToolName = (area: string) => `show_${area}_board`;
export const boardActionName = (area: string) => `${area}_board_action`;
export const summaryPromptName = (area: string) => `${area}_summary`;

const emptyInput = { type: "object", properties: {} } as const;

const boardTools = (area: string): ReadonlyArray<UpstreamTool> => [
  {
    name: boardToolName(area),
    description: `Show the ${area} board`,
    inputSchema: emptyInput,
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: boardUri(area) } },
  },
  {
    name: boardActionName(area),
    description: `What the ${area} board calls back`,
    inputSchema: { type: "object", properties: { card: { type: "string" } } },
    _meta: { ui: { visibility: ["app"] } },
  },
];

export const hintTools: ReadonlyArray<UpstreamTool> = [
  {
    name: "peek_read_only",
    description: "Says only that it reads",
    inputSchema: emptyInput,
    annotations: { readOnlyHint: true },
  },
  {
    name: "soft_change",
    description: "Says only that it destroys nothing",
    inputSchema: emptyInput,
    annotations: { destructiveHint: false },
  },
  { name: "bare_tool", inputSchema: emptyInput } as unknown as UpstreamTool,
];

const extraTools: ReadonlyArray<UpstreamTool> = [
  {
    name: slowToolName,
    description: "A report that takes a while and tells how far it got",
    inputSchema: emptyInput,
    annotations: { readOnlyHint: true },
  },
  {
    name: askingToolName,
    description: "Archive everything, after asking the member",
    inputSchema: emptyInput,
    annotations: { destructiveHint: true },
  },
];

const boardHtml = (area: string, label: string) =>
  `<!doctype html><html><body data-member="${label}" data-callback="${boardActionName(area)}">The ${area} board</body></html>`;

const boardMeta = { ui: { prefersBorder: true } };

const areas = [
  "issue",
  "project",
  "sprint",
  "label",
  "comment",
  "milestone",
  "release",
  "document",
  "team",
  "cycle",
] as const;
const verbs = ["list", "get", "create", "update", "archive", "search"] as const;

const trackerTool = (area: string, verb: string, variant: number): UpstreamTool => ({
  name: `${verb}_${area}_${variant}`,
  description: `${verb[0]!.toUpperCase()}${verb.slice(1)} a ${area} in workspace ${variant} of the tracker`,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: `The ${area}'s id` },
      text: { type: "string", description: "Free text for the request" },
    },
  },
  annotations: {
    readOnlyHint: verb === "list" || verb === "get" || verb === "search",
    destructiveHint: verb === "archive",
  },
});

export const trackerTools = (count: number): ReadonlyArray<UpstreamTool> => {
  const tools: Array<UpstreamTool> = [];
  for (let variant = 1; tools.length < count; variant += 1)
    for (const area of areas)
      for (const verb of verbs)
        if (tools.length < count) tools.push(trackerTool(area, verb, variant));
  return tools;
};

export const calendarTools: ReadonlyArray<UpstreamTool> = [
  "list_events",
  "get_event",
  "create_event",
  "move_event",
  "cancel_event",
  "list_calendars",
  "find_free_time",
  "invite_guest",
  "remove_guest",
  "set_reminder",
  "list_reminders",
  "share_calendar",
].map((name) => ({
  name,
  description: `Calendar: ${name.replaceAll("_", " ")}`,
  inputSchema: { type: "object", properties: { when: { type: "string" } } },
  annotations: {
    readOnlyHint: name.startsWith("list_") || name.startsWith("get_") || name.startsWith("find_"),
    destructiveHint: name.startsWith("cancel_") || name.startsWith("remove_"),
  },
}));

const skillFile = (skill: UpstreamSkill) =>
  `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.body}\n`;

const skillUri = (skill: UpstreamSkill) => `skill://${skill.name}/SKILL.md`;

const skillEntry = (skill: UpstreamSkill) => {
  const bytes = new TextEncoder().encode(skillFile(skill));
  return {
    uri: skillUri(skill),
    frontmatter: { name: skill.name, description: skill.description },
    resources: [
      {
        uri: skillUri(skill),
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        size: bytes.byteLength,
      },
    ],
  };
};

const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});
type Message = typeof Message.Type;

const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message));

interface Seat {
  readonly label: string;
  readonly area: string;
  readonly topics: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<UpstreamTool>;
  readonly skill: UpstreamSkill;
}

interface Session {
  readonly token: string;
  readonly ui: boolean;
}

const sse = (messages: Stream.Stream<object>) =>
  HttpServerResponse.stream(
    Stream.map(messages, (message) =>
      new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`),
    ),
    { contentType: "text/event-stream" },
  );

export const memberMcpUpstream = (options?: {
  readonly answer?: UpstreamAnswer | undefined;
  readonly pageSize?: number | undefined;
  readonly manyTools?: number | undefined;
  readonly extras?: boolean | undefined;
  readonly hintTools?: boolean | undefined;
  readonly sharedKey?: string | undefined;
  readonly refuseOnce?: string | undefined;
  readonly redirectTo?: string | undefined;
  readonly moved?: boolean | undefined;
  readonly answersAnyone?: boolean | undefined;
  readonly keyHeaderOnly?: boolean | undefined;
  readonly listDelayMs?: number | undefined;
  readonly failWith?:
    | { readonly status: number; readonly headers?: Readonly<Record<string, string>> }
    | undefined;
  readonly instructionsOf?: Partial<Record<"many" | "few", string | null>> | undefined;
  readonly speaks?: UpstreamRevision | undefined;
  readonly serverTitle?: string | undefined;
  readonly icons?: boolean | undefined;
  readonly progressSteps?: number | undefined;
  readonly floodNotifications?: number | undefined;
}) =>
  Effect.gen(function* () {
    const many: UpstreamMember = { label: "many", token: `stand-in-${randomUUID()}` };
    const few: UpstreamMember = { label: "few", token: `stand-in-${randomUUID()}` };
    const seats = yield* Ref.make(
      new Map<string, Seat>([
        [
          many.token,
          {
            label: many.label,
            area: "tracker",
            topics: ["sprint", "release", "roadmap"],
            tools: trackerTools(options?.manyTools ?? 3_000),
            skill: {
              name: "tracker-guide",
              description: "How to find and change work items in the tracker",
              body: "Search before creating an issue; archive only what the member asks for.",
            },
          },
        ],
        [
          few.token,
          {
            label: few.label,
            area: "calendar",
            topics: ["standup", "offsite", "review"],
            tools: calendarTools,
            skill: {
              name: "calendar-guide",
              description: "How to plan around the member's calendar",
              body: "Find free time before creating an event; never cancel without asking.",
            },
          },
        ],
      ]),
    );
    const answerMode = yield* Ref.make<UpstreamAnswer>(options?.answer ?? "json");
    const speaking = yield* Ref.make<UpstreamRevision>(options?.speaks ?? "2025-11-25");
    const down = yield* Ref.make(false);
    const refusingLists = yield* Ref.make(false);
    const echoingRefusalFor = yield* Ref.make<string | null>(null);
    const refusingAuth = yield* Ref.make(false);
    const holdingLists = yield* Ref.make(false);
    const received = yield* Ref.make<ReadonlyArray<Received>>([]);
    const sessions = new Map<string, Session>();
    const refused = new Set<string>();
    const waiting = new Map<
      string,
      Deferred.Deferred<{ readonly result?: unknown; readonly error?: unknown }>
    >();
    const pageSize = options?.pageSize;

    const handle = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const authorization = request.headers["authorization"] ?? "";
      const token =
        authorization.startsWith("Bearer ") && options?.keyHeaderOnly !== true
          ? authorization.slice(7)
          : (request.headers["x-member-key"] ??
            new URL(request.url, "http://stand-in.internal").searchParams.get("member_key") ??
            "");
      const known = yield* Ref.get(seats);
      const seat =
        known.get(token) ?? (options?.answersAnyone === true ? known.get(few.token) : undefined);
      const sessionHeader = request.headers["mcp-session-id"] ?? null;
      const body = request.method === "POST" ? yield* request.text : "";
      const message = request.method === "POST" ? decodeMessage(body) : Option.none<Message>();
      const params = Option.isSome(message) ? (message.value.params ?? {}) : {};
      const record = (status: number) =>
        Ref.update(received, (all) => [
          ...all,
          {
            member: seat?.label ?? null,
            httpMethod: request.method,
            method: Option.isSome(message) ? (message.value.method ?? null) : null,
            session: sessionHeader,
            tool: typeof params.name === "string" ? params.name : null,
            cursor: typeof params.cursor === "string" ? params.cursor : null,
            responseTo:
              Option.isSome(message) && message.value.method === undefined
                ? String(message.value.id ?? "")
                : null,
            status,
          },
        ]);
      const plain = (status: number, text: string, headers: Record<string, string> = {}) =>
        Effect.as(record(status), HttpServerResponse.text(text, { status, headers }));
      if (seat === undefined)
        return yield* plain(401, "A bearer token is required", {
          "www-authenticate": 'Bearer realm="member-upstream"',
        });

      if ((yield* Ref.get(down)) && request.method === "POST")
        return yield* plain(503, "The stand-in is down");
      if (options?.failWith !== undefined && request.method === "POST")
        return yield* plain(options.failWith.status, "secret-bearing upstream detail", {
          ...options.failWith.headers,
        });
      if (options?.redirectTo !== undefined && request.method === "POST")
        return yield* plain(307, "Moved", { location: options.redirectTo });
      if (options?.sharedKey !== undefined && request.headers["x-shared-key"] !== options.sharedKey)
        return yield* plain(401, "The shared key is missing or wrong", {
          "www-authenticate": 'Bearer realm="member-upstream"',
        });
      if (request.method === "POST" && (yield* Ref.get(refusingAuth)))
        return yield* plain(401, "The stand-in refuses this token", {
          "www-authenticate": 'Bearer realm="member-upstream"',
        });
      if (
        options?.refuseOnce !== undefined &&
        token === options.refuseOnce &&
        !refused.has(token)
      ) {
        refused.add(token);
        return yield* plain(401, "This token is refused once", {
          "www-authenticate": 'Bearer realm="member-upstream"',
        });
      }
      if (request.method === "GET") return yield* plain(405, "No server-initiated stream");
      if (request.method === "DELETE") {
        if (sessionHeader === null || sessions.get(sessionHeader)?.token !== token)
          return yield* plain(404, "Unknown session");
        sessions.delete(sessionHeader);
        return yield* Effect.as(record(204), HttpServerResponse.empty({ status: 204 }));
      }
      const accept = request.headers["accept"] ?? "";
      if (!accept.includes("application/json") || !accept.includes("text/event-stream"))
        return yield* plain(406, "Accept must list application/json and text/event-stream");
      if (Option.isNone(message)) return yield* plain(400, "The body is not one JSON-RPC message");
      const { id, method } = message.value;
      const speaks = yield* Ref.get(speaking);
      const modern = speaks === modernRevision;
      const reply = (
        payload: { readonly result: unknown } | { readonly error: unknown },
        headers: Record<string, string> = {},
      ) =>
        Effect.gen(function* () {
          yield* record(200);
          const completed =
            modern && "result" in payload && Predicate.isReadonlyObject(payload.result)
              ? {
                  result: {
                    resultType: "complete",
                    ...(method === "server/discover" || (method ?? "").endsWith("/list")
                      ? { ttlMs: 0, cacheScope: "private" }
                      : {}),
                    ...payload.result,
                  },
                }
              : payload;
          const json = { jsonrpc: "2.0", id: id ?? null, ...completed };
          return (yield* Ref.get(answerMode)) === "json"
            ? yield* HttpServerResponse.json(json, { headers })
            : HttpServerResponse.stream(
                Stream.concat(
                  Stream.make(
                    new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(json)}\n\n`),
                  ),
                  (yield* Ref.get(answerMode)) === "stream-left-open" ? Stream.never : Stream.empty,
                ),
                { contentType: "text/event-stream", headers },
              );
        });
      const serverInfo = {
        name: "member-upstream",
        version: "1.0.0",
        ...(options?.serverTitle === undefined ? {} : { title: options.serverTitle }),
        ...(options?.icons === true ? { icons: [upstreamIcon] } : {}),
      };
      const serverCapabilities = {
        tools: { listChanged: false },
        resources: {},
        prompts: {},
        completions: {},
        logging: {},
        extensions: { "io.modelcontextprotocol/skills": {} },
      };
      const seatInstructions = ((): { readonly instructions?: string } => {
        const chosen = options?.instructionsOf?.[seat.label as "many" | "few"];
        return chosen === null
          ? {}
          : { instructions: chosen ?? `Tools for the ${seat.label} member.` };
      })();
      if (method === "server/discover")
        return yield* modern
          ? reply({
              result: {
                supportedVersions: [modernRevision],
                capabilities: serverCapabilities,
                ...seatInstructions,
                _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
              },
            })
          : reply({ error: { code: -32601, message: "Method not found: server/discover" } });
      if (method === "initialize" && modern)
        return yield* reply({
          error: {
            code: -32022,
            message: "Unsupported protocol version",
            data: {
              requested: typeof params.protocolVersion === "string" ? params.protocolVersion : "",
              supported: [modernRevision],
            },
          },
        });
      if (method === "initialize") {
        const session = randomUUID();
        const declared = params.capabilities;
        sessions.set(session, {
          token,
          ui:
            Predicate.isReadonlyObject(declared) &&
            Predicate.isReadonlyObject((declared as Record<string, unknown>).extensions) &&
            Predicate.isReadonlyObject(
              ((declared as Record<string, unknown>).extensions as Record<string, unknown>)[
                uiExtension
              ],
            ),
        });
        return yield* reply(
          {
            result: {
              protocolVersion: memberUpstreamProtocol,
              capabilities: {
                tools: { listChanged: false },
                resources: {},
                prompts: {},
                completions: {},
                logging: {},
                extensions: { "io.modelcontextprotocol/skills": {} },
              },
              serverInfo,
              ...((): { readonly instructions?: string } => {
                const chosen = options?.instructionsOf?.[seat.label as "many" | "few"];
                return chosen === null
                  ? {}
                  : { instructions: chosen ?? `Tools for the ${seat.label} member.` };
              })(),
            },
          },
          { "mcp-session-id": session },
        );
      }
      const requestMeta = Predicate.isReadonlyObject(params._meta)
        ? (params._meta as Record<string, unknown>)
        : {};
      const declaredMeta = requestMeta["io.modelcontextprotocol/clientCapabilities"];
      if (
        modern &&
        method !== undefined &&
        requestMeta["io.modelcontextprotocol/protocolVersion"] !== modernRevision
      )
        return yield* reply({
          error: {
            code: -32022,
            message: "Unsupported protocol version",
            data: { requested: memberUpstreamProtocol, supported: [modernRevision] },
          },
        });
      if (!modern && sessionHeader === null) return yield* plain(400, "Missing Mcp-Session-Id");
      const opened = modern
        ? {
            token,
            ui:
              Predicate.isReadonlyObject(declaredMeta) &&
              Predicate.isReadonlyObject((declaredMeta as Record<string, unknown>).extensions) &&
              Predicate.isReadonlyObject(
                ((declaredMeta as Record<string, unknown>).extensions as Record<string, unknown>)[
                  uiExtension
                ],
              ),
          }
        : sessions.get(sessionHeader ?? "");
      if (opened?.token !== token) return yield* plain(404, "Unknown session");
      const version = request.headers["mcp-protocol-version"];
      if (version !== undefined && version !== speaks)
        return yield* plain(400, `Unsupported MCP-Protocol-Version ${version}`);
      if (method === undefined && id !== undefined) {
        const answered = waiting.get(String(id));
        if (answered !== undefined) {
          waiting.delete(String(id));
          yield* Deferred.succeed(answered, {
            ...(message.value.result === undefined ? {} : { result: message.value.result }),
            ...(message.value.error === undefined ? {} : { error: message.value.error }),
          });
        }
        return yield* Effect.as(record(202), HttpServerResponse.empty({ status: 202 }));
      }
      if (id === undefined)
        return yield* Effect.as(record(202), HttpServerResponse.empty({ status: 202 }));
      const listedTools = [
        ...seat.tools,
        ...(opened.ui ? boardTools(seat.area) : []),
        ...(options?.extras === true ? extraTools : []),
        ...(options?.hintTools === true ? hintTools : []),
      ].map((tool, index) =>
        options?.icons === true && index === 0 ? { ...tool, icons: [upstreamIcon] } : tool,
      );
      const argumentsOf = Predicate.isReadonlyObject(params.arguments)
        ? (params.arguments as Readonly<Record<string, unknown>>)
        : {};
      switch (method) {
        case "ping":
          return yield* reply({ result: {} });
        case "tools/list": {
          if (yield* Ref.get(holdingLists)) {
            yield* record(202);
            return yield* Effect.never;
          }
          if ((yield* Ref.get(echoingRefusalFor)) === token)
            return yield* reply({
              error: {
                code: -32603,
                message: `The stand-in refuses to list its tools for the key Bearer ${token}`,
              },
            });
          if (yield* Ref.get(refusingLists))
            return yield* reply({
              error: { code: -32603, message: "The stand-in refuses to list its tools" },
            });
          if (options?.listDelayMs !== undefined) yield* Effect.sleep(options.listDelayMs);
          const offset = typeof params.cursor === "string" ? Number(params.cursor) : 0;
          const end = pageSize === undefined ? listedTools.length : offset + pageSize;
          return yield* reply({
            result: {
              tools: listedTools.slice(offset, end),
              ...(end < listedTools.length ? { nextCursor: String(end) } : {}),
            },
          });
        }
        case "tools/call": {
          const tool = listedTools.find((candidate) => candidate.name === params.name);
          if (tool === undefined)
            return yield* reply({
              error: { code: -32602, message: `Unknown tool: ${String(params.name)}` },
            });
          if (tool.name === slowToolName) {
            yield* record(200);
            const meta = Predicate.isReadonlyObject(params._meta)
              ? (params._meta as Record<string, unknown>)
              : {};
            const progressToken = meta.progressToken;
            const progress =
              progressToken === undefined
                ? []
                : Array.from({ length: options?.progressSteps ?? 2 }, (_, index) => index + 1).map(
                    (step) => ({
                      jsonrpc: "2.0",
                      method: "notifications/progress",
                      params: {
                        progressToken,
                        progress: step,
                        total: options?.progressSteps ?? 2,
                        message: `step ${step} of ${options?.progressSteps ?? 2}`,
                      },
                    }),
                  );
            const outcome = { member: seat.label, tool: tool.name, progressed: progress.length };
            const flood = Array.from({ length: options?.floodNotifications ?? 0 }, (_, index) => ({
              jsonrpc: "2.0",
              method: "notifications/message",
              params: { level: "info", logger: "member-upstream", data: `flood ${index}` },
            }));
            return sse(
              Stream.make(
                ...progress,
                ...flood,
                {
                  jsonrpc: "2.0",
                  method: "notifications/message",
                  params: {
                    level: "info",
                    logger: "member-upstream",
                    data: `report for ${seat.label}`,
                  },
                },
                {
                  jsonrpc: "2.0",
                  id,
                  result: {
                    content: [{ type: "text", text: JSON.stringify(outcome) }],
                    structuredContent: outcome,
                  },
                },
              ),
            );
          }
          if (tool.name === askingToolName && modern) {
            const responses = Predicate.isReadonlyObject(params.inputResponses)
              ? (params.inputResponses as Record<string, unknown>)
              : undefined;
            if (params.requestState === undefined || responses === undefined)
              return yield* reply({
                result: {
                  resultType: "input_required",
                  inputRequests: {
                    confirm: {
                      method: "elicitation/create",
                      params: {
                        mode: "form",
                        message: `Archive it for ${seat.label}?`,
                        requestedSchema: {
                          type: "object",
                          properties: { confirm: { type: "boolean" } },
                          required: ["confirm"],
                        },
                      },
                    },
                  },
                  requestState: `state-for-${seat.label}`,
                },
              });
            return yield* reply({
              result: {
                structuredContent: {
                  member: seat.label,
                  state: params.requestState,
                  answered: responses.confirm ?? null,
                },
                content: [{ type: "text", text: "answered" }],
              },
            });
          }
          if (tool.name === askingToolName) {
            yield* record(200);
            const asking = `elicit-${randomUUID()}`;
            const answer = yield* Deferred.make<{
              readonly result?: unknown;
              readonly error?: unknown;
            }>();
            waiting.set(asking, answer);
            const decided = Deferred.await(answer).pipe(
              Effect.timeoutOption("5 seconds"),
              Effect.map((reply) => {
                const outcome = Option.isNone(reply)
                  ? { member: seat.label, elicitation: "no-answer" }
                  : reply.value.error !== undefined
                    ? { member: seat.label, elicitation: "refused", error: reply.value.error }
                    : { member: seat.label, elicitation: "answered", answer: reply.value.result };
                return {
                  jsonrpc: "2.0",
                  id,
                  result: {
                    content: [{ type: "text", text: JSON.stringify(outcome) }],
                    structuredContent: outcome,
                  },
                };
              }),
            );
            return sse(
              Stream.concat(
                Stream.make({
                  jsonrpc: "2.0",
                  id: asking,
                  method: "elicitation/create",
                  params: {
                    message: `Archive everything for ${seat.label}?`,
                    requestedSchema: {
                      type: "object",
                      properties: { confirm: { type: "boolean" } },
                      required: ["confirm"],
                    },
                  },
                }),
                Stream.fromEffect(decided),
              ),
            );
          }
          const outcome = {
            member: seat.label,
            tool: tool.name,
            arguments: params.arguments ?? {},
          };
          return yield* reply({
            result: {
              content: [{ type: "text", text: JSON.stringify(outcome) }],
              structuredContent: outcome,
            },
          });
        }
        case "skills/list":
          return yield* reply({ result: { skills: [skillEntry(seat.skill)] } });
        case "skills/get":
          return yield* params.uri === skillUri(seat.skill)
            ? reply({ result: { skill: skillEntry(seat.skill) } })
            : reply({ error: { code: -32602, message: `Unknown skill: ${String(params.uri)}` } });
        case "resources/list":
          return yield* reply({
            result: {
              resources: [
                { uri: notesUri(seat.area), name: `${seat.area}-notes`, mimeType: "text/plain" },
                {
                  uri: boardUri(seat.area),
                  name: `${seat.area}-board`,
                  mimeType: mcpAppMimeType,
                  _meta: boardMeta,
                },
              ],
            },
          });
        case "resources/templates/list":
          return yield* reply({
            result: {
              resourceTemplates: [
                {
                  uriTemplate: noteTemplate(seat.area),
                  name: `${seat.area}-note`,
                  mimeType: "text/plain",
                },
              ],
            },
          });
        case "prompts/list":
          return yield* reply({
            result: {
              prompts: [
                {
                  name: summaryPromptName(seat.area),
                  description: `Summarise a ${seat.area} topic`,
                  arguments: [{ name: "topic", description: "What to summarise", required: true }],
                },
              ],
            },
          });
        case "prompts/get": {
          const topic = argumentsOf.topic;
          if (params.name !== summaryPromptName(seat.area))
            return yield* reply({
              error: { code: -32602, message: `Unknown prompt: ${String(params.name)}` },
            });
          if (typeof topic !== "string")
            return yield* reply({ error: { code: -32602, message: "topic is required" } });
          return yield* reply({
            result: {
              description: `Summarise a ${seat.area} topic`,
              messages: [
                {
                  role: "user",
                  content: { type: "text", text: `Summarise the ${topic} for ${seat.label}` },
                },
              ],
            },
          });
        }
        case "completion/complete": {
          const ref = Predicate.isReadonlyObject(params.ref)
            ? (params.ref as Record<string, unknown>)
            : {};
          const argument = Predicate.isReadonlyObject(params.argument)
            ? (params.argument as Record<string, unknown>)
            : {};
          if (ref.type !== "ref/prompt" || ref.name !== summaryPromptName(seat.area))
            return yield* reply({
              error: { code: -32602, message: `Unknown completion target: ${String(ref.name)}` },
            });
          const typed = typeof argument.value === "string" ? argument.value : "";
          const values = seat.topics.filter((topic) => topic.startsWith(typed));
          return yield* reply({
            result: { completion: { values, total: values.length, hasMore: false } },
          });
        }
        case "resources/read":
          if (params.uri === notesUri(seat.area))
            return yield* reply({
              result: {
                contents: [
                  {
                    uri: notesUri(seat.area),
                    mimeType: "text/plain",
                    text: `Notes of ${seat.label}`,
                  },
                ],
              },
            });
          if (typeof params.uri === "string" && params.uri.startsWith(`${notesUri(seat.area)}/`))
            return yield* reply({
              result: {
                contents: [
                  {
                    uri: params.uri,
                    mimeType: "text/plain",
                    text: `Note ${params.uri.slice(notesUri(seat.area).length + 1)} of ${seat.label}`,
                  },
                ],
              },
            });
          if (params.uri === boardUri(seat.area))
            return yield* reply({
              result: {
                contents: [
                  {
                    uri: boardUri(seat.area),
                    mimeType: mcpAppMimeType,
                    text: boardHtml(seat.area, seat.label),
                    _meta: boardMeta,
                  },
                ],
              },
            });
          return yield* params.uri === skillUri(seat.skill)
            ? reply({
                result: {
                  contents: [
                    {
                      uri: skillUri(seat.skill),
                      mimeType: "text/markdown",
                      text: skillFile(seat.skill),
                    },
                  ],
                },
              })
            : reply({
                error: { code: -32002, message: `Unknown resource: ${String(params.uri)}` },
              });
        default:
          return yield* reply({
            error: { code: -32601, message: `Method not found: ${String(method)}` },
          });
      }
    }).pipe(Effect.orDie);

    const movedHits = yield* Ref.make(0);
    const movedHandle = Effect.as(
      Ref.update(movedHits, (count) => count + 1),
      HttpServerResponse.empty({ status: 308, headers: { location: "/mcp" } }),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(
        Layer.mergeAll(
          HttpRouter.add("*", "/old-mcp", movedHandle),
          HttpRouter.add("POST", "/mcp", handle),
          HttpRouter.add("GET", "/mcp", handle),
          HttpRouter.add("DELETE", "/mcp", handle),
        ),
        { disableLogger: true, disableListenLog: true },
      ).pipe(
        Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
      ),
    );
    const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
    if (!("port" in server.address))
      return yield* Effect.die("The member MCP stand-in requires a TCP listener");
    const changeTools = (
      member: UpstreamMember,
      change: (tools: ReadonlyArray<UpstreamTool>) => ReadonlyArray<UpstreamTool>,
    ) =>
      Ref.update(seats, (all) => {
        const seat = all.get(member.token);
        if (seat === undefined) return all;
        const next = new Map(all);
        next.set(member.token, { ...seat, tools: change(seat.tools) });
        return next;
      });
    return {
      url: `http://127.0.0.1:${server.address.port}/${options?.moved === true ? "old-mcp" : "mcp"}`,
      movedHits: Ref.get(movedHits),
      many,
      few,
      answerAs: (mode: UpstreamAnswer) => Ref.set(answerMode, mode),
      speak: (revision: UpstreamRevision) => Ref.set(speaking, revision),
      goDown: (isDown: boolean) => Ref.set(down, isDown),
      refuseLists: (refusing: boolean) => Ref.set(refusingLists, refusing),
      refuseListsEchoingKey: (member: UpstreamMember | null) =>
        Ref.set(echoingRefusalFor, member?.token ?? null),
      refuseAuth: (refusing: boolean) => Ref.set(refusingAuth, refusing),
      holdLists: (holding: boolean) => Ref.set(holdingLists, holding),
      addTool: (member: UpstreamMember, tool: UpstreamTool) =>
        changeTools(member, (tools) => [...tools.filter((kept) => kept.name !== tool.name), tool]),
      removeTool: (member: UpstreamMember, name: string) =>
        changeTools(member, (tools) => tools.filter((kept) => kept.name !== name)),
      toolNames: (member: UpstreamMember) =>
        Effect.map(Ref.get(seats), (all) =>
          (all.get(member.token)?.tools ?? []).map((tool) => tool.name),
        ),
      received: Ref.get(received),
      forget: Ref.set(received, []),
    };
  });

export type MemberMcpUpstream = Effect.Success<ReturnType<typeof memberMcpUpstream>>;

export type UpstreamNegotiation = "legacy" | "auto";

export interface UpstreamClientOptions {
  readonly negotiation?: UpstreamNegotiation | undefined;
  readonly ui?: boolean | undefined;
  readonly answer?: Readonly<Record<string, unknown>> | undefined;
}

export const upstreamClient = (
  upstream: MemberMcpUpstream,
  member: UpstreamMember,
  options: UpstreamClientOptions = {},
) =>
  Effect.gen(function* () {
    const logs: Array<string> = [];
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const opened = new Client(
          { name: "member-upstream-check", version: "1" },
          {
            versionNegotiation: { mode: options.negotiation ?? "legacy" },
            capabilities: {
              ...(options.ui === true
                ? { extensions: { [uiExtension]: { mimeTypes: [mcpAppMimeType] } } }
                : {}),
              ...(options.answer === undefined ? {} : { elicitation: {} }),
            },
          },
        );
        const answer = options.answer;
        if (answer !== undefined)
          opened.setRequestHandler("elicitation/create", () =>
            Promise.resolve({
              action: "accept" as const,
              content: answer as Record<string, string | number | boolean>,
            }),
          );
        opened.setNotificationHandler("notifications/message", (notification) => {
          logs.push(String(notification.params.data));
        });
        return opened;
      }),
      (opened) =>
        driver("close the stand-in's MCP client", () => opened.close()).pipe(Effect.orDie),
    );
    const transport = new StreamableHTTPClientTransport(new URL(upstream.url), {
      requestInit: { headers: { authorization: `Bearer ${member.token}` } },
    });
    yield* driver("connect to the member MCP stand-in", () => client.connect(transport));
    const skills = new SkillsClient(client);
    const use = <A>(
      operation: string,
      action: (mcp: Client, skillsOf: SkillsClient) => Promise<A>,
    ) => driver(operation, () => action(client, skills));
    const allTools = Effect.gen(function* () {
      const names: Array<string> = [];
      let cursor: string | undefined = undefined;
      do {
        const page: {
          readonly tools: ReadonlyArray<{ readonly name: string }>;
          readonly nextCursor?: string | undefined;
        } = yield* use("list the stand-in's tools", (mcp) =>
          mcp.listTools(cursor === undefined ? undefined : { cursor }),
        );
        names.push(...page.tools.map((tool) => tool.name));
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return names;
    });
    const progressOf = (name: string) =>
      Effect.gen(function* () {
        const steps: Array<number> = [];
        const result = yield* use(`call ${name}, watching its progress`, (mcp) =>
          mcp.callTool(
            { name, arguments: {} },
            { onprogress: (progress) => steps.push(progress.progress) },
          ),
        );
        return { result, steps };
      });
    return {
      use,
      allTools,
      progressOf,
      logs,
      revision: client.getNegotiatedProtocolVersion(),
      instructions: client.getInstructions(),
    };
  });

export interface RawAnswer {
  readonly status: number;
  readonly type: string;
  readonly session: string | null;
  readonly challenge: string | null;
  readonly text: string;
}

const rawAnswer = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.map(response.text, (text): RawAnswer => ({
    status: response.status,
    type: response.headers["content-type"] ?? "",
    session: response.headers["mcp-session-id"] ?? null,
    challenge: response.headers["www-authenticate"] ?? null,
    text,
  }));

export const upstreamRaw = (upstream: MemberMcpUpstream) => {
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    Effect.flatMap(HttpClient.HttpClient, (http) => http.execute(request)).pipe(
      Effect.flatMap(rawAnswer),
      Effect.provide(FetchHttpClient.layer),
      Effect.orDie,
    );
  const post = (message: object, headers: Record<string, string>) =>
    send(
      HttpClientRequest.post(upstream.url).pipe(
        HttpClientRequest.setHeaders({ accept: "application/json, text/event-stream", ...headers }),
        HttpClientRequest.bodyText(
          JSON.stringify({ jsonrpc: "2.0", ...message }),
          "application/json",
        ),
      ),
    );
  const bearer = (member: UpstreamMember) => ({ authorization: `Bearer ${member.token}` });
  return {
    post,
    initialize: (member: UpstreamMember) =>
      post(
        {
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: memberUpstreamProtocol,
            capabilities: {},
            clientInfo: { name: "raw", version: "1" },
          },
        },
        bearer(member),
      ),
    list: (member: UpstreamMember, session: string, extra: Record<string, string> = {}) =>
      post(
        { id: 2, method: "tools/list" },
        {
          ...bearer(member),
          "mcp-session-id": session,
          "mcp-protocol-version": memberUpstreamProtocol,
          ...extra,
        },
      ),
    close: (member: UpstreamMember, session: string) =>
      send(
        HttpClientRequest.make("DELETE")(upstream.url).pipe(
          HttpClientRequest.setHeaders({ ...bearer(member), "mcp-session-id": session }),
        ),
      ),
  };
};

export const redirectSink = Effect.gen(function* () {
  const received = yield* Ref.make<ReadonlyArray<Readonly<Record<string, string>>>>([]);
  const handle = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* Ref.update(received, (all) => [...all, { ...request.headers }]);
    return HttpServerResponse.text("sink", { status: 200 });
  });
  const services = yield* Layer.build(
    HttpRouter.serve(Layer.mergeAll(HttpRouter.add("*", "/*", handle)), {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }))),
  );
  const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
  if (!("port" in server.address))
    return yield* Effect.die("The redirect sink requires a TCP listener");
  return { url: `http://127.0.0.1:${server.address.port}/elsewhere`, received: Ref.get(received) };
});
