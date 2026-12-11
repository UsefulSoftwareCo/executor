import { type Effect, Schema } from "effect";

export const SESSION_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_CALL_TIMEOUT_MS = 45_000;
export const PICKUP_TIMEOUT_MS = 30_000;
export const SLOW_CALL_TIMEOUT_MS = 120_000;
export const WAIT_LIMIT_MS = 120_000;
export const CALL_SLACK_MS = 5_000;
export const MAX_RESULT_JSON_BYTES = 6 * 1024 * 1024;
export const MAX_RESULT_ENVELOPE_OVERHEAD_BYTES = 4096;
export const MAX_SESSION_BODY_BYTES = 128 * 1024;
export const MAX_CAPABILITIES_BODY_BYTES = 64 * 1024;
export const MAX_MCP_BODY_BYTES = 1024 * 1024;
export const JOB_ID_HEADER = "x-executor-job-id";
export const DEFAULT_MAX_SESSIONS_PER_CREDENTIAL = 16;
export const DEFAULT_MAX_PENDING_PER_SESSION = 32;
export const DEFAULT_CONNECTION = "desktop";
export const MCP_VERSION = "2025-06-18";
export const MCP_VERSIONS: ReadonlySet<string> = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);

export const BridgePrincipal = Schema.Struct({
  userId: Schema.String,
  organizationId: Schema.optionalKey(Schema.String),
});
export type BridgePrincipal = typeof BridgePrincipal.Type;

export const BridgeCaller = Schema.Struct({
  name: Schema.String,
  version: Schema.optionalKey(Schema.String),
  principal: Schema.optionalKey(Schema.String),
});
export type BridgeCaller = typeof BridgeCaller.Type;

export const PublicSession = Schema.Struct({
  sessionId: Schema.String,
  kind: Schema.String,
  transport: Schema.String,
  createdAt: Schema.Number,
  lastSeenAt: Schema.Number,
  pending: Schema.Number,
  inflight: Schema.Number,
  client: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  capabilities: Schema.optionalKey(Schema.Unknown),
  connection: Schema.String,
  address: Schema.String,
  browser: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
});
export type PublicSession = typeof PublicSession.Type;

export interface DisconnectedInstanceRecord {
  readonly key: string;
  readonly credentialKey: string;
  readonly disconnectedAt: number;
}

export interface DisconnectedInstanceStore {
  readonly load: () => ReadonlyArray<DisconnectedInstanceRecord>;
  readonly save: (records: ReadonlyArray<DisconnectedInstanceRecord>) => void;
}

export interface BrowserBridgeConfig {
  readonly sessionTtlMs?: number;
  readonly pickupTimeoutMs?: number;
  readonly maxResultJsonBytes?: number;
  readonly maxSessionsPerCredential?: number;
  readonly maxPendingPerSession?: number;
  readonly unauthorizedMessage?: string;
  readonly allowedOrigins?: ReadonlyArray<string>;
  readonly publicOrigin?: string;
  readonly blockedOrigins?: ReadonlyArray<string>;
  readonly disconnectedStore?: DisconnectedInstanceStore;
  readonly isAnotherBrowserRefreshing?: (
    principal: BridgePrincipal,
    instanceId: string | undefined,
    now: number,
  ) => boolean;
  readonly onSessionOpened?: (principal: BridgePrincipal) => Effect.Effect<void>;
}

export interface BrowserToolCallInput {
  readonly principal: BridgePrincipal;
  readonly tool: string;
  readonly args?: Record<string, unknown>;
  readonly sessionId?: string;
  readonly connection?: string;
  readonly timeoutMs?: number;
  readonly caller?: BridgeCaller;
}

export type BrowserToolCallOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string };

export const browserCallTimeoutMs = (tool: string, args?: Record<string, unknown>): number => {
  if (tool === "wait") {
    const requested = args?.timeoutMs;
    const budget = typeof requested === "number" && Number.isFinite(requested) ? requested : 10_000;
    return Math.min(WAIT_LIMIT_MS, Math.max(100, budget)) + CALL_SLACK_MS;
  }
  if (tool === "navigate" || tool === "tabs.open" || tool === "pdf" || tool === "screenshot") {
    return SLOW_CALL_TIMEOUT_MS;
  }
  return DEFAULT_CALL_TIMEOUT_MS;
};

export const sameOriginBrowserMutation = (
  request: Request,
  allowedOrigins?: ReadonlyArray<string>,
): boolean => {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const allowed =
      allowedOrigins !== undefined && allowedOrigins.length > 0
        ? allowedOrigins
        : [new URL(request.url).origin];
    if (!allowed.includes(origin)) {
      return false;
    }
  }
  return true;
};

export const toolAddress = (connectionName: string): string =>
  `tools.browser.user.${connectionName}`;

const str = { type: "string" } as const;
const num = { type: "number" } as const;
const bool = { type: "boolean" } as const;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
const READ_OR_CLEAR_HINT = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;
const NAVIGATE_HINT = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} as const;
const MUTATING_HINT = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
} as const;

export const AGENT_TOOLS = [
  {
    name: "session.status",
    description: "Read what this browser currently allows.",
    annotations: READ_ONLY,
  },
  {
    name: "session.stop",
    description: "End the timed control session.",
    annotations: NAVIGATE_HINT,
  },
  {
    name: "ping",
    description: "Check that this browser is connected.",
    annotations: READ_ONLY,
  },
  {
    name: "tabs.list",
    description: "List the tabs this browser lets agents use.",
    annotations: READ_ONLY,
  },
  {
    name: "tabs.open",
    description: "Open a page in the agent tab group.",
    input: { url: str, active: bool },
    required: ["url"],
    annotations: NAVIGATE_HINT,
  },
  { name: "tabs.activate", description: "Switch to a tab.", annotations: NAVIGATE_HINT },
  {
    name: "tabs.close",
    description: "Close a specific tab (tabId is required).",
    required: ["tabId"],
    annotations: MUTATING_HINT,
  },
  {
    name: "navigate",
    description: "Go to a URL in a tab.",
    input: { url: str, newTab: bool, active: bool },
    required: ["url"],
    annotations: NAVIGATE_HINT,
  },
  { name: "back", description: "Go back in the tab's history.", annotations: NAVIGATE_HINT },
  { name: "forward", description: "Go forward in the tab's history.", annotations: NAVIGATE_HINT },
  {
    name: "reload",
    description: "Reload the tab.",
    input: { bypassCache: bool },
    annotations: NAVIGATE_HINT,
  },
  {
    name: "snapshot",
    description: "Read the structure of the current page. maxNodes defaults to 200.",
    input: { maxNodes: num, includeHidden: bool },
    annotations: READ_ONLY,
  },
  {
    name: "find",
    description:
      "Find visible elements by selector, text, or role. Pass exact: true for exact text matches or includeHidden: true to include hidden elements.",
    input: { text: str, role: str, selector: str, exact: bool, limit: num, includeHidden: bool },
    annotations: READ_ONLY,
  },
  {
    name: "wait",
    description:
      "Wait for a URL substring or element. With only a URL, hidden or gone waits until it stops matching. With both conditions, the URL must match. timeoutMs is at most 120000.",
    input: {
      timeoutMs: num,
      url: str,
      selector: str,
      text: str,
      role: str,
      state: { type: "string", enum: ["visible", "hidden", "gone"] },
    },
    annotations: READ_ONLY,
  },
  {
    name: "click",
    description:
      "Click by selector, current snapshot nodeIndex, or a pair of viewport coordinates.",
    input: { selector: str, x: num, y: num, nodeIndex: num, frameId: num },
    annotations: MUTATING_HINT,
  },
  {
    name: "dblclick",
    description: "Double-click an element.",
    input: { selector: str, x: num, y: num, nodeIndex: num, frameId: num },
    annotations: MUTATING_HINT,
  },
  {
    name: "hover",
    description: "Hover an element.",
    input: { selector: str, x: num, y: num, nodeIndex: num, frameId: num },
    annotations: NAVIGATE_HINT,
  },
  {
    name: "focus",
    description: "Focus an element.",
    input: { selector: str, nodeIndex: num, frameId: num },
    annotations: NAVIGATE_HINT,
  },
  {
    name: "type",
    description:
      "Type into a selector, a current snapshot node, or the focused editable field. Replaces existing text unless append is true.",
    input: { selector: str, text: str, submit: bool, append: bool, nodeIndex: num, frameId: num },
    required: ["text"],
    annotations: MUTATING_HINT,
  },
  {
    name: "press",
    description:
      "Press a key at the current focus or focus the specified target first. Native CDP input requires an active tab.",
    input: {
      key: str,
      selector: str,
      modifiers: {
        type: "array",
        items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] },
      },
      nodeIndex: num,
      frameId: num,
    },
    required: ["key"],
    annotations: MUTATING_HINT,
  },
  {
    name: "select",
    description: "Choose options in a select element by value or visible label.",
    input: {
      selector: str,
      values: { type: "array", items: { type: "string" } },
      nodeIndex: num,
      frameId: num,
    },
    required: ["values"],
    annotations: MUTATING_HINT,
  },
  {
    name: "check",
    description:
      "Set a checkbox or radio button. checked defaults to true. Fails if the requested state is not reached.",
    input: { selector: str, checked: bool, nodeIndex: num, frameId: num },
    annotations: MUTATING_HINT,
  },
  {
    name: "scroll",
    description: "Scroll the page or an element.",
    input: {
      selector: str,
      x: num,
      y: num,
      deltaX: num,
      deltaY: num,
      nodeIndex: num,
      frameId: num,
    },
    annotations: NAVIGATE_HINT,
  },
  {
    name: "screenshot",
    description:
      "Capture the current page. Supports format ('jpeg' or 'png') and quality (1-100); viewport captures default to JPEG and fullPage captures (with Developer tools on) default to PNG.",
    input: { fullPage: bool, format: { type: "string", enum: ["jpeg", "png"] }, quality: num },
    annotations: READ_ONLY,
  },
  {
    name: "upload",
    description:
      "Set files on a file input. Each file is a name plus base64 bytes (total MCP request capped at 1 MiB, roughly 750 KB of file data).",
    input: {
      selector: str,
      files: {
        type: "array",
        items: {
          type: "object",
          properties: { name: str, dataBase64: str, mimeType: str },
          required: ["name", "dataBase64"],
        },
      },
      nodeIndex: num,
      frameId: num,
    },
    required: ["files"],
    annotations: MUTATING_HINT,
  },
  {
    name: "downloads.list",
    description: "List recent downloads.",
    input: { limit: num, state: str },
    annotations: READ_ONLY,
  },
  {
    name: "dialog.handle",
    description: "Accept or dismiss the open JavaScript dialog. Developer tools must be on.",
    input: { accept: bool, promptText: str },
    annotations: MUTATING_HINT,
  },
  {
    name: "console.list",
    description:
      "Read console messages (pass clear: true to empty the tab buffer). Accepts 'warn' as an alias for 'warning'. Developer tools must be on.",
    input: {
      level: {
        type: "string",
        enum: [
          "all",
          "log",
          "info",
          "warn",
          "warning",
          "error",
          "debug",
          "assert",
          "trace",
          "verbose",
        ],
      },
      limit: num,
      clear: bool,
    },
    annotations: READ_OR_CLEAR_HINT,
  },
  {
    name: "network.list",
    description:
      "Read recent network requests with query strings and fragments redacted (origin and path only; limit defaults to 100, max 500; pass clear: true to empty the tab buffer). Developer tools must be on.",
    input: { filter: str, limit: num, clear: bool },
    annotations: READ_OR_CLEAR_HINT,
  },
  {
    name: "evaluate",
    description:
      "Evaluate JavaScript in the current page (supports top-level await). Developer tools must be on. awaitPromise defaults to true.",
    input: { expression: { type: "string" }, awaitPromise: { type: "boolean" } },
    required: ["expression"],
    annotations: MUTATING_HINT,
  },
  {
    name: "pdf",
    description:
      "Print the page to PDF (printBackground defaults to true). Developer tools must be on.",
    input: { landscape: bool, printBackground: bool },
    annotations: READ_ONLY,
  },
  {
    name: "viewport.set",
    description:
      "Set the page viewport (1-8192 px, optional mobile flag), or pass reset: true to restore the window size. Developer tools must be on.",
    input: { width: num, height: num, deviceScaleFactor: num, mobile: bool, reset: bool },
    annotations: NAVIGATE_HINT,
  },
] as const;
