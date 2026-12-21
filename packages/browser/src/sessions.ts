import { deliverActivity, registration, type WatcherTarget } from "./watcher-delivery.ts";
import { startWatcher, watcherSources } from "./watchers.ts";
import type { ServerResponse } from "node:http";
import { tabAudio } from "./audio.ts";
import { liveStream } from "./stream.ts";
import { inspect, inspections } from "./inspection.ts";
import { primitive } from "./primitives.ts";
import { stepActions, observe, requestJson, RequestDeadlineExceeded } from "./network.ts";
import { interactive, viewport } from "./interactive.ts";
import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "playwright";
import type { createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import { allowsOrigin, toolOrigins, type Grant } from "./policy.ts";

interface Active {
  context: BrowserContext;
  tab?: {
    page: Page;
    reuse?: { key: string; url: string; idle: boolean; grantDeadline: number };
    delivery?: ReturnType<typeof deliverActivity>;
    watcher?: Awaited<ReturnType<typeof startWatcher>>;
    detail?: Awaited<ReturnType<typeof inspect>>;
    network?: ReturnType<typeof observe>;
    id: string;
    expires: number;
    origin: string;
    viewer?: {
      owner: string;
      deadline: number;
      audio: Awaited<ReturnType<typeof tabAudio>>;
      stream?: ReturnType<typeof liveStream>;
      controller: Awaited<ReturnType<typeof interactive>>;
    };
  };
}
const isStep = (step: unknown): step is Record<string, unknown> =>
  typeof step === "object" &&
  step !== null &&
  "action" in step &&
  typeof step.action === "string" &&
  stepActions.has(step.action);
const metadata = { target: "headless", vaultId: "managed" };
const allowed = (value: string, origins: readonly string[]) => {
  const url = URL.parse(value);
  return (
    url &&
    !url.username &&
    !url.password &&
    url.protocol === "https:" &&
    allowsOrigin(origins, url.origin)
  );
};
const viewerOrigins = (grant: Grant, origin: string) =>
  grant.declared && grant.web ? grant.origins : [origin];
export class ProfileBusy extends Error {}
export class ViewerEnded extends Error {}
class DeadlineExceeded extends Error {}
const bounded = async <T>(promise: Promise<T>, ms: number) => {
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

export const sessions = (
  runtime: ReturnType<typeof createRuntime>,
  store: ReturnType<typeof snapshots>,
  options: {
    watcherTarget?: WatcherTarget;
    turn?: import("./turn.ts").TurnEndpoint;
    localPeer?: boolean;
    organization: string;
    maxContexts: number;
    tabMs: number;
  },
) => {
  const active = new Map<string, Active>();
  const subscriptions = new Map<
    string,
    {
      grant: Grant;
      expires: number;
      args: Readonly<Record<string, unknown>>;
      id: string;
      retryAt: number;
    }
  >();
  const busy = new Set<string>();
  const queue = new Map<string, Promise<void>>();
  let stopped = false;
  const approvals = inspections();
  const pending = new Set<Promise<unknown>>();
  const track = <T>(operation: Promise<T>) => {
    pending.add(operation);
    return operation.finally(() => pending.delete(operation));
  };
  const discard = async (key: string, save = false) => {
    const entry = active.get(key);
    active.delete(key);
    entry?.tab?.delivery?.close();
    entry?.tab?.detail?.close();
    entry?.tab?.network?.close();
    entry?.tab?.viewer?.stream?.close();
    if (entry?.tab?.viewer) await entry.tab.viewer.controller.close().catch(() => undefined);
    if (entry) await runtime.release(key, save);
  };
  const retire = async (key: string, entry: Active, drain = false) => {
    busy.add(key);
    try {
      await discard(
        key,
        drain || !!entry.tab?.reuse?.idle || !!entry.tab?.viewer || !!entry.tab?.watcher,
      );
    } finally {
      busy.delete(key);
    }
  };
  const reaper = setInterval(
    () => {
      for (const [key, record] of subscriptions) {
        if (record.expires <= Date.now()) {
          subscriptions.delete(key);
          continue;
        }
        const entry = active.get(key);
        if (
          stopped ||
          busy.has(key) ||
          record.retryAt > Date.now() ||
          (entry && !entry.tab?.page.isClosed() && !entry.context.isClosed())
        )
          continue;
        record.retryAt = Date.now() + 10000;
        void track(invoke(record.grant, "browser_subscribe", record.args, undefined, true)).catch(
          () => undefined,
        );
      }
      for (const [key, entry] of active) {
        if (!busy.has(key) && entry.tab && entry.tab.expires <= Date.now())
          void track(retire(key, entry)).catch(() =>
            console.error("Browser profile retirement failed"),
          );
      }
    },
    Math.min(1000, options.tabMs),
  );
  reaper.unref();

  const profileKey = (grant: Grant) =>
    digest(
      JSON.stringify([
        options.organization,
        grant.app,
        grant.identity,
        [...grant.origins].sort(),
        ...(grant.imageOrigins?.length ? [[...grant.imageOrigins].sort()] : []),
        ...(grant.watchers ? ["watchers"] : []),
        ...(grant.declared ? [grant.startUrl, grant.realtime] : []),
        ...(grant.declared && grant.web ? ["web"] : []),
        ...(grant.viewerUser ? [grant.viewerUser] : []),
      ]),
    );
  const invoke = async (
    grant: Grant,
    method: string,
    args: Readonly<Record<string, unknown>>,
    owner?: string,
    resume = false,
  ) => {
    const key = profileKey(grant);
    if (stopped || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
    if (busy.has(key)) throw new ProfileBusy("Unavailable");
    if (args.identity !== "managed" || args.target !== "headless") throw new Error("Invalid scope");
    if (
      method === "browser_request_inspection" &&
      !owner &&
      grant.startUrl &&
      args.url === grant.startUrl
    )
      return { ...metadata, tabId: "", ...approvals.request(key, args.scope) };
    busy.add(key);
    try {
      let entry = active.get(key);
      if (entry?.context.isClosed() || entry?.tab?.page.isClosed()) {
        await discard(key);
        entry = undefined;
      }
      const subscribing = method === "browser_subscribe" && !owner;
      const watching = (subscribing || method === "browser_watch") && !owner;
      const registered = subscriptions.get(key);
      if (!owner && grant.watchers && method === "browser_unsubscribe") {
        if (registered && registered.id === args.subscription) {
          subscriptions.delete(key);
          if (entry?.tab?.delivery) await discard(key, true);
        }
        return { ...metadata, tabId: "", stopped: true };
      }
      if (
        !owner &&
        grant.watchers &&
        (method === "browser_signals" || method === "browser_observe_snapshot")
      ) {
        const watched = entry?.tab;
        if (
          !watched?.delivery ||
          watched.delivery.subscription !== args.subscription ||
          !allowed(watched.page.url(), [watched.origin]) ||
          watched.expires <= Date.now()
        )
          throw new Error("Watcher unavailable");
        if (method === "browser_signals")
          return { ...metadata, tabId: "", ...watched.delivery.claim(args.nonce) };
        if (!watched.delivery.canInspect(args.nonce)) throw new Error("Unknown delivery");
        const snapshot = await bounded(
          primitive(watched.page, watched.origin, { action: "snapshot" }),
          5000,
        );
        if (
          !watched.delivery.canInspect(args.nonce) ||
          !allowed(watched.page.url(), [watched.origin])
        )
          throw new Error("Expired");
        return { ...metadata, tabId: "", snapshot };
      }
      if (!subscribing && registered && (watching || method === "browser_unwatch"))
        throw new ProfileBusy("Live Watcher active");
      if (
        watching &&
        (!grant.watchers ||
          !grant.startUrl ||
          args.inspection !== undefined ||
          args.observeNetwork !== undefined)
      )
        throw new Error("Watchers unavailable");
      if (method === "browser_unwatch" && !owner && grant.watchers) {
        if (entry?.tab?.watcher) await discard(key, true);
        return { ...metadata, tabId: "", stopped: true };
      }
      if (method === "browser_open_tab" || watching) {
        const address = watching ? grant.startUrl : args.url;
        if (typeof address !== "string" || !allowed(address, toolOrigins(grant)))
          throw new Error("Denied");
        const reuseKey =
          !owner &&
          !watching &&
          !registered &&
          args.observeNetwork === undefined &&
          args.inspection === undefined &&
          address === grant.startUrl &&
          typeof args.reuseKey === "string" &&
          args.reuseKey.length <= 128
            ? args.reuseKey
            : undefined;
        const idle = entry?.tab;
        if (idle?.reuse?.idle) {
          if (
            reuseKey &&
            idle.reuse.key === reuseKey &&
            idle.reuse.url === address &&
            idle.expires > Date.now() &&
            idle.page.url() === address
          ) {
            idle.reuse.idle = false;
            idle.reuse.grantDeadline = grant.expiresAt;
            idle.id = randomUUID();
            idle.expires = Math.min(Date.now() + options.tabMs, grant.expiresAt);
            return { ...metadata, tabId: idle.id, url: address };
          }
          await discard(key, true);
          entry = undefined;
        }
        const sources = watching
          ? watcherSources(args.sources, grant.realtime === true)
          : undefined;
        const hook = subscribing ? registration(args.hook) : undefined;
        const target = options.watcherTarget;
        let activate: (() => void) | undefined;
        let expires = Math.min(grant.expiresAt, Date.now() + options.tabMs);
        if (hook && sources) {
          if (!target || !grant.declared) throw new Error("Live Watchers unavailable");
          if (!registered && subscriptions.size >= options.maxContexts)
            throw new Error("Watcher capacity");
          expires =
            resume && registered
              ? registered.expires
              : Math.min(grant.expiresAt, Date.now() + 12 * 60000);
          const register = () =>
            subscriptions.set(key, {
              grant,
              expires,
              id: hook.subscription,
              args: { identity: "managed", target: "headless", hook, sources },
              retryAt: Date.now() + (resume ? 10000 : 1000),
            });
          if (entry?.tab && !entry.tab.watcher) {
            register();
            return { ...metadata, tabId: "", subscribed: true };
          }
          activate = register;
        }
        if (entry?.tab?.watcher) {
          const tab = entry.tab;
          if (
            sources &&
            tab.watcher &&
            tab.expires > Date.now() &&
            allowed(tab.page.url(), [tab.origin]) &&
            tab.delivery?.subscription === hook?.subscription &&
            tab.watcher.sources === JSON.stringify(sources)
          ) {
            activate?.();
            tab.expires = expires;
            if (hook) return { ...metadata, tabId: "", subscribed: true };
            return { ...metadata, tabId: "", ...tab.watcher.read(args.after) };
          }
          await discard(key, true);
          entry = undefined;
        }
        const existing = entry?.tab;
        if (existing) {
          const viewer = existing.viewer;
          if (!owner || !viewer || viewer.owner !== owner) throw new ProfileBusy("Denied");
          if (viewer.deadline <= Date.now() || existing.expires <= Date.now()) {
            await discard(key, true);
            entry = undefined;
          } else {
            if (!allowed(existing.page.url(), viewerOrigins(grant, existing.origin)))
              throw new Error("Origin changed");
            // external: pagehide can deliver a keepalive close after the next window opens.
            viewer.stream?.close();
            existing.id = randomUUID();
            existing.expires = Math.min(
              viewer.deadline,
              grant.expiresAt,
              Date.now() + options.tabMs,
            );
            return { ...metadata, tabId: existing.id, url: existing.page.url() };
          }
        }
        if (
          args.inspection !== undefined &&
          (owner || args.observeNetwork !== true || address !== grant.startUrl)
        )
          throw new Error("Invalid inspection scope");
        const inspection = approvals.consume(key, args.inspection);
        if (!entry) {
          const pending = [...busy].filter((id) => !active.has(id)).length;
          if (active.size + pending > options.maxContexts) {
            const victim = [...active].find(([id, item]) => !busy.has(id) && item.tab?.reuse?.idle);
            if (!victim) throw new Error("Capacity");
            await retire(...victim);
            if (stopped || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
          }
          const context = await runtime.open(
            key,
            grant.origins,
            store,
            grant.realtime === true,
            grant.imageOrigins,
          );
          entry = { context };
          active.set(key, entry);
        }
        try {
          const page = await runtime.page(key, grant.declared && grant.web === true);
          const origin = new URL(address).origin;
          const watcher = sources ? await startWatcher(page, origin, sources) : undefined;
          const network =
            !owner && args.observeNetwork === true ? observe(page, origin) : undefined;
          const detail = inspection ? await inspect(page, origin, inspection) : undefined;
          const size = viewport(args.width, args.height);
          const audio = owner ? await tabAudio(page) : undefined;
          if (owner) await page.setViewportSize(size);
          const response = await page.goto(address, {
            waitUntil: "domcontentloaded",
            timeout: 15000,
          });
          if (
            !response ||
            (!owner && !response.ok()) ||
            !allowed(page.url(), owner ? viewerOrigins(grant, origin) : [origin]) ||
            grant.expiresAt <= Date.now()
          )
            throw new Error("Unexpected origin");
          if (sources?.selector)
            await bounded(
              page.evaluate((selector) => {
                document.querySelector(selector);
              }, sources.selector),
              2000,
            );
          network?.ready();
          const id = randomUUID();
          const viewer =
            owner && audio
              ? {
                  owner,
                  audio,
                  deadline: Math.min(Date.now() + 1800000, grant.expiresAt),
                  controller: interactive(page, size),
                }
              : undefined;
          entry.tab = {
            page,
            ...(reuseKey
              ? {
                  reuse: {
                    key: reuseKey,
                    url: address,
                    idle: false,
                    grantDeadline: grant.expiresAt,
                  },
                }
              : {}),
            ...(watcher ? { watcher } : {}),
            ...(viewer ? { viewer } : {}),
            id,
            origin,
            ...(network ? { network } : {}),
            ...(detail ? { detail } : {}),
            expires,
          };
          if (hook && watcher && target) {
            const tab = entry.tab;
            tab.delivery = deliverActivity(
              target,
              grant.app,
              hook,
              watcher,
              () =>
                !stopped &&
                active.get(key)?.tab === tab &&
                subscriptions.get(key)?.id === hook.subscription &&
                tab.expires > Date.now() &&
                !page.isClosed() &&
                !!allowed(page.url(), [origin]),
              () => {
                if (subscriptions.get(key)?.id === hook.subscription) {
                  subscriptions.delete(key);
                  tab.expires = 0;
                }
              },
            );
            activate?.();
            return { ...metadata, tabId: "", subscribed: true };
          }
          if (watcher) return { ...metadata, tabId: "", ...watcher.read(args.after) };
          return { ...metadata, tabId: id, url: page.url() };
        } catch (error) {
          await discard(key);
          throw error;
        }
      }
      const tab = entry?.tab;
      if (
        !entry ||
        !tab ||
        tab.watcher ||
        tab.reuse?.idle ||
        tab.viewer?.owner !== owner ||
        tab.id !== args.tabId ||
        tab.expires <= Date.now()
      )
        throw new ViewerEnded("Unknown tab");
      const tabId = tab.id;
      if (method === "browser_close_tab") {
        const idleMs = args.keepAliveMs === undefined ? 60_000 : args.keepAliveMs;
        if (
          tab.reuse &&
          args.keepWarm === true &&
          typeof idleMs === "number" &&
          Number.isInteger(idleMs) &&
          idleMs > 0 &&
          idleMs <= 900_000 &&
          tab.page.url() === tab.reuse.url
        ) {
          tab.reuse.idle = true;
          tab.expires = Math.min(tab.reuse.grantDeadline, grant.expiresAt, Date.now() + idleMs);
          return { ...metadata, tabId, ok: true, session: "pending" as const };
        }
        try {
          tab.detail?.close();
          tab.network?.close();
          tab.viewer?.stream?.close();
          if (tab.viewer) await bounded(tab.viewer.controller.close(), 2000);
          await bounded(tab.page.close(), 2000);
          active.delete(key);
          const session = await runtime.release(key, true);
          if (!session) throw new Error("Unconfirmed browser release");
          return { ...metadata, tabId, ok: true, session };
        } catch (error) {
          await discard(key);
          throw error;
        }
      }
      if (!allowed(tab.page.url(), tab.viewer ? viewerOrigins(grant, tab.origin) : [tab.origin]))
        throw new Error("Origin changed");
      if (tab.viewer) {
        tab.expires = Math.min(tab.viewer.deadline, Date.now() + options.tabMs);
        if (method === "signal") {
          if (!tab.viewer.stream) throw new ViewerEnded("Unknown stream");
          tab.viewer.stream.signal(args.answer);
          return { ...metadata, tabId };
        }
        if (method === "frame" || method === "stream") {
          const viewer = tab.viewer;
          const size = viewport(args.width, args.height);
          if (viewer.controller.width !== size.width || viewer.controller.height !== size.height) {
            viewer.stream?.close();
            await viewer.controller.close();
            viewer.controller = interactive(tab.page, size);
          }
          if (method === "stream") {
            viewer.stream?.close();
            return { ...metadata, tabId };
          }
          const frame = await bounded(viewer.controller.frame(), 5000);
          if (
            frame.image.length > 2 * 1024 * 1024 ||
            !allowed(frame.url, viewerOrigins(grant, tab.origin))
          )
            throw new Error("Origin changed");
          return { ...frame, url: new URL(frame.url).origin, tabId };
        }
        if (method !== "input") throw new Error("Unavailable");
        await bounded(tab.viewer.controller.input(args.event), 10000);
        return { tabId };
      }
      if (method === "browser_action") {
        const run = async () => {
          switch (args.action) {
            case "steps": {
              const steps: unknown = args.steps;
              if (!Array.isArray(steps) || steps.length > 25 || !steps.every(isStep))
                throw new Error("Invalid steps");
              const deadline = Math.min(tab.expires, Date.now() + 20000);
              for (const [index, step] of steps.entries()) {
                const execute = () => primitive(tab.page, tab.origin, step);
                if (Date.now() >= deadline || !allowed(tab.page.url(), [tab.origin]))
                  throw new DeadlineExceeded();
                try {
                  if (tab.network) await tab.network.action(step, execute);
                  else await execute();
                } catch {
                  return { failed: index, refused: step.action === "fill" };
                }
              }
              return {};
            }
            case "network":
              if (!tab.network) throw new Error("Network observation disabled");
              await tab.network.settle();
              return {
                ...tab.network.list(),
                ...(tab.detail ? { detail: await tab.detail.read() } : {}),
              };
            case "fetch":
              return requestJson(tab.page, tab.origin, args, tab.expires);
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
        try {
          const limit = args.action === "steps" ? 26000 : args.action === "fetch" ? 12000 : 10000;
          const operation =
            tab.network && args.action !== "network" && args.action !== "steps"
              ? tab.network.action(args, run)
              : run();
          const value = await bounded(operation, Math.min(limit, tab.expires - Date.now()));
          if (!allowed(tab.page.url(), [tab.origin]) || tab.expires <= Date.now())
            throw new Error("Expired or changed origin");
          return { ...metadata, tabId, ok: true, value };
        } catch (error) {
          if (
            error instanceof DeadlineExceeded ||
            error instanceof RequestDeadlineExceeded ||
            tab.page.isClosed() ||
            !allowed(tab.page.url(), [tab.origin])
          )
            await discard(key);
          throw error;
        }
      }
      if (method !== "browser_eval" || typeof args.expression !== "string")
        throw new Error("Denied");
      try {
        const value: unknown = await bounded(
          tab.page.evaluate(args.expression),
          Math.min(10000, tab.expires - Date.now()),
        );
        if (!allowed(tab.page.url(), [tab.origin])) throw new Error("Unexpected origin");
        return { ...metadata, tabId, value };
      } catch (error) {
        await discard(key);
        throw error;
      }
    } finally {
      busy.delete(key);
    }
  };
  return {
    invoke: (grant: Grant, method: string, args: Readonly<Record<string, unknown>>) =>
      track(invoke(grant, method, args)),
    async view(
      grant: Grant,
      owner: string,
      action: string,
      args: Readonly<Record<string, unknown>>,
      response?: ServerResponse,
    ) {
      if (!grant.startUrl || !owner) throw new Error("No viewer");
      const origin = new URL(grant.startUrl).origin;
      if (action === "open") {
        const review = approvals.review(profileKey(grant), args.decision);
        if (review) return { ...review, origin };
      }
      const method =
        action === "open" ? "browser_open_tab" : action === "close" ? "browser_close_tab" : action;
      const prior = queue.get(owner) ?? Promise.resolve();
      const request = prior.then(() =>
        invoke(
          grant,
          method,
          {
            identity: "managed",
            target: "headless",
            url: grant.startUrl,
            tabId: args.session,
            event: args.event,
            answer: args.answer,
            width: args.width,
            height: args.height,
          },
          owner,
        ),
      );
      const tail = request.then(
        () => undefined,
        () => undefined,
      );
      queue.set(owner, tail);
      const result = await request.finally(() => {
        if (queue.get(owner) === tail) queue.delete(owner);
      });
      if (action === "stream" && response) {
        const key = profileKey(grant);
        const tab = active.get(key)?.tab;
        const viewer = tab?.viewer;
        if (
          !tab ||
          !viewer ||
          viewer.owner !== owner ||
          tab.id !== args.session ||
          response.destroyed
        )
          throw new ViewerEnded("Unknown tab");
        const valid = () =>
          !stopped &&
          active.get(key)?.tab === tab &&
          tab.id === args.session &&
          !tab.page.isClosed() &&
          tab.expires > Date.now() &&
          !!allowed(tab.page.url(), viewerOrigins(grant, tab.origin));
        viewer.stream = liveStream(
          response,
          viewer.controller,
          viewer.audio,
          valid,
          (event) => this.view(grant, owner, "input", { session: args.session, event }),
          args.rtc === true ? (options.turn ?? options.localPeer ?? false) : false,
        );
        return {};
      }
      if (action === "open") return { session: result.tabId, origin };
      if ("image" in result)
        return {
          image: result.image,
          width: result.width,
          height: result.height,
          url: result.url,
        };
      return {};
    },
    async close() {
      clearInterval(reaper);
      stopped = true;
      subscriptions.clear();
      await Promise.allSettled([...queue.values(), ...pending]);
      const results = await Promise.allSettled(
        [...active].map(([key, entry]) => retire(key, entry, true)),
      );
      await runtime.close();
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Browser drain failed");
    },
  };
};
