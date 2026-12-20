import { property, tests, Violation } from "@executor-js/lab";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import { Arbitrary, Effect, Schema } from "effect";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { releaseWhenRouteDrawn } from "../src/implementation/route-drawn.ts";
import declarations from "./route-drawn.verifies.ts";

const seed = 20261127;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const RouteShape = Schema.Struct({
  component: Schema.Boolean,
  errorComponent: Schema.Boolean,
  notFoundComponent: Schema.Boolean,
});

const shapes = Arbitrary.schema(Schema.Array(RouteShape).check(Schema.isMaxLength(6)));

const view = (text: string) => () => createElement("p", null, text);

const routeTree = (children: ReadonlyArray<typeof RouteShape.Type>, label = "page") => {
  const root = createRootRoute({ component: () => createElement(Outlet) });
  const leaves = children.map((shape, index) =>
    createRoute({
      getParentRoute: () => root,
      path: index === 0 ? "/" : `/page-${index}`,
      ...(shape.component ? { component: view(`${label} ${index}`) } : {}),
      ...(shape.errorComponent ? { errorComponent: view(`error ${index}`) } : {}),
      ...(shape.notFoundComponent ? { notFoundComponent: view(`missing ${index}`) } : {}),
    }),
  );
  return root.addChildren(leaves);
};

const DefaultError = view("default error");

const routerOver = (tree: ReturnType<typeof routeTree>) =>
  releaseWhenRouteDrawn(
    createRouter({
      routeTree: tree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
      isServer: true,
      defaultErrorComponent: DefaultError,
    }),
  );

const viewsOf = (router: AnyRouter) => {
  const views = new Map<string, unknown>();
  for (const route of Object.values(router.routesById) as Array<{
    readonly id: string;
    readonly options: Record<string, unknown>;
  }>)
    for (const name of ["component", "errorComponent", "notFoundComponent"])
      views.set(`${route.id} ${name}`, route.options[name]);
  views.set("router defaultErrorComponent", router.options.defaultErrorComponent);
  return views;
};

const render = (router: AnyRouter) =>
  Effect.promise(async () => {
    await router.load();
    const stream = await renderToReadableStream(createElement(RouterProvider, { router }));
    await stream.allReady;
    return new Response(stream).text();
  });

tests(declarations, {
  "marks-each-route-once": property(
    { children: shapes, routers: between(2, 40) },
    ({ children, routers }) =>
      Effect.gen(function* () {
        const tree = routeTree(children);
        const made = Array.from({ length: routers }, () => viewsOf(routerOver(tree)));
        const first = made[0]!;
        const rewrapped = made.flatMap((views, index) =>
          [...first]
            .filter(([name, marked]) => views.get(name) !== marked)
            .map(([name]) => `${name} is wrapped again by router ${index + 1} of ${routers}`),
        );
        if (rewrapped.length > 0)
          return yield* new Violation({
            message: `over the same route tree: ${rewrapped.slice(0, 3).join("; ")}`,
          });
      }),
    { seed, runs: 200 },
  ),
  "concurrent-documents-complete": property(
    {
      children: shapes,
      documents: Arbitrary.schema(
        Schema.Array(Schema.Boolean).check(Schema.isMinLength(2), Schema.isMaxLength(6)),
      ),
    },
    ({ children, documents }) =>
      Effect.gen(function* () {
        const shape = [
          { component: true, errorComponent: false, notFoundComponent: false },
          ...children,
        ];
        const trees = [routeTree(shape, "first dashboard"), routeTree(shape, "second dashboard")];
        const pages = ["first dashboard 0", "second dashboard 0"];
        const alone = [yield* render(routerOver(trees[0]!)), yield* render(routerOver(trees[1]!))];
        const which = documents.map((second) => (second ? 1 : 0));
        const together = yield* Effect.all(
          which.map((tree) => render(routerOver(trees[tree]!))),
          { concurrency: "unbounded" },
        );
        const wrong = together.flatMap((html, index) => {
          const tree = which[index]!;
          const own = html.includes(pages[tree]!) && !html.includes(pages[1 - tree]!);
          return html === alone[tree] && own
            ? []
            : [
                `document ${index + 1} of ${which.length} over the ${tree === 0 ? "first" : "second"} tree ${own ? "differs from its render alone" : "does not show its own tree's page"}`,
              ];
        });
        if (wrong.length > 0) return yield* new Violation({ message: wrong.join("; ") });
      }),
    { seed, runs: 60 },
  ),
});
