import { expect } from "@effect/vitest";
import {
  makeControlledClock,
  property,
  requestHeader,
  tests,
  type ControlledClock,
} from "@executor-js/lab";
import { AppSkillBundle, type AppId, type AppSlug, type VersionId } from "@executor-js/sdk/core";
import { Clock, Context, Deferred, Effect, Fiber, Option, Predicate, Schema } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";
import declarations from "./skill-listings.verifies.ts";

const Caller = Context.Reference<string>("test/mcp-skill-listings/Caller", {
  defaultValue: () => "nobody",
});

const app = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: "dpl_notes" as VersionId,
};

const bundleFor = Schema.decodeUnknownSync(AppSkillBundle);
const skillName = (caller: string) => `for-${caller}`;
const bundleOf = (caller: string) =>
  bundleFor({
    revision: "0".repeat(64),
    app: { id: app.id, name: app.name, slug: app.slug },
    version: app.activeVersion,
    skills: [
      {
        name: skillName(caller),
        description: `Notes skill for ${caller}.`,
        files: [
          {
            path: "SKILL.md",
            content: `---\nname: ${skillName(caller)}\ndescription: Notes skill for ${caller}.\n---\n\nUse the notes app.\n`,
          },
        ],
      },
    ],
  });

const fakeBackend = (loads: Array<string>, gate: Deferred.Deferred<void>): McpBackend<Error> => {
  const unused = Effect.die("not used by these tests");
  return {
    listSkills: () => unused,
    readSkill: () => unused,
    openSkill: () => unused,
    bundleSkills: () =>
      Effect.gen(function* () {
        const caller = yield* Caller;
        loads.push(caller);
        yield* Deferred.await(gate);
        return bundleOf(caller);
      }),
    authorizeElicitation: () => Effect.void,
    listApps: () => Effect.succeed([app]),
    listAccounts: () => Effect.succeed({}),
    listTools: () => unused,
    searchableTools: () => unused,
    searchTools: () => unused,
    callTool: () => unused,
    resumeInvocation: () => unused,
    findEventSubscription: () => Effect.succeed(null),
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
  };
};

const JsonText = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JsonText);
type Message = Readonly<Record<string, unknown>>;
const messagesOf = (text: string): ReadonlyArray<Message> =>
  text
    .split("\n")
    .map((line) => (line.startsWith("data:") ? line.slice("data:".length).trim() : line.trim()))
    .flatMap((line) => {
      const decoded = decodeJson(line);
      if (Option.isNone(decoded)) return [];
      const value = decoded.value;
      if (Array.isArray(value)) return value.filter(Predicate.isReadonlyObject);
      return Predicate.isReadonlyObject(value) ? [value] : [];
    });
const record = (value: unknown): Message => (Predicate.isReadonlyObject(value) ? value : {});
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const protocol = "2025-06-18";

const server = (clock: ControlledClock, loads: Array<string>, gate: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const host = yield* makeMcp({
      backend: fakeBackend(loads, gate),
      caller: Effect.map(Caller, (caller) => caller),
      mode: Effect.succeed("model"),
      instructions: "# Executor",
      limits: defaultMcpLimits,
      annotateSkillRead: () => Effect.void,
    });
    let ids = 0;
    const post = (
      caller: string,
      body: Message,
      session: string | undefined,
      request: string | undefined,
    ) =>
      Effect.gen(function* () {
        const incoming = HttpServerRequest.fromWeb(
          new Request("http://mcp.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              ...(session === undefined
                ? {}
                : { "mcp-session-id": session, "mcp-protocol-version": protocol }),
              ...(request === undefined ? {} : { [requestHeader]: request }),
            },
            body: JSON.stringify(body),
          }),
        );
        const answered = { session, text: "" };
        yield* HttpEffect.toHandled(
          host.http.pipe(Effect.provideService(Caller, caller)),
          (_request, response) =>
            Effect.gen(function* () {
              const web = HttpServerResponse.toWeb(response, {
                context: yield* Effect.context<never>(),
              });
              answered.text = yield* Effect.promise(() => web.text());
              answered.session = web.headers.get("mcp-session-id") ?? session;
            }),
        ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, incoming));
        return { session: answered.session, messages: messagesOf(answered.text) };
      });
    const connect = (caller: string) =>
      Effect.gen(function* () {
        const opened = yield* post(
          caller,
          {
            jsonrpc: "2.0",
            id: 0,
            method: "initialize",
            params: {
              protocolVersion: protocol,
              capabilities: {},
              clientInfo: { name: "skills-client", version: "1" },
            },
          },
          undefined,
          undefined,
        );
        const session = opened.session;
        yield* post(
          caller,
          { jsonrpc: "2.0", method: "notifications/initialized" },
          session,
          undefined,
        );
        return Effect.gen(function* () {
          ids += 1;
          const id = ids;
          const tracked = yield* clock.track(`skills/list as ${caller}`);
          const answered = yield* post(
            caller,
            { jsonrpc: "2.0", id, method: "skills/list", params: {} },
            session,
            tracked.id,
          ).pipe(Effect.ensuring(tracked.done));
          const reply = answered.messages.find((message) => message["id"] === id) ?? {};
          expect(reply["id"]).toBe(id);
          expect(reply["error"]).toBeUndefined();
          return list(record(reply["result"])["skills"])
            .map((skill) => record(record(skill)["frontmatter"])["name"])
            .toSorted();
        });
      });
    return { connect };
  });

tests(declarations, {
  "overlapping-listings-get-their-own-skills": property(
    {
      others: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
      again: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 })),
    },
    ({ others, again }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const loads: Array<string> = [];
        const gate = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const { connect } = yield* server(clock, loads, gate);
          const first = "first";
          const otherCallers = Array.from({ length: others }, (_, index) => `other-${index}`);
          const callers = [first, ...otherCallers];
          const firstListing = yield* connect(first);
          const overlapping = [
            ...(yield* Effect.forEach(otherCallers, connect)),
            ...(yield* Effect.forEach(Array.from({ length: again }), () => connect(first))),
          ];

          const running = yield* clock.fork(firstListing);
          yield* clock.settle;
          expect(loads).toEqual([first]);
          const overlapped = yield* Effect.forEach(overlapping, (listing) => clock.fork(listing));
          yield* clock.settle;
          const started = loads.toSorted();
          yield* Deferred.succeed(gate, undefined);

          const answered = yield* Effect.forEach([running, ...overlapped], Fiber.join);
          const askedBy = [...callers, ...Array.from({ length: again }, () => first)];
          expect(answered).toEqual(askedBy.map((caller) => [skillName(caller)]));
          expect(started).toEqual(callers.toSorted());
          expect(loads.toSorted()).toEqual(callers.toSorted());

          expect(yield* firstListing).toEqual([skillName(first)]);
          expect(loads).toHaveLength(callers.length + 1);
        }).pipe(Effect.provideService(Clock.Clock, clock.clock));
      }),
    { runs: 20 },
  ),
  "each-listing-has-its-own-deadline": property(
    { delay: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_999 })) },
    ({ delay }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const loads: Array<string> = [];
        const gate = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const { connect } = yield* server(clock, loads, gate);
          const first = yield* connect("reader");
          const second = yield* connect("reader");
          const earlier = yield* clock.fork(first);
          yield* clock.advance(delay);
          const later = yield* clock.fork(second);
          yield* clock.advance(5_000 - delay);
          yield* Deferred.succeed(gate, undefined);

          expect(yield* Fiber.join(earlier)).toEqual([]);
          expect(yield* Fiber.join(later)).toEqual([skillName("reader")]);
          expect(loads).toEqual(["reader"]);
        }).pipe(Effect.provideService(Clock.Clock, clock.clock));
      }),
    { runs: 10 },
  ),
});
