import type { ServerResponse } from "node:http";
import { mergeCookies, type Cookies } from "./cookies.ts";
import { directRequest } from "./direct.ts";
import { liveProfiles, metadata, type Args, type SessionOptions } from "./live-profiles.ts";
import type { Grant } from "./policy.ts";
import type { createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import { toolTabs } from "./tool-tabs.ts";
import { viewerTabs } from "./viewer-tabs.ts";
import { watchTabs } from "./watch-tabs.ts";

export { ViewerEnded } from "./live-profiles.ts";
export { ProfileBusy } from "./turns.ts";

const requireScope = (args: Args) => {
  if (args.identity !== "managed" || args.target !== "headless") throw new Error("Invalid scope");
};

export const sessions = (
  runtime: ReturnType<typeof createRuntime>,
  store: ReturnType<typeof snapshots>,
  options: SessionOptions,
) => {
  const profiles = liveProfiles(runtime, store, options);
  const watches = watchTabs(profiles, runtime);
  const tools = toolTabs(profiles, runtime, watches.registered);
  const viewers = viewerTabs(profiles, runtime);
  const { lanes } = profiles;

  const expire = () => {
    for (const [key, profile] of profiles.active) {
      const { tab } = profile;
      if (tab && !lanes.held(key) && tab.expires <= Date.now())
        void profiles
          .track(profiles.retire(key, profile))
          .catch(() => console.error("Browser profile retirement failed"));
    }
  };
  const reaper = setInterval(
    () => {
      watches.resumeIdle();
      expire();
    },
    Math.min(1000, options.tabMs),
  );
  reaper.unref();

  const watcherOperation = (key: string, grant: Grant, method: string, args: Args) => {
    switch (method) {
      case "browser_subscribe":
        return watches.subscribe(key, grant, args);
      case "browser_unsubscribe":
        return watches.unsubscribe(key, args);
      case "browser_signals":
        return watches.signals(key, args);
      case "browser_observe_snapshot":
        return watches.snapshot(key, args);
      default:
        throw new Error("Denied");
    }
  };

  const request = async (grant: Grant, args: Args, signal?: AbortSignal) => {
    const key = profiles.keyOf(grant);
    profiles.requireAccess(key, grant);
    requireScope(args);
    const session = await lanes.run(
      key,
      async () => (await runtime.session(key)) ?? (await store.load(key)),
    );
    const { changed, response } = await directRequest(
      grant,
      args.request,
      session ?? { cookies: [] },
      signal,
      options.send,
    );
    if (session && changed.length) await keepCookies(key, grant, changed);
    return { ...metadata, response };
  };
  const storage = async (grant: Grant, args: Args) => {
    const key = profiles.keyOf(grant);
    profiles.requireAccess(key, grant);
    requireScope(args);
    const saved = await lanes.run(
      key,
      async () => (await runtime.storage(key)) ?? (await store.load(key))?.origins,
    );
    const { origin } = new URL(grant.url);
    const items = saved?.find((item) => item.origin === origin)?.localStorage;
    const value = items?.find(({ name }) => name === args.key)?.value;
    return { ...metadata, saved: items !== undefined, ...(value === undefined ? {} : { value }) };
  };
  const keepCookies = (key: string, grant: Grant, cookies: Cookies) =>
    lanes.run(key, async () => {
      profiles.requireAccess(key, grant);
      if (await runtime.setCookies(key, cookies)) return;
      const state = await store.load(key);
      if (state) await store.save(key, { ...state, cookies: mergeCookies(state.cookies, cookies) });
    });

  const invoke = async (grant: Grant, method: string, args: Args, signal?: AbortSignal) => {
    const key = profiles.keyOf(grant);
    profiles.requireAccess(key, grant);
    requireScope(args);
    if (method === "browser_open_tab") return tools.open(key, grant, args, signal);
    return lanes.run(key, async () => {
      profiles.requireAccess(key, grant);
      await profiles.current(key);
      switch (method) {
        case "browser_close_tab":
          return tools.close(key, grant, args);
        case "browser_action":
          return tools.act(key, args);
        case "browser_eval":
          return tools.evaluate(key, args);
        default:
          if (!grant.watchers) throw new Error("Watchers unavailable");
          return watcherOperation(key, grant, method, args);
      }
    });
  };

  return {
    invoke: (grant: Grant, method: string, args: Args, signal?: AbortSignal) =>
      profiles.track(invoke(grant, method, args, signal)),
    storage: (grant: Grant, args: Args) => profiles.track(storage(grant, args)),
    request: (grant: Grant, args: Args, signal?: AbortSignal) =>
      profiles.track(request(grant, args, signal)),
    view: (grant: Grant, owner: string, action: string, args: Args, response?: ServerResponse) =>
      profiles.track(viewers.view(grant, owner, action, args, response)),
    async erase(account?: string) {
      const prefix = account && digest(account);
      const matches = (key: string) => !prefix || key.startsWith(prefix + ".");
      watches.forget(matches);
      await profiles.erase(prefix);
      watches.forget(matches);
    },
    async close() {
      clearInterval(reaper);
      watches.forget(() => true);
      await profiles.close();
    },
  };
};
