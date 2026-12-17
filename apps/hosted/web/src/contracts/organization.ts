import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { pollingQuery } from "@executor-js/ui/contracts/polling";
import { observeBrowserUsage } from "./product-analytics.ts";
import { protectedQuery } from "./protected-query.ts";
import { hydratedResult } from "@executor-js/ui/contracts/http";
import {
  organizationTargetAtom,
  organizationPresentationAtom,
  organizationAccessVersionAtom,
  organizationHttpClient,
} from "./organization-reference.ts";
import { OrganizationReference, OrganizationSlug } from "@executor-js/hosted-server/organization";
import { BrowserAtoms } from "./telemetry.ts";
import { UploadedOrganizationIcon } from "@executor-js/hosted-server/organization-icon";
import { OrganizationAccess, OrganizationForbidden } from "@executor-js/hosted-server/organization";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Effect, Option, Schema } from "effect";
import { AsyncResult, Atom, AtomHttpApi } from "effect/reactivity";
import {
  authCallOptions,
  organizationOperations,
  sessionAtom,
  type AuthCallOptions,
} from "./auth.ts";
import { HostedClient } from "./api.ts";
import { DashboardRuntime } from "./telemetry.ts";
import { HostedOrganizationArchiveApi } from "@executor-js/hosted-server/organization-archive";
import { observeBrowserTransport, observeBrowserResponse } from "@executor-js/telemetry/browser";
import { observeBuild } from "@executor-js/dashboard-start/build-change";
import {
  acknowledge,
  acknowledgedQuery,
  upsert,
  currentQuery,
} from "@executor-js/ui/contracts/mutations";

export class OrganizationFailed extends Schema.TaggedError<OrganizationFailed>()(
  "OrganizationFailed",
  { message: Schema.String },
) {}
const request = <A>(
  operation: string,
  run: (
    options: AuthCallOptions,
  ) => Promise<
    { data: A; error: null } | { data: null; error: { status: number; code?: string | undefined } }
  >,
) =>
  Effect.flatMap(authCallOptions, (options) =>
    Effect.tryPromise({
      try: () => run(options),
      catch: () => new OrganizationFailed({ message: "Cannot reach the server. Try again." }),
    }),
  ).pipe(
    Effect.flatMap((result) =>
      result.error === null
        ? Effect.succeed(result.data)
        : Effect.fail(
            new OrganizationFailed({
              message:
                result.error.code === "ORGANIZATION_SLUG_ALREADY_TAKEN" ||
                result.error.code === "ORGANIZATION_ALREADY_EXISTS"
                  ? "This organization URL is already in use. Choose another."
                  : result.error.code === "INVITATION_ALREADY_ACCEPTED"
                    ? "This person has already accepted the invitation and joined. Change their role or remove them in the members list."
                    : result.error.code === "INVITATION_NOT_FOUND"
                      ? "This invitation has already been used, was revoked, or has expired. Ask an administrator for a new invitation."
                      : result.error.code === "ORGANIZATION_MEMBERSHIP_LIMIT_REACHED"
                        ? "This organization has reached its plan's member limit. An owner or admin can upgrade the plan to add members."
                        : result.error.status === 403
                          ? "You do not have permission to do that."
                          : "Unable to update the organization. Check the details and try again.",
            }),
          ),
    ),
    Effect.flatMap((data) =>
      data === null
        ? Effect.fail(
            new OrganizationFailed({
              message: "The organization is no longer available. Reload and try again.",
            }),
          )
        : Effect.succeed(data),
    ),
    (work) =>
      observeBrowserUsage(
        "organization",
        operation.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        work,
      ),
    Effect.withSpan(`ui.organization.${operation}`),
  );

const ArchivedAt = Schema.NullOr(Schema.Union([Schema.Date, Schema.DateFromString]));
export const OrganizationSummary = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  slug: Schema.NonEmptyString,
  logo: Schema.optionalKey(Schema.NullOr(Schema.String)),
  archivedAt: Schema.optionalKey(ArchivedAt),
});
export type OrganizationSummary = typeof OrganizationSummary.Type;
export const organizationArchived = (organization: Pick<OrganizationSummary, "archivedAt">) =>
  organization.archivedAt !== undefined && organization.archivedAt !== null;

const signedInUser = Atom.map(sessionAtom, (session) =>
  AsyncResult.isSuccess(session) && session.value !== null ? session.value.user.id : null,
);
const organizationsQuery = settles(
  BrowserAtoms.atom((get) => {
    if (get(signedInUser) === null) return Effect.succeed([]);
    return request("list", (options) => organizationOperations(options).list()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(OrganizationSummary))),
    );
  }),
).pipe(
  hydratedResult({
    key: "hosted:organizations",
    success: Schema.Array(OrganizationSummary),
    error: OrganizationFailed,
  }),
);

export const entryOrganizationsAtom = Atom.make<Option.Option<ReadonlyArray<OrganizationSummary>>>(
  Option.none(),
).pipe(
  Atom.serializable({
    key: "hosted:entry-organizations",
    schema: Schema.Option(Schema.Array(OrganizationSummary)),
  }),
  Atom.keepAlive,
);
const initialOrganizationsQuery = Atom.readable(
  (get) => {
    const entry = get(entryOrganizationsAtom);
    return Option.isSome(entry)
      ? AsyncResult.success<
          ReadonlyArray<OrganizationSummary>,
          OrganizationFailed | Schema.SchemaError
        >(entry.value)
      : get(organizationsQuery);
  },
  (refresh) => {
    refresh(entryOrganizationsAtom);
    refresh(organizationsQuery);
  },
).pipe(revalidated, settles);
export const organizationsAtom = acknowledgedQuery(initialOrganizationsQuery);

export const createOrganizationAtom = BrowserAtoms.fn(
  (input: { name: string; slug: string }, get) =>
    request("create", (options) => organizationOperations(options).create(input)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(OrganizationSummary)),
      Effect.tap((saved) =>
        Effect.sync(() =>
          acknowledge(get, organizationsAtom, (current) => [
            ...current.filter((organization) => organization.id !== saved.id),
            saved,
          ]),
        ),
      ),
    ),
);
export const accessAtom = Atom.family((organization: OrganizationReference) =>
  settles(
    HostedClient.runtime.atom((get) => {
      get(organizationAccessVersionAtom);
      return Effect.flatMap(HostedClient, (client) =>
        client.organization.access({ params: { organization } }),
      ).pipe(
        Effect.tap((access) =>
          Effect.sync(() => {
            get.set(organizationTargetAtom(organization), access.organization);
            get.set(organizationPresentationAtom(access.organization), access);
          }),
        ),
      );
    }),
  ).pipe(
    hydratedResult({
      key: `hosted:organization-access:${organization}`,
      success: OrganizationAccess,
      error: OrganizationForbidden,
    }),
    revalidated,
    currentQuery,
  ),
);
export const organizationPresentation = Atom.family((reference: OrganizationReference) =>
  Atom.make((get) => {
    const id = get(organizationTargetAtom(reference));
    return id === undefined ? undefined : get(organizationPresentationAtom(id));
  }),
);
export const inventoryAtom = Atom.family((organization: OrganizationReference) =>
  HostedClient.query("organization", "inventory", hydrated({ params: { organization } })).pipe(
    revalidated,
    settles,
    pollingQuery,
    protectedQuery,
  ),
);
const OrganizationMember = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  role: Schema.String,
  user: Schema.Struct({
    name: Schema.String,
    email: Schema.String,
    image: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});
const OrganizationInvitation = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  role: Schema.String,
  status: Schema.String,
  expiresAt: Schema.Date,
});
const OrganizationMembers = Schema.Struct({
  members: Schema.Array(OrganizationMember),
  invitations: Schema.Array(OrganizationInvitation),
});
export const membersAtom = Atom.family((organizationId: OrganizationId) =>
  settles(
    BrowserAtoms.atom((get) => {
      const organization = get(organizationPresentationAtom(organizationId));
      const allMembers = Effect.gen(function* () {
        const first = yield* request("members", (options) =>
          organizationOperations(options).members(organizationId, 0),
        );
        const pageSize = first.members.length;
        if (pageSize === 0) return [...first.members];
        const remainingPages = Math.ceil(Math.max(0, first.total - pageSize) / pageSize);
        const rest = yield* Effect.forEach(
          Array.from({ length: remainingPages }, (_, index) => pageSize * (index + 1)),
          (offset) =>
            request("members", (options) =>
              organizationOperations(options).members(organizationId, offset),
            ),
          { concurrency: 4 },
        );
        return [...first.members, ...rest.flatMap((page) => page.members)];
      });
      const invitations =
        organization?.role === "owner" || organization?.role === "admin"
          ? request("invitations", (options) =>
              organizationOperations(options).invitations(organizationId),
            )
          : Effect.succeed([]);
      return Effect.gen(function* () {
        const [members, pending] = yield* Effect.all([allMembers, invitations], {
          concurrency: "unbounded",
        });
        return yield* Schema.decodeUnknownEffect(OrganizationMembers)({
          members,
          invitations: pending,
        }).pipe(
          Effect.mapError(
            () => new OrganizationFailed({ message: "Unable to load members. Try again." }),
          ),
        );
      });
    }),
  ).pipe(
    hydratedResult({
      key: `hosted:organization-members:${organizationId}`,
      success: OrganizationMembers,
      error: OrganizationFailed,
    }),
    revalidated,
    acknowledgedQuery,
  ),
);
export const inviteAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((input: { email: string; role: "admin" | "member" }, get) =>
    request("invite", (options) =>
      organizationOperations(options).invite({ ...input, organizationId }),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() =>
          acknowledge(get, membersAtom(organizationId), (current) => ({
            ...current,
            invitations: Array.from(upsert(current.invitations, saved)),
          })),
        ),
      ),
    ),
  ),
);
export const revokeInvitationAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((invitationId: string, get) =>
    request("revokeInvitation", (options) =>
      organizationOperations(options).revokeInvitation(invitationId),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() =>
          acknowledge(get, membersAtom(organizationId), (current) => ({
            ...current,
            invitations: current.invitations.filter((invitation) => invitation.id !== saved.id),
          })),
        ),
      ),
      Effect.asVoid,
    ),
  ),
);
export const removeMemberAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((memberIdOrEmail: string, get) =>
    request("removeMember", (options) =>
      organizationOperations(options).removeMember({ organizationId, memberIdOrEmail }),
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() =>
          acknowledge(get, membersAtom(organizationId), (current) => ({
            ...current,
            members: current.members.filter(
              (member) => member.id !== memberIdOrEmail && member.user.email !== memberIdOrEmail,
            ),
          })),
        ),
      ),
      Effect.asVoid,
    ),
  ),
);
export const renameOrganizationAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((name: string, get) =>
    request("rename", (options) =>
      organizationOperations(options).rename({ organizationId, name }),
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(OrganizationSummary)),
      Effect.tap((saved) =>
        Effect.sync(() =>
          acknowledge(get, organizationsAtom, (current) =>
            current.map((organization) =>
              organization.id === saved.id ? { ...organization, name: saved.name } : organization,
            ),
          ),
        ),
      ),
      Effect.asVoid,
    ),
  ),
);
export const changeOrganizationSlugAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((slug: string, get) =>
    request("changeSlug", (options) =>
      organizationOperations(options).changeSlug({ organizationId, slug }),
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(OrganizationSummary)),
      Effect.tap((saved) =>
        Effect.sync(() => {
          const reference = organizationTargetAtom(OrganizationSlug.make(saved.slug));
          const previous = get.registry.get(reference);
          if (previous === undefined || previous === saved.id) get.set(reference, saved.id);
          acknowledge(get, organizationsAtom, (current) =>
            current.map((organization) =>
              organization.id === saved.id ? { ...organization, slug: saved.slug } : organization,
            ),
          );
        }),
      ),
    ),
  ),
);
export const changeOrganizationLogoAtom = Atom.family((organizationId: OrganizationId) =>
  HostedClient.runtime.fn((image: UploadedOrganizationIcon | null, get) =>
    Effect.gen(function* () {
      const client = yield* HostedClient;
      const logo =
        image === null
          ? null
          : (yield* client.organization
              .uploadIcon({ params: { organization: organizationId }, payload: image })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new OrganizationFailed({
                      message: Schema.is(OrganizationForbidden)(error)
                        ? "You do not have permission to change this icon."
                        : "Unable to upload the icon. Try again.",
                    }),
                ),
              )).logo;
      const saved = yield* request("changeLogo", (options) =>
        organizationOperations(options).changeLogo({ organizationId, logo }),
      ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(OrganizationSummary)));
      acknowledge(get, organizationsAtom, (current) =>
        current.map((organization) => (organization.id === saved.id ? saved : organization)),
      );
      return saved;
    }),
  ),
);
export const updateMemberRoleAtom = Atom.family((organizationId: OrganizationId) =>
  BrowserAtoms.fn((input: { memberId: string; role: "admin" | "member" }, get) =>
    request("updateMemberRole", (options) =>
      organizationOperations(options).updateMemberRole({ ...input, organizationId }),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() => {
          acknowledge(get, membersAtom(organizationId), (current) => ({
            ...current,
            members: current.members.map((member) =>
              member.id === input.memberId ? { ...member, role: saved.role } : member,
            ),
          }));
          get.set(
            organizationAccessVersionAtom,
            get.registry.get(organizationAccessVersionAtom) + 1,
          );
        }),
      ),
      Effect.asVoid,
    ),
  ),
);
export const acceptInvitationAtom = BrowserAtoms.fn((invitationId: string, get) =>
  request("acceptInvitation", (options) =>
    organizationOperations(options).acceptInvitation(invitationId),
  ).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Struct({
          member: Schema.Struct({ organizationId: OrganizationId }),
          alreadyMember: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
        }),
      ),
    ),
    Effect.map((result) => ({
      organization: result.member.organizationId,
      alreadyMember: result.alreadyMember,
    })),
    Effect.tap(() => Effect.sync(() => get.refresh(organizationsAtom))),
  ),
);

export class OrganizationArchiveClient extends AtomHttpApi.Service<OrganizationArchiveClient>()(
  "OrganizationArchiveClient",
  {
    api: HostedOrganizationArchiveApi,
    httpClient: organizationHttpClient,
    runtime: DashboardRuntime,
    transformClient: (client) => observeBrowserTransport(observeBuild(client)),
    transformResponse: observeBrowserResponse,
  },
) {}

export const archiveOrganizationAtom = Atom.family((organizationId: OrganizationId) =>
  OrganizationArchiveClient.runtime.fn((archived: boolean, get) =>
    Effect.gen(function* () {
      const client = yield* OrganizationArchiveClient;
      const params = { organization: organizationId };
      const state = yield* (
        archived
          ? client.organizationArchive.archive({ params })
          : client.organizationArchive.unarchive({ params })
      ).pipe(
        Effect.mapError(
          (error) =>
            new OrganizationFailed({
              message: Schema.is(OrganizationForbidden)(error)
                ? "Only an organization owner can archive or unarchive it."
                : "Unable to update the organization. Try again.",
            }),
        ),
      );
      acknowledge(get, organizationsAtom, (current) =>
        current.map((organization) =>
          organization.id === state.organization
            ? { ...organization, archivedAt: state.archivedAt }
            : organization,
        ),
      );
      return state;
    }),
  ),
);
