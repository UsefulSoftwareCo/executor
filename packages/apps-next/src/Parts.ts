/**
 * The options every part of an app's MCP server takes, whatever its tools come from (a
 * remote MCP server, an OpenAPI document, a GraphQL endpoint), and the helpers a part uses
 * to honour them on its `McpServer.toolCatalog`.
 *
 * ```ts
 * import { Parts, RemoteMcp, Session } from "apps"
 * import { Effect } from "effect"
 *
 * const options: Parts.PartOptions<Session.Session> = {
 *   operations: { block: ["delete_issue"] },
 *   approval: ({ tool }) => (tool === "archive_issue" ? "ask" : undefined),
 *   provided: { organizationId: Effect.map(Session.current, (s) => s.organization.id) },
 * }
 * ```
 */
import { Effect, Option, Predicate } from "effect";
import { McpSchema } from "effect/ai";
import * as Accounts from "./Accounts.ts";
import type * as Session from "./Session.ts";

/**
 * Which of a part's tools it serves: exactly one of `allow` or `block`, by the tool's own
 * name in its source (the remote's tool name, an OpenAPI operationId or generated name, a
 * GraphQL field's tool name), before the part's prefix. A tool left out is neither listed nor
 * callable.
 */
export type Operations =
  | { readonly allow: ReadonlyArray<string>; readonly block?: never }
  | { readonly block: ReadonlyArray<string>; readonly allow?: never };

/** What an approval function answers: ask the person, or do not ask. */
export type ApprovalAnswer = "ask" | "allow";

/**
 * Whether a person is asked before a tool runs, decided only on its name (as in
 * {@link Operations}) and the input it is given: `"ask"`, `"allow"` (skip the ask a write
 * would get; the tool stays a write), or `undefined` for the host's default. It runs before the
 * call, in its own request from Executor, and must not read state that can change before the
 * call. `input` never holds a {@link Provided} argument: the caller's value is dropped, since
 * the call sends the app's own in its place.
 */
export type Approval = (call: {
  readonly tool: string;
  readonly input: unknown;
}) => ApprovalAnswer | undefined;

/**
 * Arguments the app supplies and the model never sees, by input property name, each run as
 * the caller on every call.
 */
export type Provided<R> = Readonly<Record<string, Effect.Effect<unknown, Session.NoSession, R>>>;

/** The options every part takes. */
export interface PartOptions<R = never> {
  /** Which tools the part serves; see {@link Operations}. Default: all. */
  readonly operations?: Operations | undefined;
  /** Whether a person is asked before a tool runs; see {@link Approval}. */
  readonly approval?: Approval | undefined;
  /**
   * Arguments the app supplies; see {@link Provided}. Each is removed from every listed tool's
   * input schema, and filled on each call, dropping a value the model sent under that name.
   */
  readonly provided?: Provided<R> | undefined;
  /** Heads the part's instructions. */
  readonly description?: string | undefined;
}

/** The listed `_meta` key that tells Executor to ask {@link APPROVAL_METHOD} before a call. */
export const APPROVAL_META = "io.executor/approval" as const;

/**
 * The listed `_meta` key a part sets to its own revision of a tool's definition. Executor sends
 * it back with every call to that tool, in the call context's `revision`, and a part whose tool
 * has another revision now refuses the call, so a call never runs a definition other than the
 * one Executor listed and classified.
 */
export const REVISION_META = "io.executor/revision" as const;

/** The method Executor asks before calling a tool marked `per-call` under {@link APPROVAL_META}. */
export const APPROVAL_METHOD = "executor/approval" as const;

/** Whether a part serves the tool of this name, by its {@link Operations}. */
export const serves = (operations: Operations | undefined, name: string): boolean =>
  operations === undefined
    ? true
    : operations.allow !== undefined
      ? operations.allow.includes(name)
      : !operations.block.includes(name);

/**
 * The answer to `executor/approval` for a tool the part serves: the function's, `null` for the
 * host's default when there is none, and `"ask"` when it throws.
 */
export const approvalOf = (
  approval: Approval | undefined,
  tool: string,
  input: unknown,
): Effect.Effect<ApprovalAnswer | null> =>
  approval === undefined
    ? Effect.succeed(null)
    : Effect.try(() => approval({ tool, input }) ?? null).pipe(
        Effect.orElseSucceed((): ApprovalAnswer => "ask"),
      );

/** The tool as listed by a part with an approval function: marked `per-call`. */
export const markedForApproval = (approval: Approval | undefined, tool: McpSchema.Tool) =>
  approval === undefined
    ? tool
    : new McpSchema.Tool({ ...tool, _meta: { ...tool._meta, [APPROVAL_META]: "per-call" } });

const providedKeys = <R>(provided: Provided<R> | undefined) => Object.keys(provided ?? {});

/** The tool as listed, with every provided argument removed from its input schema. */
export const withoutProvided = <R>(provided: Provided<R> | undefined, tool: McpSchema.Tool) => {
  const keys = providedKeys(provided);
  if (keys.length === 0) return tool;
  const schema = tool.inputSchema as Readonly<Record<string, unknown>>;
  const properties = Predicate.isReadonlyObject(schema.properties)
    ? Object.fromEntries(
        Object.entries(schema.properties as Record<string, unknown>).filter(
          ([key]) => !keys.includes(key),
        ),
      )
    : schema.properties;
  const required = Array.isArray(schema.required)
    ? (schema.required as ReadonlyArray<string>).filter((key) => !keys.includes(key))
    : schema.required;
  return new McpSchema.Tool({
    ...tool,
    inputSchema: {
      ...schema,
      ...(properties === undefined ? {} : { properties }),
      ...(required === undefined ? {} : { required }),
    } as McpSchema.Tool["inputSchema"],
  });
};

/** The provided names that no tool in this listing takes, for a part to report. */
export const unusedProvided = <R>(
  provided: Provided<R> | undefined,
  tools: ReadonlyArray<McpSchema.Tool>,
): ReadonlyArray<string> => {
  const known = new Set(
    tools.flatMap((tool) => {
      const properties = (tool.inputSchema as Readonly<Record<string, unknown>>).properties;
      return Predicate.isReadonlyObject(properties) ? Object.keys(properties) : [];
    }),
  );
  return providedKeys(provided).filter((key) => !known.has(key));
};

/** A call's arguments without any argument the app provides, as an approval function sees them. */
export const withoutProvidedValues = <R>(
  provided: Provided<R> | undefined,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  const keys = providedKeys(provided);
  return keys.length === 0
    ? args
    : Object.fromEntries(Object.entries(args).filter(([key]) => !keys.includes(key)));
};

/** A call's arguments with every provided argument filled as the caller, over the model's value. */
export const withProvided = <R>(
  provided: Provided<R> | undefined,
  args: Readonly<Record<string, unknown>>,
): Effect.Effect<Readonly<Record<string, unknown>>, Session.NoSession, R> =>
  Effect.gen(function* () {
    if (provided === undefined) return args;
    const keys = providedKeys(provided);
    const kept: Record<string, unknown> = Object.fromEntries(
      Object.entries(args).filter(([key]) => !keys.includes(key)),
    );
    for (const [key, value] of Object.entries(provided)) kept[key] = yield* value;
    return kept;
  });

/**
 * A part's tool listing, or none while the caller has not linked a member account the part's
 * calls use, so the app lists its `connect` tool in their place. The accounts are the ones the
 * listing reads through `http`; a part whose listing never calls through `http` (an OpenAPI
 * document) says so with `listsThroughHttp: false`, and its `http` is run once to learn them,
 * however the author composed the client. A part with no `http`, or one that reads no member
 * account, lists as before.
 */
export const listedWhenLinked = <A, E, R, H, HE, HR>(
  http: Effect.Effect<H, HE, HR> | undefined,
  list: Effect.Effect<ReadonlyArray<A>, E, R>,
  listsThroughHttp: boolean,
): Effect.Effect<ReadonlyArray<A>, E, R | HR> =>
  Effect.gen(function* () {
    if (http === undefined) return yield* list;
    const listed = yield* Accounts.accountsReadBy(list);
    const accounts = listsThroughHttp
      ? listed.accounts
      : Option.match(yield* Effect.option(Accounts.accountsReadBy(http)), {
          onNone: () => [],
          onSome: (read) => read.accounts,
        });
    if (accounts.length === 0) return listed.value;
    const unlinked = new Set((yield* Accounts.callerUnlinked).map((account) => account.name));
    return accounts.some((name) => unlinked.has(name)) ? [] : listed.value;
  });
