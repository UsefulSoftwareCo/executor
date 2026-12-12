import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect } from "effect";
import { HttpRouter } from "effect/http";
import { expect } from "vitest";
import { browserBridgeRoutes } from "../src/effect.ts";
import {
  BROWSER_SKILL_CONTENT,
  JOB_ID_HEADER,
  browserCallTimeoutMs,
  makeBrowserBridge,
  renderBrowsersPage,
  sameOriginBrowserMutation,
  type BridgePrincipal,
  type BrowserBridgeService,
} from "../src/index.ts";
import declarations from "./bridge.verifies.ts";

const readJson = <T>(response: Response) => Effect.promise(() => response.json() as Promise<T>);

const readText = (response: Response) => Effect.promise(() => response.text());

const open = (
  bridge: BrowserBridgeService,
  principal: BridgePrincipal,
  instanceId: string,
  extra?: { readonly label?: string; readonly requested?: string },
) =>
  Effect.gen(function* () {
    const response = yield* bridge.handle(
      new Request("http://localhost/api/browser-bridge/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client: {
            browser: "chrome",
            instanceId,
            ...(extra?.label !== undefined ? { label: extra.label } : {}),
          },
          ...(extra?.requested !== undefined ? { connection: { name: extra.requested } } : {}),
        }),
      }),
      principal,
    );
    expect(response.status).toBe(200);
    return yield* readJson<{ sessionId: string; connection: string }>(response);
  });

const finishTool = (
  bridge: BrowserBridgeService,
  principal: BridgePrincipal,
  sessionId: string,
  tool: string,
  result: unknown,
) =>
  Effect.gen(function* () {
    const [mcpResponse] = yield* Effect.all(
      [
        bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: tool, arguments: {} },
            }),
          }),
          principal,
        ),
        Effect.gen(function* () {
          const jobs = yield* bridge.handle(
            new Request(
              `http://localhost/api/browser-bridge/session/${sessionId}/jobs?waitMs=1000`,
            ),
            principal,
          );
          const body = yield* readJson<{ jobs: readonly { id: string }[] }>(jobs);
          const jobId = body.jobs[0]?.id;
          expect(jobId).toBeTruthy();
          const posted = yield* bridge.handle(
            new Request(`http://localhost/api/browser-bridge/session/${sessionId}/result`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ jobId, result }),
            }),
            principal,
          );
          expect(posted.status).toBe(200);
        }),
      ],
      { concurrency: "unbounded" },
    );
    const response = yield* readJson<{
      result: {
        isError?: boolean;
        content: readonly { type: string; text?: string; data?: string; mimeType?: string }[];
      };
    }>(mcpResponse);
    return response.result;
  });

const listed = (bridge: BrowserBridgeService, principal: BridgePrincipal) =>
  Effect.gen(function* () {
    const response = yield* bridge.handle(
      new Request("http://localhost/api/browser-bridge/sessions"),
      principal,
    );
    expect(response.status).toBe(200);
    const body = yield* readJson<{ sessions: readonly { connection: string }[] }>(response);
    return body.sessions;
  });

tests(declarations, {
  "own-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const user = "user-1";
        const openedA = yield* open(bridge, { userId: user, organizationId: "org-a" }, "a");
        yield* open(bridge, { userId: user, organizationId: "org-b" }, "b");

        const orgA = yield* listed(bridge, { userId: user, organizationId: "org-a" });
        const orgB = yield* listed(bridge, { userId: user, organizationId: "org-b" });
        const other = yield* listed(bridge, { userId: "someone-else", organizationId: "org-a" });

        expect(orgA.map((session) => session.connection)).toEqual(["desktop"]);
        expect(orgB.map((session) => session.connection)).toEqual(["desktop"]);
        expect(other).toEqual([]);

        expect(
          yield* bridge.closeSession(
            { userId: "someone-else", organizationId: "org-a" },
            openedA.sessionId,
          ),
        ).toBe(false);
        expect(
          yield* bridge.closeSession({ userId: user, organizationId: "org-b" }, openedA.sessionId),
        ).toBe(false);
        expect(
          yield* bridge.closeSession({ userId: user, organizationId: "org-a" }, openedA.sessionId),
        ).toBe(true);
        expect(yield* listed(bridge, { userId: user, organizationId: "org-a" })).toEqual([]);
        expect(yield* listed(bridge, { userId: user, organizationId: "org-b" })).toHaveLength(1);

        const localOpened = yield* open(bridge, { userId: "local" }, "local-1");
        expect(yield* bridge.closeSession({ userId: "local" }, localOpened.sessionId)).toBe(true);
        expect(yield* listed(bridge, { userId: "local" })).toEqual([]);

        const noInstanceResponse = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ browser: "Chrome", label: "ephemeral" }),
          }),
          { userId: user, organizationId: "org-c" },
        );
        expect(noInstanceResponse.status).toBe(200);
        const noInstanceOpened = yield* readJson<{ sessionId: string }>(noInstanceResponse);
        expect(
          yield* bridge.closeSession(
            { userId: user, organizationId: "org-c" },
            noInstanceOpened.sessionId,
          ),
        ).toBe(true);
        expect(yield* listed(bridge, { userId: user, organizationId: "org-c" })).toEqual([]);

        const afterDisconnect = yield* bridge.handle(
          new Request(
            `http://localhost/api/browser-bridge/session/${openedA.sessionId}/jobs?waitMs=0`,
          ),
          { userId: user, organizationId: "org-a" },
        );
        expect(afterDisconnect.status).toBe(410);
        const disconnectedBody = yield* readJson<{ code?: string }>(afterDisconnect);
        expect(disconnectedBody.code).toBe("session_disconnected");

        expect(
          sameOriginBrowserMutation(
            new Request("http://127.0.0.1:4400/browsers/sessions/bbs_1", {
              method: "DELETE",
              headers: {
                origin: "https://executor.example",
                "sec-fetch-site": "same-origin",
              },
            }),
            ["https://executor.example"],
          ),
        ).toBe(true);
        expect(
          sameOriginBrowserMutation(
            new Request("http://127.0.0.1:4400/browsers/sessions/bbs_1", {
              method: "DELETE",
              headers: {
                origin: "https://evil.example",
                "sec-fetch-site": "cross-site",
              },
            }),
            ["https://executor.example"],
          ),
        ).toBe(false);

        const blockedBridge = yield* makeBrowserBridge({
          blockedOrigins: ["http://127.0.0.1:4788"],
        });
        yield* open(blockedBridge, { userId: user, organizationId: "org-a" }, "loop");
        const loopbackBlocked = yield* blockedBridge.callTool({
          principal: { userId: user, organizationId: "org-a" },
          tool: "navigate",
          args: { url: "http://localhost:4788/settings" },
        });
        expect(loopbackBlocked.ok).toBe(false);
        const trailingDotBlocked = yield* blockedBridge.callTool({
          principal: { userId: user, organizationId: "org-a" },
          tool: "tabs.open",
          args: { url: "http://localhost.:4788/settings" },
        });
        expect(trailingDotBlocked.ok).toBe(false);
        const ipv4MappedBlocked = yield* blockedBridge.callTool({
          principal: { userId: user, organizationId: "org-a" },
          tool: "navigate",
          args: { url: "http://[::ffff:127.0.0.1]:4788/settings" },
        });
        expect(ipv4MappedBlocked.ok).toBe(false);

        let pageAuthCalls = 0;
        const routeHandler = HttpRouter.toWebHandler(
          browserBridgeRoutes(
            {
              api: () => Effect.succeed({ principal: { userId: user, organizationId: "org-a" } }),
              page: () =>
                Effect.sync(() => {
                  pageAuthCalls += 1;
                  return { principal: { userId: user, organizationId: "org-a" } };
                }),
            },
            { allowedOrigins: ["https://executor.example"] },
          ),
        );
        try {
          const openedRoute = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request("http://127.0.0.1:4400/api/browser-bridge/session", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  client: { instanceId: "route-1", platform: "linux", browser: "Chrome" },
                  capabilities: { tools: ["ping"] },
                }),
              }),
            ),
          );
          const openedRouteBody = yield* readJson<{ sessionId: string }>(openedRoute);
          const listedSessions = yield* Effect.promise(() =>
            routeHandler.handler(new Request("http://127.0.0.1:4400/browsers/sessions")),
          );
          expect(listedSessions.status).toBe(200);
          const listedBody = yield* readJson<{ sessions: unknown[]; now?: number }>(listedSessions);
          expect(listedBody.sessions).toHaveLength(1);
          expect(typeof listedBody.now).toBe("number");
          expect(pageAuthCalls).toBe(1);
          const crossOriginDelete = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request(`http://127.0.0.1:4400/browsers/sessions/${openedRouteBody.sessionId}`, {
                method: "DELETE",
                headers: {
                  origin: "https://evil.example",
                  "sec-fetch-site": "cross-site",
                },
              }),
            ),
          );
          expect(crossOriginDelete.status).toBe(403);
          expect(pageAuthCalls).toBe(1);

          const sameOriginDelete = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request(`http://127.0.0.1:4400/browsers/sessions/${openedRouteBody.sessionId}`, {
                method: "DELETE",
                headers: {
                  origin: "https://executor.example",
                  "sec-fetch-site": "same-origin",
                },
              }),
            ),
          );
          expect(sameOriginDelete.status).toBe(200);
          expect(pageAuthCalls).toBe(2);

          const pollAfterRouteDelete = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request(
                `http://127.0.0.1:4400/api/browser-bridge/session/${openedRouteBody.sessionId}/jobs?waitMs=0`,
              ),
            ),
          );
          expect(pollAfterRouteDelete.status).toBe(410);

          const autoReopenAfterDelete = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request("http://127.0.0.1:4400/api/browser-bridge/session", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  reason: "auto",
                  client: { instanceId: "route-1", platform: "linux", browser: "Chrome" },
                  capabilities: { tools: ["ping"] },
                }),
              }),
            ),
          );
          expect(autoReopenAfterDelete.status).toBe(410);

          const missingReasonReopen = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request("http://127.0.0.1:4400/api/browser-bridge/session", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  client: { instanceId: "route-1", platform: "linux", browser: "Chrome" },
                  capabilities: { tools: ["ping"] },
                }),
              }),
            ),
          );
          expect(missingReasonReopen.status).toBe(410);

          const manualReopenAfterDelete = yield* Effect.promise(() =>
            routeHandler.handler(
              new Request("http://127.0.0.1:4400/api/browser-bridge/session", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  reason: "manual",
                  client: { instanceId: "route-1", platform: "linux", browser: "Chrome" },
                  capabilities: { tools: ["ping"] },
                }),
              }),
            ),
          );
          expect(manualReopenAfterDelete.status).toBe(200);
        } finally {
          yield* Effect.promise(() => routeHandler.dispose());
        }

        let persistedRecords: ReadonlyArray<{
          readonly key: string;
          readonly credentialKey: string;
          readonly disconnectedAt: number;
        }> = [];
        const memoryStore = {
          load: () => persistedRecords,
          save: (records: typeof persistedRecords) => {
            persistedRecords = records;
          },
        };
        const persistentBridge = yield* makeBrowserBridge({ disconnectedStore: memoryStore });
        const staleFirst = yield* open(
          persistentBridge,
          { userId: user, organizationId: "org-a" },
          "inst-race",
        );
        const replacement = yield* open(
          persistentBridge,
          { userId: user, organizationId: "org-a" },
          "inst-race",
        );
        expect(replacement.sessionId).not.toBe(staleFirst.sessionId);
        expect(
          yield* persistentBridge.closeSession(
            { userId: user, organizationId: "org-a" },
            staleFirst.sessionId,
          ),
        ).toBe(true);
        expect(yield* listed(persistentBridge, { userId: user, organizationId: "org-a" })).toEqual(
          [],
        );

        const restartedBridge = yield* makeBrowserBridge({ disconnectedStore: memoryStore });
        const blockedAfterRestart = yield* restartedBridge.handle(
          new Request("http://localhost/api/browser-bridge/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              reason: "auto",
              client: { browser: "chrome", instanceId: "inst-race" },
            }),
          }),
          { userId: user, organizationId: "org-a" },
        );
        expect(blockedAfterRestart.status).toBe(410);
      }),
    { runs: 1 },
  ),
  "person-sessions": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        yield* open(bridge, { userId: "user-1", organizationId: "org-a" }, "a");
        yield* open(bridge, { userId: "user-1" }, "local");

        const page = yield* bridge.listPublic({ userId: "user-1" });
        const credential = yield* listed(bridge, { userId: "user-1" });

        expect(page.map((session) => session.connection).sort()).toEqual(["desktop", "desktop"]);
        const timedPage = (now: number) =>
          renderBrowsersPage({
            origin: "http://localhost",
            signedIn: true,
            now,
            sessions: page.map((session) => ({
              ...session,
              capabilities: { access: { cdpMode: "session", advanced: true, expiresAt: 1000 } },
            })),
          });
        expect(timedPage(999)).toContain("CDP allowed");
        expect(timedPage(1000)).toContain("CDP off");
        expect(credential).toHaveLength(1);
        expect(credential[0]?.connection).toBe("desktop");
      }),
    { runs: 1 },
  ),
  "missing-credential": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const response = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/sessions", {
            headers: { "x-api-key": "not-a-credential" },
          }),
          null,
        );
        expect(response.status).toBe(401);
        const refused = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/sessions"),
          null,
          {
            status: 403,
            code: "limited_grant",
            error: "Browser control requires full access.",
          },
        );
        expect(refused.status).toBe(403);
        const refusedBody = yield* readJson<{ code: string; error: string }>(refused);
        expect(refusedBody.code).toBe("limited_grant");
      }),
    { runs: 1 },
  ),
  "evaluate-schema": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const response = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          }),
          { userId: "local" },
        );
        const body = yield* readJson<{
          result: {
            tools: readonly {
              name: string;
              inputSchema: { properties: Record<string, unknown>; required?: readonly string[] };
            }[];
          };
        }>(response);
        const evaluate = body.result.tools.find((tool) => tool.name === "evaluate");
        expect(evaluate?.inputSchema.properties.expression).toEqual({ type: "string" });
        expect(evaluate?.inputSchema.properties.awaitPromise).toEqual({ type: "boolean" });
        expect(evaluate?.inputSchema.required).toEqual(["expression"]);
        for (const tool of body.result.tools) {
          expect(tool.inputSchema.properties.connection).toEqual({ type: "string" });
          expect(tool.inputSchema.required ?? []).not.toContain("connection");
        }
      }),
    { runs: 1 },
  ),
  "advertised-tools": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const response = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          }),
          { userId: "local" },
        );
        const body = yield* readJson<{
          result: {
            tools: readonly {
              name: string;
              description: string;
              annotations?: {
                readOnlyHint?: boolean;
                destructiveHint?: boolean;
              };
              inputSchema: { properties: Record<string, unknown>; required?: readonly string[] };
            }[];
          };
        }>(response);
        expect(
          body.result.tools.find((tool) => tool.name === "snapshot")?.annotations,
        ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        expect(
          body.result.tools.find((tool) => tool.name === "evaluate")?.annotations,
        ).toMatchObject({ readOnlyHint: false, destructiveHint: true });
        expect(body.result.tools.map((tool) => tool.name)).toEqual([
          "session.status",
          "session.stop",
          "ping",
          "tabs.list",
          "tabs.open",
          "tabs.activate",
          "tabs.close",
          "navigate",
          "back",
          "forward",
          "reload",
          "snapshot",
          "find",
          "wait",
          "click",
          "dblclick",
          "hover",
          "focus",
          "type",
          "press",
          "select",
          "check",
          "scroll",
          "screenshot",
          "upload",
          "downloads.list",
          "dialog.handle",
          "console.list",
          "network.list",
          "evaluate",
          "pdf",
          "viewport.set",
        ]);
        for (const tool of body.result.tools) {
          expect(BROWSER_SKILL_CONTENT).toContain("`" + tool.name + "`");
        }
        const click = body.result.tools.find((tool) => tool.name === "click");
        expect(click?.inputSchema.properties.nodeIndex).toEqual({ type: "number" });
        expect(click?.inputSchema.properties.tabId).toEqual({ type: "number" });
        expect(click?.inputSchema.required ?? []).not.toContain("tabId");
        const upload = body.result.tools.find((tool) => tool.name === "upload");
        expect(upload?.inputSchema.properties.files).toEqual({
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              dataBase64: { type: "string" },
              mimeType: { type: "string" },
            },
            required: ["name", "dataBase64"],
          },
        });
        const shot = body.result.tools.find((tool) => tool.name === "screenshot");
        expect(shot?.description).toContain("fullPage");
        const wait = body.result.tools.find((tool) => tool.name === "wait");
        expect(wait?.description).toContain("120000");
      }),
    { runs: 1 },
  ),
  "connection-names": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const principal = { userId: "local" };
        yield* open(bridge, principal, "one");
        yield* open(bridge, principal, "two");
        yield* open(bridge, principal, "three");
        const sessions = yield* listed(bridge, principal);
        expect(sessions.map((session) => session.connection)).toEqual([
          "desktop",
          "chrome",
          "chrome2",
        ]);
        const response = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "ping", arguments: {} },
            }),
          }),
          principal,
        );
        const body = yield* readJson<{
          result: { isError?: boolean; content: readonly { text: string }[] };
        }>(response);
        expect(body.result.isError).toBe(true);
        expect(body.result.content[0]?.text).toBe(
          "Multiple browsers are connected (desktop, chrome, chrome2). Name which one.",
        );
        const missingResponse = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "ping", arguments: { connection: "brave" } },
            }),
          }),
          principal,
        );
        const missing = yield* readJson<{
          result: { isError?: boolean; content: readonly { text: string }[] };
        }>(missingResponse);
        expect(missing.result.isError).toBe(true);
        expect(missing.result.content[0]?.text).toBe(
          'Browser "brave" is not connected (connected: desktop, chrome, chrome2).',
        );
        const hyphenatedBridge = yield* makeBrowserBridge();
        const firstHyphen = yield* open(hyphenatedBridge, principal, "lin-1", {
          requested: "chrome-linux",
        });
        const secondHyphen = yield* open(hyphenatedBridge, principal, "lin-2", {
          requested: "chrome-linux",
        });
        expect([firstHyphen.connection, secondHyphen.connection]).toEqual([
          "chrome-linux",
          "chrome-linux2",
        ]);
      }),
    { runs: 1 },
  ),
  "tool-result": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const principal = { userId: "local" };
        const opened = yield* open(bridge, principal, "one");
        const refused = yield* finishTool(bridge, principal, opened.sessionId, "ping", {
          ok: false,
          error: "Full access is paused",
        });
        expect(refused.isError).toBe(true);
        expect(refused.content[0]?.text).toBe("Full access is paused");
        const codedRefusal = yield* finishTool(bridge, principal, opened.sessionId, "ping", {
          ok: false,
          code: "CONTROL_SESSION_REQUIRED",
          error: "Full access is paused",
        });
        expect(codedRefusal.isError).toBe(true);
        expect(codedRefusal.content[0]?.text).toBe(
          "CONTROL_SESSION_REQUIRED: Full access is paused",
        );
        const shot = yield* finishTool(bridge, principal, opened.sessionId, "ping", {
          ok: true,
          dataUrl: "data:image/jpeg;base64,abcd",
          mime: "image/jpeg",
          bytes: 4,
        });
        expect(shot.isError).toBeUndefined();
        expect(shot.content[0]).toEqual({ type: "image", data: "abcd", mimeType: "image/jpeg" });
        expect((shot as { structuredContent?: unknown }).structuredContent).toEqual({
          ok: true,
          mime: "image/jpeg",
          bytes: 4,
        });
        const plain = yield* finishTool(bridge, principal, opened.sessionId, "ping", {
          ok: true,
          tabs: [{ id: 1 }],
        });
        expect(plain.isError).toBeUndefined();
        expect((plain as { structuredContent?: unknown }).structuredContent).toEqual({
          ok: true,
          tabs: [{ id: 1 }],
        });
        const pdf = yield* finishTool(bridge, principal, opened.sessionId, "ping", {
          ok: true,
          dataBase64: "JVBERi0=",
          mime: "application/pdf",
          bytes: 6,
        });
        expect(pdf.isError).toBeUndefined();
        expect((pdf as { structuredContent?: unknown }).structuredContent).toEqual({
          ok: true,
          mime: "application/pdf",
          bytes: 6,
        });
        const scalar = yield* finishTool(bridge, principal, opened.sessionId, "ping", "pong");
        expect(scalar.isError).toBeUndefined();
        expect("structuredContent" in scalar).toBe(false);
      }),
    { runs: 1 },
  ),
  "call-timeout": property(
    {},
    () =>
      Effect.sync(() => {
        expect(browserCallTimeoutMs("wait", { timeoutMs: 120_000 })).toBe(125_000);
        expect(browserCallTimeoutMs("wait", { timeoutMs: 60_000 })).toBe(65_000);
        expect(browserCallTimeoutMs("wait", {})).toBe(15_000);
        expect(browserCallTimeoutMs("navigate")).toBe(120_000);
        expect(browserCallTimeoutMs("tabs.open")).toBe(120_000);
        expect(browserCallTimeoutMs("pdf")).toBe(120_000);
        expect(browserCallTimeoutMs("screenshot")).toBe(120_000);
        expect(browserCallTimeoutMs("ping")).toBe(45_000);
      }),
    { runs: 1 },
  ),
  "timer-settlement": property(
    {},
    () =>
      Effect.gen(function* () {
        const controlled = yield* makeControlledClock(Date.UTC(2026, 0, 1));
        yield* Effect.gen(function* () {
          const bridge = yield* makeBrowserBridge({ pickupTimeoutMs: 40 });
          const principal = { userId: "local" };
          const opened = yield* open(bridge, principal, "one");

          const [pickupTimed] = yield* Effect.all(
            [
              bridge.callTool({ principal, tool: "ping" }),
              controlled
                .sleeping("40 millis")
                .pipe(Effect.andThen(controlled.advance("50 millis"))),
            ],
            { concurrency: "unbounded" },
          );
          expect(pickupTimed.ok).toBe(false);
          if (!pickupTimed.ok) {
            expect(pickupTimed.error).toContain("timeout after 40ms");
          }

          const [execTimed] = yield* Effect.all(
            [
              bridge.callTool({ principal, tool: "ping", timeoutMs: 45 }),
              Effect.gen(function* () {
                yield* bridge.handle(
                  new Request(
                    `http://localhost/api/browser-bridge/session/${opened.sessionId}/jobs?waitMs=200`,
                  ),
                  principal,
                );
                yield* controlled.sleeping("45 millis");
                yield* controlled.advance("50 millis");
              }),
            ],
            { concurrency: "unbounded" },
          );
          expect(execTimed.ok).toBe(false);
          if (!execTimed.ok) {
            expect(execTimed.error).toContain("timeout after 45ms");
          }

          const [firstCall, secondCall] = yield* Effect.all(
            [
              bridge.callTool({ principal, tool: "ping", timeoutMs: 2_000 }),
              bridge.callTool({ principal, tool: "ping", timeoutMs: 2_000 }),
              Effect.gen(function* () {
                const poll1 = yield* readJson<{ jobs: readonly { id: string }[] }>(
                  yield* bridge.handle(
                    new Request(
                      `http://localhost/api/browser-bridge/session/${opened.sessionId}/jobs?waitMs=200`,
                    ),
                    principal,
                  ),
                );
                expect(poll1.jobs).toHaveLength(1);
                const overlappingEmpty = yield* readJson<{ jobs: readonly { id: string }[] }>(
                  yield* bridge.handle(
                    new Request(
                      `http://localhost/api/browser-bridge/session/${opened.sessionId}/jobs?waitMs=0`,
                    ),
                    principal,
                  ),
                );
                expect(overlappingEmpty.jobs).toHaveLength(0);
                const [parkedPoll2] = yield* Effect.all(
                  [
                    bridge
                      .handle(
                        new Request(
                          `http://localhost/api/browser-bridge/session/${opened.sessionId}/jobs?waitMs=200`,
                        ),
                        principal,
                      )
                      .pipe(
                        Effect.flatMap((res) => readJson<{ jobs: readonly { id: string }[] }>(res)),
                      ),
                    bridge.handle(
                      new Request(
                        `http://localhost/api/browser-bridge/session/${opened.sessionId}/result`,
                        {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({
                            jobId: poll1.jobs[0]?.id,
                            result: { ok: true, n: 1 },
                          }),
                        },
                      ),
                      principal,
                    ),
                  ],
                  { concurrency: "unbounded" },
                );
                expect(parkedPoll2.jobs).toHaveLength(1);
                yield* bridge.handle(
                  new Request(
                    `http://localhost/api/browser-bridge/session/${opened.sessionId}/result`,
                    {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({
                        jobId: parkedPoll2.jobs[0]?.id,
                        result: { ok: true, n: 2 },
                      }),
                    },
                  ),
                  principal,
                );
              }),
            ],
            { concurrency: "unbounded" },
          );
          expect(firstCall).toEqual({ ok: true, result: { ok: true, n: 1 } });
          expect(secondCall).toEqual({ ok: true, result: { ok: true, n: 2 } });

          const [replacedOutcome] = yield* Effect.all(
            [
              bridge.callTool({ principal, tool: "ping", timeoutMs: 2_000 }),
              open(bridge, principal, "one"),
            ],
            { concurrency: "unbounded" },
          );
          expect(replacedOutcome).toEqual({ ok: false, error: "session replaced" });
        }).pipe(Effect.provideService(Clock.Clock, controlled.clock));
      }),
    { runs: 1 },
  ),
  "mcp-protocol": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge({
          blockedOrigins: ["https://executor.example"],
        });
        const principal = { userId: "local" };
        const post = (payload: unknown) =>
          bridge.handle(
            new Request("http://localhost/api/browser-bridge/mcp", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
            }),
            principal,
          );

        const malformed = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{not json",
          }),
          principal,
        );
        expect(malformed.status).toBe(400);
        const malformedBody = yield* readJson<{ error?: { code?: number } }>(malformed);
        expect(malformedBody.error?.code).toBe(-32700);

        const validLatestVersion = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "mcp-protocol-version": "2025-11-25",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
          }),
          principal,
        );
        expect(validLatestVersion.status).toBe(200);
        expect(validLatestVersion.headers.get("mcp-session-id")).toBeTruthy();

        const badVersion = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "mcp-protocol-version": "1999-01-01",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
          principal,
        );
        expect(badVersion.status).toBe(400);

        const crossOriginMcp = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://evil.example",
              "sec-fetch-site": "cross-site",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
          principal,
        );
        expect(crossOriginMcp.status).toBe(403);

        yield* open(bridge, principal, "mcp-cancel");
        const initForCancel = yield* post({
          jsonrpc: "2.0",
          id: "init-cancel",
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        });
        const cancelSessionId = initForCancel.headers.get("mcp-session-id") ?? "";
        expect(cancelSessionId).toBeTruthy();
        const postWithSession = (payload: unknown, sessionHeader = cancelSessionId) =>
          bridge.handle(
            new Request("http://localhost/api/browser-bridge/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...(sessionHeader ? { "mcp-session-id": sessionHeader } : {}),
              },
              body: JSON.stringify(payload),
            }),
            principal,
          );
        const [cancelledResponse, duplicateResponse, cancelAck] = yield* Effect.all(
          [
            postWithSession({
              jsonrpc: "2.0",
              id: "cancel-me",
              method: "tools/call",
              params: { name: "ping", arguments: {} },
            }),
            Effect.yieldNow.pipe(
              Effect.andThen(
                postWithSession({
                  jsonrpc: "2.0",
                  id: "cancel-me",
                  method: "tools/call",
                  params: { name: "ping", arguments: {} },
                }),
              ),
            ),
            Effect.yieldNow.pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(
                postWithSession({
                  jsonrpc: "2.0",
                  method: "notifications/cancelled",
                  params: { requestId: "cancel-me" },
                }),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );
        expect(cancelAck.status).toBe(202);
        const staleSession = yield* postWithSession(
          {
            jsonrpc: "2.0",
            id: "stale-id",
            method: "tools/list",
            params: {},
          },
          "mcp_expired_session",
        );
        expect(staleSession.status).toBe(404);
        const dupBody = yield* readJson<{ error?: { code: number } }>(duplicateResponse);
        expect(dupBody.error?.code).toBe(-32600);
        const cancelledBody = yield* readJson<{
          result?: { isError?: boolean; content?: readonly { text?: string }[] };
        }>(cancelledResponse);
        expect(cancelledBody.result?.isError).toBe(true);
        expect(cancelledBody.result?.content?.[0]?.text).toContain("cancelled");

        const arrayArgs = yield* readJson<{ error?: { code: number; message: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 91,
            method: "tools/call",
            params: { name: "select", arguments: [] },
          }),
        );
        expect(arrayArgs.error?.code).toBe(-32602);
        const missingRequired = yield* readJson<{ error?: { code: number; message: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 92,
            method: "tools/call",
            params: { name: "select", arguments: {} },
          }),
        );
        expect(missingRequired.error?.code).toBe(-32602);
        const badState = yield* readJson<{ error?: { code: number; message: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 93,
            method: "tools/call",
            params: { name: "wait", arguments: { state: "bogus" } },
          }),
        );
        expect(badState.error?.code).toBe(-32602);
        for (const [name, args] of [
          ["click", { tabID: 22, selector: "#next" }],
          ["press", { key: "Enter", modifiers: ["Ctrl"] }],
          ["select", { values: [1] }],
          ["upload", { files: [{ name: "a.txt", dataBase64: "YQ==", mimeType: 42 }] }],
        ] as const) {
          const invalid = yield* readJson<{ error?: { code: number } }>(
            yield* post({
              jsonrpc: "2.0",
              id: 94,
              method: "tools/call",
              params: { name, arguments: args },
            }),
          );
          expect(invalid.error?.code).toBe(-32602);
        }

        const selfNav = yield* bridge.callTool({
          principal,
          tool: "navigate",
          args: { url: "https://executor.example/account/tokens" },
        });
        expect(selfNav.ok).toBe(false);
        if (!selfNav.ok) expect(selfNav.error).toMatch(/Executor server/i);
        const cancelled = yield* post({ jsonrpc: "2.0", method: "notifications/cancelled" });
        expect(cancelled.status).toBe(202);
        expect(yield* readText(cancelled)).toBe("");
        const nullId = yield* post({ jsonrpc: "2.0", id: null, method: "ping" });
        expect(nullId.status).toBe(202);
        expect(yield* readText(nullId)).toBe("");
        const zeroPing = yield* readJson<{ id: number; result: Record<string, unknown> }>(
          yield* post({ jsonrpc: "2.0", id: 0, method: "ping" }),
        );
        expect(zeroPing.id).toBe(0);
        expect(zeroPing.result).toEqual({});
        const ping = yield* readJson<{ result: Record<string, unknown> }>(
          yield* post({ jsonrpc: "2.0", id: 7, method: "ping" }),
        );
        expect(ping.result).toEqual({});
        const echoed = yield* readJson<{ result: { protocolVersion: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 71,
            method: "initialize",
            params: { protocolVersion: "2025-03-26" },
          }),
        );
        expect(echoed.result.protocolVersion).toBe("2025-03-26");
        const started = yield* readJson<{ result: { protocolVersion: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 8,
            method: "initialize",
            params: { protocolVersion: "9999-01-01" },
          }),
        );
        expect(started.result.protocolVersion).toBe("2025-06-18");
        const unknown = yield* readJson<{ error: { code: number; message: string } }>(
          yield* post({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "tools.browser.user.chrome.click", arguments: {} },
          }),
        );
        expect(unknown.error.code).toBe(-32602);
        expect(unknown.error.message).toContain("connection");

        const toolList = yield* readJson<{
          result: {
            tools: readonly {
              name: string;
              annotations?: { readOnlyHint?: boolean };
              inputSchema: { properties?: Record<string, { enum?: readonly string[] }> };
            }[];
          };
        }>(yield* post({ jsonrpc: "2.0", id: 10, method: "tools/list" }));
        const byName = new Map(toolList.result.tools.map((tool) => [tool.name, tool.inputSchema]));
        const annotationsByName = new Map(
          toolList.result.tools.map((tool) => [tool.name, tool.annotations]),
        );
        expect(byName.get("type")?.properties?.nodeIndex).toBeDefined();
        expect(byName.get("type")?.properties?.frameId).toBeDefined();
        for (const name of ["press", "select", "check", "scroll", "upload"]) {
          expect(byName.get(name)?.properties?.frameId, name).toBeDefined();
        }
        expect(byName.get("find")?.properties?.includeHidden).toBeDefined();
        expect(byName.get("wait")?.properties?.role).toBeDefined();
        expect(byName.get("wait")?.properties?.state?.enum).toEqual(["visible", "hidden", "gone"]);
        expect(annotationsByName.get("console.list")?.readOnlyHint).toBe(false);
        expect(annotationsByName.get("network.list")?.readOnlyHint).toBe(false);
      }),
    { runs: 1 },
  ),
  "session-bounds": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge({
          maxSessionsPerCredential: 2,
          maxResultJsonBytes: 64,
        });
        const principal = { userId: "local" };

        const malformed = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/session/%E0%A4%A"),
          principal,
        );
        expect(malformed.status).toBe(400);

        const first = yield* open(bridge, principal, "one");
        yield* open(bridge, principal, "two");
        const overflow = yield* bridge.handle(
          new Request("http://localhost/api/browser-bridge/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client: { browser: "chrome", instanceId: "three" } }),
          }),
          principal,
        );
        expect(overflow.status).toBe(429);

        const [oversizedCall, oversizedResponse] = yield* Effect.all(
          [
            bridge.callTool({
              principal,
              sessionId: first.sessionId,
              tool: "snapshot",
              timeoutMs: 2_000,
            }),
            Effect.gen(function* () {
              const polled = yield* readJson<{ jobs: readonly { id: string }[] }>(
                yield* bridge.handle(
                  new Request(
                    `http://localhost/api/browser-bridge/session/${first.sessionId}/jobs?waitMs=200`,
                  ),
                  principal,
                ),
              );
              const jobId = polled.jobs[0]?.id ?? "";
              const chunked = new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      JSON.stringify({ jobId, result: { data: "x".repeat(5000) } }),
                    ),
                  );
                  controller.close();
                },
              });
              const streamInit: RequestInit & { duplex: "half" } = {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  [JOB_ID_HEADER]: jobId,
                },
                body: chunked,
                duplex: "half",
              };
              return yield* bridge.handle(
                new Request(
                  `http://localhost/api/browser-bridge/session/${first.sessionId}/result`,
                  streamInit,
                ),
                principal,
              );
            }),
          ],
          { concurrency: "unbounded" },
        );
        expect(oversizedResponse.status).toBe(413);
        expect(oversizedCall.ok).toBe(false);
        if (!oversizedCall.ok) {
          expect(oversizedCall.error).toContain("too large");
        }

        const hugeCapabilities = yield* bridge.handle(
          new Request(`http://localhost/api/browser-bridge/session/${first.sessionId}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ capabilities: { data: "a".repeat(70 * 1024) } }),
          }),
          principal,
        );
        expect(hugeCapabilities.status).toBe(413);
      }),
    { runs: 1 },
  ),
  "offline-label-rename": property(
    {},
    () =>
      Effect.gen(function* () {
        const bridge = yield* makeBrowserBridge();
        const principal = { userId: "local" };
        yield* open(bridge, principal, "one");
        const second = yield* open(bridge, principal, "two");
        expect(second.connection).toBe("chrome");

        const reconnected = yield* open(bridge, principal, "two");
        expect(reconnected.connection).toBe("chrome");

        const renamed = yield* open(bridge, principal, "two", {
          label: "work",
          requested: "work",
        });
        expect(renamed.connection).toBe("work");

        const hyphenated = yield* open(bridge, principal, "two", {
          label: "chrome-linux",
          requested: "chrome-linux",
        });
        expect(hyphenated.connection).toBe("chrome-linux");

        const cleared = yield* open(bridge, principal, "two");
        expect(cleared.connection).toBe("chrome");
      }),
    { runs: 1 },
  ),
});
