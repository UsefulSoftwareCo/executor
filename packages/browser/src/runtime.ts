import { imageHandler } from "./images.ts";
import { randomUUID } from "node:crypto";
import { checkpoint, hydrate } from "./checkpoint.ts";
import { partitionName, partitionDriver, type PartitionDriver } from "./partitions.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { captureFiles, type State, type snapshots } from "./state.ts";
import { recaptchaFrames, recaptchaOrigin, recaptchaRequest, recaptchaSites } from "./recaptcha.ts";
import { startProxy } from "./proxy.ts";

interface RuntimeOptions {
  recaptchaOrigins?: string | undefined;
  executablePath: string;
  profileRoot: string;
  maxContexts: number;
  partitionProxies?: boolean;
}

const launch = async (
  { executablePath, profileRoot }: RuntimeOptions,
  proxy: string,
  table?: string,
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
    const root = await chromium.launchPersistentContext(profile, {
      executablePath,
      chromiumSandbox: true,
      headless: process.platform !== "linux",
      handleSIGINT: false,
      handleSIGTERM: false,
      env: { HOME: profile, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
      proxy: { server: proxy, bypass: "<-loopback>" },
      serviceWorkers: "block",
      acceptDownloads: false,
      ignoreDefaultArgs: [
        "--disable-popup-blocking",
        "--disable-ipc-flooding-protection",
        "--enable-unsafe-swiftshader",
      ],
      args: [
        ...(table ? ["--executor-partition-proxies=" + table] : []),
        ...(process.platform === "linux" ? ["--ozone-platform=headless", "--disable-gpu"] : []),
        "--squishy-no-sidecar",
        "--executor-disable-agent-server",
        "--enable-features=WebMCP",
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
    return { browser, root, profile, removeProfile };
  } catch (error) {
    await removeProfile();
    throw error;
  }
};

const allowed = (origins: ReadonlySet<string>, address: string) => {
  const url = URL.parse(address);
  return (
    !!url && url.protocol === "https:" && !url.username && !url.password && origins.has(url.origin)
  );
};

const closePage = (page: Page) => void page.close().catch(() => undefined);

const challenges = new WeakMap<Page, string>();

const challengeRequest = (request: import("playwright").Request) => {
  const navigation = request.isNavigationRequest();
  if (!recaptchaRequest(request.url(), navigation)) return false;
  try {
    const frame = request.frame();
    const page = frame.page();
    const origin = challenges.get(page);
    return (
      !!origin &&
      URL.parse(page.url())?.origin === origin &&
      (!navigation || frame !== page.mainFrame())
    );
  } catch {
    return false;
  }
};

const restrict = async (
  context: BrowserContext | Page,
  origins: ReadonlySet<string>,
  realtime: boolean,
  images: readonly string[],
) => {
  const image = imageHandler(images);
  const watch = (page: Page) => {
    page.on("popup", closePage);
    page.once("crash", () => closePage(page));
    page.on("framenavigated", (frame) => {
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
    const challenge = challengeRequest(request);
    if (!challenge && !allowed(origins, request.url())) return image(route);
    if (request.isNavigationRequest()) {
      try {
        const frame = request.frame();
        const page = frame.page();
        if ((!challenge && frame !== page.mainFrame()) || (await page.opener()))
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
      realtime &&
      url.protocol === "wss:" &&
      !url.username &&
      !url.password &&
      origins.has("https://" + url.host)
    ) {
      socket.connectToServer();
    } else {
      void socket.close({ code: 1008 });
    }
  });
  await context.addInitScript((workers) => {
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
      ...(workers ? [] : ["Worker"]),
      "SharedWorker",
    ]) {
      Object.defineProperty(window, name, {
        value: undefined,
        configurable: false,
        writable: false,
      });
    }
  }, realtime);
};

const sandbox = {
  name: "Content-Security-Policy",
  value:
    "sandbox allow-scripts allow-same-origin allow-forms; worker-src 'none'; object-src 'none'; frame-src 'none'; connect-src https: blob:; form-action https:",
};

const securePage = async (page: Page, realtime: boolean, challenge?: string) => {
  if (challenge) challenges.set(page, challenge);
  const context = page.context();
  const policy = realtime
    ? {
        ...sandbox,
        value: sandbox.value
          .replace("worker-src 'none'", "worker-src 'self' blob:")
          .replace("connect-src https:", "connect-src https: wss:"),
      }
    : sandbox;
  try {
    const session = await context.newCDPSession(page);
    session.on("Fetch.requestPaused", (event) => {
      const { requestId, responseHeaders, responseStatusCode } = event;
      if (!responseHeaders || !responseStatusCode) {
        void session
          .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          .catch(() => closePage(page));
        return;
      }
      const resume = session.send("Fetch.continueResponse", {
        requestId,
        responseCode: responseStatusCode,
        responseHeaders: [
          ...responseHeaders,
          challenge && URL.parse(event.request.url)?.origin === challenge
            ? { ...policy, value: policy.value.replace("frame-src 'none'", recaptchaFrames) }
            : policy,
        ],
      });
      void resume.catch(() => closePage(page));
    });
    if (realtime) {
      const { userAgent } = await session.send("Browser.getVersion");
      await session.send("Network.setUserAgentOverride", {
        userAgent: userAgent.replace("HeadlessChrome/", "Chrome/"),
      });
    }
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
  images: readonly string[];
  realtime: boolean;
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
  root: BrowserContext;
  driver: PartitionDriver;
  members: Map<string, Member>;
  removeProfile: () => Promise<void>;
  unused: string[];
  proxies: Map<string, Awaited<ReturnType<typeof startProxy>>>;
  major: number;
}

export const createRuntime = (options: RuntimeOptions) => {
  // The CONNECT proxy sees only hosts. The page route enforces paths and viewer ownership.
  const proxySites = (sites: string[]) =>
    sites.some((site) => recaptchaOrigin(site, options.recaptchaOrigins))
      ? [...sites, ...recaptchaSites]
      : sites;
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
  const start = async (
    sites: string[],
    realtime: boolean,
    images: readonly string[],
  ): Promise<Group> => {
    const proxies = new Map<string, Awaited<ReturnType<typeof startProxy>>>();
    const close = () => {
      for (const proxy of proxies.values()) proxy.close();
    };
    try {
      const table: string[] = [];
      for (let i = 0; i < (shared ? options.maxContexts : 1); i++) {
        const id = randomUUID();
        const proxy = await startProxy(shared ? [] : proxySites(sites));
        proxies.set(id, proxy);
        table.push(partitionName(id) + ":" + proxy.port);
      }
      if (new Set([...proxies.keys()].map(partitionName)).size !== proxies.size)
        throw new Error("Duplicate partition");
      const first = proxies.values().next().value;
      if (!first) throw new Error("Missing proxy");
      const { root, profile, removeProfile, browser } = await launch(
        options,
        shared ? "http://127.0.0.1:1" : first.server,
        shared ? table.join(",") : undefined,
      );
      root.once("close", close);
      try {
        const unused = [...proxies.keys()];
        const driver = await partitionDriver(root, profile, shared ? unused : undefined);
        if (!shared) await restrict(root, new Set(sites), realtime, images);
        const major = Number.parseInt(browser.version(), 10);
        if (!Number.isInteger(major)) throw new Error("Unknown browser version");
        return { root, driver, major, removeProfile, proxies, unused, members: new Map() };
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
      if (errors.length) throw new AggregateError(errors, "Could not save browser partitions");
    } finally {
      await group.removeProfile();
    }
  };
  const open = async (
    key: string,
    origins: readonly string[],
    store: Store,
    realtime = false,
    images: readonly string[] = [],
  ) => {
    const sites = [...new Set(origins)].sort();
    if (
      !sites.length ||
      sites.some((origin) => {
        const url = new URL(origin);
        return url.protocol !== "https:" || url.origin !== origin || url.port !== "";
      })
    )
      throw new Error("Expected exact HTTPS origins on port 443");
    const permissions = JSON.stringify([sites, realtime, images]);
    return serial(permissions, async () => {
      const policy = shared
        ? ([...groups].find(([, g]) => g.members.has(key))?.[0] ??
          [...groups].find(([, g]) => g.unused.length > 0)?.[0] ??
          randomUUID())
        : permissions;
      if (closed || bindings.has(key)) throw new Error("Unavailable profile");
      let group = groups.get(policy);
      if (group?.root.isClosed()) {
        for (const id of group.members.keys()) bindings.delete(id);
        groups.delete(policy);
        await group.removeProfile();
        group = undefined;
      }
      if (!group) {
        group = await start(sites, realtime, images);
        groups.set(policy, group);
      }
      try {
        let member = group.members.get(key);
        if (!member) {
          if (group.members.size >= options.maxContexts) throw new Error("Capacity");
          const state = await store.load(key);
          if (state?.origins.some(({ origin }) => !sites.includes(origin)))
            throw new Error("Unexpected storage origin");
          if (state?.browserMajor && state.browserMajor > group.major)
            throw new Error("Browser downgrade refused");
          const partition = await group.driver.create(state ? await upgrade(state) : undefined);
          if (shared) {
            const proxy = group.proxies.get(partition.contextId);
            if (!proxy) throw new Error("Unassigned partition");
            const blank = await group.driver.page(partition.contextId);
            try {
              await proxy.activate(blank, proxySites(sites));
            } finally {
              await blank.close();
            }
          }
          if (state?.nativeFiles && state.origins.length)
            await hydrate(group.driver, partition.contextId, state.origins);
          const previousFiles = shared
            ? (state?.nativeFiles?.filter(
                (f) => f.path.startsWith("File System/") || f.path.startsWith("WebStorage/"),
              ) ?? [])
            : [];
          member = {
            ...partition,
            sites,
            images,
            realtime,
            key,
            store,
            previousFiles,
            dirty: false,
            attached: true,
          };
          group.members.set(key, member);
        }
        if (JSON.stringify([member.sites, member.realtime, member.images]) !== permissions)
          throw new Error("Changed profile policy");
        member.attached = true;
        bindings.set(key, policy);
        return group.root;
      } catch (error) {
        if (!group.members.size) await stop(policy, group);
        throw error;
      }
    });
  };
  const page = async (key: string, viewerUrl?: string) => {
    const policy = bindings.get(key);
    if (!policy) throw new Error("Missing browser profile");
    return serial(policy, async () => {
      const group = groups.get(policy);
      const member = group?.members.get(key);
      if (!group || !member?.attached || member.page) throw new Error("Invalid browser lease");
      member.page = await group.driver.page(member.contextId);
      if (shared)
        await restrict(member.page, new Set(member.sites), member.realtime, member.images);
      const challenge = recaptchaOrigin(viewerUrl, options.recaptchaOrigins);
      return securePage(
        member.page,
        member.realtime,
        challenge && member.sites.includes(challenge) ? challenge : undefined,
      );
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
      if (!member.dirty) group.members.delete(key);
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
    close: async () => {
      closed = true;
      await Promise.all(locks.values());
      await Promise.all([...groups].map(([policy, group]) => stop(policy, group)));
      bindings.clear();
    },
  };
};
