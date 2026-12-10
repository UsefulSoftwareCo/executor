import * as Cloudflare from "alchemy/Cloudflare";
import type { McpBrowserGrants } from "../contracts/mcp-browser-grant.ts";

export class Api extends Cloudflare.Worker<Api, McpBrowserGrants>()("Api") {}
