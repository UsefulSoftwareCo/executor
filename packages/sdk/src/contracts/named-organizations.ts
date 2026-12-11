import { Context, Effect, Schema } from "effect";

export const namedOrganizationsSetting = "EXECUTOR_APPS_PLATFORM_ORGANIZATIONS";

/**
 * The most organisations the list may name. 20 is this rollout's own ceiling, not the platform's:
 * the list names a few organisations by hand while new-format apps are proven, and each change is
 * a production deploy. Naming more than this calls for a stored per-organisation setting, not a
 * longer deploy variable.
 *
 * external: the list is bound to Workers as one plain-text variable, and Cloudflare limits a
 * variable to 5 KB. At 33 bytes per id (32 characters and a comma) that is about 150 ids, the hard
 * ceiling if this limit is ever raised.
 */
export const namedOrganizationsLimit = 20;

export type NamedOrganizations =
  | { readonly kind: "everyone" }
  | { readonly kind: "named"; readonly ids: ReadonlyArray<string> };

export class NamedOrganizationsRejected extends Schema.TaggedError<NamedOrganizationsRejected>()(
  "NamedOrganizationsRejected",
  { message: Schema.String },
) {}

const organizationId = /^[A-Za-z0-9-]{1,64}$/u;

const ownerPrefix = "organization:";

const rejected = (message: string) =>
  Effect.fail(
    new NamedOrganizationsRejected({
      message: `${namedOrganizationsSetting} ${message} Nothing was deployed.`,
    }),
  );

export const parseNamedOrganizations = (
  raw: string,
): Effect.Effect<NamedOrganizations, NamedOrganizationsRejected> => {
  if (raw === "") return Effect.succeed({ kind: "everyone" });
  const ids = raw.split(",");
  const malformed = ids.find((id) => !organizationId.test(id));
  if (malformed !== undefined)
    return rejected(
      `holds ${JSON.stringify(malformed)}, which is not an organisation id: ids are 1 to 64 letters, digits or hyphens, separated by commas with no spaces.`,
    );
  if (new Set(ids).size !== ids.length) return rejected("names an organisation more than once.");
  if (ids.length > namedOrganizationsLimit)
    return rejected(
      `names ${ids.length} organisations; at most ${namedOrganizationsLimit} may be named.`,
    );
  return Effect.succeed({ kind: "named", ids });
};

export const isNamedOrganization = (named: NamedOrganizations, organization: string) =>
  named.kind === "everyone" || named.ids.includes(organization);

/**
 * Whether an app's owner may use new-format apps. With no list every owner may, whatever its
 * form: a Local or self-host app is owned by `local` or a user, not an organisation. With a list
 * only an organisation it names may.
 */
export const isNamedOwner = (named: NamedOrganizations, owner: string) =>
  named.kind === "everyone" ||
  (owner.startsWith(ownerPrefix) && named.ids.includes(owner.slice(ownerPrefix.length)));

export const namedOwners = (named: NamedOrganizations): ReadonlyArray<string> | undefined =>
  named.kind === "everyone" ? undefined : named.ids.map((id) => `${ownerPrefix}${id}`);

export class NamedOrganizationsList extends Context.Service<
  NamedOrganizationsList,
  NamedOrganizations
>()("@executor-js/sdk/NamedOrganizationsList") {}
