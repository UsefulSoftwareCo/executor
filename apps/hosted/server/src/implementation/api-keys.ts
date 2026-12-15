import { apiKey } from "@better-auth/api-key";
import type { GenericEndpointContext } from "@better-auth/core";
import { fullAuthority } from "@executor-js/authorization";
import { authCall } from "@executor-js/mcp-auth/oauth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { Effect, Option, Redacted, Schema } from "effect";
import {
  ApiKeyId,
  ApiKeyMetadata,
  browserManagedKeyName,
  CreateApiKey,
  managedKeyName,
} from "../contracts/api-keys.ts";
import { OrganizationId } from "../contracts/organization.ts";

export const apiKeys = apiKey({
  defaultPrefix: "exp_",
  requireName: true,
  maximumNameLength: 80,
  enableSessionForAPIKeys: false,
  rateLimit: { enabled: false },
  keyExpiration: { minExpiresIn: 1 / 86400 },
  enableMetadata: true,
});

const KeyMetadata = Schema.NullOr(ApiKeyMetadata);
export const apiKeyManagement = createAuthMiddleware(async (ctx) => {
  if (!ctx.path?.startsWith("/api-key/") || ctx.request === undefined) return;
  if (ctx.headers?.has("authorization")) throw new APIError("FORBIDDEN");
  if (ctx.method !== "GET" && ctx.headers?.get("origin") !== new URL(ctx.context.baseURL).origin)
    throw new APIError("FORBIDDEN");
  if (ctx.path === "/api-key/create") {
    const input = Schema.decodeUnknownOption(CreateApiKey, { onExcessProperty: "error" })(ctx.body);
    if (Option.isNone(input)) throw new APIError("BAD_REQUEST");
    const trimmedName = input.value.name.trim();
    if (trimmedName === managedKeyName)
      throw new APIError("BAD_REQUEST", {
        message: "That name is reserved for the Executor app's own key. Choose another name.",
      });
    if (trimmedName === browserManagedKeyName)
      throw new APIError("BAD_REQUEST", {
        message: "That name is reserved for Executor Browser's own key. Choose another name.",
      });
    const organization = input.value.metadata?.organization;
    if (organization !== undefined) {
      const session = await getSessionFromCtx(ctx);
      if (session === null) throw new APIError("UNAUTHORIZED");
      const member = await ctx.context.adapter.findOne({
        model: "member",
        where: [
          { field: "userId", value: session.user.id },
          { field: "organizationId", value: organization },
        ],
        select: ["id"],
      });
      if (member === null)
        throw new APIError("FORBIDDEN", {
          message: "You are not a member of that organization.",
        });
    }
  }
  if (!["/api-key/create", "/api-key/list", "/api-key/get", "/api-key/delete"].includes(ctx.path))
    throw new APIError("NOT_FOUND");
});

const identity = (
  ctx: GenericEndpointContext,
  key: { id: string; name?: string | null; referenceId: string; metadata: unknown },
) =>
  Effect.gen(function* () {
    const user = yield* authCall(() =>
      ctx.context.adapter.findOne({
        model: "user",
        where: [{ field: "id", value: key.referenceId }],
        select: ["id"],
      }),
    );
    if (user === null) return yield* Effect.fail(new APIError("UNAUTHORIZED"));
    const id = yield* Schema.decodeUnknownEffect(ApiKeyId)(key.id).pipe(
      Effect.mapError(() => new APIError("SERVICE_UNAVAILABLE")),
    );
    const metadata = yield* Schema.decodeUnknownEffect(KeyMetadata)(key.metadata).pipe(
      Effect.mapError(() => new APIError("UNAUTHORIZED")),
    );
    if (metadata?.browserMcp === true || key.name === browserManagedKeyName) {
      return yield* Effect.fail(new APIError("FORBIDDEN"));
    }
    return {
      userId: key.referenceId,
      key: { id },
      policy: fullAuthority,
      organization: metadata?.organization,
    };
  });

export const requirePinnedOrganization = (
  identity: { readonly organization: OrganizationId | undefined },
  organization: OrganizationId,
) =>
  identity.organization === undefined || identity.organization === organization
    ? Effect.void
    : Effect.fail(
        new APIError("FORBIDDEN", {
          message: "This key belongs to a different organization.",
        }),
      );

export const apiKeyAccess = (ctx: GenericEndpointContext, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const result = yield* authCall(() =>
      apiKeys.endpoints.verifyApiKey({
        context: ctx.context,
        body: { key: Redacted.value(token) },
      }),
    );
    if (!result.valid || result.key === null)
      return yield* Effect.fail(new APIError("UNAUTHORIZED"));
    return yield* identity(ctx, result.key);
  });

export const browserPersonalTokenAccess = (
  ctx: GenericEndpointContext,
  origin: string,
  id: typeof ApiKeyId.Type,
) =>
  Effect.gen(function* () {
    const headers = ctx.headers;
    if (headers === undefined || headers.has("authorization") || headers.get("origin") !== origin)
      return yield* Effect.fail(new APIError("FORBIDDEN"));
    const key = yield* authCall(() =>
      apiKeys.endpoints.getApiKey({
        context: ctx.context,
        headers,
        query: { id },
      }),
    ).pipe(
      Effect.mapError((error) => (error.statusCode === 404 ? new APIError("UNAUTHORIZED") : error)),
    );
    if (!key.enabled || (key.expiresAt !== null && key.expiresAt.getTime() <= Date.now()))
      return yield* Effect.fail(new APIError("UNAUTHORIZED"));
    return yield* identity(ctx, key);
  });
