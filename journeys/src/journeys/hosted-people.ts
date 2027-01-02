import type { Journey } from "../contracts/journey.ts";
import * as billing from "./billing.ts";
import * as deleteAccount from "./delete-account.ts";
import * as organizationSettings from "./organization-settings.ts";
import * as createOrganization from "./create-organization.ts";
import * as deleteOrganization from "./delete-organization.ts";
import * as restoreOrganization from "./restore-organization.ts";
import * as emailPreferences from "./email-preferences.ts";
import * as groups from "./groups.ts";
import * as hostedAgentApprovals from "./hosted-agent-approvals.ts";
import * as hostedAuthorizeClient from "./hosted-authorize-client.ts";
import * as hostedAccountLinks from "./hosted-account-links.ts";
import * as hostedAppAccounts from "./hosted-app-accounts.ts";
import * as hostedConnectOauth from "./hosted-connect-oauth.ts";
import * as hostedConnectAccount from "./hosted-connect-account.ts";
import * as hostedConnectAssistant from "./hosted-connect-assistant.ts";
import * as hostedManageConnections from "./hosted-manage-connections.ts";
import * as joinOrganization from "./join-organization.ts";
import * as members from "./members.ts";
import * as passkeys from "./passkeys.ts";
import * as profile from "./profile.ts";
import * as sessions from "./sessions.ts";
import * as switchOrganization from "./switch-organization.ts";
import * as tokens from "./tokens.ts";
import * as webSignIn from "./web-sign-in.ts";

export const hostedPeopleJourneys: ReadonlyArray<Journey> = [
  sessions.signOut.selfHost,
  sessions.signOut.cloud,
  profile.rename.selfHost,
  profile.rename.cloud,
  profile.organizationsCloud,
  tokens.manageSelfHost,
  tokens.pastExpirySelfHost,
  tokens.oldAddressSelfHost,
  joinOrganization.acceptCloud,
  joinOrganization.registerSelfHost,
  joinOrganization.alreadyMember.selfHost,
  joinOrganization.alreadyMember.cloud,
  joinOrganization.incomplete.selfHost,
  joinOrganization.incomplete.cloud,
  members.removeSelfHost,
  groups.memberRefused.selfHost,
  groups.memberRefused.cloud,
  createOrganization.nameCloud,
  createOrganization.blankCloud,
  passkeys.promptCloud,
  passkeys.refusedCloud,
  passkeys.addCloud,
  webSignIn.passkeyCloud,
  webSignIn.socialCloud,
  webSignIn.cancelledCloud,
  switchOrganization.switchCloud,
  switchOrganization.noOrganizationSelfHost,
  deleteOrganization.ownerOnlyCloud,
  emailPreferences.invalidCloud,
  hostedConnectAccount.connect.selfHost,
  hostedConnectAccount.connect.cloud,
  hostedConnectAccount.rejected.selfHost,
  hostedConnectAccount.rejected.cloud,
  hostedConnectAccount.name.selfHost,
  hostedConnectAccount.name.cloud,
  hostedAppAccounts.editors.selfHost,
  hostedAppAccounts.editors.cloud,
  hostedManageConnections.create.selfHost,
  hostedManageConnections.revoke.selfHost,
  hostedManageConnections.undeployed.selfHost,
  hostedConnectAssistant.steps.selfHost,
  hostedConnectAssistant.steps.cloud,
  hostedConnectAssistant.copy.selfHost,
  hostedConnectAssistant.copy.cloud,
  hostedAgentApprovals.unknown.selfHost,
  hostedAgentApprovals.unknown.cloud,
  hostedAgentApprovals.approveSelfHost,
  hostedAgentApprovals.approveCloud,
  hostedAgentApprovals.declineSelfHost,
  hostedAgentApprovals.declineCloud,
  hostedAgentApprovals.nativeSelfHost,
  hostedAuthorizeClient.connectCloud,
  hostedAuthorizeClient.cancelCloud,
  hostedAuthorizeClient.cancelSelfHost,
  hostedAccountLinks.fromLink.selfHost,
  hostedAccountLinks.fromLink.cloud,
  hostedAccountLinks.otherUser.selfHost,
  hostedAccountLinks.otherUser.cloud,
  hostedAuthorizeClient.throughConnection.selfHost,
  hostedAuthorizeClient.throughConnection.cloud,
  hostedAuthorizeClient.approvals.selfHost,
  hostedAuthorizeClient.approvals.cloud,
  hostedAuthorizeClient.failedRequest.selfHost,
  hostedAuthorizeClient.failedRequest.cloud,
  hostedAuthorizeClient.renameAgent.cloud,
  hostedAuthorizeClient.renameAgent.selfHost,
  hostedAuthorizeClient.revokeAgentSelfHost,
  hostedConnectOauth.details.selfHost,
  hostedConnectOauth.details.cloud,
  hostedConnectOauth.chooseSavedClient.selfHost,
  hostedConnectOauth.chooseSavedClient.cloud,
  hostedConnectOauth.cancelled.selfHost,
  hostedConnectOauth.cancelled.cloud,
  hostedConnectOauth.ended.selfHost,
  hostedConnectOauth.ended.cloud,
  billing.currentCloud,
  billing.memberCloud,
  deleteAccount.previewCloud,
  deleteAccount.soleOwnerCloud,
  restoreOrganization.restoreCloud,
  restoreOrganization.eraseCloud,
  organizationSettings.iconSelfHost,
];
