import type { AppId, AppSlug, VersionId } from "@executor-js/sdk/core";
import { Effect, Fiber, Latch } from "effect";
import type { Json } from "effect/Schema";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";

// external: a reply says how long the call took, which is never the same twice.
const measured = /(?<name>durationMs\\*":)\d+/gu;

export const routes = {
  "2025-03-26": { protocol: "2025-03-26", session: true },
  "2025-06-18": { protocol: "2025-06-18", session: true },
  "2025-11-25": { protocol: "2025-11-25", session: true },
  "without a session": { protocol: "2026-07-28", session: false },
} as const;
export const callers = {
  call: { name: "call", arguments: { calls: { path: "tools.notes.read", input: {} } } },
  "call of two": {
    name: "call",
    arguments: {
      calls: [
        { path: "tools.notes.read", input: {} },
        { path: "tools.notes.read", input: {} },
      ],
    },
  },
  execute: { name: "execute", arguments: { code: "return await tools.notes.read({})" } },
  "by name": { name: "notes.show", arguments: {} },
} as const;

const notes = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: "dpl_notes" as VersionId,
};
const show = {
  name: "show",
  description: "Show the notes",
  inputSchema: { type: "object" },
  readOnly: true,
  ui: { resourceUri: "ui://notes" },
};

const enoughTurnsToDeliver = Effect.promise(async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
});

const textOf = (response: Response, secondsPerPiece: number, onKeepAlive: () => void) =>
  Effect.gen(function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = yield* Effect.promise(() => reader.read());
      if (done) return text + decoder.decode();
      const piece = decoder.decode(value, { stream: true });
      if (piece === ": keep-alive\n\n") onKeepAlive();
      text += piece;
      if (secondsPerPiece > 0) yield* TestClock.adjust(`${secondsPerPiece} seconds`);
    }
  });

export const replying = (inPiecesFrom: number | undefined) =>
  Effect.gen(function* () {
    const answer: {
      value: Json;
      release: Latch.Latch;
      called: boolean;
      keptAlive: boolean;
    } = { value: null, release: Latch.makeUnsafe(true), called: false, keptAlive: false };
    const unused = Effect.die("not used by this test");
    const backend = {
      nativeApps: {
        declared: Effect.succeed([
          { app: notes.id, slug: notes.slug, version: notes.activeVersion, tools: [show] },
        ]),
        visible: Effect.succeed(new Set(["notes.show"])),
        readPage: () => unused,
        served: Effect.succeed([]),
        resources: Effect.succeed([]),
        resourceTemplates: Effect.succeed([]),
        prompts: Effect.succeed([]),
      },
      listApps: () => Effect.succeed([notes]),
      hintAppBySlug: () => Effect.succeed(notes),
      listAccounts: () => Effect.succeed({}),
      listTools: () =>
        Effect.succeed({ version: notes.activeVersion, accounts: {}, items: [], routers: [] }),
      callTool: () =>
        Effect.gen(function* () {
          answer.called = true;
          yield* answer.release.await;
          return { status: "completed", value: answer.value };
        }),
      resumeInvocation: () => unused,
      authorizeElicitation: () => Effect.void,
      findEventSubscription: () => Effect.succeed(null),
    } as unknown as McpBackend<Error>;
    const host = yield* makeMcp({
      backend,
      caller: Effect.succeed("test"),
      mode: Effect.succeed("model"),
      instructions: "# Executor",
      limits: {
        ...defaultMcpLimits,
        results: {
          singleBytes: 32_000_000,
          memoryBytes: 128_000_000,
          copiesWhileAnswering: 3,
          ...(inPiecesFrom === undefined ? {} : { inPiecesFrom }),
        },
      },
      annotateSkillRead: () => Effect.void,
    });
    const send = (
      method: string,
      params: object,
      headers: Record<string, string>,
      secondsPerPiece = 0,
    ) =>
      Effect.gen(function* () {
        const answered = { session: "", status: 0, text: "" };
        yield* HttpEffect.toHandled(Effect.interruptible(host.http), (_request, response) =>
          Effect.gen(function* () {
            const web = HttpServerResponse.toWeb(response, {
              context: yield* Effect.context<never>(),
            });
            answered.session = web.headers.get("mcp-session-id") ?? "";
            answered.status = web.status;
            answered.text = (yield* textOf(web, secondsPerPiece, () => {
              answer.keptAlive = true;
            })).replace(measured, "$<name>0");
          }),
        ).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://mcp.test/mcp", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  ...headers,
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
              }),
            ),
          ),
        );
        return answered;
      });
    const sessions = new Map<string, string>();
    const sessionOf = (protocol: string) =>
      Effect.gen(function* () {
        const known = sessions.get(protocol);
        if (known !== undefined) return known;
        const { session } = yield* send(
          "initialize",
          {
            protocolVersion: protocol,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
          {},
        );
        sessions.set(protocol, session);
        return session;
      });
    return (input: {
      readonly value: Json;
      readonly route: keyof typeof routes;
      readonly caller: keyof typeof callers;
      readonly quiet: boolean;
      readonly secondsPerPiece?: number;
    }) =>
      Effect.gen(function* () {
        const call = callers[input.caller];
        const { protocol, session } = routes[input.route];
        const asked = session
          ? send(
              "tools/call",
              call,
              {
                "mcp-session-id": yield* sessionOf(protocol),
                "mcp-protocol-version": protocol,
              },
              input.secondsPerPiece,
            )
          : send(
              "tools/call",
              {
                ...call,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": protocol,
                  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
              {
                "mcp-protocol-version": protocol,
                "mcp-method": "tools/call",
                "mcp-name": call.name,
              },
              input.secondsPerPiece,
            );
        answer.value = input.value;
        answer.release = Latch.makeUnsafe(!input.quiet);
        answer.called = false;
        answer.keptAlive = false;
        if (!input.quiet) return yield* asked;
        const answering = yield* Effect.forkChild(asked, { startImmediately: true });
        while (!answer.keptAlive && answering.pollUnsafe() === undefined) {
          const { called } = answer;
          yield* enoughTurnsToDeliver;
          if (called && !answer.keptAlive) yield* TestClock.adjust("1 second");
        }
        answer.release.openUnsafe();
        return yield* Fiber.join(answering);
      });
  });
