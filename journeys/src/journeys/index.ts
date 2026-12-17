import type { Blocked, Journey } from "../contracts/journey.ts";
import { apiJourneys } from "./api-index.ts";
import * as agentApprovals from "./agent-approvals.ts";
import * as appAccounts from "./app-accounts.ts";
import * as appPage from "./app-page.ts";
import * as backgroundServer from "./background-server.ts";
import * as browseAccounts from "./browse-accounts.ts";
import * as browseApps from "./browse-apps.ts";
import * as browseTools from "./browse-tools.ts";
import * as cliSignIn from "./cli-sign-in.ts";
import * as connectAccount from "./connect-account.ts";
import * as connectAssistant from "./connect-assistant.ts";
import * as connectFromLink from "./connect-from-link.ts";
import * as copyApp from "./copy-app.ts";
import * as createApp from "./create-app.ts";
import * as deleteApp from "./delete-app.ts";
import * as deploy from "./deploy.ts";
import * as editSkills from "./edit-skills.ts";
import * as execute from "./execute.ts";
import * as executorApp from "./executor-app.ts";
import * as findAndCall from "./find-and-call.ts";
import * as forkAccountMenu from "./fork-account-menu.ts";
import * as forkCatalogSkills from "./fork-catalog-skills.ts";
import * as forkFiles from "./fork-files.ts";
import * as forkFilesWeb from "./fork-files-web.ts";
import * as forkInsights from "./fork-insights.ts";
import * as forkInsightsWeb from "./fork-insights-web.ts";
import * as forkOrganizationArchive from "./fork-organization-archive.ts";
import * as groups from "./groups.ts";
import * as hostedApp from "./hosted-app.ts";
import * as hostedStandIns from "./hosted-stand-ins.ts";
import * as hostedOAuthClients from "./hosted-oauth-clients.ts";
import * as hostedScheduledApprovals from "./hosted-scheduled-approvals.ts";
import * as hostedWebhookConfig from "./hosted-webhook-config.ts";
import * as hostedWebhookSetup from "./hosted-webhook-setup.ts";
import * as webhookSetup from "./webhook-setup.ts";
import * as hostedAppAccountsReconnect from "./hosted-app-accounts-reconnect.ts";
import * as hostedMcpApp from "./hosted-mcp-app.ts";
import * as hostedTools from "./hosted-tools.ts";
import * as hostedWorkflows from "./hosted-workflows.ts";
import * as hostedManageApp from "./hosted-manage-app.ts";
import * as hostedSkills from "./hosted-skills.ts";
import * as hostedSchedules from "./hosted-schedules.ts";
import * as hostedActivity from "./hosted-activity.ts";
import * as hostedPublish from "./hosted-publish.ts";
import * as hostedAppAccess from "./hosted-app-access.ts";
import * as cliSignInGit from "./cli-sign-in-git.ts";
import * as cliSignInApprovals from "./cli-sign-in-approvals.ts";
import * as cliSignInPublish from "./cli-sign-in-publish.ts";
import { hostedPeopleJourneys } from "./hosted-people.ts";
import * as firstRunSetup from "./first-run-setup.ts";
import * as manageAccount from "./manage-account.ts";
import * as members from "./members.ts";
import * as organizationSettings from "./organization-settings.ts";
import * as localActivity from "./local-activity.ts";
import * as manageConnections from "./manage-connections.ts";
import * as openDashboard from "./open-dashboard.ts";
import * as readSkills from "./read-skills.ts";
import * as renameApp from "./rename-app.ts";
import * as rotateApiKey from "./rotate-api-key.ts";
import * as runTool from "./run-tool.ts";
import * as scheduledRunApprovals from "./scheduled-run-approvals.ts";
import * as schedules from "./schedules.ts";
import * as source from "./source.ts";
import * as switchOrganization from "./switch-organization.ts";
import * as upgrade from "./upgrade.ts";
import * as webSignIn from "./web-sign-in.ts";
import * as workflows from "./workflows.ts";
import { seamJourneys } from "./seams.ts";

export const journeys: ReadonlyArray<Journey> = [
  openDashboard.connect,
  openDashboard.unconnected,
  openDashboard.pairWithoutServer,
  openDashboard.cliOpens,
  openDashboard.cliOpensBrowser,
  openDashboard.servicePair,
  openDashboard.servicePairBrowser,
  openDashboard.serverDown,
  browseApps.web,
  browseApps.cli,
  createApp.cli,
  createApp.web,
  readSkills.mcp,
  readSkills.cli,
  backgroundServer.start,
  backgroundServer.stop,
  backgroundServer.settings,
  backgroundServer.invalidSetting,
  backgroundServer.foreground,
  rotateApiKey.cli,
  appPage.overview,
  appPage.noVersion,
  appPage.unknown,
  renameApp.rename,
  renameApp.nameTaken,
  deleteApp.remove,
  copyApp.web,
  copyApp.webHistory,
  copyApp.cli,
  deploy.cliFiles,
  deploy.cliLatest,
  deploy.cliFailed,
  deploy.webLatest,
  source.cliFiles,
  source.cliHistory,
  source.commit,
  source.staleCommit,
  source.out,
  source.webFiles,
  source.webHistory,
  readSkills.web,
  editSkills.firstSkill,
  editSkills.saveAndDeploy,
  editSkills.discard,
  editSkills.deployFails,
  upgrade.outdatedNotice,
  upgrade.unknownRelease,
  cliSignIn.appsNoSignInHost,
  cliSignIn.whoami,
  cliSignIn.noSignInSelfHost,
  cliSignIn.noSignInCloud,
  cliSignIn.approvedSelfHost,
  cliSignIn.approvedCloud,
  cliSignIn.archivedSelfHost,
  cliSignIn.archivedCloud,
  cliSignIn.deniedSelfHost,
  cliSignIn.deniedCloud,
  cliSignIn.logoutSelfHost,
  cliSignIn.logoutCloud,
  cliSignIn.wrongCodeSelfHost,
  cliSignIn.wrongCodeCloud,
  cliSignIn.appsLoginInvalidHost,
  cliSignIn.appsLoginSelfHost,
  cliSignIn.appsLoginCloud,
  webSignIn.passwordSelfHost,
  webSignIn.emailCodeCloud,
  webSignIn.signOutSelfHost,
  firstRunSetup.create,
  firstRunSetup.onlyOnce,
  organizationSettings.rename.selfHost,
  organizationSettings.url.selfHost,
  groups.manage.selfHost,
  groups.manage.cloud,
  members.invite.selfHost,
  switchOrganization.noAccess.selfHost,
  switchOrganization.noAccess.cloud,
  hostedApp.noVersion.selfHost,
  hostedStandIns.oauthSignIn.selfHost,
  hostedStandIns.oauthSignIn.cloud,
  hostedOAuthClients.register.selfHost,
  hostedOAuthClients.register.cloud,
  hostedOAuthClients.whoCanUse.selfHost,
  hostedOAuthClients.whoCanUse.cloud,
  hostedOAuthClients.edit.cloud,
  hostedStandIns.webhookDelivery.cloud,
  ...Object.values(hostedScheduledApprovals),
  ...Object.values(hostedWebhookConfig),
  ...Object.values(hostedWebhookSetup).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(webhookSetup),
  ...Object.values(hostedAppAccountsReconnect),
  hostedMcpApp.badUrl.selfHost,
  hostedMcpApp.badUrl.cloud,
  hostedMcpApp.fromUrl,
  hostedMcpApp.serverSignIn,
  hostedApp.noVersion.cloud,
  hostedApp.source.selfHost,
  hostedApp.source.cloud,
  hostedApp.deploy.selfHost,
  ...Object.values(hostedTools).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedWorkflows).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedManageApp).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedSkills).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedSchedules).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedActivity).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(hostedPublish),
  hostedAppAccess.noGroups.selfHost,
  hostedAppAccess.noGroups.cloud,
  hostedAppAccess.everyone.selfHost,
  hostedAppAccess.everyone.cloud,
  hostedAppAccess.groups.selfHost,
  hostedAppAccess.groups.cloud,
  hostedApp.hidden.selfHost,
  hostedApp.hidden.cloud,
  ...Object.values(cliSignInGit),
  ...Object.values(cliSignInApprovals),
  ...Object.values(cliSignInPublish),
  hostedApp.overview.selfHost,
  hostedApp.overview.cloud,
  hostedApp.deploy.cloud,
  agentApprovals.resumeUnavailableCli,
  agentApprovals.resumeUnavailableMcp,
  agentApprovals.cannotOpen,
  appAccounts.unlink,
  appAccounts.reconnect,
  browseAccounts.search,
  browseTools.list,
  browseTools.none,
  browseTools.perAccount,
  connectAccount.connect,
  connectAccount.rejected,
  connectAccount.name,
  connectAssistant.steps,
  connectFromLink.connect,
  connectFromLink.cancel,
  findAndCall.searchMcp,
  findAndCall.searchCli,
  findAndCall.describeMcp,
  findAndCall.describeCli,
  findAndCall.approvalMcp,
  findAndCall.approvalCli,
  findAndCall.unavailableMcp,
  manageAccount.rename,
  manageAccount.disconnectUnused,
  localActivity.empty,
  localActivity.statuses,
  localActivity.filter,
  localActivity.loadMore,
  manageConnections.create,
  manageConnections.revoke,
  manageConnections.notDeployed,
  runTool.form,
  runTool.invalidJson,
  runTool.approval,
  runTool.fails,
  scheduledRunApprovals.approve,
  scheduledRunApprovals.decline,
  schedules.list,
  schedules.enablePause,
  schedules.needsAccount,
  schedules.notDeployed,
  workflows.invalidInput,
  workflows.none,
  agentApprovals.answerMcp,
  agentApprovals.answerCli,
  browseAccounts.list,
  execute.chainedMcp,
  execute.chainedCli,
  execute.errorMcp,
  execute.errorCli,
  execute.pauseMcp,
  execute.pauseCli,
  executorApp.manage,
  executorApp.feedbackOff,
  findAndCall.callMcp,
  findAndCall.callCli,
  manageAccount.health,
  schedules.runNow,
  workflows.start,
  workflows.terminate,
  ...Object.values(forkCatalogSkills),
  ...Object.values(forkFiles),
  ...Object.values(forkInsights).flatMap((entry): ReadonlyArray<Journey> =>
    "selfHost" in entry ? [entry.selfHost, entry.cloud] : [entry],
  ),
  ...Object.values(forkFilesWeb).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(forkInsightsWeb).flatMap((pair) => [pair.selfHost, pair.cloud]),
  ...Object.values(forkAccountMenu).flatMap((pair) => [pair.selfHost, pair.cloud]),
  forkOrganizationArchive.archive.selfHost,
  forkOrganizationArchive.unarchive.selfHost,
  forkOrganizationArchive.ownerOnly.selfHost,
  forkOrganizationArchive.ownerOnly.cloud,
  forkOrganizationArchive.list.selfHost,
  forkOrganizationArchive.list.cloud,
  forkOrganizationArchive.consent.selfHost,
  forkOrganizationArchive.consent.cloud,
  forkOrganizationArchive.tokenScope.selfHost,
  forkOrganizationArchive.tokenScope.cloud,
  forkOrganizationArchive.frontPage.selfHost,
  forkOrganizationArchive.frontPage.cloud,
  ...seamJourneys,
  ...apiJourneys,
  ...hostedPeopleJourneys,
];

export { blocked } from "./blocked.ts";

export const journeyById = (id: string): Journey | undefined =>
  journeys.find((journey) => journey.id === id);

export type { Blocked };
