import { Effect, Fiber, Predicate } from "effect";
import * as FindMyWay from "effect/http/FindMyWay";
import type { HttpApiEndpoint } from "effect/http-api";

export type TypedEndpoint = {
  readonly group: string;
  readonly endpoint: HttpApiEndpoint.Top;
};

export type RecordedRoute = {
  readonly router: number;
  readonly method: string;
  readonly path: string;
  readonly routerMiddleware: number;
  readonly typed: TypedEndpoint | undefined;
};

type RegisteredHandler = {
  readonly route: { readonly method: string; readonly path: string };
};

type GroupService = {
  readonly routes: ReadonlyArray<{ readonly method: string; readonly path: string }>;
  readonly handlers: ReadonlyMap<string, { readonly endpoint: HttpApiEndpoint.Top }>;
};

const groupKeyPrefix = "effect/http-api/HttpApiGroup/";
const middlewareKeyPrefix = "effect/http/HttpRouter/Middleware-";

const isRegisteredHandler = (value: unknown): value is RegisteredHandler =>
  Predicate.hasProperty(value, "route") &&
  Predicate.hasProperty(value.route, "method") &&
  Predicate.hasProperty(value.route, "path") &&
  Predicate.isString(value.route.method) &&
  Predicate.isString(value.route.path);

const isGroupService = (value: unknown): value is GroupService =>
  Predicate.hasProperty(value, "routes") &&
  Predicate.hasProperty(value, "handlers") &&
  Array.isArray(value.routes) &&
  value.handlers instanceof Map;

const typedEndpointAt = (
  services: ReadonlyMap<string, unknown>,
  route: RegisteredHandler["route"],
): TypedEndpoint | undefined => {
  const matches: Array<TypedEndpoint> = [];
  for (const [key, service] of services) {
    if (!key.startsWith(groupKeyPrefix) || !isGroupService(service)) continue;
    const handlers = [...service.handlers.values()];
    service.routes.forEach((candidate, index) => {
      const handler = handlers[index];
      if (
        handler !== undefined &&
        candidate.method === route.method &&
        candidate.path === route.path
      )
        matches.push({ group: key.slice(groupKeyPrefix.length), endpoint: handler.endpoint });
    });
  }
  if (matches.length > 1)
    throw new Error(
      `${route.method} ${route.path} matches ${matches.length} typed endpoints: ${matches
        .map(({ group, endpoint }) => `${group}.${endpoint.identifier}`)
        .join(", ")}`,
    );
  return matches[0];
};

const routerMiddlewareCount = (services: ReadonlyMap<string, unknown>) => {
  const functions = new Set<unknown>();
  for (const [key, stack] of services)
    if (key.startsWith(middlewareKeyPrefix) && Array.isArray(stack))
      for (const fn of stack) functions.add(fn);
  return functions.size;
};

type RouterMethods = {
  on: (method: unknown, path: string, handler: unknown) => void;
  find: (method: string, path: string) => unknown;
};

const isRouterMethods = (value: unknown): value is RouterMethods =>
  Predicate.hasProperty(value, "on") &&
  Predicate.hasProperty(value, "find") &&
  Predicate.isFunction(value.on) &&
  Predicate.isFunction(value.find);

export const recordRoutes = () => {
  const prototype: unknown = Object.getPrototypeOf(FindMyWay.make());
  if (!isRouterMethods(prototype)) throw new Error("The Effect router no longer has on and find");
  const routers = new WeakMap<object, number>();
  const routes = new Map<string, RecordedRoute>();
  const visited: Array<number> = [];
  let accepting = true;
  let nextRouter = 0;
  const idOf = (router: object) => {
    const known = routers.get(router);
    if (known !== undefined) return known;
    const id = nextRouter++;
    routers.set(router, id);
    return id;
  };
  const on = prototype.on;
  const find = prototype.find;
  prototype.on = function (this: object, method: unknown, path: string, handler: unknown) {
    if (accepting && isRegisteredHandler(handler)) {
      const router = idOf(this);
      const key = `${router} ${handler.route.method} ${handler.route.path}`;
      if (!routes.has(key)) {
        const services = Fiber.getCurrent()?.context.mapUnsafe ?? new Map<string, unknown>();
        routes.set(key, {
          router,
          method: handler.route.method,
          path: handler.route.path,
          routerMiddleware: routerMiddlewareCount(services),
          typed: typedEndpointAt(services, handler.route),
        });
      }
    }
    on.call(this, method, path, handler);
  };
  prototype.find = function (this: object, method: string, path: string) {
    const router = routers.get(this);
    if (router !== undefined) visited.push(router);
    return find.call(this, method, path);
  };
  return {
    routes: () => [...routes.values()],
    stopRecording: Effect.sync(() => {
      accepting = false;
    }),
    routersVisitedBy: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        visited.length = 0;
        return effect.pipe(Effect.map((value) => ({ value, routers: [...visited] })));
      }),
  };
};
export type RouteRecorder = ReturnType<typeof recordRoutes>;
