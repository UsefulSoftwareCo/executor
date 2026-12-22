import { randomUUID } from "node:crypto";
import {
  allowed,
  bounded,
  metadata,
  type Args,
  type LiveProfiles,
  type WatchTab,
} from "./live-profiles.ts";
import { toolOrigins, type Grant } from "./policy.ts";
import { primitive } from "./primitives.ts";
import type { createRuntime } from "./runtime.ts";
import { ProfileBusy } from "./turns.ts";
import { deliverActivity, registration } from "./watcher-delivery.ts";
import { startWatcher, watcherSources } from "./watchers.ts";

const subscriptionMs = 12 * 60_000;

interface Subscription {
  grant: Grant;
  expires: number;
  args: Args;
  id: string;
  retryAt: number;
}

export const watchTabs = (profiles: LiveProfiles, runtime: ReturnType<typeof createRuntime>) => {
  const { active, lanes, options } = profiles;
  const subscriptions = new Map<string, Subscription>();
  const stopped = { ...metadata, tabId: "", stopped: true };
  const subscribed = { ...metadata, tabId: "", subscribed: true };

  const start = async (
    key: string,
    grant: Grant,
    address: string,
    sources: ReturnType<typeof watcherSources>,
    expires: number,
  ) => {
    const { profile } = await profiles.acquire(key, grant, { viewer: false, native: false });
    try {
      const { origin } = new URL(address);
      const page = await runtime.page(key, undefined, !!grant.declared, false);
      const watcher = await startWatcher(page, origin, sources);
      await profiles.visit(page, address, grant, [origin]);
      if (sources.selector)
        await bounded(
          page.evaluate((selector) => {
            document.querySelector(selector);
          }, sources.selector),
          2000,
        );
      if (profiles.revoked(key)) throw new Error("Deleted profile");
      const tab: WatchTab = { kind: "watch", page, id: randomUUID(), origin, expires, watcher };
      profile.tab = tab;
      return tab;
    } catch (error) {
      await profiles.discard(key);
      throw error;
    }
  };

  const requireWatchable = (grant: Grant, args: Args) => {
    const address = grant.url;
    if (
      !grant.watchers ||
      !address ||
      args.inspection !== undefined ||
      args.observeNetwork !== undefined
    )
      throw new Error("Watchers unavailable");
    if (!allowed(address, toolOrigins(grant))) throw new Error("Denied");
    return address;
  };

  const unchanged = (
    tab: WatchTab,
    sources: ReturnType<typeof watcherSources>,
    subscription?: string,
  ) =>
    tab.expires > Date.now() &&
    allowed(tab.page.url(), [tab.origin]) &&
    tab.delivery?.subscription === subscription &&
    tab.watcher.sources === JSON.stringify(sources);

  const subscribe = async (key: string, grant: Grant, args: Args, resume = false) => {
    profiles.requireAccess(key, grant);
    const tab = (await profiles.current(key))?.tab;
    const address = requireWatchable(grant, args);
    const sources = watcherSources(args.sources);
    const hook = registration(args.hook);
    const target = options.watcherTarget;
    const registered = subscriptions.get(key);
    if (tab?.kind === "tool" && tab.reuse?.idle) await profiles.yieldTab(key);
    if (!target || !grant.declared) throw new Error("Live Watchers unavailable");
    if (!registered && subscriptions.size >= options.maxContexts)
      throw new Error("Watcher capacity");
    const expires =
      resume && registered
        ? registered.expires
        : Math.min(grant.expiresAt, Date.now() + subscriptionMs);
    const register = () =>
      subscriptions.set(key, {
        grant,
        expires,
        id: hook.subscription,
        args: { hook, sources },
        retryAt: Date.now() + (resume ? 10000 : 1000),
      });
    const occupant = active.get(key)?.tab;
    if (occupant?.kind === "watch") {
      if (unchanged(occupant, sources, hook.subscription)) {
        register();
        occupant.expires = expires;
        return subscribed;
      }
      await profiles.yieldTab(key);
    } else if (occupant) {
      register();
      return subscribed;
    }
    const opened = await start(key, grant, address, sources, expires);
    opened.delivery = deliverActivity(
      target,
      grant.app,
      hook,
      opened.watcher,
      () =>
        !profiles.revoked(key) &&
        active.get(key)?.tab === opened &&
        subscriptions.get(key)?.id === hook.subscription &&
        opened.expires > Date.now() &&
        !opened.page.isClosed() &&
        allowed(opened.page.url(), [opened.origin]),
      () => {
        if (subscriptions.get(key)?.id === hook.subscription) {
          subscriptions.delete(key);
          opened.expires = 0;
        }
      },
    );
    register();
    return subscribed;
  };

  const delivered = (key: string, args: Args) => {
    const tab = active.get(key)?.tab;
    if (
      tab?.kind !== "watch" ||
      !tab.delivery ||
      tab.delivery.subscription !== args.subscription ||
      !allowed(tab.page.url(), [tab.origin]) ||
      tab.expires <= Date.now()
    )
      throw new Error("Watcher unavailable");
    return { tab, delivery: tab.delivery };
  };

  return {
    subscribe,
    registered: (key: string) => subscriptions.has(key),

    async watch(key: string, grant: Grant, args: Args) {
      profiles.requireAccess(key, grant);
      await profiles.current(key);
      if (subscriptions.has(key)) throw new ProfileBusy("Live Watcher active");
      const address = requireWatchable(grant, args);
      const sources = watcherSources(args.sources);
      const expires = Math.min(grant.expiresAt, Date.now() + options.tabMs);
      const tab = active.get(key)?.tab;
      if (tab?.kind === "watch" && unchanged(tab, sources)) {
        tab.expires = expires;
        return { ...metadata, tabId: "", ...tab.watcher.read(args.after) };
      }
      if (await profiles.yieldTab(key)) throw new ProfileBusy("Denied");
      const opened = await start(key, grant, address, sources, expires);
      return { ...metadata, tabId: "", ...opened.watcher.read(args.after) };
    },

    async unwatch(key: string) {
      if (subscriptions.has(key)) throw new ProfileBusy("Live Watcher active");
      if (active.get(key)?.tab?.kind === "watch") await profiles.discard(key, true);
      return stopped;
    },

    async unsubscribe(key: string, args: Args) {
      if (subscriptions.get(key)?.id === args.subscription && subscriptions.delete(key)) {
        const tab = active.get(key)?.tab;
        if (tab?.kind === "watch" && tab.delivery) await profiles.discard(key, true);
      }
      return stopped;
    },

    async signals(key: string, args: Args) {
      return { ...metadata, tabId: "", ...delivered(key, args).delivery.claim(args.nonce) };
    },

    async snapshot(key: string, args: Args) {
      const { tab, delivery } = delivered(key, args);
      if (!delivery.canInspect(args.nonce)) throw new Error("Unknown delivery");
      const snapshot = await bounded(primitive(tab.page, tab.origin, { action: "snapshot" }), 5000);
      if (!delivery.canInspect(args.nonce) || !allowed(tab.page.url(), [tab.origin]))
        throw new Error("Expired");
      return { ...metadata, tabId: "", snapshot };
    },

    resumeIdle() {
      for (const [key, record] of subscriptions) {
        if (profiles.revoked(key) || record.expires <= Date.now()) {
          subscriptions.delete(key);
          continue;
        }
        const profile = active.get(key);
        if (
          lanes.held(key) ||
          record.retryAt > Date.now() ||
          (profile && !profile.tab?.page.isClosed() && !profile.context.isClosed())
        )
          continue;
        record.retryAt = Date.now() + 10000;
        const resuming = lanes.run(key, () => subscribe(key, record.grant, record.args, true));
        void profiles.track(resuming).catch(() => undefined);
      }
    },

    forget(matches: (key: string) => boolean) {
      for (const key of subscriptions.keys()) if (matches(key)) subscriptions.delete(key);
    },
  };
};
