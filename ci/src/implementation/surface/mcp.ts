import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Predicate } from "effect";
import { HttpEffect, HttpServer } from "effect/http";
import { executorIntro } from "@executor-js/app-templates/executor";
import {
  BrowserMcpToolkit,
  defaultMcpLimits,
  McpToolkit,
  NativeMcpToolkit,
  ElicitationMode,
  makeMcp,
  type McpBackend,
} from "../../../../packages/mcp/src/index.ts";
import type { Json, JsonObject, SurfaceFile } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { oneLine, schemaLines, sortLines } from "./schema-lines.ts";

const unreachable = (method: string) =>
  Effect.die(`The MCP surface generator does not serve backend calls (${method})`);

const backend: McpBackend<Error> = {
  listSkills: () => unreachable("listSkills"),
  bundleSkills: () => unreachable("bundleSkills"),
  readSkill: () => unreachable("readSkill"),
  authorizeElicitation: () => unreachable("authorizeElicitation"),
  listApps: () => unreachable("listApps"),
  listAccounts: () => unreachable("listAccounts"),
  listTools: () => unreachable("listTools"),
  searchableTools: () => unreachable("searchableTools"),
  searchTools: () => unreachable("searchTools"),
  callTool: () => unreachable("callTool"),
  findEventSubscription: () => unreachable("findEventSubscription"),
  subscribeEvent: () => unreachable("subscribeEvent"),
  unsubscribeEvent: () => unreachable("unsubscribeEvent"),
  resumeInvocation: () => unreachable("resumeInvocation"),
  files: {
    stat: () => unreachable("files.stat"),
    read: () => unreachable("files.read"),
    organization: unreachable("files.organization"),
  },
};

const declaredTools = {
  model: Object.keys(McpToolkit.tools).length,
  automatic: Object.keys(McpToolkit.tools).length,
  native: Object.keys(NativeMcpToolkit.tools).length,
  browser: Object.keys(BrowserMcpToolkit.tools).length,
} satisfies Record<ElicitationMode, number>;

const protocolVersions = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"] as const;

const isObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const rpcResult = (text: string): JsonObject => {
  const payload = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice("data: ".length))
        .at(-1);
  if (payload === undefined) throw new Error(`The MCP server sent no JSON-RPC message: ${text}`);
  const message: Json = JSON.parse(payload);
  if (!isObject(message)) throw new Error(`The MCP server sent ${payload}`);
  if (isObject(message.error)) return { error: message.error };
  if (!isObject(message.result)) throw new Error(`The MCP server sent ${payload}`);
  return message.result;
};

type McpServices = Layer.Success<typeof mcpServices>;
const mcpServices = Layer.mergeAll(NodeServices.layer, HttpServer.layerServices);

const modeSurface = (mode: ElicitationMode) =>
  Effect.gen(function* () {
    const mcp = yield* makeMcp({
      backend,
      caller: Effect.succeed("surface"),
      mode: Effect.succeed(mode),
      toolMode: Effect.succeed("legacy"),
      instructions: executorIntro,
      limits: defaultMcpLimits,
      annotateSkillRead: () => Effect.void,
      browser: { url: () => Effect.succeed("https://executor.invalid/approve") },
    });
    const fetch = HttpEffect.toWebHandlerWith<McpServices, Effect.Services<typeof mcp.http>>(
      yield* Effect.context<McpServices>(),
    )(mcp.http);
    const post = (body: JsonObject, headers: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await fetch(
          new Request("http://executor.invalid/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              ...headers,
            },
            body: JSON.stringify(body),
          }),
        );
        return { session: response.headers.get("mcp-session-id"), text: await response.text() };
      });
    const clientInfo = { name: "surface", version: "1" };
    const sessions: Array<{ version: string; initialize: JsonObject; tools: JsonObject }> = [];
    for (const version of protocolVersions) {
      if (version === "2026-07-28") {
        const meta = {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": clientInfo,
        };
        const stateless = (id: number, method: string) =>
          post(
            { jsonrpc: "2.0", id, method, params: { _meta: meta } },
            { "mcp-protocol-version": version, "mcp-method": method },
          );
        const discovered = yield* stateless(1, "server/discover");
        const listed = yield* stateless(2, "tools/list");
        sessions.push({
          version,
          initialize: rpcResult(discovered.text),
          tools: rpcResult(listed.text),
        });
        continue;
      }
      const initialized = yield* post(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: version, capabilities: {}, clientInfo },
        },
        { "mcp-protocol-version": version },
      );
      const initialize = rpcResult(initialized.text);
      const negotiated = Predicate.isString(initialize.protocolVersion)
        ? initialize.protocolVersion
        : version;
      const headers: Record<string, string> = { "mcp-protocol-version": negotiated };
      if (initialized.session !== null) headers["mcp-session-id"] = initialized.session;
      const listed = yield* post(
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        headers,
      );
      sessions.push({ version, initialize, tools: rpcResult(listed.text) });
    }
    return { mode, sessions };
  });

const toolLines = (prefix: string, tools: Json | undefined) => {
  const lines: Array<string> = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!isObject(tool)) continue;
    const key = `${prefix}tool ${String(tool.name)}`;
    lines.push(`${key}`);
    if (Predicate.isString(tool.title)) lines.push(`${key}  title: ${oneLine(tool.title)}`);
    if (Predicate.isString(tool.description))
      tool.description
        .split("\n")
        .forEach((line, index) =>
          lines.push(`${key}  description ${String(index + 1).padStart(3, "0")}: ${line}`),
        );
    if (isObject(tool.annotations))
      for (const name of Object.keys(tool.annotations).sort())
        lines.push(`${key}  annotation ${name}: ${JSON.stringify(tool.annotations[name])}`);
    if (isObject(tool._meta))
      for (const name of Object.keys(tool._meta).sort())
        lines.push(`${key}  meta ${name}: ${JSON.stringify(tool._meta[name])}`);
    lines.push(...schemaLines(`${key}  input`, tool.inputSchema));
    if (tool.outputSchema !== undefined)
      lines.push(...schemaLines(`${key}  output`, tool.outputSchema));
  }
  return lines;
};

const sessionLines = (session: { version: string; initialize: JsonObject; tools: JsonObject }) => {
  const prefix = "";
  const lines: Array<string> = [];
  const { initialize } = session;
  if (isObject(initialize.error)) {
    lines.push(`${prefix}initialize fails: ${oneLine(JSON.stringify(initialize.error))}`);
    return lines;
  }
  if (initialize.protocolVersion !== undefined)
    lines.push(`${prefix}negotiated protocol ${JSON.stringify(initialize.protocolVersion)}`);
  const described = new Set(["protocolVersion", "serverInfo", "capabilities", "instructions"]);
  for (const name of Object.keys(initialize).sort())
    if (!described.has(name))
      lines.push(`${prefix}${name}: ${oneLine(JSON.stringify(initialize[name]))}`);
  if (isObject(initialize.serverInfo))
    for (const name of Object.keys(initialize.serverInfo).sort())
      lines.push(`${prefix}server ${name}: ${JSON.stringify(initialize.serverInfo[name])}`);
  if (isObject(initialize.capabilities))
    for (const name of Object.keys(initialize.capabilities).sort())
      lines.push(`${prefix}capability ${name}: ${JSON.stringify(initialize.capabilities[name])}`);
  if (Predicate.isString(initialize.instructions))
    initialize.instructions
      .split("\n")
      .forEach((line, index) =>
        lines.push(`${prefix}instructions ${String(index + 1).padStart(3, "0")}: ${line}`),
      );
  if (isObject(session.tools.error))
    lines.push(`${prefix}tools/list fails: ${oneLine(JSON.stringify(session.tools.error))}`);
  else lines.push(...toolLines(prefix, session.tools.tools));
  return lines;
};

type Served = { readonly mode: ElicitationMode; readonly version: string };

const sameSet = (left: ReadonlyArray<Served>, right: ReadonlyArray<Served>) =>
  left.length === right.length &&
  left.every((entry) =>
    right.some((other) => other.mode === entry.mode && other.version === entry.version),
  );

const describe = (holders: ReadonlyArray<Served>, serving: ReadonlyArray<Served>) => {
  const versions: ReadonlyArray<string> = protocolVersions.filter((version) =>
    holders.some((entry) => entry.version === version),
  );
  if (
    sameSet(
      holders,
      serving.filter((entry) => versions.includes(entry.version)),
    )
  )
    return `at ${versions.join(", ")}`;
  const modes = ElicitationMode.literals.filter((mode) =>
    holders.some((entry) => entry.mode === mode),
  );
  if (
    sameSet(
      holders,
      serving.filter((entry) => modes.includes(entry.mode)),
    )
  )
    return modes.join(", ");
  return modes
    .map((mode) => {
      const held = holders.filter((entry) => entry.mode === mode).map((entry) => entry.version);
      const all = serving.filter((entry) => entry.mode === mode).map((entry) => entry.version);
      return held.length === all.length ? mode : `${mode} at ${held.join(", ")}`;
    })
    .join("; ");
};

const qualifier = (holders: ReadonlyArray<Served>, serving: ReadonlyArray<Served>) => {
  if (sameSet(holders, serving)) return "";
  const only = `  [only ${describe(holders, serving)}]`;
  const missing = serving.filter(
    (entry) =>
      !holders.some((other) => other.mode === entry.mode && other.version === entry.version),
  );
  const outside = holders.some(
    (entry) =>
      !serving.some((other) => other.mode === entry.mode && other.version === entry.version),
  );
  if (missing.length === 0 || outside) return only;
  const not = `  [not ${describe(missing, serving)}]`;
  return not.length < only.length ? not : only;
};

export const mcpFiles = (): Promise<{ files: Array<SurfaceFile>; tools: ReadonlyArray<string> }> =>
  Effect.runPromise(
    Effect.forEach(ElicitationMode.literals, modeSurface).pipe(
      Effect.map((modes) => {
        const holders = new Map<string, Array<Served>>();
        const counts: Array<string> = [];
        for (const { mode, sessions } of modes)
          for (const session of sessions) {
            const tools = Array.isArray(session.tools.tools) ? session.tools.tools.length : 0;
            if (tools !== 0 && tools !== declaredTools[mode])
              throw new Error(
                `The ${mode} toolkit declares ${declaredTools[mode]} tools but tools/list at ${session.version} returned ${tools}`,
              );
            counts.push(`${mode} at ${session.version}: ${tools}`);
            for (const line of new Set(sessionLines(session))) {
              const entry = holders.get(line) ?? [];
              entry.push({ mode, version: session.version });
              holders.set(line, entry);
            }
          }
        const refused = modes.flatMap(({ mode, sessions }) =>
          sessions
            .filter((session) => isObject(session.initialize.error))
            .map((session) => `${mode} at ${session.version}`),
        );
        const serving = modes.flatMap(({ mode, sessions }) =>
          sessions
            .filter((session) => !isObject(session.initialize.error))
            .map((session) => ({ mode, version: session.version })),
        );
        const tools = new Set(
          modes.flatMap(({ sessions }) =>
            sessions.flatMap((session) =>
              (Array.isArray(session.tools.tools) ? session.tools.tools : []).flatMap((tool) =>
                isObject(tool) && Predicate.isString(tool.name) ? [tool.name] : [],
              ),
            ),
          ),
        );
        return {
          tools: [...tools],
          files: [
            textFile(
              "mcp/server.txt",
              [
                "What an MCP client receives from Executor's /mcp endpoint: server info, capabilities, instructions and tools.",
                "Every host (local, self-hosted, Cloud) serves this through packages/mcp makeMcp with the Executor intro as",
                "instructions; the host picks the approval mode (model, automatic, native, browser) from the caller's grant.",
                "Generated by `bun run surface` from initialize (server/discover at 2026-07-28) and tools/list requests in",
                `every mode at every protocol version (${protocolVersions.join(", ")}), through the real HTTP handler.`,
                `Refused at initialize: ${refused.join(", ")}; every other mode and version serves, and a line without`,
                "brackets holds in all of those. `[only …]` or `[not …]` names the modes or versions where it holds or does not.",
                `Tools listed: ${counts.join(", ")}.`,
              ],
              sortLines([...holders].map(([line, held]) => `${line}${qualifier(held, serving)}`)),
            ),
          ],
        };
      }),
      Effect.scoped,
      Effect.provide(mcpServices),
    ),
  );
