import type { AuthContext, BetterAuthPlugin } from "@better-auth/core";
import {
  registerSchemaCheck,
  runtimeSchemaCheckFor,
  schemaCheckFor,
} from "@better-auth/core/db/internal";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { Schema } from "effect";

type Adapter = AuthContext["adapter"];
type Statements = Parameters<Parameters<Adapter["transaction"]>[0]>[0];
type Query = Parameters<Statements["findMany"]>[0];

const pageSize = 500;
const Ids = Schema.Array(Schema.Struct({ id: Schema.String }));
const RefreshTokens = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    scopes: Schema.NullishOr(Schema.Array(Schema.String)),
    revoked: Schema.NullishOr(Schema.Date),
  }),
);

const everyPage = async <A>(
  adapter: Statements,
  query: Query,
  decode: (rows: unknown) => ReadonlyArray<A>,
) => {
  const found: Array<A> = [];
  for (;;) {
    const rows = decode(
      await adapter.findMany({
        ...query,
        limit: pageSize,
        offset: found.length,
        sortBy: { field: "id", direction: "asc" },
      }),
    );
    found.push(...rows);
    if (rows.length < pageSize) return found;
  }
};

const removeSessions = async (adapter: Statements, where: Query["where"]) => {
  const sessions = await everyPage(
    adapter,
    { model: "session", ...(where === undefined ? {} : { where }) },
    Schema.decodeUnknownSync(Ids),
  );
  if (sessions.length === 0) return 0;
  const ids = sessions.map(({ id }) => id);
  // external: Postgres locks a row against new references only when a unique column of it changes.
  for (const id of ids)
    await adapter.updateMany({
      model: "session",
      where: [{ field: "id", value: id }],
      update: { token: `ended-${id}` },
    });
  const now = new Date();
  const current: NonNullable<Query["where"]> = [
    { field: "sessionId", operator: "in", value: ids },
    { field: "expiresAt", operator: "gt", value: now },
  ];
  await adapter.updateMany({
    model: "oauthAccessToken",
    where: current,
    update: { revoked: now },
  });
  const bound = (
    await everyPage(
      adapter,
      { model: "oauthRefreshToken", where: current },
      Schema.decodeUnknownSync(RefreshTokens),
    )
  ).filter(({ scopes, revoked }) => revoked == null && !scopes?.includes("offline_access"));
  if (bound.length > 0)
    await adapter.updateMany({
      model: "oauthRefreshToken",
      where: [{ field: "id", operator: "in", value: bound.map(({ id }) => id) }],
      update: { revoked: now },
    });
  return adapter.deleteMany({
    model: "session",
    where: [{ field: "id", operator: "in", value: ids }],
  });
};

const endingAccess = <A extends Statements>(
  adapter: A,
  together: <B>(run: (statements: Statements) => Promise<B>) => Promise<B>,
): A => ({
  ...adapter,
  delete: (query: Parameters<Statements["delete"]>[0]) =>
    query.model === "session"
      ? together(async (statements) => {
          await removeSessions(statements, query.where);
        })
      : adapter.delete(query),
  deleteMany: (query: Parameters<Statements["deleteMany"]>[0]) =>
    query.model === "session"
      ? together((statements) => removeSessions(statements, query.where))
      : adapter.deleteMany(query),
});

const sessionAdapter = (adapter: Adapter): Adapter => {
  const wrapped: Adapter = {
    ...endingAccess(adapter, (run) => adapter.transaction(run)),
    transaction: (run) =>
      adapter.transaction((statements) =>
        run(endingAccess(statements, (nested) => nested(statements))),
      ),
  };
  const check = schemaCheckFor(adapter);
  if (check !== undefined)
    registerSchemaCheck(wrapped, check, {
      runtimeEnabled: runtimeSchemaCheckFor(adapter) !== undefined,
    });
  return wrapped;
};

const Target = Schema.Struct({ token: Schema.String });

const remains = createAuthMiddleware(async (ctx) => {
  if (ctx.context.returned instanceof Error) return;
  const { adapter } = ctx.context;
  const token =
    ctx.path === "/sign-out"
      ? await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret)
      : ctx.path === "/revoke-session"
        ? Schema.decodeUnknownSync(Target)(ctx.body).token
        : undefined;
  const left = async () => {
    if (typeof token === "string") {
      const person = ctx.context.session?.user.id;
      const where = [
        { field: "token", value: token },
        ...(person === undefined ? [] : [{ field: "userId", value: person }]),
      ];
      return (await adapter.findOne({ model: "session", where })) !== null;
    }
    if (ctx.path !== "/revoke-other-sessions") return false;
    const active = await getSessionFromCtx(ctx, { disableRefresh: true });
    if (active === null) return false;
    const others = await adapter.count({
      model: "session",
      where: [
        { field: "userId", value: active.user.id },
        { field: "id", operator: "ne", value: active.session.id },
        { field: "expiresAt", operator: "gt", value: new Date() },
      ],
    });
    return others > 0;
  };
  if (!(await left().catch(() => true))) return;
  ctx.context.responseHeaders?.delete("set-cookie");
  throw new APIError("SERVICE_UNAVAILABLE", {
    code: "SIGN_OUT_INCOMPLETE",
    message: "We could not sign you out. Try again.",
  });
});

export const sessionDeletion = {
  id: "executor-session-deletion",
  init: (context) => ({ context: { adapter: sessionAdapter(context.adapter) } }),
  hooks: {
    after: [
      {
        matcher: ({ path }) =>
          path === "/sign-out" || path === "/revoke-session" || path === "/revoke-other-sessions",
        handler: remains,
      },
    ],
  },
} satisfies BetterAuthPlugin;
