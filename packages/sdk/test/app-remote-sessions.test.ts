import { expect } from "@effect/vitest";
import { isolateFetch, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appNetworkModule, type RemoteSessionScope } from "../src/implementation/app-network.ts";
import declarations from "./app-remote-sessions.verifies.ts";

type Within = (scope: string, send: () => Promise<Response>) => Promise<Response>;
const within = Schema.decodeUnknownSync(
  Schema.declare((value): value is Within => typeof value === "function"),
);

const header = "mcp-session-id";
const credentials = {
  one: "exsec2_0a0a0a0a0a0a0a0a0a0a0a0a",
  two: "exsec2_1b1b1b1b1b1b1b1b1b1b1b1b",
};
type Name = keyof typeof credentials;

const remote = Effect.gen(function* () {
  const live = new Set<string>();
  const received: Array<{ readonly method: string; readonly session: string | null }> = [];
  const isolate = yield* isolateFetch(appNetworkModule, async (input, init) => {
    const request = new Request(input, init);
    const session = request.headers.get(header);
    received.push({ method: request.method, session });
    if (request.method === "DELETE") {
      live.delete(session ?? "");
      return new Response(null, { status: 204 });
    }
    if (session === null) {
      const opened = `real-${received.length}`;
      live.add(opened);
      return new Response("opened", { headers: { [header]: opened } });
    }
    return live.has(session)
      ? new Response(`on ${session}`, { headers: { [header]: session } })
      : new Response("Session not found", { status: 404 });
  });
  const run = within(isolate.module["withRemoteSessions"]);
  let calls = 0;
  const scope = (caller: string, accounts: ReadonlyArray<Name>): RemoteSessionScope => ({
    call: `call-${(calls += 1)}`,
    caller,
    accounts: accounts.map((id) => ({ id, marks: [credentials[id]] })),
  });
  const send = (
    asked: RemoteSessionScope,
    session: string | null,
    options: {
      readonly method?: string;
      readonly as?: Name | undefined;
      readonly url?: string;
      readonly headers?: Readonly<Record<string, string>>;
    } = {},
  ) =>
    Effect.promise(() =>
      run(JSON.stringify(asked), () =>
        isolate.fetch(options.url ?? "https://remote.example/mcp", {
          method: options.method ?? "POST",
          headers: {
            accept: session === null ? "application/json" : "text/event-stream",
            b3: `trace-${received.length}`,
            ...(options.as === undefined
              ? {}
              : { authorization: `Bearer ${credentials[options.as]}${received.length % 10}f_` }),
            ...options.headers,
            ...(session === null
              ? {}
              : { [header]: session, "mcp-protocol-version": "2025-11-25" }),
          },
          ...((options.method ?? "POST") === "POST" ? { body: "{}" } : {}),
        }),
      ),
    );
  const open = (asked: RemoteSessionScope, as?: Name) =>
    Effect.map(send(asked, null, { as }), (response) => ({
      handle: response.headers.get(header) ?? "",
      id: [...live].at(-1) ?? "",
    }));
  const refused = (
    asked: RemoteSessionScope,
    session: string,
    options?: Parameters<typeof send>[2],
  ) =>
    Effect.gen(function* () {
      const before = received.length;
      const answer = yield* send(asked, session, options);
      expect(answer.status).toBe(404);
      expect(received.length, "nothing reaches the server").toBe(before);
    });
  return { live, open, received, refused, scope, send };
});

const Caller = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,24}$/u));
const Held = Schema.Literals(["none", "one"]);

tests(declarations, {
  "own-session": property(
    { first: Caller, second: Caller, held: Held },
    ({ first, second, held }) =>
      Effect.gen(function* () {
        const { open, refused, scope, send } = yield* remote;
        const accounts = held === "one" ? (["one"] as const) : [];
        const as = held === "one" ? "one" : undefined;
        const other = `${first}${second}`;
        const opened = yield* open(scope(first, accounts), as);
        expect(opened.handle, "the app never holds the session's id").not.toContain(opened.id);
        const answered = yield* send(scope(first, accounts), opened.handle, { as });
        expect(yield* Effect.promise(() => answered.text())).toBe(`on ${opened.id}`);
        expect(answered.headers.get(header)).toBe(opened.handle);
        for (const written of [
          opened.handle,
          opened.id,
          opened.handle.toUpperCase(),
          `${opened.handle}.${first}`,
        ])
          yield* refused(scope(other, accounts), written, { as });
        const own = yield* open(scope(other, accounts), as);
        expect(own.id).not.toBe(opened.id);
      }),
  ),
  "taking-turns": property(
    { first: Caller, turns: Schema.Array(Schema.Boolean) },
    ({ first, turns }) =>
      Effect.gen(function* () {
        const { open, received, scope, send } = yield* remote;
        const callers = [first, `${first}-2`] as const;
        const sessions = [
          yield* open(scope(callers[0], ["one"]), "one"),
          yield* open(scope(callers[1], ["one"]), "one"),
        ] as const;
        for (const turn of turns)
          for (const named of sessions) {
            const at = turn ? 1 : 0;
            const answered = yield* send(scope(callers[at], ["one"]), named.handle, { as: "one" });
            expect(answered.status).toBe(200);
            expect(answered.headers.get(header)).toBe(sessions[at].handle);
            expect(received.at(-1)?.session, "each goes on the session it opened").toBe(
              sessions[at].id,
            );
          }
      }),
  ),
  "each-account": property({ caller: Caller, first: Schema.Boolean }, ({ caller, first }) =>
    Effect.gen(function* () {
      const { open, received, refused, scope, send } = yield* remote;
      const [as, other] = first ? (["one", "two"] as const) : (["two", "one"] as const);
      const both = () => scope(caller, ["one", "two"]);
      const opened = yield* open(both(), as);
      yield* refused(both(), opened.handle, { as: other });
      const second = yield* open(both(), other);
      for (const named of [opened, second])
        for (const [account, own] of [
          [as, opened],
          [other, second],
        ] as const) {
          yield* send(both(), named.handle, { as: account });
          expect(received.at(-1)?.session, "each account goes on its own session").toBe(own.id);
        }
    }),
  ),
  "uncertain-session": property({ caller: Caller }, ({ caller }) =>
    Effect.gen(function* () {
      const { live, open, refused, scope, send } = yield* remote;
      const call = scope(caller, ["one", "two"]);
      const unnamed = yield* open(call);
      expect((yield* send(call, unnamed.handle)).status, "one call keeps its session").toBe(200);
      yield* refused(scope(caller, ["one", "two"]), unnamed.handle);
      yield* refused(scope(caller, ["one", "two"]), unnamed.handle, { as: "one" });
      const both = { "x-second": `${credentials.two}ff_` };
      const mixed = yield* open(scope(caller, ["one", "two"]), "one");
      yield* refused(scope(caller, ["one", "two"]), mixed.handle, { as: "one", headers: both });
      yield* refused(scope(caller, ["one", "two"]), mixed.handle, {
        as: "one",
        url: "https://another.example/mcp",
      });
      const mine = yield* open(scope(caller, ["one"]), "one");
      const ended = yield* send(scope(`${caller}-2`, ["one"]), mine.handle, {
        method: "DELETE",
        as: "one",
      });
      expect(ended.ok).toBe(true);
      expect(live.has(mine.id), "one caller never ends another's session").toBe(true);
      yield* send(scope(caller, ["one"]), mine.handle, { method: "DELETE", as: "one" });
      expect(live.has(mine.id)).toBe(false);
      yield* refused(scope(caller, ["one"]), mine.handle, { as: "one", headers: { "x-app": "2" } });
    }),
  ),
});
