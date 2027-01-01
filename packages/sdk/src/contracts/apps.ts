import { UserFacingError, type ErrorPresentation } from "@executor-js/utils/user-facing-error";
import { ApiError } from "@executor-js/utils/api-error";
import { withLegacyKeys } from "@executor-js/utils/legacy-keys";
import { DeclaredRequirements } from "apps/contracts";
import { AppSlug } from "./app-slug.ts";
export { AppSlug, appSlug, appSlugFits } from "./app-slug.ts";
/** Apps own deployed code and declared requirements. Callers choose accounts for each operation. */
import { Effect, Schema } from "effect";
import { StorageError } from "./shared.ts";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AccountId, AppCodeId, AppId, VersionId, OwnerId, ProviderId } from "./shared.ts";
import {
  AccountFieldsInput,
  AccountFieldsInvalid,
  AccountNotFound,
  CredentialCheck,
} from "./account.ts";
import { AuthMethodInvalid, AuthMethodName, ProviderDefinition } from "./provider.ts";
import {
  CommittedSource,
  GitCommit,
  SourceCommit,
  sourceErrors,
  SourceSnapshot,
} from "./source.ts";
import { PublicationReference, RegistryError } from "./registry.ts";
import { MarkdownUnavailable } from "./markdown.ts";
import {
  AppVersionChanged,
  Version,
  VersionMetadata,
  VersionBuildFailed,
  BuildMemoryExceeded,
  VersionNotFound,
  VersionSummary,
  SourceFiles,
} from "./version.ts";

/**
 * Whose accounts fill a requirement. An `app` requirement is filled by the app links, which the
 * app's managers make for every caller and for the app's background work; a `user` requirement by
 * each caller's own links. A requirement name is used in one scope only.
 */
export const AccountScope = Schema.Literals(["app", "user"]);
export type AccountScope = typeof AccountScope.Type;

/**
 * A host-resolved account requirement. Available before accounts are selected
 * and before the dynamic factory runs. Provider metadata is data, not JS code.
 */
export const AccountRequirement = Schema.Struct({
  /** Recorded at deploy. Versions saved before scopes declared only user requirements. */
  scope: AccountScope.pipe(Schema.withDecodingDefaultKey(Effect.succeed("user" as const))),
  provider: ProviderId,
  definition: ProviderDefinition,
  cardinality: Schema.Literals(["one", "many"]),
  /** This version's provider defines an account check for the slot. */
  health: Schema.optionalKey(Schema.Literal(true)),
});

export type AccountRequirement = typeof AccountRequirement.Type;

/** App-wide requirements, extracted from the deployed app's declaration. */
export const AppRequirements = Schema.Struct({
  capabilities: DeclaredRequirements.fields.capabilities,
  /** The document store of apps built before `sql`. Their retained builds still use it. */
  database: DeclaredRequirements.fields.database,
  sql: DeclaredRequirements.fields.sql,
  accounts: Schema.Record(Schema.NonEmptyString, AccountRequirement),
  /** The events the app emits, read without evaluating it. */
  events: DeclaredRequirements.fields.events,
  /** The icons the app declares on `defineApp`, recorded at build without evaluating it. */
  icons: DeclaredRequirements.fields.icons,
});

export type AppRequirements = typeof AppRequirements.Type;

/** Whether the app owns a database, so its calls run in its data facet. */
export const ownsDatabase = (requirements: Pick<AppRequirements, "database" | "sql">) =>
  requirements.sql === true || requirements.database !== undefined;

/** A retained version's build metadata and the requirements its code declares. */
export const RetainedVersion = Schema.Struct({
  ...VersionMetadata.fields,
  requirements: AppRequirements,
});
export type RetainedVersion = typeof RetainedVersion.Type;

/**
 * Requirement name -> one account ID for a plain requirement, or account IDs for many(). The
 * shape that captured background work stores, matching the requirement's cardinality.
 */
export const SelectedAccounts = Schema.Record(
  Schema.NonEmptyString,
  Schema.Union([AccountId, Schema.Array(AccountId)]),
);

export type SelectedAccounts = typeof SelectedAccounts.Type;

/** One scope's accounts: requirement name -> account IDs. */
export const ScopeAccounts = Schema.Record(Schema.NonEmptyString, Schema.Array(AccountId));
export type ScopeAccounts = typeof ScopeAccounts.Type;

/**
 * The accounts an operation runs with, by scope: requirement name -> account IDs. Products resolve
 * `app` from the app links and `user` from the caller's user links; callers never choose
 * them. Every declared requirement is named in its scope. A plain requirement takes exactly one
 * account; many() takes zero or more. Without `user` the operation runs without a caller, as app
 * schedules and app-account webhooks do: with the app's accounts only, and a context without
 * `user`.
 */
export const AppAccounts = Schema.Struct({
  app: ScopeAccounts,
  user: Schema.optionalKey(ScopeAccounts),
});

export type AppAccounts = typeof AppAccounts.Type;

/** Each requirement an invocation names with its accounts, across both scopes. */
export const invocationEntries = (
  accounts: AppAccounts,
): ReadonlyArray<readonly [string, ReadonlyArray<AccountId>]> => [
  ...Object.entries(accounts.app),
  ...Object.entries(accounts.user ?? {}),
];
/**
 * The same scope and the same accounts for each requirement, in any order; requirements without
 * accounts name none.
 */
export const sameAccounts = (left: AppAccounts, right: AppAccounts) => {
  const named = (accounts: AppAccounts) =>
    new Map(
      invocationEntries(accounts)
        .filter(([, ids]) => ids.length > 0)
        .map(([slot, ids]) => [slot, new Set(ids)] as const),
    );
  const a = named(left);
  const b = named(right);
  return (
    (left.user === undefined) === (right.user === undefined) &&
    a.size === b.size &&
    [...a].every(([slot, ids]) => {
      const other = b.get(slot);
      return (
        other !== undefined && other.size === ids.size && [...ids].every((id) => other.has(id))
      );
    })
  );
};
/** AppAccounts in a GET query: JSON text, so an empty requirement survives as []. */
export const AppAccountsQuery = Schema.optional(Schema.fromJsonString(AppAccounts));

/** Control characters and line or paragraph separators. */
const breaks = "\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029";
/** Spaces that are not line breaks. */
const blanks = " \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";
/** Format characters, which render as nothing, such as zero-width spaces and joiners. */
const invisible =
  "\\u00AD\\u0600-\\u0605\\u061C\\u06DD\\u070F\\u0890\\u0891\\u08E2\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u206F\\uFEFF\\uFFF9-\\uFFFB";
/** Blanks and invisible characters, then a visible one, then anything on the same line. */
const oneVisibleLine = new RegExp(
  `^[${blanks}${invisible}]*[^${breaks}${blanks}${invisible}][^${breaks}]*$`,
  "u",
);

/**
 * Display names are one bounded line with a visible character; they do not replace stable app
 * identities. Control characters are refused because storage cannot hold NUL, and names made only
 * of invisible characters would list as blank. Names already stored are read with `NonEmptyString`,
 * so this only narrows what new writes accept.
 */
export const AppName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
  Schema.isPattern(oneVisibleLine),
);

/** Where a copy came from, captured when it is made. It never grants access. */
export const AppCopyOrigin = Schema.Struct({
  reference: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  commit: Schema.NullOr(SourceCommit),
  /** `false` when someone chose to keep the app on its version. Absent, the host decides. */
  updates: Schema.optionalKey(Schema.Literal(false)),
});
export type AppCopyOrigin = typeof AppCopyOrigin.Type;
/** A host-resolved snapshot. Hosts authorize its origin before invoking the SDK. */
export const AppCopySnapshot = Schema.Struct({
  files: SourceFiles,
  origin: AppCopyOrigin,
  activation: Schema.Literals(["deploy", "save"]),
});
export type AppCopySnapshot = typeof AppCopySnapshot.Type;
/**
 * The accounts an app built with apps 2 or later declares, read from its active version where the
 * answer is made. Absent for an app of today's format. Such an app keeps its links outside
 * `requirements.accounts`, which stays empty for it: a person links them on the app's Accounts page,
 * and a tool that needs an unlinked account says so when it is called.
 */
export const DeclaredAccounts = Schema.Struct({
  declared: Schema.Array(
    Schema.Struct({
      name: Schema.NonEmptyString,
      scope: AccountScope,
      provider: ProviderId,
      definition: ProviderDefinition,
      /** The provider declares how Executor reads who an account is. */
      profile: Schema.Boolean,
    }),
  ),
  /** The app's Accounts page, where a person links them. */
  url: Schema.NullOr(Schema.String),
}).annotate({ identifier: "DeclaredAccounts" });
export type DeclaredAccounts = typeof DeclaredAccounts.Type;

/** One account an app needs, read the same way for both formats. */
export interface AccountNeed {
  readonly name: string;
  readonly scope: AccountScope;
  readonly provider: ProviderId;
  readonly definition: typeof ProviderDefinition.Type;
  readonly cardinality: "one" | "many";
  /** The provider declares how Executor checks an account. */
  readonly health: boolean;
}

/**
 * The accounts an app needs. For an app of today's format these are its `requirements.accounts`,
 * unchanged; for an app built with apps 2 or later they are its declared `accounts`, which keep
 * their links outside today's link tables. It only reads, and never fills `requirements.accounts`.
 */
export const accountNeeds = (app: {
  readonly requirements: { readonly accounts: Readonly<Record<string, AccountRequirement>> };
  readonly accounts?: DeclaredAccounts | undefined;
}): ReadonlyArray<AccountNeed> =>
  app.accounts === undefined
    ? Object.entries(app.requirements.accounts).map(([name, requirement]) => ({
        name,
        scope: requirement.scope,
        provider: requirement.provider,
        definition: requirement.definition,
        cardinality: requirement.cardinality,
        health: requirement.health === true,
      }))
    : app.accounts.declared.map((declared) => ({
        name: declared.name,
        scope: declared.scope,
        provider: declared.provider,
        definition: declared.definition,
        cardinality: "one" as const,
        health: declared.profile,
      }));

/** Whether an app was built with apps 2 or later, whose accounts are linked on its own Accounts page. */
export const hasDeclaredAccounts = (app: { readonly accounts?: DeclaredAccounts | undefined }) =>
  app.accounts !== undefined;

/** The fields that say what is active for an app, in either format. */
export interface ActiveFields {
  readonly activeVersion: string | null;
  readonly hostDeployment?: string | undefined;
}

/**
 * What is active for an app: for an app of today's format its active version; for an app built
 * with apps 2 or later its app host's active deployment, named in `hostDeployment`, as it has no
 * active version. Undefined while nothing is deployed. Read this instead of either field by hand.
 */
export const activeOf = (
  app: ActiveFields,
):
  | { readonly format: "today"; readonly id: string }
  | { readonly format: "apps-host"; readonly id: string }
  | undefined =>
  app.hostDeployment !== undefined
    ? { format: "apps-host", id: app.hostDeployment }
    : app.activeVersion !== null
      ? { format: "today", id: app.activeVersion }
      : undefined;

/** Whether an app has something deployed, in either format. */
export const isDeployed = (app: ActiveFields) => activeOf(app) !== undefined;

/** Whether an app is a deployed app built with apps 2 or later, which an app host serves. */
export const isNewFormat = (app: ActiveFields) => activeOf(app)?.format === "apps-host";

/**
 * The id of what is active for an app, or null while nothing is deployed: today's active version,
 * or the app host's active deployment, which the routes that take a version accept for such an app.
 * A read that decides whether a call or a listing takes today's path must be of an app without
 * `hostDeployment`, such as `apps.get` or the plain list discovery reads: given an app that names
 * one, today's path accepts it, and a new-format call would run as today's instead of on its host.
 */
export const activeId = (app: ActiveFields): VersionId | null =>
  (activeOf(app)?.id ?? null) as VersionId | null;

/** The fields of an app, before its wire encoding. */
export const AppFields = Schema.Struct({
  id: AppId,
  slug: AppSlug,
  code: AppCodeId,
  repository: Schema.NullOr(AppCodeId),
  owner: OwnerId,
  name: Schema.NonEmptyString,
  activeVersion: Schema.NullOr(VersionId),
  copiedFrom: Schema.NullOr(AppCopyOrigin),
  requirements: AppRequirements,
  accounts: Schema.optionalKey(DeclaredAccounts),
  /**
   * The active deployment of an app built with apps 2 or later, which an app host serves. Such an
   * app has no active version; an app of today's format has no `hostDeployment`.
   */
  hostDeployment: Schema.optionalKey(Schema.String),
  /**
   * Present while a deleted app is being cleaned up. It can no longer be opened, called, deployed or
   * changed, and it leaves the list once its files, database and versions are gone.
   */
  deleting: Schema.optionalKey(Schema.Literal(true)),
  createdAt: Schema.Date,
});
/** The answer to a delete: with `deleting`, the app is stopped and its files and data are still being deleted. */
export const RemovedApp = Schema.Struct({
  app: AppId,
  deleting: Schema.optionalKey(Schema.Literal(true)),
});

/**
 * One independent app, its source repository and optional active version. Callers written before
 * versions were named read `activeDeployment`.
 */
export const App = AppFields.pipe(withLegacyKeys({ activeVersion: "activeDeployment" }));

export type App = typeof App.Type;

/** An activated app, with what the activation should tell its caller, such as migrations kept. */
export const ActivatedApp = Schema.Struct({
  ...AppFields.fields,
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
}).pipe(withLegacyKeys({ activeVersion: "activeDeployment" }));

/**
 * An app as `apps.get` and the plain list read it, and as today's call path takes it: it never
 * names an app host's deployment. An app the dashboard's or the API's described list shows may
 * carry `hostDeployment`; the compiler refuses one here, so such an app never reaches today's path.
 */
export type PlainApp = Omit<App, "hostDeployment"> & { readonly hostDeployment?: never };

/**
 * An app as a list that reads no requirements returns it. Like {@link PlainApp}, it never names an
 * app host's deployment.
 */
export type ListedApp = Pick<PlainApp, "id" | "name" | "slug" | "activeVersion">;

/**
 * Host-only: an owner's apps without what their versions require, so a host that needs only the
 * list does not fetch requirements. Outside the public HTTP/Promise facade.
 */
export const AppListHost = Symbol("executor.AppListHost");
export interface AppListHost {
  /** The apps `apps.list` would return, in its order, without reading their versions. */
  readonly list: (input: {
    readonly owner?: OwnerId | undefined;
    readonly ids?: ReadonlyArray<AppId> | undefined;
  }) => Effect.Effect<ReadonlyArray<ListedApp>, StorageError>;
}

export const DeployedFormat = Schema.Struct({
  name: Schema.NonEmptyString,
  summary: Schema.String,
}).annotate({ description: "The app format this deploy built, as Executor recorded it." });

/** What a deploy says of the format it built. Each format's own deploy names its own entry. */
export const deployedFormats = {
  v1: {
    name: "v1",
    summary: "This app's format is v1 (apps 0.0.1).",
  },
  v2: {
    name: "v2",
    summary: "This app's format is v2 (apps 2).",
  },
} as const satisfies Record<string, typeof DeployedFormat.Type>;

const DeployedAppFields = AppFields.mapFields((fields) => ({
  format: Schema.optionalKey(DeployedFormat),
  ...fields,
  activeVersion: VersionId,
}));
/** Operations that just deployed code can return a non-null active version. */
export const DeployedApp = DeployedAppFields.pipe(
  withLegacyKeys({ activeVersion: "activeDeployment" }),
);
export type DeployedApp = typeof DeployedApp.Type;

/**
 * An app's own address and whether it answers yet. `pending` while the host is still preparing the
 * address (on Cloud, the organisation's DNS record and certificate), `failed` when it could not, with
 * a `reason` and a `message` saying what to do.
 */
export const AppAddress = Schema.Struct({
  url: Schema.String,
  status: Schema.Literals(["ready", "pending", "failed"]).annotate({
    description:
      "ready: the address answers. pending: it is being prepared; wait for ready before sending anyone there. The address can start answering before its status says ready, so ready is the certain moment, not the earliest. failed: see reason and message.",
  }),
  reason: Schema.optionalKey(Schema.Literals(["too_long", "certificate"])),
  message: Schema.optionalKey(Schema.String),
});
export type AppAddress = typeof AppAddress.Type;

/** The settings an app built with apps 2 or later declares, as its deploy answers them: never a value. */
export const DeploySettings = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    secret: Schema.Boolean,
    set: Schema.Boolean,
  }),
).annotate({
  description:
    "The settings the app declares: each one's name, whether it is a secret, and whether it has a value yet (one a person set, the app's default, or one Executor generates). Never a value. A person sets them on the app's Settings page; empty when the app declares none.",
});

/** What a deploy of a version of an app built with apps 2 or later says beyond the app, on every way of deploying it. */
export const NewFormatDeployFacts = {
  address: Schema.optionalKey(AppAddress),
  publicPaths: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The paths of the app's address that anyone can reach without signing in, as the app declares them (Access.declare({ public })). Empty when nothing is public.",
    }),
  ),
  settings: Schema.optionalKey(DeploySettings),
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
  accountChanges: Schema.optionalKey(
    Schema.Struct({
      required: Schema.Array(Schema.String),
      noLongerRequired: Schema.Array(Schema.String),
      needsReconnection: Schema.Array(Schema.String).annotate({
        description:
          "The accounts (`name (scope)`) whose existing links now need linking again: the new version asks for a scope a link was neither granted nor asked for, or signs in somewhere else.",
      }),
    }),
  ),
  accountHooks: Schema.optionalKey(
    Schema.Struct({ onLink: Schema.Number, onUnlink: Schema.Number }),
  ),
};

/** The new-format facts of a deploy's answer, or only its warnings for an app in today's format (whose deploys never set `accountChanges`). */
export const newFormatDeployFacts = (deployed: {
  readonly warnings?: ReadonlyArray<{ readonly code: string; readonly message: string }>;
  readonly accountChanges?: {
    readonly required: ReadonlyArray<string>;
    readonly noLongerRequired: ReadonlyArray<string>;
    readonly needsReconnection: ReadonlyArray<string>;
  };
  readonly accountHooks?: { readonly onLink: number; readonly onUnlink: number };
  readonly address?: AppAddress;
  readonly publicPaths?: ReadonlyArray<string>;
  readonly settings?: typeof DeploySettings.Type;
}) =>
  deployed.accountChanges === undefined
    ? deployed.warnings === undefined
      ? {}
      : { warnings: deployed.warnings }
    : {
        ...(deployed.address === undefined ? {} : { address: deployed.address }),
        ...(deployed.warnings === undefined ? {} : { warnings: deployed.warnings }),
        accountChanges: deployed.accountChanges,
        ...(deployed.accountHooks === undefined ? {} : { accountHooks: deployed.accountHooks }),
        ...(deployed.publicPaths === undefined ? {} : { publicPaths: deployed.publicPaths }),
        ...(deployed.settings === undefined ? {} : { settings: deployed.settings }),
      };

/** A deployed app with the new-format deploy facts beside its fields, for answers whose shape is the app itself. */
export const DeployedAppWithFacts = DeployedAppFields.mapFields((fields) => ({
  ...fields,
  ...NewFormatDeployFacts,
})).pipe(withLegacyKeys({ activeVersion: "activeDeployment" }));

/** Deploy complete files or read an existing commit; deploying never edits Git. */
export const DeployAppInput = Schema.Union([
  Schema.Struct({
    owner: OwnerId,
    name: AppName,
    files: SourceFiles,
    app: Schema.optional(Schema.Never),
    commit: Schema.optional(Schema.Never),
  }),
  Schema.Struct({
    owner: OwnerId,
    app: AppId,
    files: SourceFiles,
    commit: Schema.optional(Schema.Never),
    name: Schema.optional(Schema.Never),
  }),
  Schema.Struct({
    owner: OwnerId,
    app: AppId,
    commit: SourceCommit,
    files: Schema.optional(Schema.Never),
    name: Schema.optional(Schema.Never),
  }),
]);

export type DeployAppInput = typeof DeployAppInput.Type;

/** No app matched the ID and any supplied owner constraint. */
export const AppNotFound = UserFacingError.define({
  tag: "AppNotFound",
  status: 404,
  fields: { app: AppId },
  title: "App no longer available",
  description: "Executor could not find the requested app.",
  recovery: {
    action: "Return to Apps and open an available app.",
    instructions:
      "Check whether the app was removed or is unavailable in the current organization. Find the intended accessible app and reopen its account setup. Do not redirect the connection to a different app without the user’s choice.",
  },
});
/** Parsed AppNotFound failure. */
export type AppNotFound = typeof AppNotFound.Type;

/** An undeployed app has source but no active executable version. */
export const AppNotDeployed = UserFacingError.define({
  tag: "AppNotDeployed",
  status: 409,
  fields: { app: AppId },
  title: "This app is not deployed",
  description: "The app has no active version to load.",
  recovery: {
    action: "Open Source and deploy the app before using its tools or accounts.",
    instructions:
      "Check the current app’s source and active version. Resolve any build errors and deploy the intended source through the supported app flow. Verify tool discovery after deploying.",
  },
});
export const newFormatDeployEndsOpenCalls =
  "For an app built with apps 2 or later, a deploy ends the app's calls still open 5 seconds after it starts. On Executor Cloud a plain HTTP client then sees such a response's body end early with no error, so a long stream should send its own end marker.";

const deployPath = /\/apps(?:\/\{app\})?\/deploy$/u;

/**
 * An API document with new-format apps on: each deploy operation's description also says what a
 * deploy does to a new-format app's open calls. With them off, the document is left as it is, so
 * the deploy tool says nothing about a format that is off.
 */
export const withNewFormatDeployNote = <
  D extends { readonly paths: Record<string, Record<string, unknown>> },
>(
  document: D,
): D => ({
  ...document,
  paths: Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => {
      const post = item.post as { readonly description?: string } | undefined;
      if (!deployPath.test(path) || post === undefined) return [path, item];
      const description =
        post.description === undefined
          ? newFormatDeployEndsOpenCalls
          : `${post.description} ${newFormatDeployEndsOpenCalls}`;
      return [path, { ...item, post: { ...post, description } }];
    }),
  ),
});

type DocumentedSchema = {
  readonly $ref?: string;
  readonly anyOf?: ReadonlyArray<DocumentedSchema>;
};
type DocumentedResponse = {
  readonly description?: string;
  readonly content?: Record<string, { readonly schema?: DocumentedSchema }>;
};

export const withoutAnswers = <
  D extends {
    readonly paths: Record<string, Record<string, unknown>>;
    readonly components?: { readonly schemas?: Record<string, unknown> };
  },
>(
  document: D,
  tags: ReadonlyArray<string>,
): D => {
  const schemas = document.components?.schemas ?? {};
  const refs = new Set(tags.map((tag) => `#/components/schemas/${tag}Encoded`));
  const descriptionOf = (schema: DocumentedSchema) =>
    (
      schemas[(schema.$ref ?? "").replace("#/components/schemas/", "")] as
        | { readonly description?: string }
        | undefined
    )?.description;
  const response = (answer: DocumentedResponse): DocumentedResponse | undefined => {
    const json = answer.content?.["application/json"];
    const schema = json?.schema;
    if (schema === undefined) return answer;
    if (schema.$ref !== undefined) return refs.has(schema.$ref) ? undefined : answer;
    if (schema.anyOf === undefined) return answer;
    const kept = schema.anyOf.filter((entry) => entry.$ref === undefined || !refs.has(entry.$ref));
    if (kept.length === schema.anyOf.length) return answer;
    if (kept.length === 0) return undefined;
    const removed = new Set(
      schema.anyOf
        .filter((entry) => entry.$ref !== undefined && refs.has(entry.$ref))
        .map(descriptionOf),
    );
    const description = answer.description
      ?.split(" | ")
      .filter((part) => !removed.has(part))
      .join(" | ");
    const only = kept.length === 1 ? kept[0]! : { ...schema, anyOf: kept };
    return {
      ...answer,
      ...(description === undefined ? {} : { description }),
      content: { ...answer.content, "application/json": { ...json, schema: only } },
    };
  };
  const paths = Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item).map(([method, operation]) => {
          const answers = (operation as { readonly responses?: Record<string, DocumentedResponse> })
            .responses;
          if (answers === undefined) return [method, operation];
          const responses = Object.fromEntries(
            Object.entries(answers).flatMap(([status, answer]) => {
              const kept = response(answer);
              return kept === undefined ? [] : [[status, kept]];
            }),
          );
          return [method, { ...(operation as object), responses }];
        }),
      ),
    ]),
  );
  const referenced = JSON.stringify(paths);
  const keptSchemas = Object.fromEntries(
    Object.entries(schemas).filter(
      ([name]) =>
        !tags.some((tag) => `${tag}Encoded` === name) ||
        referenced.includes(`"#/components/schemas/${name}"`),
    ),
  );
  return {
    ...document,
    paths,
    ...(document.components === undefined
      ? {}
      : { components: { ...document.components, schemas: keptSchemas } }),
  };
};

/**
 * Executor could not complete this deploy normally. The app's code and migrations may have run, and
 * the new version may be live. `reason` says which step failed and what came back, when known.
 */
export const AppHostUnavailable = UserFacingError.define({
  tag: "AppHostUnavailable",
  status: 503,
  title: "App host unavailable",
  description:
    "Executor could not complete this deploy normally. The app's code or its migrations may have run, and the new version may be live. The reason says which step failed and what came back, when available. Only a deploy of an app built with apps 2 or later answers this.",
  fields: { reason: Schema.String },
  recovery: {
    action: "Check what this deploy did before you deploy again.",
    instructions:
      "The app's source may be fine. Read the reason, then the app and its versions, and check its data if the source has migrations. Deploy again only if the new version is not running and running its code and migrations once more is safe. If it fails again with the same reason, report it as an Executor problem with that reason.",
  },
  retryable: false,
  agentFixable: false,
});
export type AppHostUnavailable = typeof AppHostUnavailable.Type;

/** Parsed undeployed-app failure. */
export type AppNotDeployed = typeof AppNotDeployed.Type;

/** Adding a configured copy must not overwrite an existing app with that name. */
export const AppNameTaken = ApiError.define({
  tag: "AppNameTaken",
  status: 409,
  fields: { owner: OwnerId, name: Schema.String },
  message:
    "An app with this name already exists. Choose another name, or deploy to the existing app by its ID.",
});
export type AppNameTaken = typeof AppNameTaken.Type;

/** Another configured app already owns this readable address for this owner. */
export const AppSlugTaken = ApiError.define({
  tag: "AppSlugTaken",
  status: 409,
  fields: {
    owner: OwnerId,
    slug: AppSlug,
    /** The app holding the address, when the caller may see it. Products decide visibility. */
    existing: Schema.optionalKey(Schema.Struct({ app: AppId, name: Schema.String })),
  },
  message: ({ slug, existing }) =>
    existing === undefined
      ? `Another app already uses the address “${slug}”, which this name also produces. Choose a different name.`
      : `The app “${existing.name}” (${existing.app}) already uses the address “${slug}”, which this name also produces. Choose a different name, or deploy to that app by its ID.`,
  recorded: () => "Another app already uses the address this name produces",
});
export type AppSlugTaken = typeof AppSlugTaken.Type;

/** A selection does not match the app's declared provider or cardinality. Each reason has its own recovery. */
export const AccountSelectionInvalid = UserFacingError.define({
  tag: "AccountSelectionInvalid",
  status: 422,
  fields: {
    app: AppId,
    slot: Schema.String,
    reason: Schema.Literals([
      "unknown_slot",
      "expected_one",
      "expected_many",
      "provider_mismatch",
      "duplicate_account",
    ]),
  },
  recorded: ({ reason }) => `Account selection does not match the app's requirements: ${reason}`,
  presentation: ({ slot, reason }) =>
    (
      ({
        unknown_slot: {
          title: "Account requirement not found",
          description:
            "The app’s current version doesn’t declare the account requirement that was selected.",
          recovery: {
            action: "Open Accounts and choose accounts for the requirements this app declares now.",
            instructions:
              "Read the app’s current account requirements; a redeploy may have renamed or removed one. Use a requirement name the app declares now, and drop saved choices for requirements it no longer declares. Never move an account to another requirement without the user’s choice. Verify tool discovery with the corrected selection.",
          },
        },
        expected_one: {
          title: "Choose one account",
          description: `The “${slot}” requirement takes one account, but a list was selected.`,
          recovery: {
            action: "Open Accounts and choose one account for this requirement.",
            instructions:
              "The app declares this requirement with one account. Select a single account ID, not a list. Ask the user which account to keep when it is unclear; never pick one automatically. Verify tool discovery with the corrected selection.",
          },
        },
        expected_many: {
          title: "Choose a list of accounts",
          description: `The “${slot}” requirement takes a list of accounts, but a single account was selected.`,
          recovery: {
            action: "Open Accounts and review the accounts selected for this requirement.",
            instructions:
              "The app declares this requirement with several accounts. Select the account IDs as a list, even when there is one. Keep the user’s existing choices. Verify tool discovery with the corrected selection.",
          },
        },
        provider_mismatch: {
          title: "Account belongs to another provider",
          description: `The account was connected for a different provider definition than the one this app now declares for “${slot}”. Changing a provider’s name, labels, fields or OAuth scopes makes it a new provider, and accounts connected for the old one don’t fit it.`,
          recovery: {
            action: "Open Accounts and connect a new account for this requirement.",
            instructions:
              "This account can’t be selected or reconnected for this requirement. Start a new connection for it without `account` (with the Executor app, appAccounts.userConnect or appAccounts.appConnect for the requirement, without `account`), and give the user the returned URL. If the provider change was unintended, restore the previous definition and redeploy instead. Keep the old account; never substitute another identity automatically. Verify tool discovery once the new account is selected.",
          },
        },
        duplicate_account: {
          title: "Account selected twice",
          description: `The same account is selected more than once for “${slot}”.`,
          recovery: {
            action: "Open Accounts and remove the repeated account.",
            instructions:
              "Select each account ID once in this requirement’s list. Keep the user’s other choices. Verify tool discovery with the corrected selection.",
          },
        },
      }) satisfies Record<typeof reason, ErrorPresentation>
    )[reason],
});
/** Parsed invalid account selection. */
export type AccountSelectionInvalid = typeof AccountSelectionInvalid.Type;

/**
 * A plain requirement has no linked account: a user requirement none the caller linked, an app
 * requirement no app link. A new app can be set up before it can run. Only people who can edit the
 * app link an app requirement's account, so the recovery names who can fix it.
 */
export const AccountRequired = UserFacingError.define({
  tag: "AccountRequired",
  status: 409,
  fields: { app: AppId, version: VersionId, slot: Schema.String, scope: AccountScope },
  presentation: ({ slot, scope }) =>
    scope === "app"
      ? {
          title: "Someone who can edit this app needs to link an account",
          description: `This app needs its own “${slot}” account, which someone who can edit the app links for everyone who uses it. None is linked yet.`,
          recovery: {
            action: "Ask someone who can edit this app to link an account on its Accounts tab.",
            instructions:
              "This is an app account requirement: it is linked for everyone, and only people who can edit the app link it. If the user can edit the app, guide them to link an account they can use for this requirement, or connect a new one for it (with the Executor app, appAccounts.appGet lists the accounts they could link, then appAccounts.appLink or appAccounts.appConnect). Otherwise tell the user that someone who can edit the app must link it. Verify tool discovery once it is linked.",
          },
        }
      : {
          title: "Link an account to continue",
          description: "This app needs an account that is not linked to it yet.",
          recovery: {
            action:
              "Open the app's Accounts tab and connect or link an account for each requirement.",
            instructions:
              "Read the current app’s account requirements and the accounts linked to it (with the Executor app, appAccounts.userGet lists the accounts the user could link for a requirement). Guide the user to connect or link the intended account for each missing requirement (appAccounts.userLink or appAccounts.userConnect). Keep the accounts already linked and verify tool discovery when every requirement has an account.",
          },
        },
});
/** A plain requirement with no linked account. */
export type AccountRequired = typeof AccountRequired.Type;

/** A linked account, named by its saved label. */
export const AccountChoice = Schema.Struct({ id: AccountId, label: Schema.String });
export type AccountChoice = typeof AccountChoice.Type;

/**
 * A caller named accounts for one call, such as `$accounts` on an MCP tool input. Calls no longer
 * choose accounts: each runs with the accounts the caller linked to the app.
 */
export const AccountChoiceUnsupported = UserFacingError.define({
  tag: "AccountChoiceUnsupported",
  status: 400,
  fields: { app: AppId },
  title: "Accounts are not chosen per call",
  description:
    "Accounts are not chosen per call. Each app uses the accounts you linked to it: one for each plain requirement, and every linked account for a many() requirement.",
  recovery: {
    action: "Call again without choosing accounts. Change the app's accounts in its Accounts tab.",
    instructions:
      "Remove the account choice from the call and call again. To use a different account, ask the user to link it in the app's Accounts tab; linking another account for a plain requirement replaces the one linked before.",
  },
});
/** A call that tried to choose its accounts. */
export type AccountChoiceUnsupported = typeof AccountChoiceUnsupported.Type;

/** Stop and clean up webhook subscriptions before deleting their configured app. */
export const AppWebhooksActive = ApiError.define({
  tag: "AppWebhooksActive",
  status: 409,
  fields: { app: AppId },
  message: "Remove the app's webhook subscriptions before deleting it.",
});
export type AppWebhooksActive = typeof AppWebhooksActive.Type;

/** An organisation has made as many deploys this hour as the host allows; failed builds count. */
export const DeployLimitReached = ApiError.define({
  tag: "DeployLimitReached",
  status: 429,
  fields: { owner: OwnerId, retryAfterSeconds: Schema.Number },
  message:
    "This organisation has deployed as often this hour as this Executor allows. Deploy again after retryAfterSeconds.",
});
export type DeployLimitReached = typeof DeployLimitReached.Type;

/** With new-format apps switched off, an app deployed while they were on cannot be deleted. */
export const NewFormatAppsOff = ApiError.define({
  tag: "NewFormatAppsOff",
  status: 409,
  fields: { app: AppId },
  message:
    "New-format apps are switched off on this Executor, and this app was deployed while they were on. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true; delete it then.",
});
export type NewFormatAppsOff = typeof NewFormatAppsOff.Type;

/** A configured app owns active runs and cannot disappear while they execute. */
export const AppWorkflowsActive = ApiError.define({
  tag: "AppWorkflowsActive",
  status: 409,
  fields: { app: AppId },
  message: "Terminate the app's active workflow runs before deleting it.",
});
export type AppWorkflowsActive = typeof AppWorkflowsActive.Type;

/** Canonical operation inputs; Promise and HTTP callers use the same validators. */
export const AppInputs = {
  /** Credentials to check with the app's check for their provider; never saved. */
  checkCredentials: Schema.Struct({
    app: AppId,
    owner: Schema.optional(OwnerId),
    provider: ProviderId,
    method: AuthMethodName,
    fields: AccountFieldsInput,
  }),
  create: Schema.Struct({ owner: OwnerId, name: AppName, files: SourceFiles }),
  workspace: Schema.Struct({ app: AppId, owner: Schema.optional(OwnerId) }),
  commit: Schema.Struct({
    app: AppId,
    owner: Schema.optional(OwnerId),
    expected: Schema.NullOr(SourceCommit),
    files: SourceFiles,
    message: Schema.NonEmptyString,
  }),
  copy: Schema.Struct({
    from: Schema.Union([AppId, AppCopySnapshot, PublicationReference]),
    owner: OwnerId,
    name: AppName,
  }),
  history: Schema.Struct({ app: AppId, owner: Schema.optional(OwnerId) }),
  revision: Schema.Struct({ app: AppId, owner: Schema.optional(OwnerId), commit: SourceCommit }),
  deploy: DeployAppInput,
  get: Schema.Struct({ app: AppId, owner: Schema.optional(OwnerId) }),
  list: Schema.Struct({
    owner: Schema.optional(OwnerId),
    ids: Schema.optional(Schema.Array(AppId)),
    name: Schema.optional(AppName),
    slug: Schema.optional(AppSlug),
  }),
  activate: Schema.Struct({
    app: AppId,
    version: VersionId,
    owner: Schema.optional(OwnerId),
    expectedVersion: Schema.optional(Schema.NullOr(VersionId)),
  }),
  rename: Schema.Struct({
    app: AppId,
    owner: Schema.optional(OwnerId),
    name: AppName,
  }),
  source: Schema.Struct({
    app: AppId,
    owner: Schema.optional(OwnerId),
    versionOwner: Schema.optional(OwnerId),
    version: Schema.optional(VersionId),
  }),
  versions: Schema.Struct({
    app: AppId,
    owner: Schema.optional(OwnerId),
    versionOwner: Schema.optional(OwnerId),
  }),
};
const appParams = { app: AppInputs.get.fields.app };
const ownerQuery = { owner: AppInputs.get.fields.owner };
const versionQuery = Schema.Struct({
  owner: AppInputs.source.fields.owner,
  versionOwner: AppInputs.source.fields.versionOwner,
  version: AppInputs.source.fields.version,
}).pipe(withLegacyKeys({ versionOwner: "deploymentOwner", version: "deployment" }));
const versionsQuery = Schema.Struct({
  owner: AppInputs.versions.fields.owner,
  versionOwner: AppInputs.versions.fields.versionOwner,
}).pipe(withLegacyKeys({ versionOwner: "deploymentOwner" }));
const versionsOptions = {
  params: appParams,
  query: versionsQuery,
  success: Schema.Array(VersionSummary),
  error: [StorageError, AppNotFound],
};
const versionOptions = {
  params: appParams,
  query: versionQuery,
  success: RetainedVersion,
  error: [StorageError, AppNotFound, AppNotDeployed, VersionNotFound],
};

/**
 * Former paths of the version endpoints. Served beside them for callers written before versions
 * were named, and left out of the Executor interface.
 */
export const LegacyVersionEndpoints = ["deployments", "deployment"] as const;

/** Creating and deploying share a build pipeline; copies own independent source. */
export const AppsGroup = HttpApiGroup.make("apps")
  .add(
    HttpApiEndpoint.post("checkCredentials", "/v1/apps/:app/credential-checks", {
      params: appParams,
      query: ownerQuery,
      payload: Schema.Struct({
        provider: AppInputs.checkCredentials.fields.provider,
        method: AppInputs.checkCredentials.fields.method,
        fields: AppInputs.checkCredentials.fields.fields,
      }),
      success: Schema.NullOr(CredentialCheck),
      error: [StorageError, AppNotFound, AuthMethodInvalid, AccountFieldsInvalid],
    }).annotate(
      OpenApi.Description,
      "Check credentials before saving them, with this app's check for their provider. Nothing is saved or recorded. Returns null when the app defines no check for the provider.",
    ),
  )
  .add(
    HttpApiEndpoint.post("create", "/v1/apps", {
      payload: AppInputs.create,
      success: App,
      error: [StorageError, ...sourceErrors, AppNameTaken, AppSlugTaken],
    }),
    HttpApiEndpoint.get("workspace", "/v1/apps/:app/workspace", {
      params: appParams,
      query: ownerQuery,
      success: SourceSnapshot,
      error: [StorageError, ...sourceErrors, AppNotFound],
    }),
    HttpApiEndpoint.post("commit", "/v1/apps/:app/commits", {
      params: appParams,
      payload: AppInputs.commit.mapFields((fields) => ({
        expected: fields.expected,
        files: fields.files,
        message: fields.message,
        owner: fields.owner,
      })),
      success: CommittedSource,
      error: [StorageError, ...sourceErrors, AppNotFound],
    }).annotate(
      OpenApi.Description,
      "Save a complete file list as a commit on the working branch without deploying it. Omitted files are deleted. Returns the new revision and `removed`: how many files this save deleted and the first of their paths; the files are not echoed. A deleted file stays at the `expected` revision (`GET /v1/apps/:app/revisions/:commit`): to keep it, commit again against the new revision with it before deploying. A file path cannot also be a folder (`a` and `a/b`); such a save fails with SourcePathConflict and saves nothing. Paths must be valid Unicode; a lone surrogate fails with SourcePathNotUnicode.",
    ),
    HttpApiEndpoint.get("history", "/v1/apps/:app/history", {
      params: appParams,
      query: ownerQuery,
      success: Schema.Array(GitCommit),
      error: [StorageError, ...sourceErrors, AppNotFound],
    }).annotate(OpenApi.Description, "Recent commits on the app's working branch."),
    HttpApiEndpoint.get("revision", "/v1/apps/:app/revisions/:commit", {
      params: { app: AppInputs.revision.fields.app, commit: AppInputs.revision.fields.commit },
      query: ownerQuery,
      success: SourceFiles,
      error: [StorageError, ...sourceErrors, AppNotFound],
    }).annotate(OpenApi.Description, "The complete files at one commit in the app's code lineage."),
    HttpApiEndpoint.post("copy", "/v1/apps/copies", {
      payload: AppInputs.copy,
      success: App,
      error: [
        StorageError,
        ...sourceErrors,
        RegistryError,
        AppNotFound,
        AppNameTaken,
        AppSlugTaken,
        VersionNotFound,
        AppNotDeployed,
        VersionBuildFailed,
        BuildMemoryExceeded,
        MarkdownUnavailable,
        AppHostUnavailable,
        DeployLimitReached,
        AccountNotFound,
        AccountSelectionInvalid,
      ],
    }),
    HttpApiEndpoint.post("deploy", "/v1/apps/deploy", {
      payload: AppInputs.deploy,
      success: Schema.Struct({
        warnings: Schema.optionalKey(
          Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
        ),
        app: DeployedApp,
        version: VersionMetadata,
        /** For an app built with apps 2 or later: its own address, and whether it answers yet. */
        address: Schema.optionalKey(AppAddress),
        /** For an app built with apps 2 or later: the paths anyone can reach without signing in. */
        publicPaths: Schema.optionalKey(
          Schema.Array(Schema.String).annotate({
            description:
              "The paths of the app's address that anyone can reach without signing in, as the app declares them (Access.declare({ public })). Empty when nothing is public.",
          }),
        ),
        /** For an app built with apps 2 or later: the settings it declares, never a value. */
        settings: Schema.optionalKey(DeploySettings),
        /** For an app built with apps 2 or later: how many hooks run when an account is linked or unlinked. */
        accountHooks: Schema.optionalKey(
          Schema.Struct({ onLink: Schema.Number, onUnlink: Schema.Number }),
        ),
        /**
         * For an app built with apps 2 or later: the accounts (`name (scope)`) this version
         * requires that the version it replaced did not, and the ones it no longer requires.
         */
        accountChanges: Schema.optionalKey(
          Schema.Struct({
            required: Schema.Array(Schema.String),
            noLongerRequired: Schema.Array(Schema.String),
            /** The accounts whose existing links now need linking again. */
            needsReconnection: Schema.Array(Schema.String),
          }),
        ),
      }).pipe(withLegacyKeys({ version: "deployment" })),
      error: [
        ...sourceErrors,
        StorageError,
        VersionBuildFailed,
        BuildMemoryExceeded,
        MarkdownUnavailable,
        AppHostUnavailable,
        DeployLimitReached,
        AppNameTaken,
        AppSlugTaken,
        AppNotFound,
        AccountNotFound,
        AccountSelectionInvalid,
      ],
    }).annotate(
      OpenApi.Description,
      `Deploy app source files. index.ts exports defineApp from apps. Creates a new named app, or deploys files or an existing commit by app ID. Never writes Git. The newest successful version activates automatically. Returns the app and the new version's metadata; the files are not echoed. Discover tools in the next execute call.`,
    ),
  )
  .add(
    HttpApiEndpoint.get("get", "/v1/apps/:app", {
      params: appParams,
      query: ownerQuery,
      success: App,
      error: [StorageError, AppNotFound],
    }).annotate(OpenApi.Description, "Inspect an app and its account requirements."),
  )
  .add(
    HttpApiEndpoint.get("list", "/v1/apps", {
      query: {
        owner: AppInputs.list.fields.owner,
        name: AppInputs.list.fields.name,
        slug: AppInputs.list.fields.slug,
        ids: Schema.optional(Schema.fromJsonString(Schema.Array(AppId))),
      },
      success: Schema.Array(App),
      error: [StorageError],
    }).annotate(
      OpenApi.Description,
      "List apps and their requirements. Owner is an optional lookup filter.",
    ),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/v1/apps/:app", {
      params: appParams,
      query: ownerQuery,
      success: RemovedApp,
      error: [StorageError, AppWebhooksActive, AppWorkflowsActive, NewFormatAppsOff],
    }).annotate(
      OpenApi.Description,
      "Delete one app, its schedules and its webhook sources. Saved accounts, retained versions and other copies are kept. Repeating removal is safe. `deleting` means the app is stopped and its files and data are still being deleted; it leaves the list when they are gone.",
    ),
  )
  .add(
    HttpApiEndpoint.patch("rename", "/v1/apps/:app/name", {
      params: appParams,
      query: ownerQuery,
      payload: Schema.Struct({
        name: AppInputs.rename.fields.name,
      }),
      success: App,
      error: [StorageError, AppNotFound, AppNameTaken, AppSlugTaken],
    }).annotate(
      OpenApi.Description,
      "Rename an app and derive its new slug. The name and normalized slug must be unique within its owner.",
    ),
  )
  .add(
    HttpApiEndpoint.post("activate", "/v1/apps/:app/activate", {
      params: appParams,
      query: ownerQuery,
      payload: Schema.Struct({
        version: AppInputs.activate.fields.version,
        expectedVersion: AppInputs.activate.fields.expectedVersion,
      }).pipe(withLegacyKeys({ version: "deployment", expectedVersion: "expectedDeployment" })),
      success: ActivatedApp,
      error: [
        StorageError,
        AppNotFound,
        VersionNotFound,
        AppNotDeployed,
        AppVersionChanged,
        ...sourceErrors,
        VersionBuildFailed,
        BuildMemoryExceeded,
        MarkdownUnavailable,
        AppHostUnavailable,
        DeployLimitReached,
        AccountNotFound,
        AccountSelectionInvalid,
      ],
    }).annotate(
      OpenApi.Description,
      "Activate a retained version in the same code lineage. Managed webhooks re-register for it, except that a manual one whose setup the version still serves keeps its callback URL and secret; calls validate their accounts against the active requirements. expectedVersion rejects a concurrent activation. The former field names `deployment` and `expectedDeployment` are still accepted.",
    ),
  )
  .add(
    HttpApiEndpoint.get("versions", "/v1/apps/:app/versions", versionsOptions).annotate(
      OpenApi.Description,
      "List retained versions in the app code lineage.",
    ),
  )
  .add(
    HttpApiEndpoint.get("version", "/v1/apps/:app/version", versionOptions).annotate(
      OpenApi.Description,
      "Read a retained version's build metadata and account requirements without fetching source files.",
    ),
  )
  .add(
    HttpApiEndpoint.get("deployments", "/v1/apps/:app/deployments", versionsOptions)
      .annotate(OpenApi.Description, "Former path of `GET /v1/apps/:app/versions`.")
      .annotate(OpenApi.Deprecated, true),
  )
  .add(
    HttpApiEndpoint.get("deployment", "/v1/apps/:app/deployment", versionOptions)
      .annotate(OpenApi.Description, "Former path of `GET /v1/apps/:app/version`.")
      .annotate(OpenApi.Deprecated, true),
  )
  .add(
    HttpApiEndpoint.get("source", "/v1/apps/:app/source", {
      params: { app: AppId },
      query: versionQuery,
      success: Version,
      error: [StorageError, AppNotFound, AppNotDeployed, VersionNotFound],
    }).annotate(
      OpenApi.Description,
      "Read source files for a retained version in the app code lineage.",
    ),
  );
