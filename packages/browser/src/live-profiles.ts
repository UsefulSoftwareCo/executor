import type { BrowserContext, Page, Request } from "playwright-core";
import type { interactive } from "./interactive.ts";
import type { record } from "./recorder.ts";
import { allowed, profileDescriptor, type Grant, type OriginPolicy } from "./policy.ts";
import type { responseWaits } from "./responses.ts";
import type { createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import type { liveStream } from "./stream.ts";
import { turns } from "./turns.ts";
import type { deliverActivity, WatcherTarget } from "./watcher-delivery.ts";
import type { startWatcher } from "./watchers.ts";

export interface SessionOptions {
  watcherTarget?: WatcherTarget;
  publicViewer?: boolean;
  organization: string;
  maxContexts: number;
  tabMs: number;
  queueMs?: number;
  send?: typeof import("./direct.ts").sendPublic;
}

interface OpenTab {
  page: Page;
  id: string;
  lane: string;
  origin: string;
  expires: number;
}
export interface ToolTab extends OpenTab {
  kind: "tool";
  origins: string;
  reuse?: {
    idle: boolean;
    idleSince: number;
    reload: boolean;
    continued: boolean;
    grantDeadline: number;
  };
  loading: () => boolean;
  responses: ReturnType<typeof responseWaits>;
  network?: ReturnType<typeof record>;
}
export interface ViewerTab extends Omit<OpenTab, "origin"> {
  kind: "viewer";
  owner: string;
  deadline: number;
  behind: Page[];
  controller: ReturnType<typeof interactive>;
  generation?: symbol;
  stream?: ReturnType<typeof liveStream>;
}
export interface WatchTab extends Omit<OpenTab, "id" | "lane"> {
  kind: "watch";
  watcher: Awaited<ReturnType<typeof startWatcher>>;
  delivery: ReturnType<typeof deliverActivity>;
}
export type Tab = ToolTab | ViewerTab | WatchTab;
interface LiveProfile {
  context: BrowserContext;
  tabs: Set<Tab>;
  separateWindow: boolean;
  unsaved: boolean;
}
type Kind = Tab["kind"];
const gives = (tab: Tab) => tab.kind === "watch" || (tab.kind === "tool" && !!tab.reuse?.idle);

export type Args = Readonly<Record<string, unknown>>;
// external: Apps that are already installed refuse a reply without these fields.
export const metadata = { target: "headless", vaultId: "managed" };
export class ViewerEnded extends Error {}
export class DeadlineExceeded extends Error {}

const watchGraceMs = 60_000;
const detachMs = 2000;

export const bounded = async <T>(promise: Promise<T>, ms: number) => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceeded("Browser deadline exceeded")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const navigates = (page: Page, request: Request) => {
  try {
    return request.isNavigationRequest() && request.frame() === page.mainFrame();
  } catch {
    return false;
  }
};

export type LiveProfiles = ReturnType<typeof liveProfiles>;

export const liveProfiles = (
  runtime: ReturnType<typeof createRuntime>,
  store: ReturnType<typeof snapshots>,
  options: SessionOptions,
) => {
  const active = new Map<string, LiveProfile>();
  const opening = new Set<string>();
  const lanes = turns();
  const erased = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  let stopped = false;

  const track = <T>(operation: Promise<T>) => {
    pending.add(operation);
    return operation.finally(() => pending.delete(operation));
  };
  const keyOf = (grant: Grant) =>
    digest(grant.account) + "." + digest(profileDescriptor(options.organization, grant));
  const revoked = (key: string) => stopped || erased.has(key.split(".")[0] ?? "");
  const requireAccess = (key: string, grant: Grant) => {
    if (revoked(key) || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
  };

  const detach = async (tab: Tab) => {
    switch (tab.kind) {
      case "watch":
        return tab.delivery.close();
      case "tool":
        tab.network?.close();
        return tab.responses.close();
      case "viewer":
        tab.behind = [];
        tab.stream?.close();
        return tab.controller.close();
    }
  };
  // external: A busy computer can take longer to let go of a page, which must not cost the sign-in.
  const letGo = (tab: Tab) => bounded(detach(tab), detachMs).catch(() => undefined);
  const inUse = ({ tabs }: LiveProfile, except?: Tab) =>
    [...tabs].some((tab) => tab !== except && !gives(tab));

  const discard = async (key: string, save = false) => {
    const profile = active.get(key);
    if (!profile) return undefined;
    active.delete(key);
    await Promise.all([...profile.tabs].map(letGo));
    try {
      return await runtime.release(key, save || profile.unsaved);
    } finally {
      lanes.wake(key);
    }
  };
  const shut = async (key: string, profile: LiveProfile, tab: Tab) => {
    const page = (tab.kind === "viewer" && tab.behind[0]) || tab.page;
    profile.tabs.delete(tab);
    await letGo(tab);
    await runtime.closePage(key, page);
  };
  const saveSession = async (key: string) => {
    const session = await runtime.session(key);
    const origins = await runtime.storage(key);
    if (session && origins) await store.saveSession(key, { ...session, origins });
  };
  // external: Chromium's own files can only be copied once every tab is closed, so the last tab in use saves them.
  const leave = async (key: string, tab: Tab, save: boolean) => {
    const profile = active.get(key);
    if (!profile?.tabs.has(tab)) return undefined;
    if (!inUse(profile, tab)) return discard(key, save);
    await shut(key, profile, tab);
    lanes.wake(key);
    if (tab.kind === "viewer") {
      profile.unsaved = true;
      await saveSession(key).catch(() => console.error("Browser profile save failed (session)"));
    }
    return "pending" as const;
  };
  const abandon = async (key: string, page?: Page) => {
    const profile = active.get(key);
    if (!profile) return;
    if (!profile.tabs.size) await discard(key);
    else if (page) await runtime.closePage(key, page);
  };
  const current = async (key: string) => {
    const profile = active.get(key);
    if (!profile) return undefined;
    if (profile.context.isClosed()) await discard(key).catch(() => undefined);
    else
      for (const tab of profile.tabs)
        if (tab.page.isClosed()) await leave(key, tab, false).catch(() => undefined);
    return active.get(key);
  };

  const expired = (tab: Tab) =>
    tab.expires <= Date.now() && !("lane" in tab && lanes.held(tab.lane));
  const expire = () => {
    for (const [key, profile] of active) {
      if (lanes.held(key) || ![...profile.tabs].some(expired)) continue;
      const operation = lanes.run(key, async () => {
        for (const tab of profile.tabs)
          if (expired(tab)) await leave(key, tab, tab.kind !== "tool" || gives(tab));
      });
      void track(operation).catch(() => console.error("Browser profile retirement failed"));
    }
  };

  const idleSince = ({ tabs }: LiveProfile) =>
    Math.max(
      ...[...tabs].map((tab) =>
        tab.kind === "tool" && tab.reuse?.idle ? tab.reuse.idleSince : Infinity,
      ),
    );
  const victimFor = (kind: Kind) => {
    const free = [...active].filter(([key]) => !lanes.held(key));
    const latest = Date.now() - (kind === "watch" ? watchGraceMs : 0);
    const [parked] = free
      .filter(([, profile]) => idleSince(profile) <= latest)
      .sort(([, a], [, b]) => idleSince(a) - idleSince(b));
    if (parked || kind === "watch") return parked?.[0];
    return free.findLast(([, { tabs }]) => [...tabs].every((tab) => tab.kind === "watch"))?.[0];
  };
  const makeRoom = async (key: string, grant: Grant, kind: Kind) => {
    while (active.size + opening.size > options.maxContexts) {
      const victim = victimFor(kind);
      if (!victim) throw new Error("Capacity");
      await lanes.run(victim, () => discard(victim, true)).catch(() => undefined);
      requireAccess(key, grant);
    }
  };

  return {
    active,
    lanes,
    options,
    track,
    keyOf,
    revoked,
    requireAccess,
    current,
    discard,
    leave,
    abandon,
    shut,
    inUse,
    expire,
    hasRoom: () => active.size + opening.size < options.maxContexts,

    async join(key: string, profile: LiveProfile, tab: Tab) {
      const yielding = [...profile.tabs].filter(gives);
      profile.tabs.add(tab);
      for (const other of yielding) await shut(key, profile, other);
    },

    async acquire(key: string, grant: Grant, kind: Kind) {
      const existing = await current(key);
      if (existing) {
        // external: Some sites refuse sign-in from a browser that has no window, and a profile cannot be open twice.
        const reopen = kind === "viewer" && runtime.separateWindow && !existing.separateWindow;
        if (!reopen || inUse(existing)) return existing;
        await discard(key, true);
      }
      opening.add(key);
      try {
        await makeRoom(key, grant, kind);
        const context = await runtime.open(key, grant.origins, store, kind === "viewer");
        if (revoked(key)) {
          await runtime.release(key, false);
          throw new Error("Deleted profile");
        }
        const profile: LiveProfile = {
          context,
          tabs: new Set(),
          separateWindow: kind === "viewer" && runtime.separateWindow,
          unsaved: false,
        };
        active.set(key, profile);
        return profile;
      } finally {
        opening.delete(key);
      }
    },

    async visit(
      page: Page,
      address: string,
      grant: Grant,
      origins: OriginPolicy,
      { viewer = false, sameDocument = false } = {},
    ) {
      const response = await page.goto(address, {
        waitUntil: viewer ? "commit" : "domcontentloaded",
        timeout: 15000,
      });
      if (
        (!response && !sameDocument) ||
        (response && !viewer && !response.ok()) ||
        !allowed(page.url(), origins) ||
        grant.expiresAt <= Date.now()
      )
        throw new Error("Unexpected origin");
    },

    async erase(prefix?: string) {
      if (prefix) erased.add(prefix);
      else stopped = true;
      const matches = (key: string) => !prefix || key.startsWith(prefix + ".");
      await store.erase(prefix);
      await runtime.forget(matches);
      for (const key of active.keys()) if (matches(key)) await discard(key);
    },

    async close() {
      stopped = true;
      lanes.wakeAll();
      await Promise.allSettled(pending);
      const results = await Promise.allSettled(
        [...active.keys()].map((key) => lanes.run(key, () => discard(key, true))),
      );
      await runtime.close().finally(store.settled);
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Browser drain failed");
    },
  };
};
