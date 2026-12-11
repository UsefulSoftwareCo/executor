import { Layer } from "effect";
import { HeldSendLive } from "./hold.ts";
import { InboxHttp } from "./inbox-http.ts";
import "./hooks.ts";
import { Inbox } from "./jobs.ts";
import { Mcp } from "./mcp.ts";
import { TriageLive } from "./triage.ts";
import { GmailPush } from "./webhook.ts";

export const app = Layer.mergeAll(Mcp, HeldSendLive, TriageLive, GmailPush, Inbox, InboxHttp);
