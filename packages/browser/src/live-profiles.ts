import type { BrowserContext, Page } from "playwright";
import type { tabAudio } from "./audio.ts";
import type { inspect } from "./inspection.ts";
import type { interactive } from "./interactive.ts";
import type { observe } from "./network.ts";
import {
  allowsDestination,
  profileDescriptor,
  publicSignIn,
  type Grant,
  type OriginPolicy,
} from "./policy.ts";
import type { responseWaits } from "./responses.ts";
import { NativeWindowUnavailable, type createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import type { liveStream } from "./stream.ts";
import { turns } from "./turns.ts";
import { parseUrl } from "./url.ts";
import type { deliverActivity, WatcherTarget } from "./watcher-delivery.ts";
import type { startWatcher } from "./watchers.ts";

export interface SessionOptions {
  watcherTarget?: WatcherTarget;
  turn?: import("./turn.ts").TurnEndpoint;
  localPeer?: boolean;
  publicViewer?: boolean;
  nativeWindow?: boolean;
  organization: string;
  maxContexts: number;
  tabMs: number;
  queueMs?: number;
}

interface OpenTab {
  page: Page;
  id: string;
  origin: string;
  expires: number;
}
export interface ToolTab extends OpenTab {
  kind: "tool";
  reuse?: { idle: boolean; reload: boolean; continued: boolean; grantDeadline: number };
  loading: () => boolean;
  responses: ReturnType<typeof responseWaits>;
  network?: ReturnType<typeof observe>;
  detail?: Awaited<ReturnType<typeof inspect>>;
}
export interface ViewerTab extends OpenTab {
  kind: "viewer";
  owner: string;
  deadline: number;
  audio: Awaited<ReturnType<typeof tabAudio>>;
  controller: ReturnType<typeof interactive>;
  generation?: symbol;
  stream?: ReturnType<typeof liveStream>;
}
interface NativeTab extends OpenTab {
  kind: "native";
  owner: string;
}
export interface WatchTab extends OpenTab {
  kind: "watch";
  watcher: Awaited<ReturnType<typeof startWatcher>>;
  delivery?: ReturnType<typeof deliverActivity>;
}
export interface LiveProfile {
  context: BrowserContext;
  tab?: ToolTab | ViewerTab | NativeTab | WatchTab;
}

export type Args = Readonly<Record<string, unknown>>;
export const metadata = { target: "headless", vaultId: "managed" };
export class ViewerEnded extends Error {}
export class DeadlineExceeded extends Error {}

export const allowed = (value: string, origins: OriginPolicy) => {
  const url = parseUrl(value);
  return (
    !!url &&
    !url.username &&
    !url.password &&
    url.protocol === "https:" &&
    allowsDestination(origins, url.origin)
  );
};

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

export type LiveProfiles = ReturnType<typeof liveProfiles>;

export const liveProfiles = (
  runtime: ReturnType<typeof createRuntime>,
  store: ReturnType<typeof snapshots>,
  options: SessionOptions,
) => {
  const active = new Map<string, LiveProfile>();
  const lanes = turns();
  const erased = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  let stopped = false;

  const track = <T>(operation: Promise<T>) => {
    pending.add(operation);
    return operation.finally(() => pending.delete(operation));
  };
  const keyOf = (grant: Grant) => {
    const id = digest(profileDescriptor(options.organization, grant));
    return grant.identity.startsWith("profile:") ? digest(grant.identity.slice(8)) + "." + id : id;
  };
  const revoked = (key: string) => stopped || erased.has(key.split(".")[0] ?? "");
  const requireAccess = (key: string, grant: Grant) => {
    if (revoked(key) || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
  };
  const publicSignInFor = (grant: Grant) =>
    options.publicViewer === true && grant.declared === true;

  const discard = async (key: string, save = false) => {
    const profile = active.get(key);
    active.delete(key);
    const tab = profile?.tab;
    if (tab?.kind === "watch") tab.delivery?.close();
    if (tab?.kind === "tool") {
      tab.detail?.close();
      tab.network?.close();
      tab.responses.close();
    }
    if (tab?.kind === "viewer") {
      tab.stream?.close();
      await tab.controller.close().catch(() => undefined);
    }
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

  return {
    active,
    lanes,
    options,
    track,
    keyOf,
    revoked,
    requireAccess,
    publicSignInFor,
    discard,
    retire,
    stopped: () => stopped,

    async current(key: string) {
      const profile = active.get(key);
      if (!profile) return undefined;
      if (!profile.context.isClosed() && !profile.tab?.page.isClosed()) return profile;
      await discard(key, profile.tab?.kind === "native");
      return undefined;
    },

    async yieldTab(key: string) {
      const tab = active.get(key)?.tab;
      if (tab?.kind === "watch" || (tab?.kind === "tool" && tab.reuse?.idle)) {
        await discard(key, true);
        return undefined;
      }
      return tab;
    },

    async acquire(key: string, grant: Grant, mode: { viewer: boolean; native: boolean }) {
      const existing = active.get(key);
      if (existing) return { profile: existing, native: mode.native };
      const opening = lanes.keys().filter((id) => !active.has(id)).length;
      if (active.size + opening > options.maxContexts) {
        const victim = [...active].find(
          ([id, { tab }]) => !lanes.held(id) && tab?.kind === "tool" && tab.reuse?.idle,
        );
        if (!victim) throw new Error("Capacity");
        await retire(...victim);
        requireAccess(key, grant);
      }
      let { native } = mode;
      const open = () =>
        runtime.open(
          key,
          grant.origins,
          store,
          grant.watchers === true || publicSignInFor(grant),
          native,
          mode.viewer && !native,
          mode.viewer && !native && publicSignInFor(grant) ? publicSignIn : undefined,
        );
      const context = await open().catch((error) => {
        if (!native || !(error instanceof NativeWindowUnavailable)) throw error;
        native = false;
        return open();
      });
      if (revoked(key)) {
        await runtime.release(key, false);
        throw new Error("Deleted profile");
      }
      const profile: LiveProfile = { context };
      active.set(key, profile);
      return { profile, native };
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
