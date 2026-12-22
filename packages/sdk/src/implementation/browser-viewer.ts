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
  const shared = Object.entries(requirements).filter(
    ([, r]) => r.scope === "app" && r.cardinality === "many" && browserSite(r.definition),
  );
  if (profile === undefined) return shared.length > 0 ? undefined : {};
  const linked = shared.find(([name, r]) =>
    links.some((l) => l.id === profile && l.requirement === name && l.provider === r.provider),
  );
  return linked && { profile, site: browserSite(linked[1].definition) };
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
          Effect.timeout("30 seconds"),
          Effect.orElseSucceed(() =>
            HttpServerResponse.empty({ status: scope.user === undefined ? 502 : 503 }),
          ),
        ),
    }),
  );
