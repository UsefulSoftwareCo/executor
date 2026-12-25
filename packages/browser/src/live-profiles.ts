import type { BrowserContext, Page, Request } from "playwright-core";
import type { interactive } from "./interactive.ts";
import type { record } from "./recorder.ts";
import {
  allowed,
  profileDescriptor,
  anyPublicSite,
  type Grant,
  type OriginPolicy,
} from "./policy.ts";
import type { responseWaits } from "./responses.ts";
import type { createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import type { liveStream } from "./stream.ts";
import { turns } from "./turns.ts";
import type { deliverActivity, WatcherTarget } from "./watcher-delivery.ts";
import type { startWatcher } from "./watchers.ts";

export interface SessionOptions {
  watcherTarget?: WatcherTarget;
  turn?: import("./turn.ts").TurnEndpoint;
  localPeer?: boolean;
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
  origin: string;
  expires: number;
}
export interface ToolTab extends OpenTab {
  kind: "tool";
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
export interface WatchTab extends Omit<OpenTab, "id"> {
  kind: "watch";
  watcher: Awaited<ReturnType<typeof startWatcher>>;
  delivery: ReturnType<typeof deliverActivity>;
}
interface LiveProfile {
  context: BrowserContext;
  origins: string;
  tab?: ToolTab | ViewerTab | WatchTab;
}
type Kind = NonNullable<LiveProfile["tab"]>["kind"];

export type Args = Readonly<Record<string, unknown>>;
// external: Apps that are already installed refuse a reply without these fields.
export const metadata = { target: "headless", vaultId: "managed" };
export class ViewerEnded extends Error {}
export class DeadlineExceeded extends Error {}

const watchGraceMs = 60_000;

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

  const detach = async (tab: NonNullable<LiveProfile["tab"]>) => {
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
  const discard = async (key: string, save = false) => {
    const profile = active.get(key);
    active.delete(key);
    if (profile?.tab) await detach(profile.tab).catch(() => undefined);
    try {
      if (profile) await runtime.release(key, save);
    } finally {
      lanes.wake(key);
    }
  };
  const retire = (key: string, profile: LiveProfile, drain = false) =>
    lanes.run(key, async () => {
      if (active.get(key) !== profile) return;
      const tab = profile.tab;
      await discard(key, drain || (!!tab && (tab.kind !== "tool" || tab.reuse?.idle === true)));
    });

  const idleSince = ({ tab }: LiveProfile) =>
    tab?.kind === "tool" && tab.reuse?.idle ? tab.reuse.idleSince : Infinity;
  const victimFor = (kind: Kind) => {
    const free = [...active].filter(([key]) => !lanes.held(key));
    const latest = Date.now() - (kind === "watch" ? watchGraceMs : 0);
    const [parked] = free
      .filter(([, profile]) => idleSince(profile) <= latest)
      .sort(([, a], [, b]) => idleSince(a) - idleSince(b));
    if (parked || kind === "watch") return parked;
    return free.findLast(([, { tab }]) => tab?.kind === "watch");
  };
  const makeRoom = async (key: string, grant: Grant, kind: Kind) => {
    while (active.size + opening.size > options.maxContexts) {
      const victim = victimFor(kind);
      if (!victim) throw new Error("Capacity");
      await retire(...victim).catch(() => undefined);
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
    discard,
    retire,
    hasRoom: () => active.size + opening.size < options.maxContexts,

    async current(key: string, grant?: Grant) {
      const profile = active.get(key);
      if (!profile) return undefined;
      if (grant && profile.origins !== String(grant.origins)) await this.yieldTab(key);
      if (active.get(key) !== profile) return undefined;
      if (!profile.context.isClosed() && !profile.tab?.page.isClosed()) return profile;
      await discard(key);
      return undefined;
    },

    async finish(key: string, tab: ToolTab | ViewerTab) {
      try {
        // external: A busy computer can take longer to let go of a page, which must not cost the sign-in.
        await bounded(detach(tab), 2000).catch(() => undefined);
        active.delete(key);
        const session = await runtime.release(key, true);
        if (!session) throw new Error("Unconfirmed browser release");
        lanes.wake(key);
        return session;
      } catch (error) {
        await discard(key);
        throw error;
      }
    },

    async yieldTab(key: string) {
      const tab = active.get(key)?.tab;
      if (tab?.kind === "watch" || (tab?.kind === "tool" && tab.reuse?.idle)) {
        await discard(key, true);
        return undefined;
      }
      return tab;
    },

    async acquire(key: string, grant: Grant, kind: Kind) {
      const existing = active.get(key);
      if (existing) return existing;
      opening.add(key);
      try {
        await makeRoom(key, grant, kind);
        const context = await runtime.open(
          key,
          grant.origins,
          store,
          kind === "viewer" && options.publicViewer ? anyPublicSite : undefined,
        );
        if (revoked(key)) {
          await runtime.release(key, false);
          throw new Error("Deleted profile");
        }
        const profile: LiveProfile = { context, origins: String(grant.origins) };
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
        [...active].map(([key, profile]) => retire(key, profile, true)),
      );
      await runtime.close().finally(store.settled);
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Browser drain failed");
    },
  };
};
