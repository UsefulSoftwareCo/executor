/**
 * Not one of the example apps, and not counted under test 1: the proof of `Provider.many` beside
 * the Gmail ladder. One member links several Gmail accounts under `mail`; each is read by its id,
 * and Gmail's push for each mailbox reaches that one.
 */
import { Layer } from "effect";
import "./hooks.ts";
import { Mcp } from "./mcp.ts";
import { GmailPush } from "./webhook.ts";

export const app = Layer.mergeAll(Mcp, GmailPush);
