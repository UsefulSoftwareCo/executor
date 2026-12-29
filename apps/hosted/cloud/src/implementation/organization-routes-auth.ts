import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { Option, Schema } from "effect";

export interface OrganizationStanding {
  readonly removed: (organization: string) => Promise<boolean>;
}

export const unknownStanding: OrganizationStanding = {
  removed: () => Promise.reject(new Error("This host cannot read an organization's standing")),
};

const Target = Schema.Struct({ organizationId: Schema.NonEmptyString });
const Invitation = Schema.Struct({ invitationId: Schema.NonEmptyString });
const Provider = Schema.Struct({ providerId: Schema.NonEmptyString });
const Acceptable = Schema.Struct({ status: Schema.Literal("pending"), expiresAt: Schema.Date });
const Listed = Schema.Struct({
  providers: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

const acceptInvitation = "/organization/accept-invitation";
const organizationRoutes = new Set([
  "/organization/list-members",
  "/organization/list-invitations",
  "/organization/get-full-organization",
  "/organization/update",
  "/organization/update-member-role",
  "/organization/invite-member",
  "/organization/remove-member",
  "/sso/register",
]);
const invitationRoutes = new Set([acceptInvitation, "/organization/cancel-invitation"]);
const connectionRoutes = new Set([
  "/sso/get-provider",
  "/sso/update-provider",
  "/sso/delete-provider",
  "/sso/request-domain-verification",
  "/sso/verify-domain",
]);

const signInReturn = /^\/sso\/(?:callback|saml2\/sp\/acs)\//u;

export const organizationRoutesAuth = (standing: OrganizationStanding) => {
  const removed = (organization: string) =>
    standing.removed(organization).catch(() => {
      throw new APIError("SERVICE_UNAVAILABLE", {
        message: "We could not check this organization. Try again.",
      });
    });
  return {
    id: "executor-cloud-organization-routes",
    hooks: {
      before: [
        {
          matcher: ({ request, path = "" }) => request !== undefined && signInReturn.test(path),
          handler: createAuthMiddleware(async (context) => {
            const named = Schema.decodeUnknownOption(Provider)(context.params);
            if (Option.isNone(named)) return;
            const connection = Schema.decodeUnknownOption(Target)(
              await context.context.adapter.findOne({
                model: "ssoProvider",
                where: [{ field: "providerId", value: named.value.providerId }],
                select: ["organizationId"],
              }),
            );
            if (Option.isNone(connection) || !(await removed(connection.value.organizationId)))
              return;
            const failed = new URL(
              context.context.options.onAPIError?.errorURL ?? `${context.context.baseURL}/error`,
            );
            failed.searchParams.set("error", "SSO_CONNECTION_UNAVAILABLE");
            throw context.redirect(failed.href);
          }),
        },
        {
          matcher: ({ request, path = "" }) =>
            request !== undefined &&
            (organizationRoutes.has(path) ||
              invitationRoutes.has(path) ||
              connectionRoutes.has(path)),
          handler: createAuthMiddleware(async (context) => {
            const path = context.path ?? "";
            const session = await getSessionFromCtx(context);
            if (session === null) return;
            const { adapter } = context.context;
            const input = context.method === "GET" ? context.query : context.body;
            const named = <A>(schema: Schema.Decoder<A>) =>
              Schema.decodeUnknownOption(schema)(input);
            const invitation = invitationRoutes.has(path) ? named(Invitation) : Option.none();
            const connection = connectionRoutes.has(path) ? named(Provider) : Option.none();
            const row = Option.isSome(invitation)
              ? await adapter.findOne({
                  model: "invitation",
                  where: [
                    { field: "id", value: invitation.value.invitationId },
                    ...(path === acceptInvitation
                      ? [{ field: "email", value: session.user.email.toLowerCase() }]
                      : []),
                  ],
                  select: ["organizationId", "status", "expiresAt"],
                })
              : Option.isSome(connection)
                ? await adapter.findOne({
                    model: "ssoProvider",
                    where: [{ field: "providerId", value: connection.value.providerId }],
                    select: ["organizationId"],
                  })
                : input;
            const target = Schema.decodeUnknownOption(Target)(row);
            if (Option.isNone(target)) return;
            const { organizationId } = target.value;
            if (!(await removed(organizationId))) return;
            const joining =
              path === acceptInvitation &&
              Option.exists(
                Schema.decodeUnknownOption(Acceptable)(row),
                ({ expiresAt }) => expiresAt.getTime() > Date.now(),
              );
            const member =
              joining ||
              (await adapter.findOne({
                model: "member",
                where: [
                  { field: "userId", value: session.user.id },
                  { field: "organizationId", value: organizationId },
                ],
                select: ["id"],
              })) !== null;
            if (member)
              throw new APIError("FORBIDDEN", {
                code: "YOU_ARE_NOT_A_MEMBER_OF_THIS_ORGANIZATION",
                message: "You are not a member of this organization",
              });
          }),
        },
      ],
      after: [
        {
          matcher: ({ request, path }) => request !== undefined && path === "/sso/providers",
          handler: createAuthMiddleware(async (context) => {
            const listed = Schema.decodeUnknownOption(Listed)(context.context.returned);
            if (Option.isNone(listed)) return;
            const kept = await Promise.all(
              listed.value.providers.map(async (provider) => {
                const target = Schema.decodeUnknownOption(Target)(provider);
                return Option.isNone(target) || !(await removed(target.value.organizationId));
              }),
            );
            return context.json({
              providers: listed.value.providers.filter((_, index) => kept[index]),
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
};
