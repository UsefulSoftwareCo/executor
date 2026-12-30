import { Layer } from "effect";
import { BackfillLive } from "./backfill.ts";
import "./hooks.ts";
import { Mcp } from "./mcp.ts";
import { PageHttp } from "./page-http.ts";
import { PollNewMessages } from "./poll.ts";
import { AttachmentRoute, FetchMediaLive } from "./media.ts";
import { WebhookRoutes } from "./webhook.ts";

export const app = Layer.mergeAll(
  Mcp,
  BackfillLive,
  AttachmentRoute,
  FetchMediaLive,
  WebhookRoutes,
  PageHttp,
  PollNewMessages,
);
