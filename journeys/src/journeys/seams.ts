import type { Journey } from "../contracts/journey.ts";
import * as addFromCatalog from "./add-from-catalog.ts";
import * as addFromMcpServer from "./add-from-mcp-server.ts";
import * as agentApprovals from "./agent-approvals.ts";
import * as browseTools from "./browse-tools.ts";
import * as authorizeClient from "./authorize-client.ts";
import * as connectAssistant from "./connect-assistant.ts";
import * as deleteApp from "./delete-app.ts";
import * as editSkills from "./edit-skills.ts";
import * as connectFromLink from "./connect-from-link.ts";
import * as connectOAuth from "./connect-oauth.ts";
import * as executorApp from "./executor-app.ts";
import * as webhooks from "./webhooks.ts";
import * as execute from "./execute.ts";
import * as scheduledRunApprovals from "./scheduled-run-approvals.ts";
import * as stdio from "./stdio.ts";

export const seamJourneys: ReadonlyArray<Journey> = [
  agentApprovals.approveInBrowser,
  agentApprovals.declineInBrowser,
  agentApprovals.approveInBrowserMcp,
  agentApprovals.clientConfirms,
  scheduledRunApprovals.waitingList,
  stdio.serveHost,
  stdio.otherVersion,
  stdio.flagAsks,
  stdio.looseSignIn,
  stdio.hostUnreachable,
  addFromCatalog.search,
  addFromCatalog.add,
  addFromCatalog.nameTaken,
  connectAssistant.copySetup,
  execute.limitsCli,
  execute.limitsMcp,
  connectOAuth.signIn,
  connectOAuth.chooseSavedClient,
  connectOAuth.ended,
  connectOAuth.cancelled,
  browseTools.reconnect,
  addFromMcpServer.invalidUrl,
  addFromMcpServer.fromUrl,
  addFromMcpServer.serverSignIn,
  authorizeClient.allApps,
  authorizeClient.throughConnection,
  authorizeClient.approvals,
  authorizeClient.cancel,
  authorizeClient.failedRequest,
  executorApp.connectionLinkMcp,
  connectFromLink.connectMcp,
  webhooks.subscribe,
  webhooks.invalid,
  webhooks.delivery,
  webhooks.retry,
  deleteApp.managedKept,
  editSkills.readOnly,
];
