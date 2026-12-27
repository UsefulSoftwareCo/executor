import { bounded, metadata, type Args, type LiveProfiles, type WatchTab } from "./live-profiles.ts";
import type { Page } from "playwright-core";
import { allowed, type Grant } from "./policy.ts";
import { primitive } from "./primitives.ts";
import type { createRuntime } from "./runtime.ts";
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
  const subscribed = { ...metadata, tabId: "", subscribed: true };

  const watchOf = (key: string) =>
    [...(active.get(key)?.tabs ?? [])].find((tab) => tab.kind === "watch");

  const start = async (
    key: string,
    grant: Grant,
    sources: ReturnType<typeof watcherSources>,
    expires: number,
    deliver: (tab: Omit<WatchTab, "delivery">) => WatchTab["delivery"],
  ) => {
    const profile = await profiles.acquire(key, grant, "watch");
    let page: Page | undefined;
    try {
      const { origin } = new URL(grant.url);
      page = await runtime.page(key, { sites: grant.origins });
      const watcher = await startWatcher(page, origin, sources);
      await profiles.visit(page, grant.url, grant, [origin]);
      if (sources.selector)
        await bounded(
          page.evaluate((selector) => {
            document.querySelector(selector);
          }, sources.selector),
          2000,
        );
      if (profiles.revoked(key)) throw new Error("Deleted profile");
      const tab = { kind: "watch" as const, page, origin, expires, watcher };
      await profiles.join(key, profile, Object.assign(tab, { delivery: deliver(tab) }));
    } catch (error) {
      await profiles.abandon(key, page);
      throw error;
    }
  };

  const unchanged = (
    tab: WatchTab,
    sources: ReturnType<typeof watcherSources>,
    subscription: string,
  ) =>
    tab.expires > Date.now() &&
    allowed(tab.page.url(), [tab.origin]) &&
    tab.delivery.subscription === subscription &&
    tab.watcher.sources === JSON.stringify(sources);

  const subscribe = async (key: string, grant: Grant, args: Args, resume = false) => {
    profiles.requireAccess(key, grant);
    const profile = await profiles.current(key);
    if (!grant.watchers) throw new Error("Watchers unavailable");
    const sources = watcherSources(args.sources);
    const hook = registration(args.hook);
    const target = options.watcherTarget;
    const registered = subscriptions.get(key);
    if (!target) throw new Error("Live Watchers unavailable");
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
    const watching = watchOf(key);
    if (watching && unchanged(watching, sources, hook.subscription)) {
      register();
      watching.expires = expires;
      return subscribed;
    }
    if (profile && profiles.inUse(profile)) {
      register();
      return subscribed;
    }
    await start(key, grant, sources, expires, (opened) =>
      deliverActivity(
        target,
        grant.app,
        hook,
        opened.watcher,
        () =>
          !profiles.revoked(key) &&
          watchOf(key) === opened &&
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
      ),
    );
    register();
    return subscribed;
  };

  const delivered = (key: string, args: Args) => {
    const tab = watchOf(key);
    if (
      !tab ||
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

    async unsubscribe(key: string, args: Args) {
      if (subscriptions.get(key)?.id === args.subscription && subscriptions.delete(key)) {
        const tab = watchOf(key);
        if (tab) await profiles.leave(key, tab, true);
      }
      return { ...metadata, tabId: "", stopped: true };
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
          (profile &&
            !profile.context.isClosed() &&
            [...profile.tabs].some(({ page }) => !page.isClosed()))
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
