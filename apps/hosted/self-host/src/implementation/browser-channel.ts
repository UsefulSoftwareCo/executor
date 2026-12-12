import * as fs from "node:fs";
import * as path from "node:path";
import { browserBridgeRoutes } from "@executor-js/browser-bridge/effect";
import type {
  BridgePrincipal,
  DisconnectedInstanceRecord,
  DisconnectedInstanceStore,
} from "@executor-js/browser-bridge";
import {
  HOSTED_BROWSER_UNAUTHORIZED_MESSAGE,
  authenticateBrowserBearer,
  authenticateBrowserPage,
  browserChannelAuth,
  browserDashboard,
  dashboardBrowserPrincipal,
  isBrowserMcpRequest,
  normalizeChannelAuth,
  presentedBearerSettlesThePage,
} from "@executor-js/hosted-server/browser-channel";
import { Effect } from "effect";

export { browserChannelAuth, dashboardBrowserPrincipal, presentedBearerSettlesThePage };

const fileDisconnectedStore = (filePath: string): DisconnectedInstanceStore => ({
  load: () => {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as DisconnectedInstanceRecord[]) : [];
    } catch {
      return [];
    }
  },
  save: (records) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(records), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  },
});

export const selfHostBrowserRoutes = (
  origin: string,
  options?: {
    readonly disconnectedStorePath?: string;
    readonly onSessionOpened?: (principal: BridgePrincipal) => Effect.Effect<void>;
  },
) =>
  browserBridgeRoutes(
    {
      api: (request) =>
        Effect.gen(function* () {
          const auth = yield* authenticateBrowserBearer(request.headers, {
            browserMcp: isBrowserMcpRequest(request.method, new URL(request.url).pathname),
          });
          return normalizeChannelAuth(auth);
        }),
      page: authenticateBrowserPage,
      locate: browserDashboard,
    },
    {
      unauthorizedMessage: HOSTED_BROWSER_UNAUTHORIZED_MESSAGE,
      allowedOrigins: [origin],
      publicOrigin: origin,
      blockedOrigins: [origin],
      ...(options?.disconnectedStorePath !== undefined
        ? { disconnectedStore: fileDisconnectedStore(options.disconnectedStorePath) }
        : {}),
      ...(options?.onSessionOpened !== undefined
        ? { onSessionOpened: options.onSessionOpened }
        : {}),
    },
  );
