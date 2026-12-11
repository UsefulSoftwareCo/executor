import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Access from "../Access.ts";
import { CALL_HEADER } from "../contract.ts";

const arrivedWithNoCaller = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const header = request.headers[CALL_HEADER];
  if (header === undefined) return false;
  try {
    return (JSON.parse(header) as { readonly via?: unknown }).via === "public";
  } catch {
    return false;
  }
};

const unauthorized = HttpServerResponse.jsonUnsafe({ _tag: "UiUnauthorized" }, { status: 401 });

const guarded = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | HttpServerRequest.HttpServerRequest | HttpRouter.RouteContext
> =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    arrivedWithNoCaller(request)
      ? Effect.flatMap(HttpRouter.RouteContext, ({ route }) =>
          Access.isPublic(Access.declarations.public, route.path)
            ? handler
            : Effect.succeed(unauthorized),
        )
      : handler,
  );

type AnyRoute = HttpRouter.Route<unknown, unknown>;

const wrap = (
  router: HttpRouter.HttpRouter,
  registered: Array<string>,
  prefix: string | undefined,
): HttpRouter.HttpRouter => {
  const guard = (routes: ReadonlyArray<AnyRoute>): Array<AnyRoute> =>
    routes.map((route) => {
      registered.push(
        prefix === undefined ? route.path : HttpRouter.prefixPath(route.path, prefix),
      );
      return { ...route, handler: guarded(route.handler) } as AnyRoute;
    });
  return HttpRouter.HttpRouter.of({
    ...router,
    addAll: (routes) => router.addAll(guard(routes) as never) as never,
    add: (method, path, handler, options) =>
      router.addAll(
        guard([HttpRouter.route(method, path, handler as never, options)]) as never,
      ) as never,
    prefixed: (next) =>
      wrap(
        router.prefixed(next),
        registered,
        prefix === undefined ? next : HttpRouter.prefixPath(next, prefix),
      ),
  });
};

/**
 * The app's router, with each route run only for a caller unless the route it matched is public
 * under this build's own declaration. The host marks a request that reached the app's address with
 * no caller (`via: "public"`); the router's own matching (case, slashes) then decides the route, and
 * the route as registered, not the request's spelling, decides whether it may run.
 */
export const routerLayer = (registered: Array<string>): Layer.Layer<HttpRouter.HttpRouter> =>
  Layer.effect(
    HttpRouter.HttpRouter,
    Effect.map(HttpRouter.make, (router) => wrap(router, registered, undefined)),
  );

const segments = (path: string) => path.split("/").filter((part) => part !== "");

/**
 * A declared public path that names one value of a parameter route instead of a route as it is
 * registered: the host would admit it, and the router's guard would refuse it.
 */
export const publicValueOfParameterRoute = (
  declared: ReadonlyArray<string>,
  registered: ReadonlyArray<string>,
): { readonly path: string; readonly route: string } | undefined => {
  for (const path of declared) {
    if (path.endsWith("/*") || registered.includes(path)) continue;
    const parts = segments(path);
    const route = registered.find((candidate) => {
      const pattern = segments(candidate);
      return (
        pattern.length === parts.length &&
        pattern.some((part) => part.startsWith(":")) &&
        pattern.every((part, i) => part.startsWith(":") || part === parts[i])
      );
    });
    if (route !== undefined) return { path, route };
  }
  return undefined;
};
