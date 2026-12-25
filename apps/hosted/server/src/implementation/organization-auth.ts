import type { AuthContext } from "@better-auth/core";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { runAuth, sessionGrantResource } from "@executor-js/mcp-auth/oauth";
import { Option, Schema } from "effect";
import {
  OrganizationDetailsUpdate,
  OrganizationId,
  OrganizationRole,
  OrganizationSlug,
} from "../contracts/organization.ts";

const Target = Schema.Struct({
  organizationId: OrganizationId,
  organizationSlug: Schema.optionalKey(Schema.Never),
});
const Update = Schema.Struct({ ...Target.fields, data: OrganizationDetailsUpdate });
const MemberRole = Schema.Struct({
  ...Target.fields,
  memberId: Schema.NonEmptyString,
  role: Schema.Literals(["admin", "member"]),
});
const Creation = Schema.Struct({
  keepCurrentActiveOrganization: Schema.Literal(true),
  slug: OrganizationSlug,
});
const Invitation = Schema.Struct({ invitationId: Schema.NonEmptyString });
const InviteMember = Schema.Struct({
  ...Target.fields,
  email: Schema.NonEmptyString,
  resend: Schema.optionalKey(Schema.Boolean),
  role: Schema.Literals(["admin", "member"]),
});
const Membership = Schema.Struct({ role: OrganizationRole });
const Removal = Schema.Struct({ ...Target.fields, memberIdOrEmail: Schema.NonEmptyString });
const NamedPerson = Schema.Struct({ userId: Schema.NonEmptyString });
const HeldMembership = Schema.Struct({ id: Schema.NonEmptyString, role: OrganizationRole });
const StoredInvitation = Schema.Struct({
  role: InviteMember.fields.role,
  status: Schema.String,
  organizationId: Schema.NonEmptyString,
  inviterId: Schema.NonEmptyString,
});
const ChangedMember = Schema.Struct({
  userId: Schema.NonEmptyString,
  organizationId: Schema.NonEmptyString,
  role: OrganizationRole,
});
const RemovedMember = Schema.Struct({ member: ChangedMember });

export const invitingRoles = ["owner", "admin"] as const;
const mayInvite = (role: typeof OrganizationRole.Type) =>
  (invitingRoles as ReadonlyArray<string>).includes(role);

export const inviterMayInvite = async (
  adapter: Pick<AuthContext["adapter"], "findOne">,
  invitation: { readonly organizationId: string; readonly inviterId: string },
) => {
  const inviter = Schema.decodeUnknownOption(Membership)(
    await adapter.findOne({
      model: "member",
      where: [
        { field: "userId", value: invitation.inviterId },
        { field: "organizationId", value: invitation.organizationId },
      ],
      select: ["role"],
    }),
  );
  return Option.isSome(inviter) && mayInvite(inviter.value.role);
};
const JoinedMember = Schema.Struct({ organizationId: Schema.NonEmptyString });
const JoinedOrganization = Schema.Struct({ name: Schema.String });
const SentInvitation = Schema.Struct({
  id: Schema.NonEmptyString,
  email: Schema.NonEmptyString,
  organizationId: Schema.NonEmptyString,
  inviterId: Schema.NonEmptyString,
});

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const strongestMembership = async (context: HookContext) => {
  const { organizationId, memberIdOrEmail } = Schema.decodeUnknownSync(Removal)(context.body);
  const adapter = context.context.adapter;
  const named = Schema.decodeUnknownOption(NamedPerson)(
    memberIdOrEmail.includes("@")
      ? await adapter
          .findOne<{ id: string }>({
            model: "user",
            where: [{ field: "email", value: memberIdOrEmail.toLowerCase() }],
            select: ["id"],
          })
          .then((user) => user && { userId: user.id })
      : await adapter.findOne({
          model: "member",
          where: [
            { field: "id", value: memberIdOrEmail },
            { field: "organizationId", value: organizationId },
          ],
        }),
  );
  if (Option.isNone(named)) return undefined;
  const held = Schema.decodeUnknownOption(Schema.Array(HeldMembership))(
    await adapter.findMany({
      model: "member",
      where: [
        { field: "userId", value: named.value.userId },
        { field: "organizationId", value: organizationId },
      ],
    }),
  );
  if (Option.isNone(held)) return undefined;
  return (["owner", "admin", "member"] as const)
    .flatMap((role) => held.value.filter((membership) => membership.role === role))
    .at(0)?.id;
};

const pinnedOrganization = async (context: HookContext) => {
  const session = await getSessionFromCtx(context);
  if (session === null) return undefined;
  return Option.getOrUndefined(
    await runAuth(sessionGrantResource(context.context.adapter, session.session.id)),
  );
};

const PinTarget = Schema.Struct({ organizationId: Schema.String });
const ListedOrganization = Schema.Struct({ id: Schema.String });
const outsidePin = () =>
  new APIError("FORBIDDEN", {
    message:
      "This window is signed in to one organization from the Executor desktop app, so it can't open or change another.",
  });

const refuseOutsidePin = async (context: HookContext, pinned: string) => {
  switch (context.path) {
    case "/organization/list":
      return;
    case "/organization/create":
    case "/organization/accept-invitation":
      throw outsidePin();
    case "/organization/cancel-invitation": {
      const invitation = Schema.decodeUnknownOption(Invitation)(context.body);
      const row = Option.isNone(invitation)
        ? null
        : await context.context.adapter.findOne({
            model: "invitation",
            where: [{ field: "id", value: invitation.value.invitationId }],
            select: ["organizationId"],
          });
      const target = Schema.decodeUnknownOption(JoinedMember)(row);
      if (Option.isNone(target) || target.value.organizationId !== pinned) throw outsidePin();
      return;
    }
    default: {
      const targets = [context.query, context.body].flatMap((input) =>
        Option.toArray(Schema.decodeUnknownOption(PinTarget)(input)),
      );
      if (targets.length === 0 || targets.some((target) => target.organizationId !== pinned))
        throw outsidePin();
    }
  }
};

export const explicitOrganizationAuth = {
  id: "executor-explicit-organization",
  hooks: {
    before: [
      {
        matcher: (context) =>
          context.request !== undefined && context.path?.startsWith("/organization/") === true,
        handler: createAuthMiddleware(async (context) => {
          const pinned = await pinnedOrganization(context);
          if (pinned !== undefined) await refuseOutsidePin(context, pinned);
          const require = <A>(schema: Schema.Decoder<A>, input: unknown, strict = false) => {
            if (
              Option.isNone(
                Schema.decodeUnknownOption(schema, {
                  onExcessProperty: strict ? "error" : "ignore",
                })(input),
              )
            ) {
              throw new APIError("BAD_REQUEST", {
                message: "An explicit organization target is required.",
              });
            }
          };
          switch (context.path) {
            case "/organization/list":
              return;
            case "/organization/create":
              return require(Creation, context.body);
            case "/organization/list-members":
              return require(Target, context.query);
            case "/organization/list-invitations":
            case "/organization/get-full-organization": {
              const target = Schema.decodeUnknownOption(Target)(context.query);
              if (Option.isNone(target))
                throw new APIError("BAD_REQUEST", {
                  message: "An explicit organization target is required.",
                });
              const session = await getSessionFromCtx(context);
              if (session === null) throw new APIError("UNAUTHORIZED");
              const member = Schema.decodeUnknownOption(Membership)(
                await context.context.adapter.findOne({
                  model: "member",
                  where: [
                    { field: "userId", value: session.user.id },
                    { field: "organizationId", value: target.value.organizationId },
                  ],
                  select: ["role"],
                }),
              );
              if (Option.isNone(member) || member.value.role === "member")
                throw new APIError("FORBIDDEN", {
                  message: "Only organization administrators can read invitations.",
                });
              return;
            }
            case "/organization/update":
              return require(Update, context.body, true);
            case "/organization/update-member-role":
              return require(MemberRole, context.body, true);
            case "/organization/invite-member": {
              const invitation = Schema.decodeUnknownOption(InviteMember)(context.body);
              if (Option.isNone(invitation))
                throw new APIError("BAD_REQUEST", {
                  message:
                    "Provide an organization and either the admin or member invitation role.",
                });
              return { context: { body: invitation.value } };
            }
            case "/organization/remove-member": {
              require(Removal, context.body);
              const strongest = await strongestMembership(context);
              return strongest === undefined
                ? undefined
                : { context: { body: { ...context.body, memberIdOrEmail: strongest } } };
            }
            case "/organization/accept-invitation": {
              const invitation = Schema.decodeUnknownOption(Invitation)(context.body);
              if (Option.isNone(invitation))
                throw new APIError("BAD_REQUEST", { message: "An invitation is required." });
              const session = await getSessionFromCtx(context);
              if (session === null) throw new APIError("UNAUTHORIZED");
              const row = await context.context.adapter.findOne<Record<string, unknown>>({
                model: "invitation",
                where: [
                  { field: "id", value: invitation.value.invitationId },
                  { field: "email", value: session.user.email.toLowerCase() },
                ],
              });
              const stored = Schema.decodeUnknownOption(StoredInvitation)(row);
              if (Option.isNone(stored))
                throw new APIError("BAD_REQUEST", {
                  message: "This invitation is invalid. Ask an administrator for a new invitation.",
                });
              if (stored.value.status === "accepted" || stored.value.status === "pending") {
                const member = await context.context.adapter.findOne<Record<string, unknown>>({
                  model: "member",
                  where: [
                    { field: "userId", value: session.user.id },
                    { field: "organizationId", value: stored.value.organizationId },
                  ],
                });
                const organization = Schema.decodeUnknownOption(JoinedOrganization)(
                  await context.context.adapter.findOne({
                    model: "organization",
                    where: [{ field: "id", value: stored.value.organizationId }],
                    select: ["name"],
                  }),
                );
                if (
                  Option.isSome(Schema.decodeUnknownOption(JoinedMember)(member)) &&
                  Option.isSome(organization)
                ) {
                  if (stored.value.status === "pending")
                    await context.context.adapter.updateMany({
                      model: "invitation",
                      where: [
                        { field: "id", value: invitation.value.invitationId },
                        { field: "status", value: "pending" },
                      ],
                      update: { status: "accepted" },
                    });
                  return context.json({
                    invitation: { ...row, status: "accepted" },
                    member,
                    alreadyMember: { name: organization.value.name },
                  });
                }
              }
              if (!(await inviterMayInvite(context.context.adapter, stored.value)))
                throw new APIError("BAD_REQUEST", {
                  message:
                    "The person who sent this invitation can no longer invite members. Ask an administrator for a new invitation.",
                });
              return { context: { body: invitation.value } };
            }
            case "/organization/cancel-invitation":
              return require(Invitation, context.body, true);
            default:
              throw new APIError("NOT_FOUND", {
                message: "This organization operation is not available.",
              });
          }
        }),
      },
    ],
    after: [
      {
        matcher: (context) => context.path === "/organization/list",
        handler: createAuthMiddleware(async (context) => {
          const pinned = await pinnedOrganization(context);
          if (pinned === undefined) return;
          const listed = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(
            context.context.returned,
          );
          if (Option.isNone(listed)) return;
          return context.json(
            listed.value.filter((entry) =>
              Option.exists(
                Schema.decodeUnknownOption(ListedOrganization)(entry),
                (organization) => organization.id === pinned,
              ),
            ),
          );
        }),
      },
      {
        matcher: (context) => context.path === "/organization/invite-member",
        handler: createAuthMiddleware(async (context) => {
          const sent = Schema.decodeUnknownOption(SentInvitation)(context.context.returned);
          if (Option.isNone(sent)) return;
          await context.context.adapter.updateMany({
            model: "invitation",
            where: [
              { field: "organizationId", value: sent.value.organizationId },
              { field: "email", value: sent.value.email.toLowerCase() },
              { field: "status", value: "pending" },
              { field: "id", operator: "ne", value: sent.value.id },
            ],
            update: { status: "canceled" },
          });
          const session = await getSessionFromCtx(context);
          if (session === null || sent.value.inviterId === session.user.id) return;
          const resent = await context.context.adapter.update<Record<string, unknown>>({
            model: "invitation",
            where: [
              { field: "id", value: sent.value.id },
              { field: "status", value: "pending" },
            ],
            update: { inviterId: session.user.id },
          });
          if (resent !== null) return context.json(resent);
        }),
      },
      {
        matcher: (context) =>
          context.path === "/organization/remove-member" ||
          context.path === "/organization/update-member-role",
        handler: createAuthMiddleware(async (context) => {
          const returned = context.context.returned;
          const removed = context.path === "/organization/remove-member";
          const member = removed
            ? Option.map(Schema.decodeUnknownOption(RemovedMember)(returned), (r) => r.member)
            : Schema.decodeUnknownOption(ChangedMember)(returned);
          if (Option.isNone(member) || (!removed && mayInvite(member.value.role))) return;
          if (removed)
            await context.context.adapter.deleteMany({
              model: "member",
              where: [
                { field: "organizationId", value: member.value.organizationId },
                { field: "userId", value: member.value.userId },
              ],
            });
          await context.context.adapter.updateMany({
            model: "invitation",
            where: [
              { field: "organizationId", value: member.value.organizationId },
              { field: "inviterId", value: member.value.userId },
              { field: "status", value: "pending" },
            ],
            update: { status: "canceled" },
          });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
