import { parseUrl } from "./url.ts";
import { captureExtension, type CaptureExtension } from "./capture-extension.ts";
import { randomUUID } from "node:crypto";
import { checkpoint, hydrate } from "./checkpoint.ts";
import { partitionName, partitionDriver, type PartitionDriver } from "./partitions.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { keepHttpCache } from "./http-cache.ts";
import { bounded } from "./live-profiles.ts";
import { SnapshotError } from "./packed-files.ts";
import { captureCache, captureFiles, httpCacheBytes, type State, type snapshots } from "./state.ts";
import { allowed, allowsOrigin, publicSignIn, type OriginPolicy } from "./policy.ts";
import { startProxy } from "./proxy.ts";
import { hideWindow, outOfSight } from "./hidden-window.ts";
import { headlessIdentity, type Identity } from "./user-agent.ts";

interface RuntimeOptions {
  publicViewer?: boolean;
  executablePath: string;
  profileRoot: string;
  maxContexts: number;
  partitionProxies?: boolean;
}

const headless = process.platform !== "linux";

const launchMs = 30_000;
const hideMs = 10_000;

const windows = new WeakSet<BrowserContext>();
export const hasWindow = (page: Page) => windows.has(page.context());

const extensions = new WeakMap<BrowserContext, CaptureExtension>();
export const viewerExtension = (page: Page) => extensions.get(page.context());

const launch = async (
  { executablePath, profileRoot }: RuntimeOptions,
  proxy: string,
  table?: string,
  video = false,
  signIn = false,
) => {
  await mkdir(profileRoot, { recursive: true, mode: 0o700 });
  const profile = await mkdtemp(join(profileRoot, "browse-"));
  const removeProfile = () => rm(profile, { recursive: true, force: true, maxRetries: 3 });
  // external: Some sites refuse sign-in from a browser that has no window, whoever is using it.
  const hidden = signIn && process.platform === "darwin";
  const hiding = new AbortController();
  try {
    if (process.env.BROWSER_CLOUDFLARE_EGRESS === "1") {
      // external: Chromium migrated from ~/.pki to XDG data in M146. An existing legacy DB takes precedence.
      const db = join(profile, ".pki", "nssdb");
      await mkdir(db, { recursive: true, mode: 0o700 });
      const certutil = promisify(execFile);
      await certutil("/usr/bin/certutil", ["-N", "-d", "sql:" + db, "--empty-password"]);
      await certutil("/usr/bin/certutil", [
        "-A",
        "-a",
        "-d",
        "sql:" + db,
        "-n",
        "Cloudflare container",
        "-t",
        "C,,",
        "-i",
        "/etc/cloudflare/certs/cloudflare-containers-ca.crt",
      ]);
    }
    const { chromium } = await import("playwright");
    const [extension, identity] = await Promise.all([
      video ? captureExtension(profile) : undefined,
      headless && !hidden ? headlessIdentity(executablePath) : undefined,
    ]);
    const outcome = hidden ? hideWindow(profile, hiding.signal) : undefined;
    outcome?.catch(() => undefined);
    const root = await chromium.launchPersistentContext(profile, {
      executablePath,
      chromiumSandbox: true,
      timeout: launchMs,
      headless: headless && !hidden,
      handleSIGINT: false,
      handleSIGTERM: false,
      env: {
        HOME: profile,
        PATH: process.env.PATH,
        LANG: "en_US.UTF-8",
        MALLEABLE_CONFIG: join(profile, "config.json"),
      },
      proxy: { server: proxy, bypass: "<-loopback>" },
      acceptDownloads: false,
      ignoreDefaultArgs: [
        ...(extension?.ignoreDefaultArgs ?? []),
        "--disable-popup-blocking",
        "--disable-ipc-flooding-protection",
        "--enable-unsafe-swiftshader",
      ],
      args: [
        ...(extension?.args ?? []),
        ...(hidden ? [outOfSight] : []),
        ...(identity ? ["--user-agent=" + identity.userAgent] : []),
        ...(table ? ["--executor-partition-proxies=" + table] : []),
        ...(process.platform === "linux" ? ["--ozone-platform=headless", "--disable-gpu"] : []),
        // external: Chromium has no draw commands for scrollbars.
        "--hide-scrollbars",
        "--squishy-no-sidecar",
        "--executor-disable-agent-server",
        ...(signIn ? [] : ["--enable-features=WebMCP"]),
        // external: Chromium sets navigator.webdriver whenever it is launched with a debugging pipe.
        "--disable-blink-features=AutomationControlled",
        // external: Chromium otherwise pipelines compositor stages, adding a frame of delay for the viewer.
        "--run-all-compositor-stages-before-draw",
        "--disk-cache-size=" + httpCacheBytes,
        "--disable-quic",
        "--dns-prefetch-disable",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        // external: WebRTC otherwise sends UDP straight to any address, past the proxy that enforces allowed hosts.
        "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    });
    const browser = root.browser();
    if (!browser) {
      await root.close();
      throw new Error("Missing browser connection");
    }
    if (outcome) {
      root.once("close", () => hiding.abort());
      try {
        await bounded(outcome, hideMs);
        windows.add(root);
      } catch (error) {
        await root.close();
        throw error;
      }
    }
    if (extension) extensions.set(root, extension);
    return { browser, root, profile, removeProfile, identity };
  } catch (error) {
    hiding.abort();
    await removeProfile();
    throw error;
  }
};

// external: Browse opens a profile's tab in the background, where clicks report positions below the screen.
const activate = async (page: Page, { page: open }: PartitionDriver, contextId: string) => {
  const blanks = page.context().pages();
  // external: Browse quits with its last tab, and any other way to open a spare one shows the hidden window.
  const spare = await open(contextId);
  await Promise.all(
    blanks
      .filter((other) => other !== page && other !== spare && other.url() === "about:blank")
      .map((blank) => blank.close()),
  );
};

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

const restrict = async (context: BrowserContext | Page, origins: OriginPolicy) => {
  const watch = (page: Page) => {
    page.once("crash", () => closePage(page));
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) blockedDestinations.delete(page);
      if (
        frame === page.mainFrame() &&
        frame.url() !== "about:blank" &&
        !allowed(frame.url(), origins)
      )
        closePage(page);
    });
  };
  if ("pages" in context) context.on("page", watch);
  else watch(context);
  await context.route(/.*/, async (route) => {
    const request = route.request();
    if (!allowed(request.url(), origins)) {
      if (request.isNavigationRequest()) {
        try {
          const frame = request.frame();
          if (frame === frame.page().mainFrame() && preserveViewer(frame.page(), request.url()))
            // external: A 204 cancels the navigation without replacing the current document.
            return route.fulfill({ status: 204, headers: { "cache-control": "no-store" } });
        } catch {
          return route.abort("blockedbyclient");
        }
      }
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
};

const securePage = async (page: Page, frames: OriginPolicy, identity?: Identity) => {
  const context = page.context();
  const sources = frames === publicSignIn ? "https:" : frames.join(" ");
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
      const { requestId, responseHeaders, responseStatusCode } = event;
      if (!responseHeaders || !responseStatusCode) {
        void session
          .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          .catch(() => closePage(page));
        return;
      }
      // external: Playwright routes only see the first request of a redirect chain.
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
        ) {
          void session
            .send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
            .catch(() => closePage(page));
          return;
        }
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
      patterns: [{ resourceType: "Document", requestStage: "Response" }],
    });
    return page;
  } catch (error) {
    closePage(page);
    throw error;
  }
};

type Store = ReturnType<typeof snapshots>;
interface Member {
  sites: string[];
  access: OriginPolicy;
  path: string;
  contextId: string;
  key: string;
  store: Store;
  attached: boolean;
  dirty: boolean;
  previousFiles: State["nativeFiles"];
  storage: State["origins"];
  page?: Page | undefined;
  popups: Set<Page>;
}
interface Group {
  publicViewer: boolean;
  root: BrowserContext;
  driver: PartitionDriver;
  members: Map<string, Member>;
  discarded: Map<string, Member>;
  removeProfile: () => Promise<void>;
  unused: string[];
  proxies: Map<string, Awaited<ReturnType<typeof startProxy>>>;
  major: number;
  identity: Identity | undefined;
}

const storageBytes = 2 * 1024 * 1024;
const maxPopups = 4;

// external: Playwright and schema messages can quote cookies or page data, so only their type is logged.
const reportSave = (step: "cookies" | "files" | "snapshot" | "checkpoint", error: unknown) => {
  const { name = "Error", code } = error as Partial<NodeJS.ErrnoException>;
  const cause = error instanceof SnapshotError ? error.message : [name, code].join(" ").trim();
  console.error(`Browser profile save failed (${step}): ${cause}`);
};

export const createRuntime = (options: RuntimeOptions) => {
  const groups = new Map<string, Group>();
  const locks = new Map<string, Promise<void>>();
  const bindings = new Map<string, string>();
  let closed = false;
  const serial = async <T>(groupId: string, run: () => Promise<T>) => {
    const policy = shared ? "organization" : groupId;
    const result = (locks.get(policy) ?? Promise.resolve()).then(run);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    locks.set(policy, tail);
    try {
      return await result;
    } finally {
      if (locks.get(policy) === tail) locks.delete(policy);
    }
  };
  const shared = options.partitionProxies === true;
  const start = async (sites: OriginPolicy, video: boolean): Promise<Group> => {
    const proxies = new Map<string, Awaited<ReturnType<typeof startProxy>>>();
    const close = () => {
      for (const proxy of proxies.values()) proxy.close();
    };
    try {
      const table: string[] = [];
      for (let i = 0; i < (shared ? options.maxContexts : 1); i++) {
        const id = randomUUID();
        const proxy = await startProxy(shared ? [] : sites);
        proxies.set(id, proxy);
        table.push(partitionName(id) + ":" + proxy.port);
      }
      if (new Set([...proxies.keys()].map(partitionName)).size !== proxies.size)
        throw new Error("Duplicate partition");
      const first = proxies.values().next().value;
      if (!first) throw new Error("Missing proxy");
      const { root, profile, removeProfile, browser, identity } = await launch(
        options,
        shared ? "http://127.0.0.1:1" : first.server,
        shared ? table.join(",") : undefined,
        video,
        sites === publicSignIn,
      );
      root.once("close", close);
      try {
        const unused = [...proxies.keys()];
        const driver = await partitionDriver(root, profile, shared ? unused : undefined);
        if (!shared) await restrict(root, sites);
        const major = Number.parseInt(browser.version(), 10);
        if (!Number.isInteger(major)) throw new Error("Unknown browser version");
        return {
          publicViewer: sites === publicSignIn,
          root,
          driver,
          major,
          identity,
          removeProfile,
          proxies,
          unused,
          members: new Map(),
          discarded: new Map(),
        };
      } catch (error) {
        await root.close().catch(() => undefined);
        await removeProfile();
        throw error;
      }
    } catch (error) {
      close();
      throw error;
    }
  };
  const stop = async (policy: string, group: Group) => {
    groups.delete(policy);
    const saves = new Map<Member, State["cookies"]>();
    const errors: unknown[] = [];
    try {
      for (const member of group.members.values()) {
        if (!member.dirty) continue;
        try {
          saves.set(member, await group.driver.cookies(member.contextId));
        } catch (error) {
          reportSave("cookies", error);
          errors.push(error);
        }
      }
      await group.root.close();
      for (const [member, cookies] of saves) {
        let step: "files" | "snapshot" = "files";
        try {
          const nativeFiles = await captureFiles(member.path);
          step = "snapshot";
          await member.store.save(member.key, {
            cookies,
            origins: member.storage,
            nativeFiles,
            browserMajor: group.major,
          });
        } catch (error) {
          reportSave(step, error);
          errors.push(error);
        }
      }
      for (const { key, path, store } of new Map([...group.discarded, ...group.members]).values())
        await captureCache(path)
          .then((files) => store.saveCache(key, files))
          .catch(() => undefined);
      if (errors.length) throw new AggregateError(errors, "Could not save browser partitions");
    } finally {
      await group.removeProfile();
    }
  };
  const open = async (
    key: string,
    origins: readonly string[],
    store: Store,
    watcherEnabled = false,
    video = false,
    signIn?: typeof publicSignIn,
  ) => {
    if (signIn && (!options.publicViewer || !video))
      throw new Error("Public browsing requires a local viewer");
    const sites = [...new Set(origins)].sort();
    const permissions = JSON.stringify(sites);
    const access = signIn ?? sites;
    const groupId = signIn || (watcherEnabled && !shared) ? key : permissions;
    return serial(groupId, async () => {
      const policy = shared
        ? ([...groups].find(([, g]) => g.members.has(key))?.[0] ??
          [...groups].find(([, g]) => g.unused.length > 0)?.[0] ??
          randomUUID())
        : groupId;
      if (closed || bindings.has(key)) throw new Error("Unavailable profile");
      let group = groups.get(policy);
      if (group?.root.isClosed()) {
        for (const id of group.members.keys()) bindings.delete(id);
        groups.delete(policy);
        await group.removeProfile();
        group = undefined;
      }
      const load = () => Promise.all([store.load(key), store.loadCache(key)]);
      let restored: PromiseSettledResult<Awaited<ReturnType<typeof load>>> | undefined;
      if (!group) {
        const [launched, loaded] = await Promise.allSettled([
          start(access, video || groupId !== key),
          load(),
        ]);
        if (launched.status === "rejected") throw launched.reason;
        group = launched.value;
        restored = loaded;
        groups.set(policy, group);
      }
      try {
        if (restored?.status === "rejected") throw restored.reason;
        if (!shared && group.publicViewer !== !!signIn) throw new Error("Changed browser access");
        let member = group.members.get(key);
        if (!member) {
          if (group.members.size >= options.maxContexts) throw new Error("Capacity");
          const [state, cache] = restored ? restored.value : await load();
          if (state?.origins.some(({ origin }) => !allowsOrigin(sites, origin)))
            throw new Error("Unexpected storage origin");
          if (state?.browserMajor && state.browserMajor > group.major)
            throw new Error("Browser downgrade refused");
          const partition = await group.driver.create(state, cache);
          if (shared) {
            const proxy = group.proxies.get(partition.contextId);
            if (!proxy) throw new Error("Unassigned partition");
            const blank = await group.driver.page(partition.contextId);
            try {
              await proxy.verify(blank);
            } finally {
              await blank.close();
            }
          }
          if (
            state?.origins.length &&
            (shared || !state.nativeFiles.some((file) => file.path.startsWith("Local Storage/")))
          )
            await hydrate(group.driver, partition.contextId, state.origins);
          const previousFiles = shared
            ? (state?.nativeFiles.filter(
                (f) => f.path.startsWith("File System/") || f.path.startsWith("WebStorage/"),
              ) ?? [])
            : [];
          member = {
            ...partition,
            sites,
            access,
            key,
            store,
            previousFiles,
            storage: state?.origins ?? [],
            dirty: false,
            attached: true,
            popups: new Set(),
          };
          group.members.set(key, member);
        }
        if (JSON.stringify(member.sites) !== permissions) throw new Error("Changed profile policy");
        member.attached = true;
        member.access = access;
        group.proxies.get(member.contextId)?.allow(access);
        bindings.set(key, policy);
        return group.root;
      } catch (error) {
        if (!group.members.size) await stop(policy, group);
        throw error;
      }
    });
  };
  const prepare = async (
    group: Group,
    member: Member,
    page: Page,
    viewer: boolean,
    onPopup?: (popup: Page) => void,
  ) => {
    if (shared) await restrict(page, member.access);
    if (viewer) {
      viewerPages.add(page);
      await page.addInitScript(singleTabLinks);
    }
    page.on("popup", (popup) => {
      const { popups } = member;
      // external: The first page of a popup loads before Playwright reports it, so only the proxy has checked it.
      const unexpected = popup.url() !== "about:blank" && !allowed(popup.url(), member.access);
      if (unexpected || !member.attached || popups.size >= maxPopups) return closePage(popup);
      popups.add(popup);
      popup.once("close", () => popups.delete(popup));
      void prepare(group, member, popup, viewer, onPopup).then(onPopup, () => closePage(popup));
    });
    const secured = await securePage(page, member.access, group.identity);
    await keepHttpCache(secured);
    return secured;
  };
  const page = async (key: string, viewer = false, onPopup?: (popup: Page) => void) => {
    const policy = bindings.get(key);
    if (!policy) throw new Error("Missing browser profile");
    return serial(policy, async () => {
      const group = groups.get(policy);
      const member = group?.members.get(key);
      if (!group || !member?.attached || member.page) throw new Error("Invalid browser lease");
      if (member.access === publicSignIn && !viewer) throw new Error("Interactive viewer required");
      member.page = await group.driver.page(member.contextId);
      if (windows.has(group.root)) await activate(member.page, group.driver, member.contextId);
      return prepare(group, member, member.page, viewer, onPopup);
    });
  };
  const readStorage = async (member: Member) => {
    const { page: open } = member;
    if (!open || open.isClosed()) return;
    const origin = parseUrl(open.url())?.origin ?? "";
    if (!allowsOrigin(member.sites, origin)) return;
    const items = await bounded(
      open.evaluate(() =>
        Object.entries(window.localStorage).map(([name, value]) => ({ name, value })),
      ),
      1000,
    ).catch(() => undefined);
    const size = items?.reduce((sum, { name, value }) => sum + name.length + value.length, 0);
    if (!items || !size || size > storageBytes) return;
    member.storage = [
      ...member.storage.filter((saved) => saved.origin !== origin),
      { origin, localStorage: items },
    ];
  };
  const release = async (key: string, save: boolean) => {
    const policy = bindings.get(key);
    if (!policy) return;
    return serial(policy, async () => {
      const group = groups.get(policy);
      const member = group?.members.get(key);
      if (!group || !member) return;
      bindings.delete(key);
      member.attached = false;
      member.dirty ||= save;
      if (save) await readStorage(member);
      await Promise.all([...member.popups].map((popup) => popup.close().catch(() => undefined)));
      if (member.page && !member.page.isClosed()) await member.page.close().catch(() => undefined);
      delete member.page;
      group.proxies.get(member.contextId)?.allow([]);
      if (!member.dirty) {
        group.members.delete(key);
        group.discarded.set(key, member);
      }
      if (![...group.members.values()].some((m) => m.attached)) await stop(policy, group);
      else if (shared && save) {
        try {
          const state = await checkpoint(group.driver, member);
          const nativeFiles = [...member.previousFiles, ...state.nativeFiles];
          await member.store.save(key, { ...state, nativeFiles, browserMajor: group.major }, true);
        } catch (error) {
          reportSave("checkpoint", error);
          throw error;
        }
      } else if (save) return "pending" as const;
      return "saved" as const;
    });
  };
  const inOpenBrowser = async <T>(
    key: string,
    run: (group: Group, member: Member) => Promise<T>,
  ): Promise<T | undefined> => {
    const policy = [...groups].find(([, group]) => group.members.has(key))?.[0];
    if (!policy) return undefined;
    return serial(policy, async () => {
      const group = groups.get(policy);
      const member = group?.members.get(key);
      return group && member && !group.root.isClosed() ? run(group, member) : undefined;
    });
  };
  return {
    open,
    page,
    release,
    session: (key: string) =>
      inOpenBrowser(key, async ({ driver, major }, { contextId }) => ({
        cookies: await driver.cookies(contextId),
        browserMajor: major,
      })),
    storage: (key: string) =>
      inOpenBrowser(key, async (_, member) => {
        await readStorage(member);
        return member.storage;
      }),
    setCookies: (key: string, cookies: State["cookies"]) =>
      inOpenBrowser(key, async ({ driver }, { contextId }) => {
        await driver.setCookies(contextId, cookies);
        return true;
      }),
    async forget(matches: (key: string) => boolean) {
      for (const [policy, group] of groups) {
        if (![...group.members.keys()].some(matches)) continue;
        await serial(policy, async () => {
          if (groups.get(policy) !== group) return;
          for (const [key, member] of group.members) {
            if (!matches(key)) continue;
            bindings.delete(key);
            group.members.delete(key);
            group.discarded.delete(key);
            for (const open of [...member.popups, member.page])
              await open?.close().catch(() => undefined);
          }
          if (![...group.members.values()].some((m) => m.attached)) await stop(policy, group);
        });
      }
    },
    close: async () => {
      closed = true;
      await Promise.all(locks.values());
      await Promise.all([...groups].map(([policy, group]) => stop(policy, group)));
      bindings.clear();
    },
  };
};
