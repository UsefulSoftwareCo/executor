import { answerAppEvents, eventsMethodOf, type AppEventsAnswer } from "./events-answer.ts";
import { Effect } from "effect";
import type { Executor } from "@executor-js/sdk/core";
import { AppSlug, OwnerId } from "@executor-js/sdk/core";
import type { CallerIdentity } from "../../../apps-next/src/contract.ts";
import { appsHostPlane } from "./executor.ts";

export const passThroughPath = (slug: string) => `/mcp/apps/${encodeURIComponent(slug)}`;

const towardApp = [
  "accept",
  "content-type",
  "mcp-protocol-version",
  "mcp-session-id",
  "last-event-id",
  "mcp-method",
  "mcp-name",
];
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
]);

export const passThroughRefusal = (status: number, error: string, message: string) =>
  new Response(JSON.stringify({ error, message }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export interface PassThroughRequest {
  readonly owner: string;
  readonly slug: string;
  readonly request: Request;
  readonly caller: CallerIdentity;
  readonly allows: (app: string) => string | undefined;
  readonly admit?: ((app: string) => Effect.Effect<void, Error>) | undefined;
  readonly events?: AppEventsAnswer | undefined;
}

export const appsHostPassThrough = (executor: Executor) => {
  const plane = appsHostPlane(executor);
  if (plane === undefined)
    throw new Error(
      "The pass-through was given an Executor without the app host: wrap it with withAppsHost first.",
    );
  return (input: PassThroughRequest): Effect.Effect<Response> =>
    Effect.gen(function* () {
      const slug = AppSlug.make(input.slug);
      const unknown = passThroughRefusal(
        404,
        "AppNotFound",
        `There is no app named "${input.slug}".`,
      );
      const [app] = yield* executor.apps.list({ owner: OwnerId.make(input.owner), slug });
      if (app === undefined) return unknown;
      if (
        input.admit !== undefined &&
        (yield* Effect.result(input.admit(app.id)))._tag === "Failure"
      )
        return unknown;
      const active = yield* plane.active(app.id);
      if (active === undefined)
        return passThroughRefusal(
          409,
          "NotNewFormat",
          `"${input.slug}" is not a new-format app with a running version, so it has no MCP server of its own to pass through to. Reach it through Executor's /mcp and its call tool.`,
        );
      if (active.mcp_path === null)
        return passThroughRefusal(
          404,
          "NoMcpServer",
          `"${input.slug}" does not serve an MCP server, so there is nothing to pass through to.`,
        );
      const refusal = input.allows(app.id);
      if (refusal !== undefined) return passThroughRefusal(403, "GrantNarrowed", refusal);
      const eventsMethod = eventsMethodOf(input.request);
      if (eventsMethod !== undefined)
        return yield* answerAppEvents(
          input.request,
          eventsMethod,
          input.slug,
          input.events,
          "This connection cannot hold event subscriptions here. Subscribe through Executor's own MCP endpoint, /mcp, to the event named <app>.<event>.",
        );
      const headers = new Headers();
      for (const name of towardApp) {
        const value = input.request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const body = input.request.body;
      const forwarded = new Request(`http://app.internal${active.mcp_path}`, {
        method: input.request.method,
        headers,
        signal: input.request.signal,
        ...(body === null ? {} : { body, duplex: "half" }),
      } as RequestInit);
      const running = yield* plane.host;
      const response = yield* running.call(app.id, forwarded, input.caller, {
        via: "pass-through",
        from: "pass-through",
      });
      const outgoing = new Headers();
      response.headers.forEach((value, name) => {
        if (!hopByHop.has(name.toLowerCase())) outgoing.set(name, value);
      });
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: outgoing,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("The MCP pass-through failed", { cause }).pipe(
          Effect.as(
            passThroughRefusal(
              503,
              "AppHostUnavailable",
              "The app host could not take this request. Try again shortly.",
            ),
          ),
        ),
      ),
    );
};
