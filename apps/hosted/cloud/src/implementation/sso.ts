import { sso } from "@better-auth/sso";
import type { AuthContext, BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { getCurrentAdapter, runWithTransaction } from "@better-auth/core/context";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import {
  inviterMayInvite,
  joinOrganization,
  requireSessionOrganization,
} from "@executor-js/hosted-server";
import { runAuth } from "@executor-js/mcp-auth/oauth";
import { Option, Schema } from "effect";
import type { CloudBillingHooks } from "./auth-options.ts";
import type { OrganizationStanding } from "./organization-routes-auth.ts";

const Provider = Schema.Struct({
  providerId: Schema.NonEmptyString,
  organizationId: Schema.NonEmptyString,
  domain: Schema.NonEmptyString,
  domainVerified: Schema.Boolean,
});
const ProviderId = Schema.String.check(Schema.isPattern(/^sso-[a-z0-9-]{1,32}$/u));
const Domain = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u),
);
const Registration = Schema.Struct({
  organizationId: Schema.NonEmptyString,
  providerId: ProviderId,
  domain: Domain,
});

const managedConnection = new Set([
  "/sso/get-provider",
  "/sso/update-provider",
  "/sso/delete-provider",
  "/sso/request-domain-verification",
  "/sso/verify-domain",
]);
const NamedConnection = Schema.Struct({ providerId: Schema.String });
const ConnectionOrganization = Schema.Struct({ organizationId: Schema.NonEmptyString });

const invalid = () => new APIError("BAD_REQUEST", { message: "Invalid SSO configuration." });
const invalidEmail = () =>
  new APIError("BAD_REQUEST", { code: "INVALID_EMAIL", message: "Invalid email" });
const parse = <A>(schema: Schema.Decoder<A>, value: unknown): A =>
  Option.getOrThrowWith(Schema.decodeUnknownOption(schema)(value), invalid);

const callbackProvider = (context: GenericEndpointContext | null) => {
  if (!context?.path || !/^\/sso\/(?:callback|saml2\/sp\/acs)\//.test(context.path))
    return undefined;
  return typeof context.params?.providerId === "string" ? context.params.providerId : undefined;
};

export const ssoVerifiedEmail = async (
  email: string,
  context: GenericEndpointContext | null,
): Promise<boolean> => {
  const providerId = callbackProvider(context);
  if (providerId === undefined || context === null) return false;
  const database = await getCurrentAdapter(context.context.adapter);
  const row = await database.findOne({
    model: "ssoProvider",
    where: [{ field: "providerId", value: providerId }],
  });
  const provider = parse(Provider, row);
  if (!provider.domainVerified || email.toLowerCase().split("@")[1] !== provider.domain)
    throw new APIError("FORBIDDEN", {
      message: "Your email does not belong to this SSO connection's verified domain.",
    });
  return true;
};

export const cloudSso = (standing: OrganizationStanding, billing?: CloudBillingHooks) => {
  let secret: AuthContext["secretConfig"] | undefined;
  let auth: AuthContext | undefined;
  const configurationTransform = {
    input: async (value: unknown) => {
      if (value === null || value === undefined) return null;
      if (typeof value !== "string" || secret === undefined) throw invalid();
      return symmetricEncrypt({ key: secret, data: value });
    },
    output: async (value: unknown) => {
      if (value === null || value === undefined) return null;
      if (typeof value !== "string" || secret === undefined) throw invalid();
      return symmetricDecrypt({ key: secret, data: value });
    },
  };
  const native = sso({
    domainVerification: { enabled: true },
    organizationProvisioning: { disabled: true },
    resolveUser: async (input, { database }) => {
      const provider = parse(
        Provider,
        await database.findOne({
          model: "ssoProvider",
          where: [{ field: "providerId", value: input.providerId }],
        }),
      );
      const account = await database.findOne({
        model: "account",
        where: [
          { field: "providerId", value: input.providerId },
          { field: "accountId", value: input.accountKey.accountId },
        ],
      });
      const linkedUser =
        account === null
          ? null
          : parse(
              Schema.Struct({ email: Schema.String }),
              await database.findOne({
                model: "user",
                where: [
                  {
                    field: "id",
                    value: parse(Schema.Struct({ userId: Schema.String }), account).userId,
                  },
                ],
              }),
            );
      return provider.domainVerified &&
        input.providerUser.email.toLowerCase().split("@")[1] === provider.domain &&
        (linkedUser === null || linkedUser.email.toLowerCase().split("@")[1] === provider.domain)
        ? { action: "continue" }
        : {
            action: "reject",
            code: "SSO_EMAIL_DOMAIN_MISMATCH",
            message: "Use an email from the connection's verified domain.",
          };
    },
    provisionUserOnEveryLogin: true,
    provisionUser: async ({ user, provider: row }) => {
      if (auth === undefined) throw invalid();
      const provider = parse(Provider, row);
      if (await standing.removed(provider.organizationId)) return;
      const limit =
        billing === undefined ? undefined : await billing.memberLimit(provider.organizationId);
      const { adapter } = auth;
      await runWithTransaction(adapter, async () => {
        const database = await getCurrentAdapter(adapter);
        const team = await database.update({
          model: "organization",
          where: [{ field: "id", value: provider.organizationId }],
          update: { id: provider.organizationId },
        });
        if (!team) throw invalid();
        if (
          await database.findOne({
            model: "member",
            where: [
              { field: "organizationId", value: provider.organizationId },
              { field: "userId", value: user.id },
            ],
          })
        )
          return;
        const invitations = await database.findMany<{ organizationId: string; inviterId: string }>({
          model: "invitation",
          where: [
            { field: "organizationId", value: provider.organizationId },
            { field: "email", value: user.email.toLowerCase() },
            { field: "status", value: "pending" },
            { field: "expiresAt", value: new Date(), operator: "gt" },
          ],
        });
        for (const invitation of invitations)
          if (await inviterMayInvite(database, invitation)) return;
        const count = await database.count({
          model: "member",
          where: [{ field: "organizationId", value: provider.organizationId }],
        });
        if (limit !== undefined && count >= limit)
          throw new APIError("FORBIDDEN", {
            message: "This team has no available seats. Contact your team administrator.",
          });
        await joinOrganization(adapter, {
          organizationId: provider.organizationId,
          userId: user.id,
          role: "member",
        });
      });
    },
    saml: {
      enableInResponseToValidation: true,
      allowIdpInitiated: false,
      requireTimestamps: true,
      algorithms: { onDeprecated: "reject" },
    },
  });
  const lifecycle: BetterAuthPlugin = native;
  return {
    ...native,
    init: (context: AuthContext) => {
      secret = context.secretConfig;
      auth = context;
      return lifecycle.init?.(context);
    },
    schema: {
      ...native.schema,
      ssoProvider: {
        ...native.schema.ssoProvider,
        fields: {
          ...native.schema.ssoProvider.fields,
          oidcConfig: {
            type: "string" as const,
            required: false,
            transform: configurationTransform,
          },
          samlConfig: {
            type: "string" as const,
            required: false,
            transform: configurationTransform,
          },
          organizationId: {
            type: "string" as const,
            required: true,
            unique: true,
            references: { model: "organization", field: "id", onDelete: "cascade" as const },
          },
          userId: {
            type: "string" as const,
            required: false,
            references: { model: "user", field: "id", onDelete: "set null" as const },
          },
        },
      },
    },
    hooks: {
      before: [
        ...(lifecycle.hooks?.before ?? []),
        {
          matcher: (context: { path?: string }) =>
            context.path === "/email-otp/request-email-change" ||
            context.path === "/email-otp/change-email",
          handler: createAuthMiddleware(async (context) => {
            const session = await getSessionFromCtx(context);
            if (session === null) return;
            const accounts = await context.context.internalAdapter.findAccounts(session.user.id);
            if (accounts.some((account) => Schema.is(ProviderId)(account.providerId)))
              throw new APIError("FORBIDDEN", {
                code: "SSO_MANAGED_EMAIL",
                message: "Your organization's SSO connection manages your email.",
              });
          }),
        },
        {
          matcher: (context: { path?: string }) => context.path === "/sign-in/sso",
          handler: createAuthMiddleware(async (context) => {
            const input = parse(
              Schema.Struct({
                email: Schema.optionalKey(Schema.String),
                providerId: Schema.optionalKey(Schema.String),
              }),
              context.body,
            );
            if (input.providerId !== undefined || input.email === undefined) return;
            const email = Option.getOrThrowWith(
              Schema.decodeUnknownOption(
                Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
              )(input.email.trim().toLowerCase()),
              invalidEmail,
            );
            const domain = Option.getOrThrowWith(
              Schema.decodeUnknownOption(Domain)(email.split("@")[1]),
              invalidEmail,
            );
            const providers = parse(
              Schema.Array(Schema.Struct({ providerId: ProviderId })),
              await context.context.adapter.findMany({
                model: "ssoProvider",
                where: [
                  { field: "domain", value: domain },
                  { field: "domainVerified", value: true },
                ],
                limit: 2,
              }),
            );
            const provider = providers[0];
            if (provider === undefined)
              throw new APIError("NOT_FOUND", {
                code: "SSO_NOT_CONFIGURED",
                message: "SSO is not available for this email domain.",
              });
            if (providers.length !== 1)
              throw new APIError("CONFLICT", {
                code: "SSO_DOMAIN_AMBIGUOUS",
                message: "More than one SSO connection uses this email domain.",
              });
            return { context: { body: { email, providerId: provider.providerId } } };
          }),
        },
        {
          matcher: (context: { path?: string }) =>
            context.path?.startsWith("/sso/saml2/sp/acs/") === true,
          handler: createAuthMiddleware(async (context) => {
            const { RelayState } = parse(
              Schema.Struct({ RelayState: Schema.NonEmptyString }),
              context.body,
            );
            const cookie = context.context.createAuthCookie("relay_state");
            if ((await context.getSignedCookie(cookie.name, context.context.secret)) !== RelayState)
              throw new APIError("FORBIDDEN", { message: "Start SSO again in this browser." });
          }),
        },
        {
          matcher: (context: { path?: string }) =>
            context.path !== undefined && managedConnection.has(context.path),
          handler: createAuthMiddleware(async (context) => {
            const named = Schema.decodeUnknownOption(NamedConnection)(
              context.path === "/sso/get-provider" ? context.query : context.body,
            );
            if (Option.isNone(named)) return;
            const connection = Schema.decodeUnknownOption(ConnectionOrganization)(
              await context.context.adapter.findOne({
                model: "ssoProvider",
                where: [{ field: "providerId", value: named.value.providerId }],
                select: ["organizationId"],
              }),
            );
            if (Option.isSome(connection))
              await runAuth(requireSessionOrganization(context, connection.value.organizationId));
          }),
        },
        {
          matcher: (context: { path?: string }) =>
            context.path === "/sso/register" || context.path === "/sso/update-provider",
          handler: createAuthMiddleware(async (context) => {
            if (context.path === "/sso/register") {
              const { organizationId } = parse(Registration, context.body);
              await runAuth(requireSessionOrganization(context, organizationId));
              const body = parse(
                Schema.Struct({
                  oidcConfig: Schema.optionalKey(Schema.Unknown),
                  samlConfig: Schema.optionalKey(Schema.Unknown),
                }),
                context.body,
              );
              if ((body.oidcConfig === undefined) === (body.samlConfig === undefined))
                throw invalid();
            } else {
              const body = parse(
                Schema.Struct({ domain: Schema.optionalKey(Domain) }),
                context.body,
              );
              if (body.domain !== undefined) parse(Domain, body.domain);
            }
          }),
        },
      ],
      after: [
        {
          matcher: (context: { path?: string }) => context.path === "/sso/register",
          handler: createAuthMiddleware(async (context) => {
            if (context.context.returned instanceof APIError) return;
            const response = parse(
              Schema.Struct({
                providerId: Schema.String,
                organizationId: Schema.String,
                issuer: Schema.String,
                domain: Schema.String,
                domainVerified: Schema.Boolean,
                domainVerificationToken: Schema.String,
                redirectURI: Schema.String,
                samlConfig: Schema.NullOr(Schema.Unknown),
              }),
              context.context.returned,
            );
            const { samlConfig, ...publicFields } = response;
            return context.json({ ...publicFields, type: samlConfig === null ? "oidc" : "saml" });
          }),
        },
      ],
    },
  };
};
