import { randomUUID } from "node:crypto";
import type { CDPSession, Page } from "playwright-core";
import {
  bounded,
  DeadlineExceeded,
  metadata,
  navigates,
  ViewerEnded,
  type Args,
  type LiveProfiles,
  type Tab,
  type ToolTab,
} from "./live-profiles.ts";
import { requestJson } from "./network.ts";
import { allowed, allowsDestination, toolOrigins, type Grant } from "./policy.ts";
import { FillRefused, primitive } from "./primitives.ts";
import { record, stepActions } from "./recorder.ts";
import { responseWaits } from "./responses.ts";
import type { createRuntime } from "./runtime.ts";
import { changeLog, explain } from "./step-report.ts";

const idleMs = 900_000;
const warmDelayMs = 1000;
const responseSliceMs = 9000;
const explainMs = 2000;
const lastStepMs = 5500;
const maxOpen = 4;

const isStep = (step: unknown): step is Record<string, unknown> =>
  typeof step === "object" && step !== null && "action" in step && stepActions.has(step.action);
const actionMs = new Map<unknown, number>([
  ["network", 20000],
  ["steps", 26000],
  ["fetch", 12000],
]);

const trackLoading = (page: Page) => {
  let loading = true;
  const settle = () => {
    loading = false;
  };
  page.on("load", settle);
  page.on("request", (request) => {
    if (navigates(page, request)) loading = true;
  });
  page.on("requestfailed", (request) => {
    if (navigates(page, request)) settle();
  });
  return () => loading;
};

// external: A service worker can answer requests out of sight of request events.
const bypassServiceWorkers = async (session: CDPSession) => {
  await session.send("Network.enable");
  await session.send("Network.setBypassServiceWorker", { bypass: true });
};

const observe = async (page: Page, grant: Grant) => {
  const session = await page.context().newCDPSession(page);
  await bypassServiceWorkers(session);
  const recorder = record(page, grant.origins);
  return {
    ...recorder,
    close() {
      recorder.close();
      void session.detach().catch(() => undefined);
    },
  };
};

export const toolTabs = (
  profiles: LiveProfiles,
  runtime: ReturnType<typeof createRuntime>,
  watched: (key: string) => boolean,
) => {
  const { active, lanes, options } = profiles;
  const warming = new Map<string, { grant: Grant; at: number }>();

  const isTool = (tab: Tab): tab is ToolTab => tab.kind === "tool";
  const toolTabsOf = (key: string) => [...(active.get(key)?.tabs ?? [])].filter(isTool);

  const park = async (key: string, tab: ToolTab, grant: Grant, failed: boolean) => {
    const profile = active.get(key);
    if (!profile || !tab.reuse || !allowed(tab.page.url(), [tab.origin])) return false;
    if (profile.unsaved && !profiles.inUse(profile, tab)) return false;
    tab.responses.close();
    tab.network?.close();
    delete tab.network;
    for (const other of toolTabsOf(key))
      if (other.reuse?.idle) await profiles.shut(key, profile, other);
    tab.reuse.idle = true;
    tab.reuse.idleSince = Date.now();
    const stillLoading = failed && tab.loading() && !tab.reuse.continued;
    tab.reuse.reload = failed && !stillLoading;
    tab.reuse.continued = stillLoading;
    tab.expires = Math.min(tab.reuse.grantDeadline, grant.expiresAt, Date.now() + idleMs);
    lanes.wake(key);
    return true;
  };

  const resume = (
    key: string,
    tab: ToolTab,
    reuse: NonNullable<ToolTab["reuse"]>,
    grant: Grant,
    address: string,
    args: Args,
  ) => {
    const recording = args.observeNetwork === true;
    const reload = reuse.reload || args.fresh === true || recording;
    reuse.idle = false;
    reuse.reload = false;
    reuse.grantDeadline = grant.expiresAt;
    tab.id = randomUUID();
    tab.expires = Math.min(Date.now() + options.tabMs, grant.expiresAt);
    const load = async () => {
      if (!reload && (address === grant.url || tab.page.url() === address)) return;
      if (reload) await tab.page.goto("about:blank", { timeout: 5000 });
      if (recording) tab.network = await observe(tab.page, grant);
      await profiles.visit(tab.page, address, grant, [tab.origin], { sameDocument: !reload });
      profiles.requireAccess(key, grant);
    };
    return { tab, load, saving: true };
  };

  const start = async (
    key: string,
    grant: Grant,
    address: string,
    args: Args,
    { reusable }: { reusable: boolean },
  ) => {
    const profile = await profiles.acquire(key, grant, "tool");
    let page: Page | undefined;
    try {
      page = await runtime.page(key, { sites: grant.origins });
      profiles.requireAccess(key, grant);
      const { origin } = new URL(address);
      const tab: ToolTab = {
        kind: "tool",
        page,
        id: randomUUID(),
        lane: key + "/" + randomUUID(),
        origin,
        origins: String(grant.origins),
        expires: Math.min(grant.expiresAt, Date.now() + options.tabMs),
        loading: trackLoading(page),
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
      };
      await profiles.join(key, profile, tab);
      const load = async () => {
        if (args.observeNetwork === true) tab.network = await observe(tab.page, grant);
        await profiles.visit(tab.page, address, grant, [origin]);
        if (profiles.revoked(key)) throw new Error("Deleted profile");
      };
      return { tab, load, saving: false };
    } catch (error) {
      await profiles.abandon(key, page);
      throw error;
    }
  };

  const claim = async (key: string, grant: Grant, args: Args) => {
    profiles.requireAccess(key, grant);
    const address = args.url;
    if (typeof address !== "string" || !allowed(address, toolOrigins(grant)))
      throw new Error("Denied");
    await profiles.current(key);
    const reusable = !watched(key);
    const tabs = toolTabsOf(key);
    const parked = tabs.find((tab) => tab.reuse?.idle);
    if (
      reusable &&
      parked?.reuse &&
      parked.origins === String(grant.origins) &&
      parked.expires > Date.now() &&
      allowed(parked.page.url(), [parked.origin])
    )
      return resume(key, parked, parked.reuse, grant, address, args);
    if (tabs.filter((tab) => tab !== parked).length >= maxOpen) return undefined;
    return start(key, grant, address, args, { reusable });
  };

  const warm = async (key: string, grant: Grant) => {
    if (active.has(key) || watched(key) || !profiles.hasRoom()) return;
    profiles.requireAccess(key, grant);
    const { tab, load } = await start(key, grant, grant.url, {}, { reusable: true });
    try {
      await load();
      if (await park(key, tab, grant, false)) return;
    } finally {
      // external: Loading a site can renew its login, so even a page that fails to open is saved.
      if (!tab.reuse?.idle) await profiles.leave(key, tab, true);
    }
  };

  const find = (key: string, id: unknown) => {
    const tab = toolTabsOf(key).find((tab) => tab.id === id);
    if (!tab || tab.reuse?.idle || tab.expires <= Date.now()) throw new ViewerEnded("Unknown tab");
    return tab;
  };
  const leased = <T>(key: string, id: unknown, run: (tab: ToolTab) => Promise<T>) => {
    const { lane } = find(key, id);
    return lanes.run(lane, () => run(find(key, id)));
  };

  const runSteps = async (tab: ToolTab, { steps, changes: compare }: Args) => {
    if (!Array.isArray(steps) || steps.length > 25 || !steps.every(isStep))
      throw new Error("Invalid steps");
    const { page, origin } = tab;
    const deadline = Math.min(tab.expires, Date.now() + 20000);
    const log =
      compare === true ? await changeLog(page, origin, deadline, steps.length) : undefined;
    const changes: Awaited<ReturnType<NonNullable<typeof log>["next"]>>[] = [];
    try {
      for (const [index, step] of steps.entries()) {
        if (Date.now() >= deadline || !allowed(page.url(), [origin])) throw new DeadlineExceeded();
        try {
          await tab.network?.begin();
          await primitive(page, origin, step);
        } catch (error) {
          const refused = error instanceof FillRefused;
          const problem = refused
            ? undefined
            : await bounded(
                explain(page, origin, step),
                Math.min(explainMs, deadline + lastStepMs - Date.now()),
              ).catch(() => undefined);
          return {
            failed: index,
            refused,
            ...(problem ? { problem } : {}),
            ...(log ? { changes } : {}),
          };
        }
        if (log) changes.push(await log.next());
      }
      return log ? { changes } : {};
    } finally {
      log?.close();
    }
  };

  const perform = async (tab: ToolTab, args: Args): Promise<unknown> => {
    switch (args.action) {
      case "steps":
        return runSteps(tab, args);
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
        await lanes.run(key, () => profiles.leave(key, tab, false));
      throw error;
    }
  };

  const warmSoon = (key: string, grant: Grant) =>
    void warming.set(key, { grant, at: Date.now() + warmDelayMs });

  return {
    async open(key: string, grant: Grant, args: Args, signal?: AbortSignal) {
      const { tab, load, saving } = await lanes.whenFree(
        key,
        { ms: options.queueMs ?? 45_000, signal },
        () => claim(key, grant, args),
      );
      try {
        await lanes.run(tab.lane, load);
      } catch (error) {
        await lanes.run(key, () => profiles.leave(key, tab, saving));
        throw error;
      }
      if (signal?.aborted) {
        await lanes.run(key, async () => {
          if (!(await park(key, tab, grant, true))) await profiles.leave(key, tab, true);
        });
        throw new Error("Caller disconnected");
      }
      return { ...metadata, tabId: tab.id, url: tab.page.url() };
    },

    warmSoon,
    warmIdle() {
      for (const [key, { grant, at }] of warming) {
        if (at > Date.now() || lanes.held(key)) continue;
        warming.delete(key);
        if (profiles.revoked(key)) continue;
        void profiles.track(lanes.run(key, () => warm(key, grant))).catch(() => undefined);
      }
    },

    close: (key: string, grant: Grant, args: Args) =>
      leased(key, args.tabId, (tab) =>
        lanes.run(key, async () => {
          const reply = { ...metadata, tabId: tab.id, ok: true };
          const keep = args.keepWarm === true || args.keepWarm === "reload";
          if (keep && (await park(key, tab, grant, args.keepWarm === "reload")))
            return { ...reply, session: "pending" as const };
          const afterPerson = active.get(key)?.unsaved;
          const session = await profiles.leave(key, tab, true);
          if (!session) throw new Error("Unconfirmed browser release");
          if (keep && afterPerson && session === "saved") warmSoon(key, grant);
          return { ...reply, session };
        }),
      ),

    act: (key: string, args: Args) =>
      leased(key, args.tabId, async (tab) => {
        const ms = actionMs.get(args.action) ?? 10000;
        if (stepActions.has(args.action)) await tab.network?.begin();
        const value = await guarded(key, tab, ms, () => perform(tab, args));
        return { ...metadata, tabId: tab.id, ok: true, value };
      }),

    evaluate: (key: string, args: Args) =>
      leased(key, args.tabId, async (tab) => {
        const { expression } = args;
        if (typeof expression !== "string") throw new Error("Denied");
        const value: unknown = await guarded(key, tab, 10000, () => tab.page.evaluate(expression));
        return { ...metadata, tabId: tab.id, value };
      }),
  };
};
