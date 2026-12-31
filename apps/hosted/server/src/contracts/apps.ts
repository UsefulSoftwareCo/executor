import {
  VersionDisplay,
  SourceDisplayFile,
  SourceDisplayFileQuery,
} from "@executor-js/app-management/contracts/source-display";
import { AutomaticUpdatesState } from "@executor-js/app-management/contracts/catalog-follow";
import { DeployedAppWithFacts } from "@executor-js/sdk/core";
import { ApiError } from "@executor-js/utils/api-error";
import { RequiredAction } from "./authorization.ts";
import {
  ActivatedApp,
  AppWorkflowsActive,
  DeployLimitReached,
  NewFormatAppsOff,
} from "@executor-js/sdk/core";
import { AppWebhooksActive } from "@executor-js/sdk/core";
import {
  CatalogImport,
  CatalogImportFailed,
  CatalogUnavailable,
  CustomAppInput,
} from "@executor-js/catalog/contracts";
import {
  AccountNotFound,
  AccountSelectionInvalid,
  App,
  DeployedApp,
  AppNotDeployed,
  AppId,
  AppName,
  Version,
  VersionId,
  VersionSummary,
  VersionNotFound,
  AppVersionChanged,
  AppNameTaken,
  AppSlugTaken,
  AppNotFound,
  VersionBuildFailed,
  BuildMemoryExceeded,
  MarkdownUnavailable,
  AppHostUnavailable,
  SkillDefinitionInvalid,
  SourceFiles,
  sourceErrors,
  StorageError,
  withoutNul,
} from "@executor-js/sdk/core";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { withLegacyKeys } from "@executor-js/utils/legacy-keys";
import {
  OrganizationReference,
  OrganizationForbidden,
  RequireOrganization,
} from "./organization.ts";

export const AutomaticUpdatesUnavailable = ApiError.define({
  tag: "AutomaticUpdatesUnavailable",
  status: 502,
  message: "Automatic updates could not be checked. Try again.",
});
export type AutomaticUpdatesUnavailable = typeof AutomaticUpdatesUnavailable.Type;

const name = Schema.NonEmptyString.check(withoutNul);
export const InstallApp = Schema.Struct({ ...CatalogImport.fields, name });
export const DeployApp = Schema.Struct({ name, files: SourceFiles });
const params = { organization: OrganizationReference };
const app = { ...params, app: AppId };
const deployErrors = [
  AppNotFound,
  AppVersionChanged,
  StorageError,
  VersionBuildFailed,
  BuildMemoryExceeded,
  MarkdownUnavailable,
  AppHostUnavailable,
  DeployLimitReached,
  SkillDefinitionInvalid,
  ...sourceErrors,
  AppNameTaken,
  AppSlugTaken,
  AccountNotFound,
  AccountSelectionInvalid,
  OrganizationForbidden,
] as const;
const prefix = "/api/organizations/:organization/apps";
const versionsOptions = {
  params: app,
  success: Schema.Array(VersionSummary),
  error: [StorageError, AppNotFound, OrganizationForbidden],
};
const versionQuery = Schema.Struct({ version: Schema.optional(VersionId) }).pipe(
  withLegacyKeys({ version: "deployment" }),
);
const sourceDisplayFileOptions = {
  params: { ...app, version: VersionId },
  query: SourceDisplayFileQuery,
  success: SourceDisplayFile,
  error: [
    StorageError,
    AppNotFound,
    AppNotDeployed,
    VersionNotFound,
    OrganizationForbidden,
    ...sourceErrors,
  ],
};
export const HostedApps = HttpApiGroup.make("apps")
  .add(
    HttpApiEndpoint.post("install", `${prefix}/install`, {
      params,
      payload: InstallApp,
      success: DeployedApp,
      error: [...deployErrors, CatalogImportFailed, CatalogUnavailable],
    })
      .annotate(RequiredAction, "manage")
      .annotate(
        OpenApi.Description,
        "Install a catalog entry as a new app. entry is the id of an entry organization.catalog lists. The app installs from its own published source; connect an account afterwards through its requirements (appAccounts.userConnect or appAccounts.appConnect). An entry the catalog does not list, or a server URL, is refused with entry_missing, and its recovery says what to call instead. To add a remote MCP server by its URL, use apps.importCustom.",
      ),
  )
  .add(
    HttpApiEndpoint.post("importCustom", `${prefix}/import`, {
      params,
      payload: Schema.Struct({ source: CustomAppInput }),
      success: DeployedApp,
      error: [...deployErrors, CatalogImportFailed],
    })
      .annotate(RequiredAction, "manage")
      .annotate(
        OpenApi.Description,
        "Add a remote MCP server by its URL as a new app, as the dashboard's Connect a service form does. Executor checks the server first and adds it when the server confirms it needs OAuth sign-in or no sign-in; connect an OAuth account afterwards with appAccounts.userConnect. A server that needs an API key or other setup is refused with agent_setup_required, and its recovery says how to write the app. Only MCP servers are added by URL.",
      ),
  )
  .add(
    HttpApiEndpoint.get("automaticUpdates", `${prefix}/:app/automatic-updates`, {
      params: app,
      success: Schema.Struct({ state: Schema.NullOr(AutomaticUpdatesState) }),
      error: [StorageError, AppNotFound, AutomaticUpdatesUnavailable, OrganizationForbidden],
    })
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "Whether an app added from the official catalog gets updates automatically: `on`, `off`, or why it gets none. `null` where automatic updates don't apply, such as an app from elsewhere or a self-hosted server.",
      ),
  )
  .add(
    HttpApiEndpoint.post("setAutomaticUpdates", `${prefix}/:app/automatic-updates`, {
      params: app,
      payload: Schema.Struct({ enabled: Schema.Boolean }),
      success: App,
      error: [StorageError, AppNotFound, OrganizationForbidden],
    })
      .annotate(RequiredAction, "manage")
      .annotate(
        OpenApi.Description,
        "Choose whether an app added from the official catalog gets updates automatically.",
      ),
  )
  .add(
    HttpApiEndpoint.post("deploy", `${prefix}/deploy`, {
      params,
      payload: DeployApp,
      success: DeployedAppWithFacts,
      error: deployErrors,
    }).annotate(RequiredAction, "manage"),
  )
  .add(
    HttpApiEndpoint.get("get", `${prefix}/:app`, {
      params: app,
      success: App,
      error: [StorageError, AppNotFound],
    }).annotate(RequiredAction, "discover"),
  )
  .add(
    HttpApiEndpoint.delete("remove", `${prefix}/:app`, {
      params: app,
      success: Schema.Struct({ app: AppId }),
      error: [
        StorageError,
        AppNotFound,
        AppWebhooksActive,
        AppWorkflowsActive,
        NewFormatAppsOff,
        OrganizationForbidden,
      ],
    }).annotate(RequiredAction, "manage"),
  )
  .add(
    HttpApiEndpoint.get("versions", `${prefix}/:app/versions`, versionsOptions).annotate(
      RequiredAction,
      "read",
    ),
  )
  .add(
    HttpApiEndpoint.get("deployments", `${prefix}/:app/deployments`, versionsOptions)
      .annotate(RequiredAction, "read")
      .annotate(OpenApi.Deprecated, true),
  )
  .add(
    HttpApiEndpoint.get("source", `${prefix}/:app/source`, {
      params: app,
      query: versionQuery,
      success: Version,
      error: [StorageError, AppNotFound, AppNotDeployed, VersionNotFound, OrganizationForbidden],
    })
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "Read an app's exact source text as deployed, for its running version or the `version` you name. It can differ from the saved files: before editing, read those with appManagement.source.",
      ),
  )
  .add(
    HttpApiEndpoint.get("sourceDisplay", `${prefix}/:app/source/display`, {
      params: app,
      query: versionQuery,
      success: VersionDisplay,
      error: [StorageError, AppNotFound, AppNotDeployed, VersionNotFound, OrganizationForbidden],
    })
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "Read an app version's source formatted for reading; large files omit content. Not for editing: apps.source returns the exact deployed text, appManagement.source the saved files to edit.",
      ),
  )
  .add(
    HttpApiEndpoint.get(
      "sourceDisplayFile",
      `${prefix}/:app/versions/:version/display/file`,
      sourceDisplayFileOptions,
    )
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "Read one file of an app version, formatted for reading where supported. Not for editing: apps.source returns the exact deployed text, appManagement.source the saved files to edit.",
      ),
  )
  .add(
    HttpApiEndpoint.get(
      "legacySourceDisplayFile",
      `${prefix}/:app/deployments/:version/display/file`,
      sourceDisplayFileOptions,
    )
      .annotate(RequiredAction, "read")
      .annotate(OpenApi.Deprecated, true),
  )
  .add(
    HttpApiEndpoint.post("activate", `${prefix}/:app/activate`, {
      params: app,
      payload: Schema.Struct({
        version: VersionId,
        expectedVersion: Schema.NullOr(VersionId),
      }).pipe(withLegacyKeys({ version: "deployment", expectedVersion: "expectedDeployment" })),
      success: ActivatedApp,
      error: [
        StorageError,
        AppNotFound,
        AppNotDeployed,
        ...sourceErrors,
        VersionBuildFailed,
        BuildMemoryExceeded,
        MarkdownUnavailable,
        AppHostUnavailable,
        DeployLimitReached,
        VersionNotFound,
        AppVersionChanged,
        AccountNotFound,
        AccountSelectionInvalid,
        OrganizationForbidden,
      ],
    }).annotate(RequiredAction, "manage"),
  )
  .add(
    HttpApiEndpoint.patch("rename", `${prefix}/:app/name`, {
      params: app,
      payload: Schema.Struct({ name: AppName }),
      success: App,
      error: [StorageError, AppNotFound, AppNameTaken, AppSlugTaken, OrganizationForbidden],
    })
      .annotate(RequiredAction, "manage")
      .annotate(
        OpenApi.Description,
        "Rename an app and derive its new slug from the name; the app ID, accounts, links and data stay. The new slug changes the app's tool namespace, Git clone URL and the page address appUi.location returns, and the old address stops working. The name and slug must be unique in the organization.",
      ),
  )
  .middleware(RequireOrganization);
