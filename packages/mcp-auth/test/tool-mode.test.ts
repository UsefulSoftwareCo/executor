import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { clientFamilyOfName, type ClientFamily } from "@executor-js/mcp/tool-mode";
import { Arbitrary, Effect, Schema } from "effect";
import {
  ApprovalMode,
  ConnectionId,
  ToolMode,
  chosenToolMode,
  defaultToolMode,
  grantTarget,
  grantToolMode,
  mcpResource,
  mcpResourceMetadataUrl,
  namedToolMode,
  recordedTarget,
  requestedMcpAddress,
  singleResourceOrigin,
  withConnectionToolMode,
  type GrantTarget,
} from "../src/index.ts";
import declarations from "./tool-mode.verifies.ts";

const origin = "https://executor.test";
const origins = singleResourceOrigin(origin);

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const toolModes = ToolMode.literals;
const connections = [undefined, ConnectionId.make("team"), ConnectionId.make("a_b-9")] as const;
const recordedModes = [null, ...toolModes] as const;
const connectionModes = [null, undefined, ...toolModes] as const;

const mcpUrl = (query: ReadonlyArray<readonly [string, string]>) => {
  const url = new URL("/mcp", origin);
  for (const [key, value] of query) url.searchParams.append(key, value);
  return url;
};

tests(declarations, {
  "url-tool-mode-is-not-an-oauth-address": property(
    {
      mode: ApprovalMode,
      namesMode: Schema.Boolean,
      connection: choose(connections),
      toolMode: ToolMode,
      first: Schema.Boolean,
      invalid: choose(["", "OPTIMIZED", "all_tools", "per app", "none", "optimized "]),
    },
    ({ mode, namesMode, connection, toolMode, first, invalid }) =>
      Effect.sync(() => {
        const base: Array<readonly [string, string]> = [
          ...(connection === undefined ? [] : [["connection", connection] as const]),
          ...(namesMode ? [["elicitation_mode", mode] as const] : []),
        ];
        const withTool = (value: string) =>
          mcpUrl(first ? [["tool_mode", value], ...base] : [...base, ["tool_mode", value]]);
        const plain = requestedMcpAddress(mcpUrl(base));
        expect(plain).toBeDefined();
        if (plain === undefined) return;
        const named = withTool(toolMode);

        expect(requestedMcpAddress(named)).toEqual(plain);
        expect(namedToolMode(named)).toBe(toolMode);
        expect(namedToolMode(mcpUrl(base))).toBeUndefined();

        const resource = mcpResource(origin, plain);
        expect(resource).not.toContain("tool_mode");
        expect(mcpResourceMetadataUrl(origin, plain)).not.toContain("tool_mode");
        expect(grantTarget(origins, [resource])).toEqual({ kind: "mcp", ...plain });
        expect(grantTarget(origins, [named.href])).toBeUndefined();

        const twice = mcpUrl([...base, ["tool_mode", toolMode], ["tool_mode", toolMode]]);
        expect(requestedMcpAddress(twice)).toBeUndefined();
        expect(namedToolMode(twice)).toBeUndefined();

        const unknown = withTool(invalid);
        expect(requestedMcpAddress(unknown)).toBeUndefined();
        expect(namedToolMode(unknown)).toBeUndefined();
      }),
  ),
  "grant-record-then-connection-then-default": property(
    {
      mode: ApprovalMode,
      recordsMode: Schema.Boolean,
      connection: choose(connections),
      recorded: choose(recordedModes),
      ofConnection: choose(connectionModes),
      chosen: choose([undefined, ...toolModes]),
      later: ToolMode,
    },
    ({ mode, recordsMode, connection, recorded, ofConnection, chosen, later }) =>
      Effect.sync(() => {
        for (const kind of ["api", "desktop"] as const)
          expect(recordedTarget({ toolMode: recorded }, { kind })).toEqual(
            recorded == null ? { kind } : undefined,
          );
        expect(
          recordedTarget(
            { toolMode: recorded },
            { kind: "mcp", mode: "model", app: "retired-app" },
          ),
        ).toEqual(
          recorded == null ? { kind: "mcp", mode: "model", app: "retired-app" } : undefined,
        );

        const consented: GrantTarget =
          connection === undefined ? { kind: "mcp", mode } : { kind: "mcp", mode, connection };
        const target = recordedTarget(
          { mode: recordsMode ? mode : null, connection: connection ?? null, toolMode: recorded },
          consented,
        );
        expect(target).toEqual(recorded == null ? consented : { ...consented, toolMode: recorded });
        if (target === undefined) return;
        expect(grantToolMode(target)).toBe(recorded ?? defaultToolMode);
        expect(grantToolMode(withConnectionToolMode(target, ofConnection))).toBe(
          recorded ?? (connection === undefined ? undefined : ofConnection) ?? defaultToolMode,
        );

        const owner = connection === undefined ? undefined : { toolMode: ofConnection };
        const kept = chosenToolMode(chosen, owner);
        const signedIn: GrantTarget =
          kept === undefined ? consented : { ...consented, toolMode: kept };
        const atSignIn = (connection === undefined ? undefined : ofConnection) ?? defaultToolMode;
        expect(grantToolMode(withConnectionToolMode(signedIn, ofConnection))).toBe(
          chosen ?? atSignIn,
        );
        const follows = connection !== undefined && (chosen === undefined || chosen === atSignIn);
        expect(kept === undefined).toBe(chosen === undefined || follows);
        expect(grantToolMode(withConnectionToolMode(signedIn, later))).toBe(
          follows ? later : (chosen ?? defaultToolMode),
        );
      }),
  ),
  "client-family-of-name": property(
    {
      named: choose<readonly [string, ClientFamily]>([
        ["Executor CLI", "executor-cli"],
        ["executor-cli", "executor-cli"],
        ["Claude Code", "claude-code"],
        ["claude-code (mcp-remote)", "claude-code"],
        ["Claude Desktop", "claude-desktop"],
        ["Claude", "claude-ai"],
        ["claude.ai", "claude-ai"],
        ["Codex", "codex"],
        ["ChatGPT", "chatgpt"],
        ["Antigravity", "antigravity"],
        ["Google Antigravity", "antigravity"],
        ["agy", "antigravity"],
        ["Cursor", "cursor"],
        ["Visual Studio Code", "vscode"],
        ["VS Code", "vscode"],
        ["Windsurf", "windsurf"],
        ["Codeium", "windsurf"],
        ["Zed", "other"],
        ["agyle", "other"],
        ["", "other"],
      ]),
      upper: Schema.Boolean,
    },
    ({ named: [name, family], upper }) =>
      Effect.sync(() => {
        expect(clientFamilyOfName(upper ? name.toUpperCase() : name)).toBe(family);
      }),
  ),
});
