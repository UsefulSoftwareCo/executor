import { type AnyRouter, Outlet, useMatches } from "@tanstack/react-router";
import { documentDrawn } from "@executor-js/ui/hooks/settle";
import { type ComponentType, createElement, Fragment, useLayoutEffect } from "react";

type RouteView = ComponentType<Record<string, unknown>> & { preload?: () => Promise<void> };

function Drawn({ routeId }: { readonly routeId: string | undefined }) {
  const deepest = useMatches().at(-1)?.routeId;
  useLayoutEffect(() => {
    if (routeId === undefined || routeId === deepest) documentDrawn();
  }, [deepest, routeId]);
  return null;
}

const markedViews = new WeakSet<RouteView>();
const markedFor = new WeakMap<RouteView, Map<string | undefined, RouteView>>();

const drawn = (View: RouteView, routeId: string | undefined): RouteView => {
  if (markedViews.has(View)) return View;
  const byRoute = markedFor.get(View) ?? new Map<string | undefined, RouteView>();
  markedFor.set(View, byRoute);
  const known = byRoute.get(routeId);
  if (known !== undefined) return known;
  const Marked = (props: Record<string, unknown>) =>
    createElement(Fragment, null, createElement(View, props), createElement(Drawn, { routeId }));
  const marked =
    View.preload === undefined ? Marked : Object.assign(Marked, { preload: View.preload });
  markedViews.add(marked);
  byRoute.set(routeId, marked);
  return marked;
};

export const releaseWhenRouteDrawn = <R extends AnyRouter>(router: R): R => {
  for (const route of Object.values(router.routesById) as Array<{
    readonly id: string;
    readonly options: Record<string, unknown>;
  }>) {
    const { options } = route;
    options.component = drawn((options.component as RouteView | undefined) ?? Outlet, route.id);
    for (const view of ["errorComponent", "notFoundComponent"] as const)
      if (typeof options[view] === "function")
        options[view] = drawn(options[view] as RouteView, undefined);
  }
  for (const view of ["defaultErrorComponent", "defaultNotFoundComponent"] as const) {
    const current = router.options[view] as RouteView | undefined;
    if (current !== undefined)
      (router.options as Record<string, unknown>)[view] = drawn(current, undefined);
  }
  return router;
};
