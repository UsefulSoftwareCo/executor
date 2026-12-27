import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readlink, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { captureExtension, type CaptureExtension } from "./capture-extension.ts";
import { hideWindow, outOfSight } from "./hidden-window.ts";
import { bounded } from "./live-profiles.ts";
import { httpCacheBytes } from "./state.ts";
import { turns } from "./turns.ts";
import { headlessIdentity } from "./user-agent.ts";

const linux = process.platform === "linux";
const launchMs = 30_000;
const hideMs = 10_000;
const showMs = 15_000;
const settleMs = 5000;
const closeMs = 15_000;
const run = promisify(execFile);

const windows = new WeakSet<BrowserContext>();
export const hasWindow = (page: Page) => windows.has(page.context());

const extensions = new WeakMap<BrowserContext, CaptureExtension>();
export const viewerExtension = (page: Page) => extensions.get(page.context());

// external: Playwright 1.63.0 turns these features off, including the one that unloads a profile with its last window.
const playwrightDisables = [
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "DialMediaRouteProvider",
  "GlobalMediaControls",
  "HttpsUpgrades",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "ThirdPartyStoragePartitioning",
  "BlockOriginHeaderModificationOnRedirect",
  "Translate",
  "AutoDeElevate",
  "OptimizationHints",
  "msForceBrowserSignIn",
  "msEdgeUpdateLaunchServicesPreferredVersion",
];
const disableFeatures = (names: readonly string[]) => "--disable-features=" + names.join(",");
const disabled = disableFeatures([
  ...playwrightDisables.filter((name) => name !== "DestroyProfileOnBrowserClose"),
  // external: Chromium otherwise keeps two hidden address bar pages running in every profile.
  "WebUIOmniboxPopup",
  "WebUIOmniboxAimPopup",
]);

const proxySettings = (server: string) => ({
  proxy: { mode: "fixed_servers", server, bypass_list: "<-loopback>" },
});
const noNetwork = proxySettings("http://127.0.0.1:1");

export const prepareProfile = async (directory: string, proxy: string, anyPublicSite = false) => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // external: 3 blocks every download. Playwright denies them only in the browser's first profile.
  const preferences = {
    ...proxySettings(proxy),
    download_restrictions: 3,
    // external: A page's hint to connect early names any host, and extension rules do not see it. 2 ignores hints.
    ...(anyPublicSite ? { net: { network_prediction_options: 2 } } : {}),
  };
  await writeFile(join(directory, "Preferences"), JSON.stringify(preferences), { mode: 0o600 });
};

const trustCloudflare = async (directory: string) => {
  // external: Chromium migrated from ~/.pki to XDG data in M146. An existing legacy DB takes precedence.
  const db = join(directory, ".pki", "nssdb");
  await mkdir(db, { recursive: true, mode: 0o700 });
  await run("/usr/bin/certutil", ["-N", "-d", "sql:" + db, "--empty-password"]);
  await run("/usr/bin/certutil", [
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
};

const openFiles = async (path: string) => {
  const directory = await realpath(path);
  if (!linux) {
    const { stdout } = await run("/usr/sbin/lsof", ["-nPlw", "-Fn", "+D", directory]).catch(
      (error: { code?: unknown; stdout: string }) => {
        // external: lsof exits with 1 both when it finds nothing and when it could not read something.
        if (error.code !== 1) throw error;
        return error;
      },
    );
    const prefix = "n" + directory + "/";
    return stdout
      .split("\n")
      .filter((line) => line.startsWith(prefix))
      .map((line) => line.slice(prefix.length));
  }
  const open: string[] = [];
  for (const id of await readdir("/proc")) {
    if (!/^\d+$/u.test(id)) continue;
    const descriptors = "/proc/" + id + "/fd";
    for (const name of await readdir(descriptors).catch(() => [])) {
      const target = await readlink(join(descriptors, name)).catch(() => "");
      if (target.startsWith(directory + "/") && !target.endsWith(" (deleted)"))
        open.push(target.slice(directory.length + 1));
    }
  }
  return open;
};
// external: Chromium must close a profile's LevelDB files before they are copied, and it reports no event for that.
// It can also keep other files open for good when the profile loaded no page. Then this returns false.
export const filesClosed = async (directory: string, saved: readonly string[]) => {
  const started = Date.now();
  while (true) {
    const open = await openFiles(directory);
    if (!open.length) return true;
    const waited = Date.now() - started;
    const saving = open.some((file) => saved.includes(file.split("/")[0] ?? ""));
    if (waited > settleMs && !saving) return false;
    if (waited > closeMs) throw new Error("Browser profile still open");
    await delay(25);
  }
};

const contextOf = async (page: Page) => {
  const session = await page.context().newCDPSession(page);
  const { targetInfo } = await session.send("Target.getTargetInfo").finally(() => session.detach());
  return targetInfo.browserContextId;
};

type Show = (name: string) => Promise<unknown>;
// external: Browse opens a named profile through its private commands on macOS. Headless Chromium refuses the other way.
const showOnMac = async (browser: Browser): Promise<Show> => {
  const cdp = await browser.newBrowserCDPSession();
  const send = cdp.send.bind(cdp) as (method: string, params: object) => Promise<unknown>;
  const sessionId = "managed";
  await send("Executor.upsertSession", { session: { sessionId, status: "working" } });
  return (profileDir) => send("Executor.createTab", { sessionId, profileDir, url: "about:blank" });
};

interface BrowseOptions {
  readonly executablePath: string;
  readonly directory: string;
  readonly profiles: readonly string[];
  readonly window: boolean;
}

export type Browse = Awaited<ReturnType<typeof startBrowse>>;

export const browseDirectory = async (root: string) => {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return mkdtemp(join(root, "browse-"));
};

export const startBrowse = async ({
  executablePath,
  directory,
  profiles,
  window,
}: BrowseOptions) => {
  if (process.env.BROWSER_CLOUDFLARE_EGRESS === "1") await trustCloudflare(directory);
  if (!window) await prepareProfile(join(directory, "Default"), noNetwork.proxy.server);
  const known = Object.fromEntries(profiles.map((name) => [name, { name }]));
  await writeFile(
    join(directory, "Local State"),
    // external: Browse on macOS opens only profiles that were listed when it started.
    JSON.stringify({ ...noNetwork, profile: { info_cache: known } }),
    { mode: 0o600 },
  );
  const { chromium } = await import("playwright-core");
  const headless = !linux && !window;
  const [extension, identity] = await Promise.all([
    captureExtension(directory),
    headless ? headlessIdentity(executablePath) : undefined,
  ]);
  const env = {
    HOME: directory,
    PATH: process.env.PATH,
    LANG: "en_US.UTF-8",
    MALLEABLE_CONFIG: join(directory, "config.json"),
  };
  const args = [
    ...extension.args,
    ...(window ? [outOfSight] : ["--enable-features=WebMCP"]),
    ...(identity ? ["--user-agent=" + identity.userAgent] : []),
    ...(linux ? ["--ozone-platform=headless", "--disable-gpu"] : []),
    disabled,
    "--squishy-no-sidecar",
    "--executor-disable-agent-server",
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
  ];
  const hiding = new AbortController();
  const outcome = window ? hideWindow(directory, hiding.signal) : undefined;
  outcome?.catch(() => undefined);
  try {
    const root = await chromium.launchPersistentContext(directory, {
      executablePath,
      chromiumSandbox: true,
      timeout: launchMs,
      headless,
      handleSIGINT: false,
      handleSIGTERM: false,
      env,
      acceptDownloads: false,
      ignoreDefaultArgs: [
        ...extension.ignoreDefaultArgs,
        disableFeatures(playwrightDisables),
        "--disable-popup-blocking",
        "--disable-ipc-flooding-protection",
        "--enable-unsafe-swiftshader",
      ],
      args,
    });
    root.once("close", () => hiding.abort());
    try {
      const browser = root.browser();
      const first = root.pages().find((page) => page.url() === "about:blank");
      if (!browser || !first) throw new Error("Missing browser connection");
      if (outcome) {
        await bounded(outcome, hideMs);
        windows.add(root);
      }
      extensions.set(root, extension);
      const major = Number.parseInt(browser.version(), 10);
      if (!Number.isInteger(major)) throw new Error("Unknown browser version");
      // external: Chromium passes these arguments to the browser that already uses the directory, then exits.
      const showOnLinux: Show = (name) => {
        const child = spawn(
          executablePath,
          ["--user-data-dir=" + directory, "--profile-directory=" + name, ...args, "about:blank"],
          { env, stdio: "ignore" },
        );
        return new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code) =>
            code ? reject(new Error("Browser profile refused")) : resolve(undefined),
          );
        });
      };
      const seen = new Set([await contextOf(first)]);
      const cdp = await browser.newBrowserCDPSession();
      const blankTabs = async () => {
        const { targetInfos } = await cdp.send("Target.getTargets");
        return targetInfos.filter(
          ({ type, url, openerId }) => type === "page" && url === "about:blank" && !openerId,
        );
      };
      const openings = turns();
      const show = linux ? showOnLinux : await showOnMac(browser);
      return {
        root,
        first,
        major,
        identity,
        open: (name: string, beside?: Page): Promise<Page> =>
          openings.run("open", async () => {
            const known = beside && (await contextOf(beside));
            const ours = (context = "") => (known ? context === known : !seen.has(context));
            const before = new Set((await blankTabs()).map(({ targetId }) => targetId));
            let resolve!: (page: Page) => void;
            const promise = new Promise<Page>((done) => {
              resolve = done;
            });
            const arrived = async (page: Page) => {
              if (page.url() !== "about:blank" || (await page.opener().catch(() => page))) return;
              const context = await contextOf(page).catch(() => undefined);
              if (!context || !ours(context)) return;
              seen.add(context);
              resolve(page);
            };
            root.on("page", arrived);
            try {
              const [page] = await bounded(Promise.all([promise, show(name)]), showMs);
              return page;
            } catch (error) {
              // external: On a busy computer a tab can load long after it opened, and it keeps its profile's files open.
              const late = (await blankTabs()).filter(
                ({ targetId, browserContextId }) => !before.has(targetId) && ours(browserContextId),
              );
              await Promise.all(
                late.map(({ targetId }) => cdp.send("Target.closeTarget", { targetId })),
              );
              throw error;
            } finally {
              root.off("page", arrived);
            }
          }),
      };
    } catch (error) {
      await root.close().catch(() => undefined);
      throw error;
    }
  } catch (error) {
    hiding.abort();
    throw error;
  }
};
