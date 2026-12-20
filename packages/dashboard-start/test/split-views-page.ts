import "./split-views-dom.ts";
import {
  createContext,
  createElement,
  Fragment,
  lazy,
  StrictMode,
  useContext,
  useDeferredValue,
  useLayoutEffect,
  useSyncExternalStore,
  type FunctionComponent,
} from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server";
import {
  SplitViewBoundary,
  useHeldWhileSplitViewsDraw,
} from "../src/implementation/split-views.ts";

const liveStore = <S extends object>(initial: S) => {
  let state = initial;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    current: () => state,
    use: <K extends keyof S>(key: K) =>
      useSyncExternalStore(
        subscribe,
        () => state[key],
        () => initial[key],
      ),
    change: (changes: Partial<S>) => {
      state = { ...state, ...changes };
      for (const listener of listeners) listener();
    },
  };
};

const commits = () => {
  const waiting = new Set<{ readonly holds: () => boolean; readonly resolve: () => void }>();
  return {
    committed: () => {
      for (const waiter of waiting)
        if (waiter.holds()) {
          waiting.delete(waiter);
          waiter.resolve();
        }
    },
    once: (holds: () => boolean) =>
      new Promise<void>((resolve) => {
        if (holds()) resolve();
        else waiting.add({ holds, resolve });
      }),
  };
};

const viewCode = (loaded: boolean) => {
  let load = () => {};
  const code = loaded
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        load = resolve;
      });
  return {
    lazy: <P extends object>(View: FunctionComponent<P>) =>
      lazy(() => code.then(() => ({ default: View }))),
    load: () => load(),
  };
};

const render = async (Page: FunctionComponent) => {
  const stream = await renderToReadableStream(createElement(Page), {
    progressiveChunkSize: Number.POSITIVE_INFINITY,
  });
  await stream.allReady;
  return new Response(stream).text();
};

const hydrate = (html: string, Page: FunctionComponent, strict = false) => {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const errors: Array<string> = [];
  const page = createElement(Page);
  const root = hydrateRoot(container, strict ? createElement(StrictMode, null, page) : page, {
    onRecoverableError: (error) => errors.push(String(error)),
  });
  return {
    container,
    errors,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
};

export type Live = "page" | "layout";

const initial: Readonly<Record<Live, number>> = { page: 0, layout: 0 };

export const shownText = (page: number, layout: number) => `page ${page} layout ${layout}`;

const splitViewsPage = (codeLoaded: boolean) => {
  const live = liveStore(initial);
  const { committed: settle, once } = commits();
  const committed: { page?: number; layout?: number; view?: string } = {};
  const code = viewCode(codeLoaded);

  const LayoutContext = createContext(initial.layout);

  function DrawnView({ page }: { readonly page: number }) {
    const layout = useContext(LayoutContext);
    useLayoutEffect(() => {
      committed.view = shownText(page, layout);
      settle();
    }, [page, layout]);
    return createElement(
      "details",
      { id: "split-view" },
      createElement("summary", null, "Configuration"),
      createElement("p", null, shownText(page, layout)),
    );
  }

  const View = code.lazy(DrawnView);

  function Page() {
    const page = live.use("page");
    useLayoutEffect(() => {
      committed.page = page;
      settle();
    }, [page]);
    return createElement(
      "main",
      null,
      createElement("h1", null, `Page ${page}`),
      createElement(
        SplitViewBoundary,
        { view: "view", fallback: createElement("p", null, "Loading") },
        createElement(View, { page }),
      ),
    );
  }

  function Layout() {
    const layout = live.use("layout");
    const provided = useHeldWhileSplitViewsDraw("layout", layout);
    useLayoutEffect(() => {
      committed.layout = layout;
      settle();
    }, [layout]);
    return createElement(LayoutContext, { value: provided }, createElement(Page));
  }

  return {
    Layout,
    hydrated: () => once(() => committed.layout !== undefined),
    set: (key: Live, value: number) => {
      live.change({ [key]: value });
      return once(() => committed[key] === value);
    },
    loadView: code.load,
    shown: (page: number, layout: number) => once(() => committed.view === shownText(page, layout)),
  };
};

export const serverHtml = () => render(splitViewsPage(true).Layout);

export const hydratePage = (html: string, options: { readonly strict?: boolean } = {}) => {
  const page = splitViewsPage(false);
  const hydrated = hydrate(html, page.Layout, options.strict);
  const view = () => hydrated.container.querySelector("details");
  return {
    ...page,
    errors: hydrated.errors,
    view,
    open: () => {
      const shown = view();
      if (shown !== null) shown.open = true;
    },
    unmount: hydrated.unmount,
  };
};

export type Tab = "lazy" | "eager";

export const tabText = (tab: Tab, page: number) => `${tab} tab page ${page}`;

const tabsPage = (codeLoaded: boolean) => {
  const live = liveStore<{ readonly tab: Tab; readonly page: number }>({ tab: "lazy", page: 0 });
  const { committed: settle, once } = commits();
  const committed: { tab?: Tab; page?: number; lazy?: string } = {};
  const code = viewCode(codeLoaded);

  const LazyTab = code.lazy(({ page }: { readonly page: number }) => {
    useLayoutEffect(() => {
      committed.lazy = tabText("lazy", page);
      settle();
    }, [page]);
    return createElement(
      "details",
      { id: "lazy" },
      createElement("summary", null, "Configuration"),
      createElement("p", null, tabText("lazy", page)),
    );
  });

  function Page() {
    const tab = live.use("tab");
    const page = live.use("page");
    useLayoutEffect(() => {
      committed.tab = tab;
      committed.page = page;
      settle();
    }, [tab, page]);
    return createElement(
      "main",
      null,
      createElement("h1", null, `Tab ${tab}`),
      createElement(
        SplitViewBoundary,
        { view: tab, fallback: createElement("p", { id: "loading" }, "Loading") },
        tab === "lazy"
          ? createElement(LazyTab, { page })
          : createElement("section", { id: "eager" }, tabText("eager", page)),
      ),
    );
  }

  return {
    Page,
    set: (changes: { readonly tab?: Tab; readonly page?: number }) => {
      live.change(changes);
      const wanted = live.current();
      return once(() => committed.tab === wanted.tab && committed.page === wanted.page);
    },
    loadView: code.load,
    lazyDrawn: (page: number) => once(() => committed.lazy === tabText("lazy", page)),
  };
};

export const tabsServerHtml = () => render(tabsPage(true).Page);

export const hydrateTabs = (html: string) => {
  const page = tabsPage(false);
  const hydrated = hydrate(html, page.Page);
  const text = (selector: string) =>
    hydrated.container.querySelector(selector)?.textContent ?? null;
  return {
    ...page,
    errors: hydrated.errors,
    shown: () => ({
      lazy: text("#lazy p"),
      eager: text("#eager"),
      loading: hydrated.container.querySelector("#loading") !== null,
    }),
    unmount: hydrated.unmount,
  };
};

export type Organization = "a" | "b";
export type Route = "apps" | "app";

export interface OrganizationState {
  readonly organization: Organization;
  readonly route: Route;
  readonly version: number;
}

export const detailsOf = (organization: Organization, version: number) =>
  `${organization} ${version}`;

export interface PageCommit {
  readonly route: Route;
  readonly address: Organization;
  readonly context: string;
  readonly live: string;
}

const organizationPage = (start: OrganizationState, codeLoaded: boolean) => {
  const live = liveStore(start);
  const { committed: settle, once } = commits();
  const pages: Array<PageCommit> = [];
  const layout: { version?: number; commits: number; view?: string; flushed: number } = {
    commits: 0,
    flushed: 0,
  };
  const markers = liveStore({ marker: 0 });
  const code = viewCode(codeLoaded);
  const Details = createContext("");

  function Webhooks() {
    const details = useContext(Details);
    useLayoutEffect(() => {
      layout.view = details;
      settle();
    }, [details]);
    return createElement(
      "details",
      null,
      createElement("summary", null, "Configuration"),
      createElement("p", null, details),
    );
  }

  const SplitWebhooks = code.lazy(Webhooks);

  function Shown({ route, address }: { readonly route: Route; readonly address: Organization }) {
    const context = useContext(Details);
    useLayoutEffect(() => {
      const now = live.current();
      pages.push({ route, address, context, live: detailsOf(now.organization, now.version) });
      settle();
    });
    return createElement(
      "main",
      null,
      createElement("h1", null, `${route} of ${context}`),
      route === "app"
        ? createElement(
            SplitViewBoundary,
            { view: "webhooks", fallback: createElement("p", null, "Loading") },
            createElement(SplitWebhooks),
          )
        : null,
    );
  }

  function Routes() {
    const route = live.use("route");
    const address = live.use("organization");
    return createElement(Shown, { key: `${address} ${route}`, route, address });
  }

  function DeferredWorkMarker() {
    const flushed = useDeferredValue(markers.use("marker"));
    useLayoutEffect(() => {
      layout.flushed = flushed;
      settle();
    }, [flushed]);
    return null;
  }

  function Layout() {
    const organization = live.use("organization");
    const version = live.use("version");
    const details = useHeldWhileSplitViewsDraw(organization, detailsOf(organization, version));
    useLayoutEffect(() => {
      layout.commits += 1;
    });
    useLayoutEffect(() => {
      layout.version = version;
      settle();
    }, [version]);
    return createElement(
      Fragment,
      null,
      createElement(Details, { value: details }, createElement(Routes)),
      createElement(DeferredWorkMarker),
    );
  }

  return {
    Layout,
    pages,
    commits: () => layout.commits,
    deferredWorkCommitted: () => {
      const marker = markers.current().marker + 1;
      markers.change({ marker });
      return once(() => layout.flushed === marker);
    },
    hydrated: () => once(() => layout.version !== undefined && pages.length > 0),
    set: (changes: Partial<OrganizationState>) => {
      live.change(changes);
      const wanted = live.current();
      return once(() => {
        const last = pages.at(-1);
        return (
          last?.route === wanted.route &&
          last.address === wanted.organization &&
          layout.version === wanted.version
        );
      });
    },
    drawn: () => once(() => layout.view !== undefined),
    loadView: code.load,
  };
};

export const organizationServerHtml = (start: OrganizationState) =>
  render(organizationPage(start, true).Layout);

export const hydrateOrganization = (
  html: string,
  start: OrganizationState,
  { codeLoaded }: { readonly codeLoaded: boolean },
) => {
  const page = organizationPage(start, codeLoaded);
  const hydrated = hydrate(html, page.Layout);
  return { ...page, errors: hydrated.errors, unmount: hydrated.unmount };
};
