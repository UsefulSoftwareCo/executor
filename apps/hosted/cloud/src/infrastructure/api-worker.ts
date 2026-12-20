import * as Cloudflare from "alchemy/Cloudflare";
import { apiWorkerIds } from "../contracts/job-crons.ts";
import type { McpBrowserGrants } from "../contracts/mcp-browser-grant.ts";

export class Api extends Cloudflare.Worker<Api, McpBrowserGrants>()(apiWorkerIds.front) {}

export class ApiApps extends Cloudflare.Worker<ApiApps, {}>()(apiWorkerIds.twin) {}
