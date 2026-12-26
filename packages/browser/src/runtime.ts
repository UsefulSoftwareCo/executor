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
import { turns } from "./turns.ts";
import { parseUrl } from "./url.ts";
import type { Identity } from "./user-agent.ts";

interface RuntimeOptions {
  publicViewer?: boolean;
  executablePath: string;
  profileRoot: string;
  maxContexts: number;
}

const closePage = (page: Page) => void page.close().catch(() => undefined);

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
  page.once("crash", () => closePage(page));
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    blockedDestinations.delete(page);
    if (frame.url() !== "about:blank" && !allowed(frame.url(), origins)) closePage(page);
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
          .catch(() => closePage(page));
      if (!responseHeaders || !responseStatusCode) {
        if (event.responseErrorReason) return refuse("BlockedByClient");
        if (allowed(request.url, frames))
          return void session
            .send("Fetch.continueRequest", { requestId })
            .catch(() => closePage(page));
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
      void resume.catch(() => closePage(page));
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
    closePage(page);
    throw error;
  }
};

type Store = ReturnType<typeof snapshots>;
interface Host {
  browse: Browse;
  page: Page;
  path: string;
  closed: () => Promise<void>;
  leave: () => Promise<void>;
}
interface Member extends Host {
  proxy: Awaited<ReturnType<typeof startProxy>>;
  sites: readonly string[];
  access: OriginPolicy;
  store: Store;
  storage: State["origins"];
  leased: boolean;
  closing: boolean;
  popups: Set<Page>;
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
const maxPopups = 4;

// external: Playwright and schema messages can quote cookies or page data, so only their type is logged.
const reportSave = (step: "cookies" | "files" | "snapshot", error: unknown) => {
  const { name = "Error", code } = error as Partial<NodeJS.ErrnoException>;
  const cause = error instanceof SnapshotError ? error.message : [name, code].join(" ").trim();
  console.error(`Browser profile save failed (${step}): ${cause}`);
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
        video: !viewerWindow,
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
      const page = await browse.open(name);
      const close = async () => {
        if (entry.users === 1) return stopShared(entry);
        await bounded(page.close(), 2000).catch(() => undefined);
        reusable = await filesClosed(path, savedFolders);
      };
      let closing: Promise<void> | undefined;
      return { browse, page, path, closed: () => (closing ??= close()), leave };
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
        video: true,
      });
      return {
        browse,
        page: browse.first,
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

  const open = (
    key: string,
    origins: readonly string[],
    store: Store,
    viewerAccess?: typeof anyPublicSite,
  ) =>
    lanes.run(key, async () => {
      if (viewerAccess && !options.publicViewer)
        throw new Error("Public browsing requires a local viewer");
      if (closed || members.has(key)) throw new Error("Unavailable profile");
      const sites = [...new Set(origins)].sort();
      const access = viewerAccess ?? sites;
      const loading = Promise.all([store.load(key), store.loadCache(key)]);
      loading.catch(() => undefined);
      const proxy = await startProxy(access);
      let host: Host | undefined;
      try {
        const fill = async (path: string) => {
          const [state, cache] = await loading;
          await prepareProfile(path, proxy.server);
          if (state) await restoreFiles(path, state.nativeFiles);
          await restoreCache(path, cache);
        };
        host = await (viewerAccess && viewerWindow ? openWindow : openShared)(fill);
        const [state] = await loading;
        if (state?.browserMajor && state.browserMajor > host.browse.major)
          throw new Error("Browser downgrade refused");
        await proxy.verify(host.page);
        await setCookies(host.page, state?.cookies ?? []);
        members.set(key, {
          ...host,
          proxy,
          sites,
          access,
          store,
          storage: state?.origins ?? [],
          leased: false,
          closing: false,
          popups: new Set(),
        });
        return host.browse.root;
      } catch (error) {
        await host?.closed().catch(() => undefined);
        await host?.leave();
        proxy.close();
        throw error;
      }
    });

  const prepare = async (
    member: Member,
    page: Page,
    viewer: boolean,
    onPopup?: (popup: Page) => void,
  ) => {
    restrict(page, member.access);
    if (viewer) {
      viewerPages.add(page);
      await page.addInitScript(singleTabLinks);
    }
    page.on("popup", (popup) => {
      const { popups } = member;
      // external: The first page of a popup loads before Playwright reports it, so only the proxy has checked it.
      const unexpected = popup.url() !== "about:blank" && !allowed(popup.url(), member.access);
      if (unexpected || member.closing || popups.size >= maxPopups) return closePage(popup);
      popups.add(popup);
      popup.once("close", () => popups.delete(popup));
      void prepare(member, popup, viewer, onPopup).then(onPopup, () => closePage(popup));
    });
    return securePage(page, member.access, member.browse.identity);
  };
  const page = (key: string, viewer = false, onPopup?: (popup: Page) => void) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      if (!member || member.leased) throw new Error("Invalid browser lease");
      if (member.access === anyPublicSite && !viewer)
        throw new Error("Interactive viewer required");
      member.leased = true;
      return prepare(member, member.page, viewer, onPopup);
    });

  const readStorage = async (member: Member) => {
    const { page } = member;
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
      const cookies = await readCookies(member.page);
      await readStorage(member);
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
        await Promise.all([...member.popups].map((popup) => popup.close().catch(() => undefined)));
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

  const whileOpen = <T>(key: string, run: (member: Member) => Promise<T>) =>
    lanes.run(key, async () => {
      const member = members.get(key);
      return member && !member.page.isClosed() ? run(member) : undefined;
    });

  return {
    open,
    page,
    release,
    session: (key: string) =>
      whileOpen(key, async ({ page, browse }) => ({
        cookies: await readCookies(page),
        browserMajor: browse.major,
      })),
    storage: (key: string) =>
      whileOpen(key, async (member) => {
        await readStorage(member);
        return member.storage;
      }),
    setCookies: (key: string, cookies: State["cookies"]) =>
      whileOpen(key, async ({ page }) => {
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
