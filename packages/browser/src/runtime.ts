import { parseUrl } from "./url.ts";
import { captureExtension, type CaptureExtension } from "./capture-extension.ts";
import { randomUUID } from "node:crypto";
import { checkpoint, hydrate } from "./checkpoint.ts";
import { focusWindow, partitionName, partitionDriver, type PartitionDriver } from "./partitions.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { keepHttpCache } from "./http-cache.ts";
import { captureCache, captureFiles, httpCacheBytes, type State, type snapshots } from "./state.ts";
import {
  allowsOrigin,
  allowsDestination,
  publicSignIn,
  wildcardOrigin,
  type OriginPolicy,
} from "./policy.ts";
import { startProxy } from "./proxy.ts";

export class NativeWindowUnavailable extends Error {}

interface RuntimeOptions {
  publicViewer?: boolean;
  executablePath: string;
  profileRoot: string;
  maxContexts: number;
  partitionProxies?: boolean;
}

const extensions = new WeakMap<BrowserContext, CaptureExtension>();
export const viewerExtension = (page: Page) => extensions.get(page.context());

const launch = async (
  { executablePath, profileRoot }: RuntimeOptions,
  proxy: string,
  table?: string,
  native = false,
  video = false,
) => {
  await mkdir(profileRoot, { recursive: true, mode: 0o700 });
  const profile = await mkdtemp(join(profileRoot, "browse-"));
  const removeProfile = () => rm(profile, { recursive: true, force: true, maxRetries: 3 });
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
    const extension = video && !native ? await captureExtension(profile) : undefined;
    const root = await chromium.launchPersistentContext(profile, {
      executablePath,
      chromiumSandbox: true,
      headless: !native && process.platform !== "linux",
      ...(native ? { viewport: null } : {}),
      handleSIGINT: false,
      handleSIGTERM: false,
      env: {
        HOME: profile,
        PATH: process.env.PATH,
        LANG: "en_US.UTF-8",
        MALLEABLE_CONFIG: join(profile, "config.json"),
      },
      proxy: { server: proxy, bypass: "<-loopback>" },
      serviceWorkers: "block",
      acceptDownloads: false,
      ignoreDefaultArgs: [
        ...(extension?.ignoreDefaultArgs ?? []),
        "--disable-popup-blocking",
        "--disable-ipc-flooding-protection",
        "--enable-unsafe-swiftshader",
      ],
      args: [
        ...(extension?.args ?? []),
        ...(native
          ? [
              "--executor-viewer-windows",
              "--malleable-shell-bundled-dir=" + join(profile, "empty-shell"),
            ]
          : []),
        ...(table ? ["--executor-partition-proxies=" + table] : []),
        ...(process.platform === "linux" ? ["--ozone-platform=headless", "--disable-gpu"] : []),
        "--squishy-no-sidecar",
        "--executor-disable-agent-server",
        "--enable-features=WebMCP",
        // external: Chromium otherwise pipelines compositor stages, adding a frame of delay to screencasts.
        ...(native ? [] : ["--run-all-compositor-stages-before-draw"]),
        "--disk-cache-size=" + httpCacheBytes,
        "--disable-quic",
        "--dns-prefetch-disable",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    });
    const browser = root.browser();
    if (!browser) {
      await root.close();
      throw new Error("Missing browser connection");
    }
    if (extension) extensions.set(root, extension);
    return { browser, root, profile, removeProfile };
  } catch (error) {
    await removeProfile();
    throw error;
  }
};

const allowed = (origins: OriginPolicy, address: string) => {
  const url = parseUrl(address);
  return (
    !!url &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    allowsDestination(origins, url.origin)
  );
};

const closePage = (page: Page) => void page.close().catch(() => undefined);

const framedPages = new WeakSet<Page>();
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
    page.on("popup", closePage);
    page.once("crash", () => closePage(page));
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) blockedDestinations.delete(page);
      if (
        frame === page.mainFrame() &&
        frame.url() !== "about:blank" &&
        !allowed(origins, frame.url())
      )
        closePage(page);
    });
  };
  if ("pages" in context) context.on("page", watch);
  else watch(context);
  await context.route(/.*/, async (route) => {
    const request = route.request();
    if (!allowed(origins, request.url())) {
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
    if (request.isNavigationRequest()) {
      try {
        const frame = request.frame();
        const page = frame.page();
        if ((frame !== page.mainFrame() && !framedPages.has(page)) || (await page.opener()))
          return route.abort("blockedbyclient");
      } catch {
        return route.abort("blockedbyclient");
      }
    }
    return route.continue();
  });
  await context.routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    if (
      url.protocol === "wss:" &&
      !url.username &&
      !url.password &&
      allowsDestination(origins, "https://" + url.host)
    ) {
      socket.connectToServer();
    } else {
      void socket.close({ code: 1008 });
    }
  });
  await context.addInitScript(() => {
    Object.defineProperty(window, "open", {
      value: () => null,
      configurable: false,
      writable: false,
    });
    for (const name of [
      "WebTransport",
      "WebSocketStream",
      "RTCPeerConnection",
      "webkitRTCPeerConnection",
      "SharedWorker",
    ]) {
      Object.defineProperty(window, name, {
        value: undefined,
        configurable: false,
        writable: false,
      });
    }
  });
};

const securePage = async (page: Page, frames?: OriginPolicy) => {
  if (frames) framedPages.add(page);
  const context = page.context();
  const sources = frames === publicSignIn ? "https:" : (frames?.join(" ") ?? "'none'");
  const policy = {
    name: "Content-Security-Policy",
    value: `sandbox allow-scripts allow-same-origin allow-forms; worker-src 'self' blob:; object-src 'none'; frame-src ${sources}; connect-src https: wss: blob:; form-action https:`,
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
        frames &&
        mainFrame &&
        event.frameId === mainFrame &&
        [301, 302, 303, 307, 308].includes(responseStatusCode)
      ) {
        const location = responseHeaders.find((header) => header.name.toLowerCase() === "location");
        const destination = location && parseUrl(location.value, event.request.url);
        if (
          destination &&
          !allowed(frames, destination.href) &&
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
    const { userAgent } = await session.send("Browser.getVersion");
    await session.send("Network.setUserAgentOverride", {
      userAgent: userAgent.replace("HeadlessChrome/", "Chrome/"),
    });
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
  path: string;
  contextId: string;
  key: string;
  store: Store;
  attached: boolean;
  dirty: boolean;
  previousFiles: NonNullable<State["nativeFiles"]>;
  page?: Page | undefined;
}
interface Group {
  publicViewer: boolean;
  native: boolean;
  root: BrowserContext;
  driver: PartitionDriver;
  members: Map<string, Member>;
  discarded: Map<string, Member>;
  removeProfile: () => Promise<void>;
  unused: string[];
  proxies: Map<string, Awaited<ReturnType<typeof startProxy>>>;
  major: number;
}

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
  const start = async (sites: OriginPolicy, native: boolean, video: boolean): Promise<Group> => {
    const partitions = shared && !native;
    const proxies = new Map<string, Awaited<ReturnType<typeof startProxy>>>();
    const close = () => {
      for (const proxy of proxies.values()) proxy.close();
    };
    try {
      const table: string[] = [];
      for (let i = 0; i < (partitions ? options.maxContexts : 1); i++) {
        const id = randomUUID();
        const proxy = await startProxy(partitions ? [] : sites);
        proxies.set(id, proxy);
        table.push(partitionName(id) + ":" + proxy.port);
      }
      if (new Set([...proxies.keys()].map(partitionName)).size !== proxies.size)
        throw new Error("Duplicate partition");
      const first = proxies.values().next().value;
      if (!first) throw new Error("Missing proxy");
      const { root, profile, removeProfile, browser } = await launch(
        options,
        partitions ? "http://127.0.0.1:1" : first.server,
        partitions ? table.join(",") : undefined,
        native,
        video,
      );
      root.once("close", close);
      try {
        const unused = [...proxies.keys()];
        const driver = await partitionDriver(root, profile, partitions ? unused : undefined);
        if (!partitions) await restrict(root, sites);
        const major = Number.parseInt(browser.version(), 10);
        if (!Number.isInteger(major)) throw new Error("Unknown browser version");
        return {
          publicViewer: sites === publicSignIn,
          native,
          root,
          driver,
          major,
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
  const upgrade = async (state: State) => {
    if (state.nativeFiles || !state.origins.length) return state;
    const { root, profile, removeProfile } = await launch(options, "http://127.0.0.1:1");
    try {
      await root.setStorageState(state);
      await root.close();
      return {
        cookies: state.cookies,
        origins: [],
        nativeFiles: await captureFiles(join(profile, "Default")),
      };
    } finally {
      await root.close().catch(() => undefined);
      await removeProfile();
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
          errors.push(error);
        }
      }
      await group.root.close();
      for (const [member, cookies] of saves) {
        try {
          const nativeFiles = await captureFiles(member.path);
          await member.store.save(member.key, {
            cookies,
            origins: [],
            nativeFiles,
            browserMajor: group.major,
          });
        } catch (error) {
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
    native = false,
    video = false,
    signIn?: typeof publicSignIn,
  ) => {
    if (signIn && (!options.publicViewer || shared || !video || native))
      throw new Error("Public browsing requires an isolated local viewer");
    const sites = [...new Set(origins)].sort();
    if (
      !sites.length ||
      sites.some((origin) => {
        const url = new URL(origin);
        return (
          url.protocol !== "https:" ||
          url.origin !== origin ||
          url.port !== "" ||
          (!/^[a-z0-9.-]+$/u.test(url.hostname) && !wildcardOrigin(origin))
        );
      })
    )
      throw new Error("Expected HTTPS origins on port 443");
    const permissions = JSON.stringify(sites);
    const groupId = native || signIn || (watcherEnabled && !shared) ? key : permissions;
    return serial(groupId, async () => {
      if (native && [...groups.values()].some((group) => group.members.has(key)))
        throw new NativeWindowUnavailable();
      const policy =
        shared && !native
          ? ([...groups].find(([, g]) => g.members.has(key))?.[0] ??
            [...groups].find(([, g]) => !g.native && g.unused.length > 0)?.[0] ??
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
          start(signIn ?? sites, native, video),
          load(),
        ]);
        if (launched.status === "rejected") throw launched.reason;
        group = launched.value;
        restored = loaded;
        groups.set(policy, group);
      }
      try {
        if (restored?.status === "rejected") throw restored.reason;
        if (group.publicViewer !== !!signIn) throw new Error("Changed browser access");
        let member = group.members.get(key);
        if (!member) {
          if (group.members.size >= options.maxContexts) throw new Error("Capacity");
          const [state, cache] = restored ? restored.value : await load();
          if (state?.origins.some(({ origin }) => !allowsOrigin(sites, origin)))
            throw new Error("Unexpected storage origin");
          if (state?.browserMajor && state.browserMajor > group.major)
            throw new Error("Browser downgrade refused");
          const partition = await group.driver.create(
            state ? await upgrade(state) : undefined,
            cache,
          );
          if (shared && !native) {
            const proxy = group.proxies.get(partition.contextId);
            if (!proxy) throw new Error("Unassigned partition");
            const blank = await group.driver.page(partition.contextId);
            try {
              await proxy.activate(blank, sites);
            } finally {
              await blank.close();
            }
          }
          if (state?.nativeFiles && state.origins.length)
            await hydrate(group.driver, partition.contextId, state.origins);
          const previousFiles =
            shared && !native
              ? (state?.nativeFiles?.filter(
                  (f) => f.path.startsWith("File System/") || f.path.startsWith("WebStorage/"),
                ) ?? [])
              : [];
          member = {
            ...partition,
            sites,
            key,
            store,
            previousFiles,
            dirty: false,
            attached: true,
          };
          group.members.set(key, member);
        }
        if (JSON.stringify(member.sites) !== permissions) throw new Error("Changed profile policy");
        member.attached = true;
        bindings.set(key, policy);
        return group.root;
      } catch (error) {
        if (!group.members.size) await stop(policy, group);
        throw error;
      }
    });
  };
  const page = async (key: string, nativeOrigin?: string, declared = false, viewer = false) => {
    const policy = bindings.get(key);
    if (!policy) throw new Error("Missing browser profile");
    return serial(policy, async () => {
      const group = groups.get(policy);
      const member = group?.members.get(key);
      if (!group || !member?.attached || member.page) throw new Error("Invalid browser lease");
      if (group.publicViewer && (!viewer || !declared))
        throw new Error("Interactive viewer required");
      if (!!nativeOrigin !== group.native) throw new Error("Unexpected browser mode");
      member.page = await group.driver.page(member.contextId, group.native);
      if (nativeOrigin) {
        const selected = member.page;
        const root = group.root;
        root.on("page", closePage);
        await root.route(/.*/, (route) => {
          const request = route.request();
          try {
            if (
              request.frame().page() === selected &&
              (!request.isNavigationRequest() ||
                (request.frame() === selected.mainFrame() &&
                  parseUrl(request.url())?.origin === nativeOrigin))
            )
              return route.fallback();
          } catch {}
          return route.abort("blockedbyclient");
        });
        selected.on("framenavigated", (frame) => {
          if (frame === selected.mainFrame() && parseUrl(frame.url())?.origin !== nativeOrigin)
            closePage(selected);
        });
        const others = root.pages().filter((p) => p !== selected);
        if (others.some((p) => p.url() !== "about:blank"))
          throw new Error("Unexpected startup tab");
        await focusWindow(selected);
        if (!group.driver.viewer) for (const blank of others) await blank.close();
      } else if (shared) await restrict(member.page, member.sites);
      if (declared && viewer && !nativeOrigin) {
        viewerPages.add(member.page);
        await member.page.addInitScript(singleTabLinks);
      }
      const secured = await securePage(
        member.page,
        group.publicViewer ? publicSignIn : declared ? member.sites : undefined,
      );
      await keepHttpCache(secured);
      return secured;
    });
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
      if (member.page && !member.page.isClosed()) await member.page.close().catch(() => undefined);
      delete member.page;
      if (!member.dirty) {
        group.members.delete(key);
        group.discarded.set(key, member);
      }
      if (![...group.members.values()].some((m) => m.attached)) await stop(policy, group);
      else if (shared && save) {
        const state = await checkpoint(group.driver, member);
        const nativeFiles = [...member.previousFiles, ...(state.nativeFiles ?? [])];
        await member.store.save(key, { ...state, nativeFiles, browserMajor: group.major }, true);
      } else if (save) return "pending" as const;
      return "saved" as const;
    });
  };
  return {
    open,
    page,
    release,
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
            await member.page?.close().catch(() => undefined);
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
