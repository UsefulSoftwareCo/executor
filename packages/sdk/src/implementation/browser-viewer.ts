import { ByteSize, Effect } from "effect";
import { HttpIncomingMessage, HttpServerResponse, type HttpServerRequest } from "effect/http";
import type { AppRequirements } from "../contracts/apps.ts";
import { browserSite, type BrowserViewerAction } from "../contracts/provider.ts";
import type { ViewerScope } from "./browser-service.ts";
import { browserService, type ManagedBrowser } from "./managed-browser.ts";

interface Link {
  readonly requirement: string;
  readonly id: string;
  readonly provider: string;
}

export const viewerProfile = (
  requirements: AppRequirements["accounts"],
  profile: string | undefined,
  links: readonly Link[],
) => {
  for (const [name, { scope, cardinality, provider, definition }] of Object.entries(requirements)) {
    const site = browserSite(definition);
    if (
      site &&
      profile &&
      scope === "app" &&
      cardinality === "many" &&
      links.some((l) => l.id === profile && l.requirement === name && l.provider === provider)
    )
      return { profile, site };
  }
  return undefined;
};

export const viewerRequest = (
  browser: ManagedBrowser,
  scope: ViewerScope,
  action: typeof BrowserViewerAction.Type,
  session: string,
  request: HttpServerRequest.HttpServerRequest,
) =>
  request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(128)),
    Effect.matchEffect({
      onFailure: () => Effect.succeed(HttpServerResponse.empty({ status: 413 })),
      onSuccess: (body) =>
        Effect.tryPromise(async (signal) =>
          HttpServerResponse.fromWeb(
            await (
              await browserService()
            ).viewBrowser(browser, scope, action, session, body, signal),
          ),
        ).pipe(
          // external: a Cloud browser container can take 75 seconds to start.
          Effect.timeout(action === "open" ? "90 seconds" : "30 seconds"),
          Effect.orElseSucceed(() =>
            HttpServerResponse.empty({ status: scope.user === undefined ? 502 : 503 }),
          ),
        ),
    }),
  );
