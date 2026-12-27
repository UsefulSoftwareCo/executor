import type { Page } from "playwright-core";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  browseDirectory,
  filesClosed,
  prepareProfile,
  startBrowse,
  type Browse,
} from "./browse.ts";
import { live } from "./cookies.ts";
import { bounded } from "./live-profiles.ts";
import { SnapshotError } from "./packed-files.ts";
import { allowed, allowsOrigin, anyPublicSite, type OriginPolicy } from "./policy.ts";
import { startProxy } from "./proxy.ts";
import {
  captureCache,
  captureFiles,
  restoreCache,
  restoreFiles,
  savedFolders,
  type State,
  type snapshots,
} from "./state.ts";
import { liftLimits, limitTabs } from "./tab-limits.ts";
import { turns } from "./turns.ts";
import { parseUrl } from "./url.ts";
import type { Identity } from "./user-agent.ts";

interface RuntimeOptions {
  publicViewer?: boolean;
  executablePath: string;
  profileRoot: string;
  maxContexts: number;
}

const dropPage = (page: Page) => void page.close().catch(() => undefined);

const viewerPages = new WeakSet<Page>();
const blockedDestinations = new WeakMap<Page, string>();
export const blockedNavigation = (page: Page) => blockedDestinations.get(page) ?? "";

const preserveViewer = (page: Page, address: string) => {
  if (!viewerPages.has(page) || page.url() === "about:blank") return false;
  const url = parseUrl(address);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return false;
  // external: OAuth redirects can carry credentials in the URL, so keep only the origin.
  blockedDestinations.set(page, url.origin);
  return true;
};

const singleTabLinks = () => {
  if (window !== window.top) return;
  document.addEventListener(
    "click",
    (event) => {
      if (
        !event.isTrusted ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const link = event
        .composedPath()
        .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
      if (!link || link.target.toLowerCase() !== "_blank" || link.hasAttribute("download")) return;
      if (link.username || link.password || link.protocol !== "https:") return;
      const target = link.target;
      link.target = "_self";
      setTimeout(() => {
        if (link.target === "_self") link.target = target;
      }, 0);
    },
    true,
  );
};

const restrict = (page: Page, origins: OriginPolicy) => {
  page.once("crash", () => dropPage(page));
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    blockedDestinations.delete(page);
    if (frame.url() !== "about:blank" && !allowed(frame.url(), origins)) dropPage(page);
  });
};

const securePage = async (page: Page, frames: OriginPolicy, identity?: Identity) => {
  const context = page.context();
  const sources = frames === anyPublicSite ? "https:" : frames.join(" ");
  const policy = {
    name: "Content-Security-Policy",
    value: `sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox; worker-src 'self' blob:; object-src 'none'; frame-src ${sources}; connect-src https: wss: blob:; form-action https:`,
  };
  try {
    const session = await context.newCDPSession(page);
    const mainFrame = viewerPages.has(page)
      ? (await session.send("Page.getFrameTree")).frameTree.frame.id
      : undefined;
    session.on("Fetch.requestPaused", (event) => {
      const { requestId, request, responseHeaders, responseStatusCode } = event;
      const refuse = (errorReason: "Aborted" | "BlockedByClient") =>
        void session
          .send("Fetch.failRequest", { requestId, errorReason })
          .catch(() => dropPage(page));
      if (!responseHeaders || !responseStatusCode) {
        if (event.responseErrorReason) return refuse("BlockedByClient");
        if (allowed(request.url, frames))
          return void session
            .send("Fetch.continueRequest", { requestId })
            .catch(() => dropPage(page));
        // external: Aborting a navigation keeps the current document.
        const kept = event.frameId === mainFrame && preserveViewer(page, request.url);
        return refuse(kept ? "Aborted" : "BlockedByClient");
      }
      if (
        mainFrame &&
        event.frameId === mainFrame &&
        [301, 302, 303, 307, 308].includes(responseStatusCode)
      ) {
        const location = responseHeaders.find((header) => header.name.toLowerCase() === "location");
        const destination = location && parseUrl(location.value, event.request.url);
        if (
          destination &&
          !allowed(destination.href, frames) &&
          preserveViewer(page, destination.href)
        )
          return refuse("Aborted");
      }
      const resume = session.send("Fetch.continueResponse", {
        requestId,
        responseCode: responseStatusCode,
        responseHeaders: [...responseHeaders, policy],
      });
      void resume.catch(() => dropPage(page));
    });
    if (identity) await session.send("Network.setUserAgentOverride", identity);
    await session.send("Fetch.enable", {
      patterns: [
        { resourceType: "Document", requestStage: "Request" },
        { resourceType: "Document", requestStage: "Response" },
      ],
    });
    return page;
  } catch (error) {
    dropPage(page);
    throw error;
  }
};

type Store = ReturnType<typeof snapshots>;
interface Host {
  browse: Browse;
  pages: Set<Page>;
  newPage: (beside: Page) => Promise<Page>;
  path: string;
  closed: () => Promise<void>;
  leave: () => Promise<void>;
}
interface OpenTab {
  access: OriginPolicy;
  owner?: Page;
}
interface Member extends Host {
  proxy: Awaited<ReturnType<typeof startProxy>>;
  sites: readonly string[];
  store: Store;
  storage: State["origins"];
  tabs: Map<Page, OpenTab>;
  unused: Page | undefined;
  limited: boolean;
  closing: boolean;
}
interface PageOptions {
  sites?: readonly string[];
  person?: boolean;
  onPopup?: ((popup: Page) => void) | undefined;
}
interface SharedBrowser {
  directory: Promise<string>;
  browse: Promise<Browse>;
  free: string[];
  users: number;
}

// external: Chromium can write to a closed profile's directory a little later, so a name rests before its next use.
const restingProfiles = 100;
const lateWriteMs = 5000;
const storageBytes = 2 * 1024 * 1024;
const closePageMs = 2000;
const maxPopups = 4;
const popupMs = 15_000;
const blockedPage = "chrome-error://chromewebdata/";

// external: Playwright and schema messages can quote cookies or page data, so only their type is logged.
const reportSave = (step: "cookies" | "files" | "snapshot", error: unknown) => {
  const { name = "Error", code } = error as Partial<NodeJS.ErrnoException>;
  const cause = error instanceof SnapshotError ? error.message : [name, code].join(" ").trim();
  console.error(`Browser profile save failed (${step}): ${cause}`);
};

const closeTab = (page: Page) => bounded(page.close(), closePageMs).catch(() => undefined);
const openPage = ({ pages }: Host) => [...pages].find((page) => !page.isClosed());
const refusedAddress = async (page: Page) => {
  const session = await page.context().newCDPSession(page);
  const { entries, currentIndex } = await session
    .send("Page.getNavigationHistory")
    .finally(() => session.detach());
  return entries[currentIndex]?.url ?? "";
};
const requireOpenPage = (host: Host) => {
  const page = openPage(host);
  if (!page) throw new Error("No open page");
  return page;
};

const setCookies = async (page: Page, cookies: State["cookies"]) => {
  if (!cookies.length) return;
  const session = await page.context().newCDPSession(page);
  await Promise.all([
    session.send("Network.setCookies", {
      cookies: cookies.filter(live).map(({ domain, expires, ...cookie }) => ({
        ...cookie,
        ...(expires === -1 ? {} : { expires }),
        ...(domain.startsWith(".") ? { domain } : { url: "https://" + domain + "/" }),
      })),
    }),
    ...cookies
      .filter((cookie) => !live(cookie))
      .map(({ name, domain, path }) =>
        session.send("Network.deleteCookies", { name, domain, path }),
      ),
  ]).finally(() => session.detach());
};
const readCookies = async (page: Page): Promise<State["cookies"]> => {
  const session = await page.context().newCDPSession(page);
  const { cookies } = await session.send("Network.getAllCookies").finally(() => session.detach());
  return cookies
    .filter((cookie) => !cookie.partitionKey && !cookie.partitionKeyOpaque)
    .map(({ name, value, domain, path, expires, httpOnly, secure, sameSite = "Lax" }) => ({
      name,
      value,
      domain,
      path,
      expires,
      httpOnly,
      secure,
      sameSite,
    }));
};

export const createRuntime = (options: RuntimeOptions) => {
  const members = new Map<string, Member>();
  const lanes = turns();
  // external: Some sites refuse sign-in from a browser that has no window, whoever is using it.
  const viewerWindow = options.publicViewer === true && process.platform === "darwin";
  const saving = options.maxContexts;
  const maxOpen = options.maxContexts + saving;
  let shared: SharedBrowser | undefined;
  let closed = false;

  const removeDirectory = (directory: string) =>
    rm(directory, { recursive: true, force: true, maxRetries: 3 });

  const startShared = (): SharedBrowser => {
    const profiles = Array.from({ length: maxOpen + restingProfiles }, (_, i) => "account-" + i);
    const directory = browseDirectory(options.profileRoot);
    const browse = directory.then((directory) =>
      startBrowse({
        executablePath: options.executablePath,
        directory,
        profiles,
        window: false,
      }),
    );
    const entry = { directory, browse, free: [...profiles], users: 0 };
    const forget = () => {
      if (shared === entry) shared = undefined;
    };
    browse.then(({ root }) => root.once("close", forget), forget);
    return entry;
  };
  const stopShared = async (entry: SharedBrowser) => {
    if (shared === entry) shared = undefined;
    await entry.browse.then(({ root }) => root.close()).catch(() => undefined);
  };
  const leaveShared = async (entry: SharedBrowser) => {
    entry.users--;
    if (entry.users) return;
    await stopShared(entry);
    await entry.directory.then(removeDirectory);
  };

  const openShared = async (fill: (path: string) => Promise<void>): Promise<Host> => {
    const entry = (shared ??= startShared());
    const name = entry.users < maxOpen && entry.free.shift();
    if (!name) throw new Error("Capacity");
    entry.users++;
    let path = "";
    let reusable = true;
    let opened = false;
    const free = () =>
      removeDirectory(path).then(
        () => reusable && entry.free.push(name),
        () => undefined,
      );
    const leave = async () => {
      if (opened) {
        await removeDirectory(path).catch(() => undefined);
        setTimeout(() => void free(), lateWriteMs).unref();
      } else if (path) await free();
      await leaveShared(entry);
    };
    try {
      path = join(await entry.directory, name);
      await removeDirectory(path);
      await fill(path);
      const browse = await entry.browse;
      // external: Chromium can still open this directory after a failed attempt, so another account must not get its name.
      reusable = false;
      opened = true;
      const pages = new Set([await browse.open(name)]);
      const close = async () => {
        if (entry.users === 1) return stopShared(entry);
        await Promise.all([...pages].map(closeTab));
        reusable = await filesClosed(path, savedFolders);
      };
      let closing: Promise<void> | undefined;
      return {
        browse,
        pages,
        newPage: (beside) => browse.open(name, beside),
        path,
        closed: () => (closing ??= close()),
        leave,
      };
    } catch (error) {
      await leave();
      throw error;
    }
  };

  const openWindow = async (fill: (path: string) => Promise<void>): Promise<Host> => {
    const directory = await browseDirectory(options.profileRoot);
    try {
      const path = join(directory, "Default");
      await fill(path);
      const browse = await startBrowse({
        executablePath: options.executablePath,
        directory,
        profiles: [],
        window: true,
      });
      return {
        browse,
        pages: new Set([browse.first]),
        newPage: (beside) => browse.open("Default", beside),
        path,
        closed: () => browse.root.close(),
        async leave() {
          await browse.root.close().catch(() => undefined);
          await removeDirectory(directory);
        },
      };
    } catch (error) {
      await removeDirectory(directory);
      throw error;
    }
  };

  const open = (key: string, sites: readonly string[], store: Store, person = false) =>
    lanes.run(key, async () => {
      if (closed || members.has(key)) throw new Error("Unavailable profile");
      const loading = Promise.all([store.load(key), store.loadCache(key)]);
      loading.catch(() => undefined);
      const proxy = await startProxy();
      let host: Host | undefined;
      try {
        const fill = async (path: string) => {
          const [state, cache] = await loading;
          await prepareProfile(path, proxy.server, options.publicViewer);
          if (state) await restoreFiles(path, state.nativeFiles);
          await restoreCache(path, cache);
        };
        host = await (person && viewerWindow ? openWindow : openShared)(fill);
        const [state] = await loading;
        if (state?.browserMajor && state.browserMajor > host.browse.major)
          throw new Error("Browser downgrade refused");
        const page = requireOpenPage(host);
        await proxy.verify(page);
        await setCookies(page, state?.cookies ?? []);
        members.set(key, {
          ...host,
          proxy,
          sites,
          store,
          storage: state?.origins ?? [],
          tabs: new Map(),
          unused: page,
          limited: false,
          closing: false,
        });
        return host.browse.root;
      } catch (error) {
        await host?.closed().catch(() => undefined);
        await host?.leave();
        proxy.close();
        throw error;
      }
    });

  // external: The proxy cannot tell which tab asks, so limits must be in place before it opens up for one of them.
  const applyAccess = async (member: Member) => {
    if (member.closing) return;
    const access = new Map<Page, OriginPolicy>();
    for (const [page, tab] of member.tabs) if (!page.isClosed()) access.set(page, tab.access);
    const policies = new Map<string, OriginPolicy>(
      [...access.values()].map((policy) => [String(policy), policy]),
    );
    const limited = policies.size > 1;
    if (limited) await limitTabs(access);
    member.proxy.allow([...policies.values()]);
    const page = openPage(member);
    if (!limited && member.limited && page) await liftLimits(page);
    if (page) member.limited = limited;
  };
  const forgetTab = (key: string, member: Member, page: Page) => {
    member.pages.delete(page);
    if (member.tabs.delete(page))
      void lanes.run(key, () => applyAccess(member)).catch(() => undefined);
  };
  const prepare = async (
    key: string,
    member: Member,
    page: Page,
    tab: OpenTab,
    { person = false, onPopup }: PageOptions,
  ) => {
    if (member.closing) throw new Error("Closing profile");
    member.tabs.set(page, tab);
    page.once("close", () => forgetTab(key, member, page));
    if (member.limited || !tab.owner) await applyAccess(member);
    restrict(page, tab.access);
    if (person) {
      viewerPages.add(page);
      await page.addInitScript(singleTabLinks);
    }
    page.on("popup", (popup) => {
      const owner = tab.owner ?? page;
      const popups = [...member.tabs.values()].filter((other) => other.owner === owner);
      // external: While tabs have different access, a popup's first request fails until it is known whose it is.
      const waiting = () => member.limited && popup.url() === blockedPage;
      // external: The first page of a popup loads before Playwright reports it, so only the proxy has checked it.
      const unexpected =
        !waiting() && popup.url() !== "about:blank" && !allowed(popup.url(), tab.access);
      if (unexpected || member.closing || popups.length >= maxPopups) return dropPage(popup);
      member.pages.add(popup);
      const show = async () => {
        await lanes.run(key, () =>
          prepare(key, member, popup, { ...tab, owner }, { person, onPopup }),
        );
        if (waiting()) {
          if (!allowed(await refusedAddress(popup), tab.access)) return dropPage(popup);
          await popup.reload({ waitUntil: "commit", timeout: popupMs });
        }
        onPopup?.(popup);
      };
      void show().catch(() => dropPage(popup));
    });
    return securePage(page, tab.access, member.browse.identity);
  };
  const page = (key: string, { sites, person = false, onPopup }: PageOptions = {}) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      if (!member || member.closing) throw new Error("Invalid browser lease");
      const page = member.unused ?? (await member.newPage(requireOpenPage(member)));
      member.unused = undefined;
      member.pages.add(page);
      if (sites) member.sites = sites;
      const access = person && options.publicViewer ? anyPublicSite : member.sites;
      try {
        return await prepare(key, member, page, { access }, { person, onPopup });
      } catch (error) {
        await closeTab(page);
        throw error;
      }
    });
  const closePage = (key: string, page: Page) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      if (!member || member.closing) return;
      await readStorage(member, page);
      const popups = [...member.tabs].filter(([, { owner }]) => owner === page);
      await Promise.all([page, ...popups.map(([popup]) => popup)].map(closeTab));
    });

  const readStorage = async (member: Member, page: Page) => {
    if (page.isClosed()) return;
    const origin = parseUrl(page.url())?.origin ?? "";
    if (!allowsOrigin(member.sites, origin)) return;
    const items = await bounded(
      page.evaluate(() =>
        Object.entries(window.localStorage).map(([name, value]) => ({ name, value })),
      ),
      1000,
    ).catch(() => undefined);
    if (!items) return;
    const size = items.reduce((sum, { name, value }) => sum + name.length + value.length, 0);
    member.storage = [
      ...member.storage.filter((saved) => saved.origin !== origin),
      ...(size > storageBytes ? [] : [{ origin, localStorage: items }]),
    ];
  };

  const save = async (key: string, member: Member) => {
    let step: Parameters<typeof reportSave>[0] = "cookies";
    try {
      const cookies = await readCookies(requireOpenPage(member));
      for (const page of member.pages) await readStorage(member, page);
      step = "files";
      await member.closed();
      const nativeFiles = await captureFiles(member.path);
      step = "snapshot";
      await member.store.save(key, {
        cookies,
        origins: member.storage,
        nativeFiles,
        browserMajor: member.browse.major,
      });
    } catch (error) {
      reportSave(step, error);
      throw new Error("Could not save browser profile", { cause: error });
    }
  };
  const release = (key: string, saving: boolean) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      if (!member) return undefined;
      member.closing = true;
      try {
        const popups = [...member.tabs].filter(([, { owner }]) => owner);
        await Promise.all(popups.map(([popup]) => closeTab(popup)));
        if (saving) await save(key, member);
        await member
          .closed()
          .then(() => captureCache(member.path))
          .then((files) => member.store.saveCache(key, files))
          .catch(() => undefined);
        return "saved" as const;
      } finally {
        members.delete(key);
        await member.closed().catch(() => undefined);
        member.proxy.close();
        await member.leave();
      }
    });

  const whileOpen = <T>(key: string, run: (member: Member, page: Page) => Promise<T>) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      const page = member && openPage(member);
      return page ? run(member, page) : undefined;
    });

  return {
    separateWindow: viewerWindow,
    open,
    page,
    closePage,
    release,
    session: (key: string) =>
      whileOpen(key, async ({ browse }, page) => ({
        cookies: await readCookies(page),
        browserMajor: browse.major,
      })),
    storage: (key: string) =>
      whileOpen(key, async (member) => {
        for (const page of member.pages) await readStorage(member, page);
        return member.storage;
      }),
    setCookies: (key: string, cookies: State["cookies"]) =>
      whileOpen(key, async (_member, page) => {
        await setCookies(page, cookies);
        return true;
      }),
    async forget(matches: (key: string) => boolean) {
      await Promise.allSettled(
        [...members.keys()].filter(matches).map((key) => release(key, false)),
      );
    },
    async close() {
      closed = true;
      await Promise.allSettled(
        [...new Set([...lanes.keys(), ...members.keys()])].map((key) => release(key, false)),
      );
    },
  };
};
