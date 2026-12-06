/**
 * Asking the person a question from a `Toolkit` tool handler, on the
 * request-scoped MCP server. Adapted from the independent design's
 * `spikes/mcp/ask.ts`; built only on Effect's public MCP types.
 *
 * MCP 2026-07-28 asks by result: the server answers "input required" and the
 * client calls again with the answers. Effect's `McpServer` carries that for
 * tools registered by hand, but a `Toolkit` handler cannot return it. So:
 *
 * - `Ask.ask` looks for the answer in the request. With none, it records the
 *   question and stops the handler.
 * - `Ask.layer`, a global MCP middleware, turns a stopped handler with recorded
 *   questions into `InputRequired`. Earlier answers ride in `requestState`,
 *   signed with a key kept in the app's own database, so a tool can ask several
 *   questions in turn and a question survives the app being stopped. It reads
 *   only a `requestState` it sealed: another one, such as `RemoteMcp.proxy`'s,
 *   goes on to its tool untouched and answers none of `ask`'s questions.
 *
 * The handler runs again from the top each round, so what it does before
 * `ask` must be safe to repeat.
 *
 * ```ts
 * clear_notes: () => Effect.gen(function*() {
 *   const { confirm } = yield* Ask.ask({ message: "Delete all your notes?", schema: Schema.Struct({ confirm: Schema.Boolean }) })
 *   if (!confirm) return "Kept your notes"
 *   ...
 * })
 *
 * McpServer.toolkit(Tools).pipe(Layer.provide(Ask.layer), ...)
 * ```
 */
import { Context, Effect, Option, Result, Schema } from "effect";
import { McpSchema } from "effect/ai";
import * as McpServer from "./McpServer.ts";
import { Base64Url } from "effect/encoding";
import { KeyValueStore } from "effect/persistence";
import * as Session from "./Session.ts";

type Answer = Record<string, unknown>;

interface Answered {
  readonly question: string;
  readonly answer: Answer;
}

interface Round {
  /** Answers from earlier rounds and this one, each with the question it answered. */
  readonly answers: Record<string, Answered>;
  /** Questions asked in this round that had no answer, and what each asked. */
  readonly asked: Record<string, McpSchema.McpInputRequest>;
  readonly questions: Record<string, string>;
  count: number;
}

interface Sealed {
  readonly scope: string;
  readonly answers: Record<string, Answered>;
  readonly asked: Record<string, string>;
}

const CurrentRound = Context.Reference<Round | undefined>("apps/Ask/CurrentRound", {
  defaultValue: () => undefined,
});

const KEY_NAME = "apps/ask/state-key";

/**
 * What every `requestState` `Ask.layer` seals starts with, so it can tell its own from another
 * middleware's or tool's. A sealed body is base64url, which never holds a `.`, so no state sealed
 * any other way here (`RemoteMcp.proxy`'s is `<base64url>.<signature>`) starts with it.
 */
const STATE_TAG = "ask.";

const hmac = (key: string, text: string) =>
  Effect.promise(async () => {
    const encoder = new TextEncoder();
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return Base64Url.encode(
      new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(text))),
    );
  });

/**
 * Asks the person a question. The same arguments as `McpServer.elicit`.
 * Fails with `ElicitationDeclined` when they decline; a cancel stops the call.
 * An answer counts only for the question it was given to: if the call asks
 * something else in that place on a later round, it is asked again.
 */
export const ask = <S extends Schema.ConstraintEncoder<Record<string, unknown>, unknown>>(options: {
  readonly message: string;
  readonly schema: S;
}): Effect.Effect<S["Type"], McpSchema.ElicitationDeclined, S["DecodingServices"]> =>
  Effect.gen(function* () {
    const round = yield* CurrentRound;
    if (round === undefined)
      return yield* Effect.die(new Error("Ask.ask: Ask.layer is not installed on this MCP server"));
    const key = `q${round.count++}`;
    const requestedSchema = Schema.toJsonSchemaDocument(options.schema).schema;
    const request = { mode: "form", message: options.message, requestedSchema } as const;
    const question = JSON.stringify(request);
    const answered = round.answers[key];
    if (answered === undefined || answered.question !== question) {
      round.asked[key] = { method: "elicitation/create", params: request };
      round.questions[key] = question;
      return yield* Effect.interrupt;
    }
    switch (answered.answer["action"]) {
      case "accept":
        return yield* Effect.orDie(
          Schema.decodeUnknownEffect(options.schema)(answered.answer["content"]),
        );
      case "cancel":
        return yield* Effect.interrupt;
      default:
        return yield* new McpSchema.ElicitationDeclined({ request: request as never });
    }
  });

/** The global MCP middleware that makes `ask` work. Needs `KeyValueStore` (the app's database). */
export const layer = McpServer.middleware(
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const stored = yield* Effect.orDie(store.get(KEY_NAME));
    if (stored === undefined)
      yield* Effect.orDie(
        store.set(KEY_NAME, Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)))),
      );
    let key = stored ?? (yield* Effect.orDie(store.get(KEY_NAME))) ?? "";
    const reread = Effect.map(Effect.orDie(store.get(KEY_NAME)), (current) => {
      if (current !== undefined) key = current;
      return current !== undefined;
    });

    const seal = (sealed: Sealed) => {
      const body = Base64Url.encode(JSON.stringify(sealed));
      return Effect.map(hmac(key, body), (signature) => `${STATE_TAG}${body}.${signature}`);
    };
    const verified = Effect.fnUntraced(function* (body: string, signature: string) {
      if (signature === (yield* hmac(key, body))) return true;
      if (!(yield* reread)) return false;
      return signature === (yield* hmac(key, body));
    });
    const unseal = Effect.fnUntraced(function* (scope: string, state: string | undefined) {
      if (state === undefined || !state.startsWith(STATE_TAG))
        return { scope, answers: {}, asked: {} } as Sealed;
      const [body, signature, extra] = state.slice(STATE_TAG.length).split(".");
      if (
        body === undefined ||
        signature === undefined ||
        extra !== undefined ||
        !(yield* verified(body, signature))
      ) {
        return yield* new McpSchema.InvalidParams({ message: "requestState failed verification" });
      }
      const decoded = Base64Url.decodeString(body);
      if (Result.isFailure(decoded))
        return yield* new McpSchema.InvalidParams({ message: "requestState is malformed" });
      const parsed = JSON.parse(decoded.success) as Sealed;
      if (parsed.scope !== scope) {
        return yield* new McpSchema.InvalidParams({
          message: "requestState belongs to another request",
        });
      }
      return parsed;
    });

    return (effect, { method, payload, requestContext, target }) => {
      if (method !== "tools/call") return effect;
      return Effect.gen(function* () {
        const caller = yield* Effect.option(Session.current);
        const who = Option.match(caller, {
          onNone: () => "",
          onSome: (session) => session.user.id,
        });
        const scope = `${who}:${target}:${JSON.stringify((payload as { arguments?: unknown }).arguments ?? {})}`;
        const earlier = yield* unseal(scope, requestContext.requestState);
        const answers: Record<string, Answered> = { ...earlier.answers };
        const responses = (requestContext.inputResponses ?? {}) as Record<string, Answer>;
        for (const [question, asked] of Object.entries(earlier.asked)) {
          const answer = responses[question];
          if (answer !== undefined) answers[question] = { question: asked, answer };
        }
        const round: Round = { answers, asked: {}, questions: {}, count: 0 };
        return yield* effect.pipe(
          Effect.provideService(CurrentRound, round),
          Effect.catchCause((cause) =>
            Object.keys(round.asked).length === 0
              ? Effect.failCause(cause)
              : Effect.map(
                  seal({ scope, answers: round.answers, asked: round.questions }),
                  // external: McpServer.middleware's result type is opaque; McpServer passes an InputRequired result through to the protocol.
                  (requestState) =>
                    new McpSchema.InputRequired({
                      inputRequests: round.asked,
                      requestState,
                    }) as never,
                ),
          ),
        );
      });
    };
  }),
  { global: true },
);
