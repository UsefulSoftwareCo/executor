import type { FeatureMap } from "../contracts/feature.ts";
import { feature as localBackgroundServer } from "./local/background-server.ts";
import { feature as localOpenDashboard } from "./local/open-dashboard.ts";
import { feature as localRotateApiKey } from "./local/rotate-api-key.ts";
import { feature as installAgentReadableSite } from "./install/agent-readable-site.ts";
import { feature as installInstallCli } from "./install/install-cli.ts";
import { feature as installSelfHostUpdate } from "./install/self-host-update.ts";
import { feature as installUpgrade } from "./install/upgrade.ts";
import { feature as signInCliSignIn } from "./sign-in/cli-sign-in.ts";
import { feature as signInFirstRunSetup } from "./sign-in/first-run-setup.ts";
import { feature as signInWebSignIn } from "./sign-in/web-sign-in.ts";
import { feature as organizationsCreateOrganization } from "./organizations/create-organization.ts";
import { feature as organizationsDeleteOrganization } from "./organizations/delete-organization.ts";
import { feature as organizationsGroups } from "./organizations/groups.ts";
import { feature as organizationsJoinOrganization } from "./organizations/join-organization.ts";
import { feature as organizationsMembers } from "./organizations/members.ts";
import { feature as organizationsOrganizationsList } from "./organizations/organizations-list.ts";
import { feature as organizationsOrganizationSettings } from "./organizations/organization-settings.ts";
import { feature as organizationsSetup } from "./organizations/setup.ts";
import { feature as organizationsSwitchOrganization } from "./organizations/switch-organization.ts";
import { feature as profileDeleteAccount } from "./profile/delete-account.ts";
import { feature as profileEmailPreferences } from "./profile/email-preferences.ts";
import { feature as profilePasskeys } from "./profile/passkeys.ts";
import { feature as profileProfile } from "./profile/profile.ts";
import { feature as profileSessions } from "./profile/sessions.ts";
import { feature as profileTokens } from "./profile/tokens.ts";
import { feature as billingPlans } from "./billing/plans.ts";
import { feature as appsAddFromCatalog } from "./apps/add-from-catalog.ts";
import { feature as appsAddFromMcpServer } from "./apps/add-from-mcp-server.ts";
import { feature as appsAppAccess } from "./apps/app-access.ts";
import { feature as appsAppPage } from "./apps/app-page.ts";
import { feature as appsAppUi } from "./apps/app-ui.ts";
import { feature as appsBrowseApps } from "./apps/browse-apps.ts";
import { feature as appsCopyApp } from "./apps/copy-app.ts";
import { feature as appsCreateApp } from "./apps/create-app.ts";
import { feature as appsDeleteApp } from "./apps/delete-app.ts";
import { feature as appsDeploy } from "./apps/deploy.ts";
import { feature as appsRenameApp } from "./apps/rename-app.ts";
import { feature as appsSource } from "./apps/source.ts";
import { feature as publishingAppDirectory } from "./publishing/app-directory.ts";
import { feature as publishingInstallPublished } from "./publishing/install-published.ts";
import { feature as publishingPublish } from "./publishing/publish.ts";
import { feature as publishingSignedPackages } from "./publishing/signed-packages.ts";
import { feature as accountsAppAccounts } from "./accounts/app-accounts.ts";
import { feature as accountsBrowseAccounts } from "./accounts/browse-accounts.ts";
import { feature as accountsConnectAccount } from "./accounts/connect-account.ts";
import { feature as accountsConnectFromLink } from "./accounts/connect-from-link.ts";
import { feature as accountsConnectOauth } from "./accounts/connect-oauth.ts";
import { feature as accountsManageAccount } from "./accounts/manage-account.ts";
import { feature as accountsOauthClients } from "./accounts/oauth-clients.ts";
import { feature as toolsBrowseTools } from "./tools/browse-tools.ts";
import { feature as toolsExecute } from "./tools/execute.ts";
import { feature as toolsExecutorApp } from "./tools/executor-app.ts";
import { feature as toolsFindAndCall } from "./tools/find-and-call.ts";
import { feature as toolsRunTool } from "./tools/run-tool.ts";
import { feature as skillsEditSkills } from "./skills/edit-skills.ts";
import { feature as skillsReadSkills } from "./skills/read-skills.ts";
import { feature as automationSchedules } from "./automation/schedules.ts";
import { feature as automationWebhookSetup } from "./automation/webhook-setup.ts";
import { feature as automationWebhooks } from "./automation/webhooks.ts";
import { feature as automationWorkflows } from "./automation/workflows.ts";
import { feature as approvalsAgentApprovals } from "./approvals/agent-approvals.ts";
import { feature as approvalsScheduledRunApprovals } from "./approvals/scheduled-run-approvals.ts";
import { feature as connectionsAuthorizeClient } from "./connections/authorize-client.ts";
import { feature as connectionsConnectAssistant } from "./connections/connect-assistant.ts";
import { feature as connectionsLegacyUrls } from "./connections/legacy-urls.ts";
import { feature as connectionsManageConnections } from "./connections/manage-connections.ts";
import { feature as connectionsStdio } from "./connections/stdio.ts";
import { feature as activityToolCalls } from "./activity/tool-calls.ts";
import { feature as desktopAccounts } from "./desktop/accounts.ts";
import { feature as desktopAppPermissions } from "./desktop/app-permissions.ts";
import { feature as desktopDiagnostics } from "./desktop/diagnostics.ts";
import { feature as desktopInstalledApps } from "./desktop/installed-apps.ts";
import { feature as desktopResetData } from "./desktop/reset-data.ts";
import { feature as desktopRunLocally } from "./desktop/run-locally.ts";
import { feature as desktopUpdates } from "./desktop/updates.ts";
import { feature as forkFiles } from "./apps/fork-files.ts";
import { feature as forkTaskInsights } from "./activity/fork-task-insights.ts";
import { feature as forkUsageInsights } from "./activity/fork-usage-insights.ts";
import { feature as forkOwnCatalog } from "./publishing/fork-own-catalog.ts";
import { feature as forkAppsSkills } from "./skills/fork-apps-skills.ts";
import { feature as forkArchivedOrganization } from "./connections/fork-archived-organization.ts";
import { feature as forkAccountMenu } from "./profile/fork-account-menu.ts";

export const featureMap: FeatureMap = {
  local: [localBackgroundServer, localOpenDashboard, localRotateApiKey],
  install: [installAgentReadableSite, installInstallCli, installSelfHostUpdate, installUpgrade],
  "sign-in": [signInCliSignIn, signInFirstRunSetup, signInWebSignIn],
  organizations: [
    organizationsCreateOrganization,
    organizationsDeleteOrganization,
    organizationsGroups,
    organizationsJoinOrganization,
    organizationsMembers,
    organizationsOrganizationSettings,
    organizationsOrganizationsList,
    organizationsSetup,
    organizationsSwitchOrganization,
  ],
  profile: [
    profileDeleteAccount,
    profileEmailPreferences,
    profilePasskeys,
    profileProfile,
    profileSessions,
    profileTokens,
    forkAccountMenu,
  ],
  billing: [billingPlans],
  apps: [
    appsAddFromCatalog,
    appsAddFromMcpServer,
    appsAppAccess,
    appsAppPage,
    appsAppUi,
    appsBrowseApps,
    appsCopyApp,
    appsCreateApp,
    appsDeleteApp,
    appsDeploy,
    appsRenameApp,
    appsSource,
    forkFiles,
  ],
  publishing: [
    publishingAppDirectory,
    publishingInstallPublished,
    publishingPublish,
    publishingSignedPackages,
    forkOwnCatalog,
  ],
  accounts: [
    accountsAppAccounts,
    accountsBrowseAccounts,
    accountsConnectAccount,
    accountsConnectFromLink,
    accountsConnectOauth,
    accountsManageAccount,
    accountsOauthClients,
  ],
  tools: [toolsBrowseTools, toolsExecute, toolsExecutorApp, toolsFindAndCall, toolsRunTool],
  skills: [skillsEditSkills, skillsReadSkills, forkAppsSkills],
  automation: [
    automationSchedules,
    automationWebhookSetup,
    automationWebhooks,
    automationWorkflows,
  ],
  approvals: [approvalsAgentApprovals, approvalsScheduledRunApprovals],
  connections: [
    connectionsAuthorizeClient,
    connectionsConnectAssistant,
    connectionsLegacyUrls,
    connectionsManageConnections,
    connectionsStdio,
    forkArchivedOrganization,
  ],
  activity: [activityToolCalls, forkTaskInsights, forkUsageInsights],
  desktop: [
    desktopAccounts,
    desktopAppPermissions,
    desktopDiagnostics,
    desktopInstalledApps,
    desktopResetData,
    desktopRunLocally,
    desktopUpdates,
  ],
};
