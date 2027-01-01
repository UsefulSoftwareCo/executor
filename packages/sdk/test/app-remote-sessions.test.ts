import { expect } from "@effect/vitest";
import { isolateFetch, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appNetworkModule, type RemoteSessionScope } from "../src/implementation/app-network.ts";
import declarations from "./app-remote-sessions.verifies.ts";

type Within = (
  scope: string,
  send: () => Promise<Response>,
  waitUntil: (task: Promise<unknown>) => void,
) => Promise<Response>;
const within = Schema.decodeUnknownSync(
  Schema.declare((value): value is Within => typeof value === "function"),
);

const header = "mcp-session-id";
const credentials = {
  one: "exsec2_0a0a0a0a0a0a0a0a0a0a0a0a",
  two: "exsec2_1b1b1b1b1b1b1b1b1b1b1b1b",
};
type Name = keyof typeof credentials;

interface Received {
  readonly method: string;
  readonly session: string | null;
  readonly signed: string | null;
}

interface Options {
  readonly method?: string;
  readonly as?: Name | undefined;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly message?: object;
}

const notAllowed = "Not allowed";
const tooLong = notAllowed.repeat(8_000);

const waiting = () => {
  let resolve = (_text: string) => {};
  const promise = new Promise<string>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const remote = Effect.gen(function* () {
  const live = new Set<string>();
  const received: Array<Received> = [];
  const waits = new Map<string, ReturnType<typeof waiting>>();
  const wait = (name: string) => {
    const known = waits.get(name) ?? waiting();
    waits.set(name, known);
    return known;
  };
  const tasks: Array<Promise<unknown>> = [];
  const isolate = yield* isolateFetch(appNetworkModule, async (input, init) => {
    const request = new Request(input, init);
    const session = request.headers.get(header);
    received.push({
      method: request.method,
      session,
      signed: request.headers.get("authorization"),
    });
    if (request.method === "DELETE") {
      live.delete(session ?? "");
      wait(`${session} ended`).resolve("");
      return new Response(null, { status: 204 });
    }
    if (session === null) {
      const opened = `real-${received.length}`;
      live.add(opened);
      return new Response("opened", { headers: { [header]: opened } });
    }
    if (!live.has(session)) return new Response("Session not found", { status: 404 });
    const refuse = request.headers.get("x-executor-refuse");
    if (refuse !== null)
      return new Response(request.headers.get("x-executor-long") === null ? notAllowed : tooLong, {
        status: Number(refuse),
        headers: { [header]: session },
      });
    const slow = request.headers.get("x-slow");
    if (slow === null) return new Response(`on ${session}`, { headers: { [header]: session } });
    return new Response(
      new ReadableStream<Uint8Array>({
        start: async (answer) => {
          const text = await Promise.race([wait(slow).promise, wait(`${session} ended`).promise]);
          answer.enqueue(new TextEncoder().encode(text));
          answer.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const answer = (slow: string) => wait(slow).resolve(`answer to ${slow}`);
  const run = within(isolate.module["withRemoteSessions"]);
  let calls = 0;
  const scope = (caller: string, accounts: ReadonlyArray<Name>): RemoteSessionScope => ({
    call: `call-${(calls += 1)}`,
    caller,
    accounts: accounts.map((id) => ({ id, marks: [credentials[id]] })),
  });
  const call = (asked: RemoteSessionScope, work: () => Promise<Response>) =>
    run(JSON.stringify(asked), work, (task) => tasks.push(task));
  const request = (session: string | null, options: Options = {}) =>
    isolate.fetch(options.url ?? "https://remote.example/mcp", {
      method: options.method ?? "POST",
      headers: {
        accept: session === null ? "application/json" : "text/event-stream",
        b3: `trace-${received.length}`,
        ...(options.as === undefined
          ? {}
          : { authorization: `Bearer ${credentials[options.as]}${received.length % 10}f_` }),
        ...options.headers,
        ...(session === null ? {} : { [header]: session, "mcp-protocol-version": "2025-11-25" }),
      },
      ...((options.method ?? "POST") === "POST"
        ? { body: JSON.stringify(options.message ?? {}) }
        : {}),
    });
  const send = (asked: RemoteSessionScope, session: string | null, options?: Options) =>
    Effect.promise(() => call(asked, () => request(session, options)));
  const open = (asked: RemoteSessionScope, as?: Name) =>
    Effect.map(send(asked, null, { as }), (response) => ({
      handle: response.headers.get(header) ?? "",
      id: [...live].at(-1) ?? "",
    }));
  const refused = (asked: RemoteSessionScope, session: string, options?: Options) =>
    Effect.gen(function* () {
      const before = received.length;
      const answer = yield* send(asked, session, options);
      expect(answer.status).toBe(404);
      expect(received.length, "nothing reaches the server").toBe(before);
    });
  const settled = Effect.promise(() => Promise.all(tasks));
  const deletes = () => received.filter(({ method }) => method === "DELETE");
  return {
    answer,
    call,
    deletes,
    live,
    open,
    received,
    refused,
    request,
    scope,
    send,
    settled,
  };
});

const Caller = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,24}$/u));
const Held = Schema.Literals(["none", "one"]);
const Refusal = Schema.Literals([401, 403]);
const Running = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 }));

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
  "refused-tool-call": property(
    { caller: Caller, text: Schema.String, status: Refusal },
    ({ caller, text, status }) =>
      Effect.gen(function* () {
        const { call, open, received, request, scope, send } = yield* remote;
        const mine = () => scope(caller, ["one", "two"]);
        const kept = yield* open(mine(), "one");
        const other = yield* open(mine(), "two");
        let ids = 0;
        const asking = (method: string, value: string, as: Name = "one") => ({
          as,
          message: {
            jsonrpc: "2.0",
            id: (ids += 1),
            method,
            params: { name: "publish", arguments: { value } },
          },
        });
        const publish = (value: string, as?: Name) => asking("tools/call", value, as);
        const refuse = { headers: { "x-executor-refuse": String(status) } };
        let opened = "";
        yield* Effect.promise(() =>
          call(mine(), async () => {
            const sends = async (session: string, options: Options, answer: number) => {
              const before = received.length;
              const { status } = await request(session, options);
              expect([status, received.length - before]).toEqual([answer, 1]);
            };
            const reply = { jsonrpc: "2.0", id: "ping", result: {} };
            await sends(kept.handle, publish(`${text} done`), 200);
            await sends(kept.handle, { as: "one", message: reply, ...refuse }, status);
            await sends(kept.handle, { ...asking("tools/list", text), ...refuse }, status);
            await sends(kept.handle, { ...publish(text), ...refuse }, status);
            const long = { headers: { ...refuse.headers, "x-executor-long": "1" } };
            await sends(kept.handle, { ...publish(`${text} long`), ...long }, status);
            opened = (await request(null, { as: "one" })).headers.get(header) ?? "";
            await sends(opened, asking("tools/list", text), 200);
            await sends(opened, publish(`${text} done`), 200);
            await sends(opened, publish(`${text} other`), 200);
            await sends(other.handle, publish(text, "two"), 200);
            for (const [value, answer] of [
              [text, notAllowed],
              [`${text} long`, ""],
            ] as const) {
              const before = received.length;
              const repeated = await request(opened, publish(value));
              expect(repeated.status, "the repeat is given the refusal").toBe(status);
              expect(await repeated.text(), "with its text when that is short").toBe(answer);
              expect(repeated.headers.get(header), "without the server's session").toBeNull();
              expect(received.length, "and does not reach the server").toBe(before);
            }
            await sends(opened, publish(text), 200);
            return new Response(null);
          }),
        );
        const next = yield* send(mine(), opened, publish(text));
        expect(next.status, "the next call reaches the server").toBe(200);
      }),
  ),
  "running-calls": property(
    { caller: Caller, running: Running, by: Schema.Literals(["own chat", "another chat"]) },
    ({ caller, running, by }) =>
      Effect.gen(function* () {
        const { answer, call, deletes, live, open, request, scope, send, settled } = yield* remote;
        const mine = () => scope(caller, ["one"]);
        const kept = yield* open(mine(), "one");
        const calls = Array.from({ length: running }, (_, at) => {
          const name = `call ${at}`;
          const answered = { text: "" };
          const ended = call(mine(), async () => {
            const slow = { as: "one", headers: { "x-slow": name } } as const;
            answered.text = await (await request(kept.handle, slow)).text();
            return new Response(null);
          });
          return { name, answered, ended };
        });
        const next = yield* open(mine(), "one");
        const closer = by === "own chat" ? mine() : scope(`${caller}-2`, ["one"]);
        const closed = yield* send(closer, kept.handle, { method: "DELETE", as: "one" });
        expect(closed.ok, "the app is answered at once").toBe(true);
        yield* Effect.forEach(calls, ({ name, answered, ended }) =>
          Effect.gen(function* () {
            expect(deletes(), `not ended before ${name} has its answer`).toEqual([]);
            answer(name);
            yield* Effect.promise(() => ended);
            expect(answered.text).toBe(`answer to ${name}`);
          }),
        );
        yield* settled;
        if (by === "another chat") {
          expect(deletes(), "only its own chat ends a session").toEqual([]);
          expect((yield* send(mine(), kept.handle, { as: "one" })).status).toBe(200);
          return;
        }
        expect(deletes().map(({ session }) => session)).toEqual([kept.id]);
        expect(deletes()[0]?.signed, "ended with the account that used it").toContain(
          credentials.one,
        );
        expect([...live]).toEqual([next.id]);
        expect((yield* send(mine(), next.handle, { as: "one" })).status).toBe(200);
      }),
  ),
  "unused-session": property(
    {
      caller: Caller,
      last: Schema.Literals([
        "none",
        "own",
        "answered",
        "unread",
        "failed",
        "closed too",
        "crowded",
      ]),
    },
    ({ caller, last }) =>
      Effect.gen(function* () {
        const { answer, call, deletes, live, open, request, scope, settled } = yield* remote;
        const mine = () => scope(caller, ["one"]);
        const kept = yield* open(mine(), "one");
        const slow = { as: "one", headers: { "x-slow": "it" } } as const;
        const close = () => request(kept.handle, { method: "DELETE", as: "one" });
        if (last === "none" || last === "own") {
          yield* Effect.promise(() =>
            call(mine(), async () => {
              if (last === "own") await request(kept.handle, slow);
              return close();
            }),
          );
          expect(live.has(kept.id), "a call ends a session no other call is on at once").toBe(
            false,
          );
        } else {
          const other = call(mine(), async () => {
            const given = await request(kept.handle, slow);
            if (last === "crowded")
              await Promise.all(
                Array.from({ length: 300 }, (_, at) =>
                  call(scope(`${caller}-${at}`, []), () => request(null)),
                ),
              );
            await call(mine(), close);
            expect(live.has(kept.id)).toBe(true);
            if (last === "closed too") await close();
            answer("it");
            if (last === "answered") await given.text();
            if (last === "failed") throw new Error("the call failed");
            return new Response(null);
          });
          yield* Effect.promise(() => other.catch(() => undefined));
          yield* settled;
        }
        expect(deletes().map(({ session }) => session)).toEqual([kept.id]);
        expect(live.has(kept.id)).toBe(false);
      }),
  ),
  "cold-worker": property({ caller: Caller }, ({ caller }) =>
    Effect.gen(function* () {
      const key = "1f".repeat(32);
      const rotatedKey = "2e".repeat(32);
      const live = new Set<string>();
      const received: Array<{ readonly method: string; readonly session: string | null }> = [];
      const upstream = async (input: RequestInfo | URL, init?: RequestInit) => {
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
        if (!live.has(session)) return new Response("Session not found", { status: 404 });
        return new Response(`on ${session}`, { headers: { [header]: session } });
      };
      const makeWorker = () =>
        isolateFetch(appNetworkModule, upstream).pipe(
          Effect.map((isolate) => {
            const run = within(isolate.module["withRemoteSessions"]);
            const send = (
              asked: RemoteSessionScope,
              session: string | null,
              method = "POST",
              url = "https://remote.example/mcp",
            ) =>
              Effect.promise(() =>
                run(
                  JSON.stringify(asked),
                  () =>
                    isolate.fetch(url, {
                      method,
                      headers: {
                        accept: session === null ? "application/json" : "text/event-stream",
                        b3: `trace-${received.length}`,
                        authorization: `Bearer ${credentials.one}1f_`,
                        ...(session === null
                          ? {}
                          : { [header]: session, "mcp-protocol-version": "2025-11-25" }),
                      },
                      ...(method === "POST" ? { body: "{}" } : {}),
                    }),
                  () => {},
                ),
              );
            return { send };
          }),
        );
      const scope = (
        call: string,
        who: string,
        account = "one",
        sessionKey = key,
      ): RemoteSessionScope => ({
        call,
        caller: who,
        accounts: [{ id: account, marks: [credentials.one] }],
        key: sessionKey,
      });

      const workerA = yield* makeWorker();
      const opened = yield* workerA.send(scope("c1", caller), null);
      const handle = opened.headers.get(header) ?? "";
      expect(handle).not.toBe("");
      expect(handle).not.toContain("real-1");
      expect(received.length).toBe(1);

      const workerB = yield* makeWorker();
      expect((yield* workerB.send(scope("c2", `${caller}-other`), handle)).status).toBe(404);
      expect((yield* workerB.send(scope("c3", caller, "two"), handle)).status).toBe(404);
      expect(
        (yield* workerB.send(scope("c4", caller), handle, "POST", "https://other.example/mcp"))
          .status,
      ).toBe(404);
      expect((yield* workerB.send(scope("c5", caller), `${handle}.x`)).status).toBe(404);
      expect((yield* workerB.send(scope("c6", caller, "one", rotatedKey), handle)).status).toBe(
        404,
      );
      expect(received.length).toBe(1);

      const [firstB, secondB] = yield* Effect.all(
        [workerB.send(scope("c7", caller), handle), workerB.send(scope("c8", caller), handle)],
        { concurrency: "unbounded" },
      );
      expect(firstB.status).toBe(200);
      expect(secondB.status).toBe(200);
      expect(yield* Effect.promise(() => firstB.text())).toBe("on real-1");
      expect(received.slice(1).map((r) => r.session)).toEqual(["real-1", "real-1"]);
      expect(firstB.headers.get(header)).toBe(handle);

      const closed = yield* workerB.send(scope("c9", caller), handle, "DELETE");
      expect(closed.ok).toBe(true);
      const countAfterDelete = received.length;
      const afterDelete = yield* workerB.send(scope("c10", caller), handle);
      expect(afterDelete.status).toBe(404);
      expect(received.length).toBe(countAfterDelete);

      const workerC = yield* makeWorker();
      const afterDeleteCold = yield* workerC.send(scope("c11", caller), handle);
      expect(afterDeleteCold.status).toBe(404);
      const countAfter404 = received.length;
      const replayAfter404 = yield* workerC.send(scope("c12", caller), handle);
      expect(replayAfter404.status).toBe(404);
      expect(received.length).toBe(countAfter404);
    }),
  ),
});
