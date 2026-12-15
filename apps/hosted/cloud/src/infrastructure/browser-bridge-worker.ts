import * as Cloudflare from "alchemy/Cloudflare";
import type { BrowserChannel } from "./browser-channel.ts";

export class BrowserBridge extends Cloudflare.Worker<BrowserBridge, {}, BrowserChannel>()(
  "BrowserBridge",
) {}
