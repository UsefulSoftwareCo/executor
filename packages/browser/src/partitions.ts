import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { Schema } from "effect";
import { digest, restoreCache, restoreFiles, type State } from "./state.ts";

const Features = Schema.Struct({ features: Schema.Array(Schema.String) });
const Target = Schema.Struct({ targetId: Schema.String });
const Model = Schema.Struct({
  windows: Schema.Array(
    Schema.Struct({
      tabs: Schema.Array(
        Schema.Struct({ targetId: Schema.String, contextId: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
});
const Cookies = Schema.Struct({
  cookies: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      value: Schema.String,
      domain: Schema.String,
      path: Schema.String,
      expires: Schema.Number,
      secure: Schema.Boolean,
      httpOnly: Schema.Boolean,
      partitioned: Schema.Boolean,
      sameSite: Schema.Literals(["Strict", "Lax", "None", "Unspecified"]),
    }),
  ),
});

type CacheFiles = NonNullable<State["nativeFiles"]>;
const tabReadyMs = 15_000;
const windowsByPage = new WeakMap<Page, () => Promise<void>>();
export const focusWindow = (page: Page) => windowsByPage.get(page)?.() ?? page.bringToFront();

export type PartitionDriver = Awaited<ReturnType<typeof partitionDriver>>;

export const partitionName = (id: string) => digest(id).slice(0, 12).toUpperCase();
export const partitionDriver = async (root: BrowserContext, profile: string, ids?: string[]) => {
  const paths = new Set<string>();
  const allocate = async (state: State | undefined, cache: CacheFiles) => {
    const contextId = ids ? ids.shift() : randomUUID();
    if (!contextId) throw new Error("Partition capacity");
    // external: GetStoragePartitionPath uses the first six bytes of SHA-256 in uppercase hex.
    const path = join(
      profile,
      "Default",
      "Storage",
      "ext",
      "executor-context",
      partitionName(contextId),
    );
    if (paths.has(path)) throw new Error("Partition directory collision");
    paths.add(path);
    if (state?.nativeFiles) await restoreFiles(path, state.nativeFiles);
    await restoreCache(path, cache);
    return { contextId, path };
  };
  if (process.platform === "linux") return linuxDriver(root, allocate);
  const browser = root.browser();
  if (!browser) throw new Error("Missing browser");
  const cdp = await browser.newBrowserCDPSession();
  // external: Browse's private browser-target commands are absent from Playwright's CDP declarations.
  const send = cdp.send.bind(cdp) as (method: string, params?: object) => Promise<unknown>;
  const { features } = Schema.decodeUnknownSync(Features)(await send("Executor.getInfo"));
  if (!features.includes("contexts"))
    throw new Error("Executor Browse with persistent contexts required");
  const sessionId = randomUUID();
  await send("Executor.upsertSession", { session: { sessionId, status: "working" } });
  const create = async (state: State | undefined, cache: CacheFiles = []) => {
    const { contextId, path } = await allocate(state, cache);
    if (state?.cookies.length) {
      const cookies = state.cookies
        .filter((c) => c.expires === -1 || c.expires > Date.now() / 1000)
        .map((c) => ({
          name: c.name,
          value: c.value,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          expires: c.expires,
          ...(c.domain.startsWith(".")
            ? { domain: c.domain }
            : { url: "https://" + c.domain + "/" }),
          ...(c.sameSite ? { sameSite: c.sameSite } : {}),
        }));
      if (cookies.length) await send("Executor.setContextCookies", { contextId, cookies });
    }
    return { contextId, path };
  };
  const page = async (contextId: string, native = false): Promise<Page> => {
    const pending = root.waitForEvent("page", { timeout: tabReadyMs }).catch(() => undefined);
    const { targetId } = Schema.decodeUnknownSync(Target)(
      await send("Executor.createTab", {
        sessionId,
        contextId,
        url: "about:blank",
        ...(native ? { muted: false } : {}),
      }),
    );
    const candidate = await pending;
    try {
      if (!candidate) throw new Error("Missing partition tab");
      const session = await root.newCDPSession(candidate);
      const { targetInfo } = await session
        .send("Target.getTargetInfo")
        .finally(() => session.detach());
      const { windows } = Schema.decodeUnknownSync(Model)(await send("Executor.getTabModel"));
      const tab = windows.flatMap((w) => w.tabs).find((item) => item.targetId === targetId);
      if (
        targetInfo.targetId !== targetId ||
        tab?.contextId !== contextId ||
        candidate.url() !== "about:blank"
      )
        throw new Error("Unexpected browser partition");
      if (native && features.includes("viewer"))
        windowsByPage.set(candidate, async () => {
          await send("Executor.presentTab", { targetId, contextId, title: "Executor Browse" });
        });
      return candidate;
    } catch (error) {
      await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
      throw error;
    }
  };
  const cookies = async (contextId: string): Promise<State["cookies"]> => {
    const result = Schema.decodeUnknownSync(Cookies)(
      await send("Executor.getContextCookies", { contextId }),
    );
    return result.cookies
      .filter((c) => !c.partitioned)
      .map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({
        name,
        value,
        domain,
        path,
        expires,
        httpOnly,
        secure,
        sameSite: sameSite === "Unspecified" ? "Lax" : sameSite,
      }));
  };
  return { create, page, cookies, viewer: features.includes("viewer") };
};

// external: Linux Browse 0.2.7 exposes persistent tabs only through its original internal shell.
const linuxDriver = async (
  root: BrowserContext,
  allocate: (
    state: State | undefined,
    cache: CacheFiles,
  ) => Promise<{ contextId: string; path: string }>,
) => {
  const shellUrl = /^squishy-shell:\/\/app\/\?win=\d+$/u;
  const isShell = (page: Page) => shellUrl.test(page.url());
  const shell =
    root.pages().find(isShell) ??
    (await root.waitForEvent("page", { predicate: isShell, timeout: 10000 }));
  const page = async (contextId: string) => {
    const url = "about:blank#" + randomUUID();
    const pending = root
      .waitForEvent("page", { predicate: (p) => p.url() === url, timeout: tabReadyMs })
      .catch(() => undefined);
    const result = await shell.evaluate(
      async ({ contextId, url }) => {
        if (location.protocol !== "squishy-shell:" || location.hostname !== "app")
          throw new Error("Missing browser shell");
        // external: The embedded tab API is defined only in the Browse shell.
        const bridge = (
          window as Window & {
            __malleableShell?: { invoke: (name: string, options: object) => Promise<unknown> };
          }
        ).__malleableShell;
        if (!bridge) throw new Error("Missing tab API");
        return bridge.invoke("tabs.create", { contextId, url, active: false });
      },
      { contextId, url },
    );
    const candidate = await pending;
    if (
      !candidate ||
      candidate.url() !== url ||
      !Schema.is(Schema.Struct({ contextId: Schema.String }))(result) ||
      result.contextId !== contextId
    ) {
      await candidate?.close().catch(() => undefined);
      throw new Error("Unexpected browser partition");
    }
    return candidate;
  };
  const create = async (state: State | undefined, cache: CacheFiles = []) => {
    const member = await allocate(state, cache);
    if (state?.cookies.length) {
      const blank = await page(member.contextId);
      try {
        const session = await root.newCDPSession(blank);
        await session.send("Network.setCookies", {
          cookies: state.cookies
            .filter((c) => c.expires === -1 || c.expires > Date.now() / 1000)
            .map(({ domain, expires, ...cookie }) => ({
              ...cookie,
              ...(expires === -1 ? {} : { expires }),
              ...(domain.startsWith(".") ? { domain } : { url: "https://" + domain + "/" }),
            })),
        });
      } finally {
        await blank.close();
      }
    }
    return member;
  };
  const cookies = async (contextId: string): Promise<State["cookies"]> => {
    const blank = await page(contextId);
    try {
      const session = await root.newCDPSession(blank);
      const result = await session.send("Network.getAllCookies");
      return result.cookies
        .filter((c) => !c.partitionKey && !c.partitionKeyOpaque)
        .map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({
          name,
          value,
          domain,
          path,
          expires,
          httpOnly,
          secure,
          sameSite: sameSite ?? "Lax",
        }));
    } finally {
      await blank.close();
    }
  };
  return { create, page, cookies, viewer: false };
};
