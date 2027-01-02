import { CatalogFeedUnavailable } from "@executor-js/catalog/contracts";
import { failureWords } from "@executor-js/ui/contracts/failure-words";
import { registryErrorMessage } from "@executor-js/ui/contracts/registry-error";
import { buildOutOfMemory, mayHaveWrittenFailure } from "@executor-js/sdk";
import type { HostedApi } from "@executor-js/hosted-server/contracts";
import type {
  HostedAppsHostApi,
  HostedRecordsApi,
  PagesRefusal,
} from "@executor-js/hosted-server/apps-host/contracts";
import { Cause, Match, Option, Schema } from "effect";
import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { HttpClientError } from "effect/http";
import { outdatedPageMessage, pageOutdated } from "@executor-js/dashboard-start/build-change";

type Groups =
  | (typeof HostedApi.groups)[keyof typeof HostedApi.groups]
  | (typeof HostedAppsHostApi.groups)[keyof typeof HostedAppsHostApi.groups]
  | (typeof HostedRecordsApi.groups)[keyof typeof HostedRecordsApi.groups];
export type HostedError =
  | HttpApiEndpoint.Errors<HttpApiGroup.Endpoints<Groups>>
  | HttpClientError.HttpClientError
  | Schema.SchemaError;
export type PageError = HostedError | typeof PagesRefusal.Type;
const runGone = "This schedule or run is no longer available.";
const forbidden = "You do not have permission to do this. Ask an organization admin.";
const unfinished = () =>
  pageOutdated() ? outdatedPageMessage : "Unable to complete this request. Try again.";
const errorMessage = Match.type<HostedError>().pipe(
  Match.tagsExhaustive({
    AccessConflict: ({ reason }) =>
      ({
        changed:
          "Access settings changed while you were editing. Use Reset changes to load the latest settings, then try again.",
        groups_changed:
          "One of the selected groups is no longer available. Choose the current groups.",
        creator_unavailable:
          "Only me is available for apps with a current creator. Choose groups or everyone instead.",
      })[reason],
    ScheduleNotFound: () => runGone,
    ConnectionNotFound: () => "This connection was revoked or no longer exists.",
    ConnectionIdTaken: () => "This connection could not be created. Close the form and try again.",
    ConnectedAgentNotFound: () => "This agent is no longer connected.",
    ConnectionAccessInvalid: ({ reason }) =>
      ({
        app: "An included app is no longer available to you. Remove it and try again.",
        account: "A selected account is no longer available for this app. Choose another one.",
        target: "Choose how each included app runs.",
      })[reason],
    ScheduleConflict: () =>
      "The schedule is busy or changed. Check its current status and try again.",
    ScheduleInvalid: () => "Update the interval or calendar timing in the app source.",
    GroupNotFound: () =>
      "This group is unavailable or you do not have access. Ask an organization admin.",
    GroupsUnavailable: () => "Groups could not be loaded or saved. Try again.",
    GroupConflict: ({ reason }) =>
      ({
        changed:
          "This group changed while you were editing. Your changes were not saved. Close this form, refresh, and try again.",
        name_taken: "A group with this name already exists. Choose another name.",
        members_changed:
          "Organization membership changed. Your changes were not saved. Close this form and select the current members.",
      })[reason],
    RegistryError: registryErrorMessage,
    PackageRegistryError: ({ message }) => message,
    AppAccessDenied: () => "You do not have permission to change this app.",
    AppSlugTaken: () => "Another app name produces this address. Choose a different name.",
    AppNameTaken: () => "An app already uses this name. Choose another name.",
    AppVersionChanged: () =>
      "This app changed while you were editing. Reload its source and try again.",
    AppDataNotFound: () => "This data operation is no longer available. Reload the app.",
    AppDataFailed: () => "The app could not complete this data operation.",
    AppNotDeployed: () => "Deploy this app before running its tools or configuring accounts.",
    SourceError: (error) =>
      error.reason === "busy"
        ? error.message
        : error.reason === "conflict"
          ? "The source changed elsewhere. Reload it before saving again."
          : "The app source could not be saved or loaded. Check its files and try again.",
    SourcePathConflict: ({ file, nested }) =>
      `${file} is a file, so ${nested} cannot be inside it. Rename or remove one, then save again.`,
    SourcePathNotUnicode: ({ path }) =>
      `The file path ${JSON.stringify(path)} is not valid Unicode. Rename the file, then save again.`,
    AppNotFound: () => "This app is no longer available in this organization.",
    SkillRevisionChanged: () =>
      "Skills changed. Reload the skill to read its current instructions and references.",
    AppSkillNotFound: () => "This skill file is no longer available. Reload the app's skills.",
    VersionNotFound: () => "This version is no longer available. Reload the app and try again.",
    SkillDefinitionInvalid: ({ file }) => `Fix the skill definition in ${file} and deploy again.`,
    VersionBuildFailed: ({ reason }) =>
      reason === buildOutOfMemory
        ? reason
        : "The app could not be built. Check its source or try a different catalog entry.",
    BuildMemoryExceeded: (error) => `${error.description} ${error.recovery.action}`,
    MarkdownUnavailable: (error) => `${error.description} ${error.recovery.action}`,
    AppHostUnavailable: (error) =>
      `${error.description} ${error.recovery.action} (${error.reason})`,
    CatalogImportFailed: ({ reason }) => `The app could not be imported. ${reason}`,
    AccountRequired: ({ scope }) =>
      scope === "app"
        ? "Someone who can edit this app needs to link its account before its tools load."
        : "Link an account to load this app’s tools.",
    AccountChoiceUnsupported: () =>
      "Accounts are no longer chosen per call. Change the accounts this app uses in its Accounts tab.",
    NewFormatAppAccounts: () =>
      "This app is built with apps 2 or later and links its accounts on its own Accounts page.",
    RequirementMismatch: ({ reason }) =>
      reason === "provider"
        ? "This requirement uses another kind of account. Link an account of the kind it names."
        : "This app no longer has that account requirement here. Reload the app’s accounts.",
    AccountLinkedToApp: () =>
      "An app uses this account for everyone. Unlink it under App accounts on the app’s Accounts tab before deleting it.",
    AccountSelectionInvalid: () => "Choose accounts that match this app’s requirements.",
    AccountFieldsInvalid: () => "Check the account details and try again.",
    ExecutorKeyRefused: (error) => `${error.description} ${error.recovery.action}`,
    AuthMethodInvalid: () =>
      "This sign-in method is no longer available. Start account setup again.",
    AccountConnectionNotFound: () =>
      "This connection is no longer available. Start account setup again.",
    AccountConnectionClosed: () => "This connection has ended. Start account setup again.",
    AccountConnectionTargetChanged: () =>
      "The app’s account setup changed. Close this form and try again.",
    AccountConnectionRefused: () =>
      "Your access doesn’t allow connecting this account for the app. Check your access to the app, then start account setup again.",
    AccountCheckRefused: (error) => error.appMessage,
    ProviderNotFound: () => "This provider is no longer available. Reload the app and try again.",
    OAuthReconnectRequired: ({ appRequirement }) =>
      appRequirement === undefined
        ? "This account needs to sign in again."
        : `The app’s “${appRequirement}” account needs to sign in again. The app uses it for everyone, so someone who can edit this app must reconnect it from the app’s Accounts tab.`,
    OAuthRenewalFailed: (error) => `${error.description} ${error.recovery.action}`,
    OAuthClientUnavailable: () =>
      "This provider needs an OAuth client. Enter its client details below.",
    OAuthClientNotFound: (error) => `${error.description} ${error.recovery.action}`,
    OAuthClientNotEditable: (error) => `${error.description} ${error.recovery.action}`,
    OAuthClientExists: (error) => `${error.description} ${error.recovery.action}`,
    OAuthClientsUnsupported: (error) => `${error.description} ${error.recovery.action}`,
    OAuthSetupFailed: (error) => `${error.description} ${error.recovery.action}`,
    OAuthCompletionFailed: (error) => `${error.description} ${error.recovery.action}`,
    InputInvalid: () => "The input does not match this tool’s schema.",
    AppProviderFailed: (error) => `${error.description} ${error.recovery.action}`,
    AppEvaluationFailed: (error) => `${error.description} ${error.recovery.action}`,
    ToolListingTimedOut: (error) => `${error.description} ${error.recovery.action}`,
    ToolListingBusy: (error) => `${error.description} ${error.recovery.action}`,
    ToolNotFound: () => "This tool is no longer available. Reload the app’s tools and try again.",
    FrameworkVersionMismatch: () =>
      "This server documents a different framework version. Search again without a version.",
    ToolKindMismatch: () =>
      "This tool changed between a query and a mutation. Reload the app’s tools and try again.",
    ToolBlocked: (error) => `${error.description} ${error.recovery.action}`,
    ToolApprovalRequired: () =>
      "The tool needs approval, which this request cannot give, so Executor will not run the call from here. Run it from the app’s Tools tab to review it.",
    ToolRunApprovalRefused: (error) => `${error.description} ${error.recovery.action}`,
    ToolPolicyFailed: () =>
      "The tool's approval policy could not be evaluated. Check the policy code.",
    RequestInvalid: () => "The request is invalid. Check the input and try again.",
    ToolCallFailed: () =>
      "The tool failed. It may have already made changes. Check before trying again.",
    ToolElicitationFailed: ({ reason }) =>
      Match.value(reason).pipe(
        Match.when(
          "transaction",
          () =>
            "This operation requested input inside a database transaction. Collect input before starting the transaction.",
        ),
        Match.when(
          "unavailable",
          () =>
            "This tool needs an interactive client. Connect through MCP with native elicitation enabled.",
        ),
        Match.when(
          "invalid-request",
          () => "The tool requested an invalid input form. Check the tool code.",
        ),
        Match.when("invalid-response", () => "The response did not match the requested form."),
        Match.when(
          "transport",
          () => "The client could not complete the input request. Check the connection.",
        ),
        Match.when("expired", () => "The input request expired."),
        Match.when(
          "forbidden",
          () => "Your access changed while the tool was waiting. Ask an organization admin.",
        ),
        Match.exhaustive,
        (message) => `${message} Earlier tool actions may have completed.`,
      ),
    CredentialsError: () => "Account credentials could not be loaded or saved. Try again.",
    OrganizationIconInvalid: () => "Choose a PNG, JPG, or WebP image up to 2 MB.",
    OrganizationIconUnavailable: () => "The organization icon is unavailable. Try again.",
    OrganizationIconNotFound: () => "This organization icon is no longer available.",
    OrganizationForbidden: () => forbidden,
    Unauthorized: () => "Your session has ended. Sign in again.",
    Forbidden: () => "You do not have permission to make this request.",
    AuthenticationUnavailable: () => "Sign-in is unavailable. Try again shortly.",
    NewFormatAppsOff: ({ message }) => message,
    DeployLimitReached: ({ retryAfterSeconds }) =>
      `This organisation has deployed as often this hour as Executor allows. Try again in ${Math.ceil(retryAfterSeconds / 60)} minutes.`,
    AppWorkflowsActive: () =>
      "Wait for this app’s workflows to finish or terminate them before deleting it.",
    AccountWorkflowsActive: () =>
      "Wait for this account’s workflows to finish or terminate them before deleting it.",
    WorkflowFailure: (error) => `Workflow request failed (${error.reason}).`,
    AppWebhooksActive: () => "Remove this app’s webhook subscriptions before deleting it.",
    AccountWebhooksActive: () => "Remove this account’s webhook subscriptions before deleting it.",
    WebhookNotFound: () => "This webhook subscription is no longer available.",
    WebhookConflict: () =>
      "A webhook operation is in progress, or this subscription key has different settings. Check the subscription before retrying.",
    WebhookFailed: () =>
      "The webhook could not run. Check its definition, settings, and connected accounts.",
    StorageError: (error) =>
      error.sourceBusy ? error.message : "Your data could not load. Try again.",
    ToolCallLogBusy: () =>
      "Tool calls took too long to read. Try again, or narrow the time range, filters or search.",
    AccountNotFound: () => "This account is no longer available in this organization.",
    CatalogUnavailable: () => {
      const { description, recovery } = new CatalogFeedUnavailable();
      return `${description} ${recovery.action}`;
    },
    AutomaticUpdatesUnavailable: () => "Automatic updates could not be checked. Try again.",
    FeedbackUnavailable: () => "Feedback could not be sent. Try again.",
    FeedbackDisabled: ({ message }) => message,
    HttpClientError: () =>
      pageOutdated()
        ? outdatedPageMessage
        : "Could not reach the server. Check your connection and try again.",
    SchemaError: () =>
      pageOutdated()
        ? outdatedPageMessage
        : "The server returned an unexpected response. Reload and try again.",
    RunNotFound: () => runGone,
    RunCleanedUp: () => runGone,
    RecordsAccessDenied: () => forbidden,
    AppUnavailable: () => "Your data could not load. Try again.",
    TraceNotFound: unfinished,
    TraceCleanedUp: unfinished,
    QueryRejected: unfinished,
    RunControlFailed: unfinished,
    DatabaseFull: unfinished,
    RecordsNotKept: unfinished,
  }),
);
const isRefusal = (error: PageError): error is typeof PagesRefusal.Type =>
  !(error instanceof Error);
const messageOf = (error: HostedError): string => {
  const written = mayHaveWrittenFailure(error);
  return written === undefined
    ? errorMessage(error)
    : `${written.description} ${written.recovery.action}`;
};
export const appError = (cause: Cause.Cause<PageError>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onSome: (error) =>
      isRefusal(error)
        ? unfinished()
        : failureWords(Schema.NonEmptyString, error, messageOf, unfinished),
    onNone: unfinished,
  });
