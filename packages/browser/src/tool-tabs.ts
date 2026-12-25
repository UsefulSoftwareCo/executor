import { randomUUID } from "node:crypto";
import type { Page, Request } from "playwright-core";
import {
  bounded,
  DeadlineExceeded,
  metadata,
  ViewerEnded,
  type Args,
  type LiveProfiles,
  type ToolTab,
} from "./live-profiles.ts";
import { bypassServiceWorkers } from "./http-cache.ts";
import { requestJson } from "./network.ts";
import { allowed, allowsDestination, toolOrigins, type Grant } from "./policy.ts";
import { FillRefused, primitive } from "./primitives.ts";
import { record, stepActions } from "./recorder.ts";
import { responseWaits } from "./responses.ts";
import type { createRuntime } from "./runtime.ts";
import { ProfileBusy } from "./turns.ts";

const idleMs = 900_000;
const responseSliceMs = 9000;

const isStep = (step: unknown): step is Record<string, unknown> =>
  typeof step === "object" &&
  step !== null &&
  "action" in step &&
  typeof step.action === "string" &&
  stepActions.has(step.action);

const trackLoading = (page: Page) => {
  let loading = true;
  const settle = () => {
    loading = false;
  };
  const navigates = (request: Request) => {
    try {
      return request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  page.on("load", settle);
  page.on("request", (request) => {
    if (navigates(request)) loading = true;
  });
  page.on("requestfailed", (request) => {
    if (navigates(request)) settle();
  });
  return () => loading;
};

export const toolTabs = (
  profiles: LiveProfiles,
  runtime: ReturnType<typeof createRuntime>,
  watched: (key: string) => boolean,
) => {
  const { active, lanes, options } = profiles;

  const park = (key: string, tab: ToolTab, grant: Grant, failed: boolean) => {
    if (!tab.reuse || !allowed(tab.page.url(), [tab.origin])) return false;
    tab.responses.close();
    tab.reuse.idle = true;
    tab.reuse.idleSince = Date.now();
    const stillLoading = failed && tab.loading() && !tab.reuse.continued;
    tab.reuse.reload = failed && !stillLoading;
    tab.reuse.continued = stillLoading;
    tab.expires = Math.min(tab.reuse.grantDeadline, grant.expiresAt, Date.now() + idleMs);
    lanes.wake(key);
    return true;
  };

  const resume = async (
    key: string,
    tab: ToolTab,
    reuse: NonNullable<ToolTab["reuse"]>,
    grant: Grant,
    address: string,
    fresh: boolean,
  ) => {
    reuse.idle = false;
    const reload = reuse.reload || fresh;
    if (reload || (address !== grant.url && tab.page.url() !== address)) {
      try {
        if (reload) await tab.page.goto("about:blank", { timeout: 5000 });
        await profiles.visit(tab.page, address, grant, [tab.origin], {
          sameDocument: !reload,
        });
        profiles.requireAccess(key, grant);
      } catch (error) {
        await profiles.discard(key, true);
        throw error;
      }
    }
    reuse.reload = false;
    reuse.grantDeadline = grant.expiresAt;
    tab.id = randomUUID();
    tab.expires = Math.min(Date.now() + options.tabMs, grant.expiresAt);
    return tab;
  };

  const start = async (
    key: string,
    grant: Grant,
    address: string,
    args: Args,
    reusable: boolean,
  ) => {
    const profile = await profiles.acquire(key, grant, "tool");
    try {
      const { origin } = new URL(address);
      const expires = Math.min(grant.expiresAt, Date.now() + options.tabMs);
      const page = await runtime.page(key);
      const loading = trackLoading(page);
      const network = args.observeNetwork === true ? record(page, grant.origins) : undefined;
      if (network) await bypassServiceWorkers(await page.context().newCDPSession(page));
      await profiles.visit(page, address, grant, [origin]);
      if (profiles.revoked(key)) throw new Error("Deleted profile");
      const tab: ToolTab = {
        kind: "tool",
        page,
        id: randomUUID(),
        origin,
        expires,
        loading,
        responses: responseWaits(page, origin, (target) =>
          allowsDestination(grant.origins, target),
        ),
        ...(reusable
          ? {
              reuse: {
                idle: false,
                idleSince: 0,
                reload: false,
                continued: false,
                grantDeadline: grant.expiresAt,
              },
            }
          : {}),
        ...(network ? { network } : {}),
      };
      profile.tab = tab;
      return tab;
    } catch (error) {
      await profiles.discard(key);
      throw error;
    }
  };

  const openNow = async (key: string, grant: Grant, args: Args) => {
    profiles.requireAccess(key, grant);
    const address = args.url;
    if (typeof address !== "string" || !allowed(address, toolOrigins(grant)))
      throw new Error("Denied");
    const reusable = !watched(key) && args.observeNetwork === undefined;
    const tab = (await profiles.current(key, grant))?.tab;
    if (
      reusable &&
      tab?.kind === "tool" &&
      tab.reuse?.idle &&
      tab.origin === new URL(address).origin &&
      tab.expires > Date.now() &&
      allowed(tab.page.url(), [tab.origin])
    )
      return resume(key, tab, tab.reuse, grant, address, args.fresh === true);
    const occupant = await profiles.yieldTab(key);
    if (occupant?.kind === "tool") return undefined;
    if (occupant) throw new ProfileBusy("Denied");
    return start(key, grant, address, args, reusable);
  };

  const leased = (key: string, id: unknown) => {
    const tab = active.get(key)?.tab;
    if (tab?.kind !== "tool" || tab.reuse?.idle || tab.id !== id || tab.expires <= Date.now())
      throw new ViewerEnded("Unknown tab");
    return tab;
  };

  const runSteps = async (tab: ToolTab, steps: unknown) => {
    if (!Array.isArray(steps) || steps.length > 25 || !steps.every(isStep))
      throw new Error("Invalid steps");
    const deadline = Math.min(tab.expires, Date.now() + 20000);
    for (const [index, step] of steps.entries()) {
      const execute = () => primitive(tab.page, tab.origin, step);
      if (Date.now() >= deadline || !allowed(tab.page.url(), [tab.origin]))
        throw new DeadlineExceeded();
      try {
        await tab.network?.begin();
        await execute();
      } catch (error) {
        return { failed: index, refused: error instanceof FillRefused };
      }
    }
    return {};
  };

  const perform = async (tab: ToolTab, args: Args): Promise<unknown> => {
    switch (args.action) {
      case "steps":
        return runSteps(tab, args.steps);
      case "network":
        if (!tab.network) throw new Error("Network observation disabled");
        return tab.network.list();
      case "fetch":
        return requestJson(tab.page, tab.origin, args, tab.expires);
      case "response-start":
        return tab.responses.start(args.match);
      case "response-read":
        return tab.responses.read(
          args.wait,
          typeof args.ms === "number" ? Math.min(Math.max(args.ms, 0), responseSliceMs) : 0,
          args.last === true,
        );
      case "goto": {
        if (typeof args.url !== "string" || !allowed(args.url, [tab.origin]))
          throw new Error("Unexpected origin");
        const response = await tab.page.goto(args.url, {
          waitUntil: "domcontentloaded",
          timeout: 9000,
        });
        if (response && !response.ok()) throw new Error("Navigation failed");
        return true;
      }
      default:
        return primitive(tab.page, tab.origin, args);
    }
  };

  const guarded = async <T>(key: string, tab: ToolTab, ms: number, run: () => Promise<T>) => {
    if (!allowed(tab.page.url(), [tab.origin])) throw new Error("Origin changed");
    try {
      const value = await bounded(run(), Math.min(ms, tab.expires - Date.now()));
      if (!allowed(tab.page.url(), [tab.origin]) || tab.expires <= Date.now())
        throw new Error("Expired or changed origin");
      return value;
    } catch (error) {
      if (
        error instanceof DeadlineExceeded ||
        tab.page.isClosed() ||
        !allowed(tab.page.url(), [tab.origin])
      )
        await profiles.discard(key);
      throw error;
    }
  };

  return {
    open: (key: string, grant: Grant, args: Args, signal?: AbortSignal) =>
      lanes.whenFree(key, { ms: options.queueMs ?? 45_000, signal }, async () => {
        const tab = await openNow(key, grant, args);
        if (!tab) return undefined;
        if (signal?.aborted) {
          if (!park(key, tab, grant, true)) await profiles.discard(key, true);
          throw new Error("Caller disconnected");
        }
        return { ...metadata, tabId: tab.id, url: tab.page.url() };
      }),

    async close(key: string, grant: Grant, args: Args) {
      const tab = leased(key, args.tabId);
      const tabId = tab.id;
      if (
        (args.keepWarm === true || args.keepWarm === "reload") &&
        park(key, tab, grant, args.keepWarm === "reload")
      )
        return { ...metadata, tabId, ok: true, session: "pending" as const };
      return { ...metadata, tabId, ok: true, session: await profiles.finish(key, tab) };
    },

    async act(key: string, args: Args) {
      const tab = leased(key, args.tabId);
      const tabId = tab.id;
      const run = () => perform(tab, args);
      const ms =
        args.action === "network"
          ? 20000
          : args.action === "steps"
            ? 26000
            : args.action === "fetch"
              ? 12000
              : 10000;
      if (typeof args.action === "string" && stepActions.has(args.action))
        await tab.network?.begin();
      const value = await guarded(key, tab, ms, run);
      return { ...metadata, tabId, ok: true, value };
    },

    async evaluate(key: string, args: Args) {
      const tab = leased(key, args.tabId);
      const { expression } = args;
      if (typeof expression !== "string") throw new Error("Denied");
      const value: unknown = await guarded(key, tab, 10000, () => tab.page.evaluate(expression));
      return { ...metadata, tabId: tab.id, value };
    },
  };
};
