/** The app's own identity on Executor. */
import { Effect } from "effect";
import { Host } from "./internal/host.ts";

/** The app's public address, e.g. `https://my-app.example.com`, with no trailing slash. */
export const url: Effect.Effect<string> = Effect.map(Effect.service(Host), (host) =>
  host.appUrl.replace(/\/+$/u, ""),
);

/** The installed app's id. */
export const id: Effect.Effect<string> = Effect.map(Effect.service(Host), (host) => host.appId);
