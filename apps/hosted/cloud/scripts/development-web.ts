import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import {
  Cookies,
  HttpRouter,
  HttpClient,
  HttpServerRequest,
  HttpServerResponse,
  FetchHttpClient,
} from "effect/http";
import { CloudEntry } from "../src/contracts/entry.ts";
import { cloudEntryDocument } from "../src/implementation/entry.ts";
import { browserReturnTo } from "@executor-js/hosted-server/browser/contracts";
import { cloudSessionCookiePrefix } from "../src/contracts/browser.ts";
import { homepageResponse } from "../src/implementation/homepage-response.ts";
import { marketingFiles } from "../src/implementation/marketing.ts";
import { developmentDashboard } from "../src/implementation/development-web.ts";
import { resourceOriginsAt } from "../src/infrastructure/stage.ts";
import { dashboardPageRoutes } from "../src/implementation/dashboard.ts";

class EntryLookupUnavailable extends Schema.TaggedError<EntryLookupUnavailable>()(
  "EntryLookupUnavailable",
  { status: Schema.Number },
) {}

const SignInLink = Schema.Struct({
  nonce: Schema.String,
  cookies: Schema.Array(Schema.String),
  location: Schema.String,
});

const signInRoute = (file: string) =>
  HttpRouter.add(
    "GET",
    "/dev/sign-in/:nonce",
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const nonce = new URL(request.url, "http://dev.invalid").pathname.split("/").at(-1);
      const link = yield* fs
        .readFileString(file)
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SignInLink))),
          Effect.option,
        );
      if (Option.isNone(link) || link.value.nonce !== nonce)
        return HttpServerResponse.text("This sign-in link was already used.", { status: 410 });
      yield* fs.remove(file).pipe(Effect.ignore);
      return HttpServerResponse.empty({
        status: 302,
        headers: { location: link.value.location, "cache-control": "no-store" },
      }).pipe(HttpServerResponse.mergeCookies(Cookies.fromSetCookie(link.value.cookies)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

export const developmentRoutes = (
  marketing: Effect.Success<ReturnType<typeof marketingFiles>>,
  dashboard: Effect.Success<ReturnType<typeof developmentDashboard>>,
  cookiePrefix: string,
  apiOrigin: string,
) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/",
      homepageResponse(cookiePrefix, marketing.document, dashboard.document(null)),
    ),
    ...(["login", "login/sso", "create"] as const).map((page) =>
      HttpRouter.add(
        "GET",
        `/${page}`,
        cloudEntryDocument(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const redirect = browserReturnTo(
              new URL(request.url, apiOrigin).searchParams.get("redirect"),
            );
            const client = yield* HttpClient.HttpClient;
            const response = yield* client.get(
              `${apiOrigin}/api/entry?page=${page}&redirect=${encodeURIComponent(redirect)}`,
              { headers: { cookie: request.headers.cookie ?? "" } },
            );
            if (response.status !== 200)
              return yield* new EntryLookupUnavailable({ status: response.status });
            return yield* response.json.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(CloudEntry)),
            );
          }),
          dashboard.document,
        ),
      ),
    ),
    ...dashboardPageRoutes.map((route) => HttpRouter.add("GET", route, dashboard.document(null))),
    HttpRouter.add("GET", "/home", marketing.document),
    ...marketing.paths.map((path) => HttpRouter.add("GET", path, marketing.asset)),
    HttpRouter.add("*", "*", dashboard.handler),
  ).pipe(HttpRouter.provideRequest(FetchHttpClient.layer));

const main = Effect.scoped(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = path.resolve(
      path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
      "../web",
    );
    const marketingRoot = path.resolve(root, "../../../marketing");
    const origin = new URL(yield* Config.String("BETTER_AUTH_URL"));
    const apiOrigin = yield* Config.String("HOSTED_API_URL");
    const port = yield* Config.Number("CLOUD_DEV_WEB_PORT").pipe(Config.withDefault(0));
    const signIn = yield* Config.String("CLOUD_DEV_SIGN_IN_FILE").pipe(Config.option);
    const socket = createServer();
    const hmrSocket = createServer();
    yield* Layer.build(NodeHttpServer.layerServer(() => hmrSocket, { host: "127.0.0.1", port: 0 }));
    const dashboard = yield* developmentDashboard(
      root,
      hmrSocket,
      new URL("http://127.0.0.1"),
      apiOrigin,
      {
        resourceOrigins: yield* resourceOriginsAt(origin.origin),
        formerPasskeyHost: null,
        documentation: new URL("/docs/", origin).href,
        build: "development",
      },
    );
    const marketing = yield* marketingFiles(path.join(marketingRoot, "dist"));
    const routes = Layer.mergeAll(
      developmentRoutes(marketing, dashboard, cloudSessionCookiePrefix(origin.origin), apiOrigin),
      ...(Option.isSome(signIn) ? [signInRoute(signIn.value)] : []),
    );
    yield* Layer.build(
      HttpRouter.serve(routes, { disableLogger: true }).pipe(
        Layer.provide(
          NodeHttpServer.layer(() => socket, {
            host: "127.0.0.1",
            port,
            gracefulShutdownTimeout: 1_000,
          }),
        ),
      ),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => socket.closeAllConnections()));
    const address = socket.address();
    const bound = typeof address === "object" && address !== null ? address.port : port;
    yield* Console.log(JSON.stringify({ url: `http://127.0.0.1:${bound}` }));
    return yield* Effect.never;
  }),
).pipe(Effect.provide(NodeServices.layer));

if (import.meta.main) NodeRuntime.runMain(main);
