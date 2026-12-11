import { Context, type Effect } from "effect";
import type {
  BridgeCaller,
  BridgePrincipal,
  BrowserToolCallInput,
  BrowserToolCallOutcome,
  PublicSession,
} from "./protocol.ts";

export interface BridgeAuthRefusal {
  readonly status: 401 | 403;
  readonly code: "unauthorized" | "limited_grant" | "forbidden";
  readonly error: string;
}

export interface BridgeAuth {
  readonly principal: BridgePrincipal | null;
  readonly unavailable?: boolean;
  readonly refusal?: BridgeAuthRefusal;
}

export interface BridgePushJob {
  readonly id: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly caller?: BridgeCaller;
}

export interface BridgePushHandlers {
  readonly sendJob: (job: BridgePushJob) => boolean;
  readonly onClose?: (code: number, reason: string) => void;
}

export const PUSH_CLOSE_DISCONNECTED = 4100;
export const PUSH_CLOSE_NORMAL = 4000;
export const PUSH_CLOSE_CREDENTIAL_REVOKED = 4003;

export interface BrowserSessionSnapshot {
  readonly sessionId: string;
  readonly principal: BridgePrincipal;
  readonly connection: string;
  readonly browser?: string;
  readonly label?: string;
  readonly instanceId?: string;
  readonly capabilities?: unknown;
  readonly connectedAt: number;
  readonly lastSeenAt: number;
}

export interface BrowserBridgeService {
  readonly handle: (
    request: Request,
    principal: BridgePrincipal | null,
    refusal?: BridgeAuthRefusal,
  ) => Effect.Effect<Response>;
  readonly listPublic: (principal: BridgePrincipal) => Effect.Effect<ReadonlyArray<PublicSession>>;
  readonly callTool: (input: BrowserToolCallInput) => Effect.Effect<BrowserToolCallOutcome>;
  readonly closeSession: (principal: BridgePrincipal, sessionId: string) => Effect.Effect<boolean>;
  readonly closeAll: (reason?: string) => Effect.Effect<void>;
  readonly bindPush: (
    sessionId: string,
    principal: BridgePrincipal,
    handlers: BridgePushHandlers,
  ) => Effect.Effect<boolean>;
  readonly beginPushRefresh: (
    sessionId: string,
    principal: BridgePrincipal,
  ) => Effect.Effect<boolean>;
  readonly unbindPush: (sessionId: string, principal: BridgePrincipal) => Effect.Effect<void>;
  readonly restoreSession: (snapshot: BrowserSessionSnapshot) => Effect.Effect<boolean>;
  readonly snapshotSession: (
    sessionId: string,
    principal: BridgePrincipal,
  ) => Effect.Effect<BrowserSessionSnapshot | undefined>;
  readonly updateCapabilities: (
    sessionId: string,
    principal: BridgePrincipal,
    capabilities: unknown,
  ) => Effect.Effect<boolean>;
  readonly touchSession: (
    sessionId: string,
    principal: BridgePrincipal,
    at: number,
  ) => Effect.Effect<void>;
  readonly hasInflight: (sessionId: string, principal: BridgePrincipal) => Effect.Effect<boolean>;
  readonly revokeSession: (
    principal: BridgePrincipal,
    sessionId: string,
    closeCode?: number,
    reason?: string,
  ) => Effect.Effect<boolean>;
}

export class BrowserBridge extends Context.Service<BrowserBridge, BrowserBridgeService>()(
  "@executor-js/browser-bridge/BrowserBridge",
) {}

export interface SyncBrowserBridge {
  readonly handle: (
    request: Request,
    principal: BridgePrincipal | null,
    signal?: AbortSignal,
    refusal?: BridgeAuthRefusal,
  ) => Promise<Response>;
  readonly listPublic: (principal: BridgePrincipal) => readonly PublicSession[];
  readonly callTool: (input: BrowserToolCallInput) => Promise<BrowserToolCallOutcome>;
}
