import { resolveOrganizationReference } from "./organization-reference.ts";
import type { AuthContext } from "@better-auth/core";
import { AppSignInId } from "apps/ui/auth/contracts";
import { UiFailed, UiForbidden, UiUnauthorized } from "apps/ui/contracts";
import { refuse } from "./auth-telemetry.ts";
import { mayImpersonate, type ImpersonationPolicy } from "./impersonation-policy.ts";
import { Clock, Effect, Redacted, Result, Schema } from "effect";
import {
  AppUiAttempt,
  AppUiGrant,
  AppUiRecord,
  AppUiSession,
  HostedAppSessions,
  type AppUiParent,
  type AppUiTarget,
} from "../contracts/app-ui.ts";
import { GrantPolicy } from "@executor-js/mcp-auth/grants";
import { Principal } from "../contracts/auth.ts";
import {
  OrganizationId,
  OrganizationRole,
  OrganizationSlug,
  organizationOwner,
} from "../contracts/organization.ts";

const unavailable = () => new UiFailed({ reason: "unavailable" });
const sameTarget = (a: AppUiTarget, b: AppUiTarget) =>
  a.app === b.app &&
  a.organization === b.organization &&
  a.origin === b.origin &&
  a.slug === b.slug;
const Parent = Schema.Struct({
  userId: Principal.fields.userId,
  expiresAt: Schema.Date,
  impersonatedBy: Schema.optional(Schema.NullOr(Principal.fields.userId)),
});
const Grant = Schema.Struct({
  userId: Principal.fields.userId,
  clientId: Schema.String,
  resource: OrganizationId,
  revoked: Schema.Boolean,
  connection: Schema.NullOr(Schema.String),
  policy: Schema.fromJsonString(GrantPolicy),
});
const Client = Schema.Struct({
  clientDiscoveryId: Schema.optional(Schema.NullOr(Schema.String)),
  disabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
const sessionLimitMs = 7 * 24 * 60 * 60_000;
const Organization = Schema.Struct({ id: OrganizationId, slug: OrganizationSlug });
const Membership = Schema.Struct({ role: OrganizationRole });
const Stored = Schema.Struct({ value: Schema.String, expiresAt: Schema.Date });
const recordJson = Schema.fromJsonString(AppUiRecord);
const inOrder = <A, B, E1, E2>(first: Effect.Effect<A, E1>, second: Effect.Effect<B, E2>) =>
  Effect.all([Effect.result(first), Effect.result(second)], { concurrency: "unbounded" }).pipe(
    Effect.flatMap(([a, b]) =>
      Result.isFailure(a)
        ? Effect.fail<E1 | E2>(a.failure)
        : Result.isFailure(b)
          ? Effect.fail<E1 | E2>(b.failure)
          : Effect.succeed([a.success, b.success] as const),
    ),
  );

export const hostedAppSessions = (
  context: {
    readonly internalAdapter: Pick<
      AuthContext["internalAdapter"],
      "createVerificationValue" | "findVerificationValue" | "consumeVerificationValue"
    >;
    readonly adapter: Pick<AuthContext["adapter"], "findOne" | "findMany">;
  },
  crypto: Crypto,
  impersonation: ImpersonationPolicy = "off",
) => {
  const query = <A>(call: () => Promise<A>) => Effect.tryPromise({ try: call, catch: unavailable });
  const nonce = Effect.sync(() =>
    Redacted.make(
      Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
    ),
  );
  const digest = (value: Redacted.Redacted<string>) =>
    query(async () =>
      Array.from(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(value))),
        ),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join(""),
    );
  const key = (kind: "attempt" | "grant" | "session", id: string) =>
    `executor-app-ui:v1:${kind}:${id}`;
  const put = (identifier: string, value: typeof AppUiRecord.Type, expiresAt: Date) =>
    Schema.encodeEffect(recordJson)(value).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap((value) =>
        query(() =>
          context.internalAdapter.createVerificationValue({ identifier, value, expiresAt }),
        ),
      ),
      Effect.asVoid,
    );
  const read = (identifier: string, consume = false) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        consume
          ? context.internalAdapter.consumeVerificationValue(identifier)
          : context.internalAdapter.findVerificationValue(identifier),
      );
      if (row === null) return yield* refuse("unknown", new UiUnauthorized());
      const stored = yield* Schema.decodeUnknownEffect(Stored)(row).pipe(
        Effect.mapError(unavailable),
      );
      if (stored.expiresAt.getTime() <= (yield* Clock.currentTimeMillis))
        return yield* refuse("expired", new UiUnauthorized());
      return yield* Schema.decodeUnknownEffect(recordJson)(stored.value).pipe(
        Effect.mapError(unavailable),
      );
    });
  const signInSession = (id: typeof Principal.Type.sessionId, user: typeof Principal.Type.userId) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        context.adapter.findOne({
          model: "session",
          where: [{ field: "id", value: id }],
          select: ["userId", "expiresAt", "impersonatedBy"],
        }),
      );
      if (row === null) return yield* refuse("revoked", new UiUnauthorized());
      const session = yield* Schema.decodeUnknownEffect(Parent)(row).pipe(
        Effect.mapError(unavailable),
      );
      if (session.userId !== user) return yield* refuse("wrong_resource", new UiUnauthorized());
      if (session.expiresAt.getTime() <= (yield* Clock.currentTimeMillis))
        return yield* refuse("expired", new UiUnauthorized());
      const impersonator = session.impersonatedBy;
      if (
        typeof impersonator === "string" &&
        !(yield* query(() => mayImpersonate(context.adapter, impersonation, impersonator)))
      )
        return yield* refuse("revoked", new UiUnauthorized());
      return { expiresAt: session.expiresAt, impersonatedBy: impersonator };
    });
  const oauthGrant = (
    id: Extract<AppUiParent, { readonly grant: unknown }>["grant"],
    user: typeof Principal.Type.userId,
    target: Pick<AppUiTarget, "organization">,
  ) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        context.adapter.findOne({
          model: "mcpGrant",
          where: [{ field: "id", value: id }],
          select: ["userId", "clientId", "resource", "revoked", "connection", "policy"],
        }),
      );
      if (row === null) return yield* refuse("revoked", new UiUnauthorized());
      const grant = yield* Schema.decodeUnknownEffect(Grant)(row).pipe(
        Effect.mapError(unavailable),
      );
      if (grant.revoked) return yield* refuse("revoked", new UiUnauthorized());
      if (grant.userId !== user || grant.resource !== target.organization)
        return yield* refuse("wrong_resource", new UiUnauthorized());
      if (grant.connection !== null || grant.policy.kind !== "all")
        return yield* refuse("resource_denied", new UiForbidden());
      const clientRow = yield* query(() =>
        context.adapter.findOne({
          model: "oauthClient",
          where: [{ field: "clientId", value: grant.clientId }],
          select: ["clientDiscoveryId", "disabled"],
        }),
      );
      if (clientRow === null) return yield* refuse("revoked", new UiUnauthorized());
      const client = yield* Schema.decodeUnknownEffect(Client)(clientRow).pipe(
        Effect.mapError(unavailable),
      );
      if (typeof client.clientDiscoveryId === "string" || client.disabled === true)
        return yield* refuse("revoked", new UiUnauthorized());
      return {
        expiresAt: new Date((yield* Clock.currentTimeMillis) + sessionLimitMs),
        impersonatedBy: undefined,
      };
    });
  const parent = (
    from: AppUiParent,
    user: typeof Principal.Type.userId,
    target: Pick<AppUiTarget, "organization">,
  ) =>
    Effect.gen(function* () {
      return typeof from === "string"
        ? yield* signInSession(from, user)
        : yield* oauthGrant(from.grant, user, target);
    });
  const membership = (
    user: typeof Principal.Type.userId,
    target: Pick<AppUiTarget, "organization">,
  ) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        context.adapter.findOne({
          model: "member",
          where: [
            { field: "userId", value: user },
            { field: "organizationId", value: target.organization },
          ],
          select: ["role"],
        }),
      );
      if (row === null) return yield* refuse("not_member", new UiForbidden());
      const member = yield* Schema.decodeUnknownEffect(Membership)(row).pipe(
        Effect.mapError(() => new UiForbidden()),
      );
      return {
        organization: target.organization,
        owner: organizationOwner(target.organization),
        role: member.role,
      };
    });
  const access = (
    from: AppUiParent,
    user: typeof Principal.Type.userId,
    target: Pick<AppUiTarget, "organization">,
  ) =>
    inOrder(parent(from, user, target), membership(user, target)).pipe(
      Effect.map(([, access]) => access),
    );
  return HostedAppSessions.of({
    organization: (find) =>
      Effect.gen(function* () {
        const target =
          "reference" in find
            ? {
                id: yield* resolveOrganizationReference(context.adapter, find.reference).pipe(
                  Effect.catchTags({
                    OrganizationForbidden: () =>
                      refuse("organization_not_found", new UiForbidden()),
                    AuthenticationUnavailable: () => Effect.fail(unavailable()),
                  }),
                ),
              }
            : find;
        const row = yield* query(() =>
          context.adapter.findOne({
            model: "organization",
            where: [
              "id" in target
                ? { field: "id", value: target.id }
                : { field: "slug", value: target.slug },
            ],
            select: ["id", "slug"],
          }),
        );
        if (row === null) return yield* refuse("organization_not_found", new UiForbidden());
        return yield* Schema.decodeUnknownEffect(Organization)(row).pipe(
          Effect.mapError(unavailable),
        );
      }),
    access,
    begin: (target, returnTo) =>
      Effect.gen(function* () {
        const request = AppSignInId.make(Redacted.value(yield* nonce));
        const proof = yield* nonce;
        yield* put(
          key("attempt", request),
          { kind: "attempt", target, returnTo, proof: yield* digest(proof) },
          new Date((yield* Clock.currentTimeMillis) + 10 * 60_000),
        );
        return { request, proof };
      }),
    pending: (request) =>
      read(key("attempt", request)).pipe(
        Effect.flatMap((attempt) =>
          Schema.is(AppUiAttempt)(attempt)
            ? Effect.succeed({ target: attempt.target, returnTo: attempt.returnTo })
            : Effect.fail(unavailable()),
        ),
      ),
    grant: (request, target, from, user) =>
      Effect.gen(function* () {
        const code = yield* nonce;
        yield* put(
          key("grant", yield* digest(code)),
          { kind: "grant", request, target, parent: from, user },
          new Date((yield* Clock.currentTimeMillis) + 60_000),
        );
        return code;
      }),
    complete: (target, request, code, proof) =>
      Effect.gen(function* () {
        const attemptKey = key("attempt", request);
        const grantKey = key("grant", yield* digest(code));
        const [attempt, grant, verifier] = yield* Effect.all(
          [read(attemptKey), read(grantKey), digest(proof)],
          { concurrency: "unbounded" },
        );
        if (
          !Schema.is(AppUiAttempt)(attempt) ||
          !Schema.is(AppUiGrant)(grant) ||
          grant.request !== request ||
          !sameTarget(attempt.target, target) ||
          !sameTarget(grant.target, target) ||
          attempt.proof !== verifier
        )
          return yield* new UiUnauthorized();
        const [session] = yield* inOrder(
          parent(grant.parent, grant.user, target),
          membership(grant.user, target),
        );
        yield* Effect.all([read(attemptKey, true), read(grantKey, true)], {
          concurrency: "unbounded",
        });
        const token = yield* nonce;
        const expiresAt = new Date(
          Math.min(session.expiresAt.getTime(), (yield* Clock.currentTimeMillis) + sessionLimitMs),
        );
        yield* put(
          key("session", yield* digest(token)),
          { kind: "session", target, parent: grant.parent, user: grant.user },
          expiresAt,
        );
        return { token, returnTo: attempt.returnTo, expiresAt };
      }),
    current: (target, token) =>
      Effect.gen(function* () {
        const session = yield* read(key("session", yield* digest(token)));
        if (!Schema.is(AppUiSession)(session) || !sameTarget(session.target, target))
          return yield* refuse("wrong_resource", new UiUnauthorized());
        const login = yield* parent(session.parent, session.user, target).pipe(
          Effect.catchTag("UiForbidden", () => Effect.fail(new UiUnauthorized())),
        );
        return typeof login.impersonatedBy === "string"
          ? { userId: session.user, impersonatedBy: login.impersonatedBy }
          : { userId: session.user };
      }),
  });
};
