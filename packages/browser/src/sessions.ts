import { parseUrl } from "./url.ts";
import { focusWindow } from "./partitions.ts";
import { deliverActivity, registration, type WatcherTarget } from "./watcher-delivery.ts";
import { startWatcher, watcherSources } from "./watchers.ts";
import type { ServerResponse } from "node:http";
import { tabAudio } from "./audio.ts";
import { liveStream, videoBudget } from "./stream.ts";
import { inspect, inspections } from "./inspection.ts";
import { primitive } from "./primitives.ts";
import { stepActions, observe, requestJson, RequestDeadlineExceeded } from "./network.ts";
import { interactive, viewport } from "./interactive.ts";
import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "playwright";
import { captureTab, type TabCapture } from "./tab-capture.ts";
import { NativeWindowUnavailable, viewerExtension, type createRuntime } from "./runtime.ts";
import { digest, type snapshots } from "./state.ts";
import {
  allowsDestination,
  publicSignIn,
  profileDescriptor,
  toolOrigins,
  type Grant,
  type OriginPolicy,
} from "./policy.ts";

interface Active {
  context: BrowserContext;
  tab?: {
    page: Page;
    reuse?: { idle: boolean; grantDeadline: number };
    delivery?: ReturnType<typeof deliverActivity>;
    watcher?: Awaited<ReturnType<typeof startWatcher>>;
    detail?: Awaited<ReturnType<typeof inspect>>;
    network?: ReturnType<typeof observe>;
    id: string;
    expires: number;
    origin: string;
    nativeOwner?: string;
    viewer?: {
      owner: string;
      deadline: number;
      audio: Awaited<ReturnType<typeof tabAudio>>;
      generation?: symbol;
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
const allowed = (value: string, origins: OriginPolicy) => {
  const url = parseUrl(value);
  return (
    url &&
    !url.username &&
    !url.password &&
    url.protocol === "https:" &&
    allowsDestination(origins, url.origin)
  );
};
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
    publicViewer?: boolean;
    nativeWindow?: boolean;
    organization: string;
    maxContexts: number;
    tabMs: number;
  },
) => {
  const canSignIn = (grant: Grant) => options.publicViewer === true && grant.declared === true;
  const viewerOrigins = (grant: Grant, origin: string): OriginPolicy =>
    canSignIn(grant) ? publicSignIn : grant.declared ? grant.origins : [origin];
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
  const checkpoints = new Map<string, Promise<void>>();
  const retire = async (key: string, entry: Active, drain = false) => {
    busy.add(key);
    try {
      await discard(
        key,
        drain ||
          !!entry.tab?.reuse?.idle ||
          !!entry.tab?.nativeOwner ||
          !!entry.tab?.viewer ||
          !!entry.tab?.watcher,
      );
    } finally {
      busy.delete(key);
    }
  };
  const reaper = setInterval(
    () => {
      for (const [key, record] of subscriptions) {
        if (revoked(key) || record.expires <= Date.now()) {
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
        if (
          !busy.has(key) &&
          entry.tab &&
          (entry.tab.expires <= Date.now() || (entry.tab.nativeOwner && entry.tab.page.isClosed()))
        )
          void track(retire(key, entry)).catch(() =>
            console.error("Browser profile retirement failed"),
          );
      }
    },
    Math.min(1000, options.tabMs),
  );
  reaper.unref();

  const profileKey = (grant: Grant) => {
    const id = digest(profileDescriptor(options.organization, grant));
    return grant.identity.startsWith("profile:") ? digest(grant.identity.slice(8)) + "." + id : id;
  };
  const erased = new Set<string>();
  const revoked = (key: string) => stopped || erased.has(key.split(".")[0] ?? "");
  const invoke = async (
    grant: Grant,
    method: string,
    args: Readonly<Record<string, unknown>>,
    owner?: string,
    resume = false,
  ) => {
    const key = profileKey(grant);
    const checkpoint = checkpoints.get(key);
    if (checkpoint) await checkpoint;
    if (revoked(key) || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
    if (busy.has(key)) throw new ProfileBusy("Unavailable");
    if (args.identity !== "managed" || args.target !== "headless") throw new Error("Invalid scope");
    if (method === "browser_request_inspection" && !owner && grant.url && args.url === grant.url)
      return { ...metadata, tabId: "", ...approvals.request(key, args.scope) };
    busy.add(key);
    try {
      let entry = active.get(key);
      if (entry?.context.isClosed() || entry?.tab?.page.isClosed()) {
        await discard(key, !!entry.tab?.nativeOwner);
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
          !grant.url ||
          args.inspection !== undefined ||
          args.observeNetwork !== undefined)
      )
        throw new Error("Watchers unavailable");
      if (method === "browser_unwatch" && !owner && grant.watchers) {
        if (entry?.tab?.watcher) await discard(key, true);
        return { ...metadata, tabId: "", stopped: true };
      }
      if (method === "browser_open_tab" || watching) {
        const address = watching ? grant.url : args.url;
        if (typeof address !== "string" || !allowed(address, toolOrigins(grant)))
          throw new Error("Denied");
        const reusable =
          !owner &&
          !watching &&
          !registered &&
          args.observeNetwork === undefined &&
          args.inspection === undefined;
        const idle = entry?.tab;
        if (idle?.reuse?.idle) {
          if (
            reusable &&
            idle.origin === new URL(address).origin &&
            idle.expires > Date.now() &&
            !idle.page.isClosed() &&
            allowed(idle.page.url(), [idle.origin])
          ) {
            idle.reuse.idle = false;
            if (address !== grant.url && idle.page.url() !== address) {
              try {
                const response = await idle.page.goto(address, {
                  waitUntil: "domcontentloaded",
                  timeout: 15000,
                });
                if (
                  (response && !response.ok()) ||
                  !allowed(idle.page.url(), [idle.origin]) ||
                  grant.expiresAt <= Date.now() ||
                  revoked(key)
                )
                  throw new Error("Unexpected origin");
              } catch (error) {
                await discard(key, true);
                throw error;
              }
            }
            idle.reuse.grantDeadline = grant.expiresAt;
            idle.id = randomUUID();
            idle.expires = Math.min(Date.now() + options.tabMs, grant.expiresAt);
            return { ...metadata, tabId: idle.id, url: idle.page.url() };
          }
          await discard(key, true);
          entry = undefined;
        }
        const sources = watching ? watcherSources(args.sources) : undefined;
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
          if (existing.nativeOwner) {
            if (owner !== existing.nativeOwner || existing.expires <= Date.now())
              throw new ProfileBusy("Denied");
            await focusWindow(existing.page);
            return { ...metadata, tabId: "", native: true };
          }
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
          (owner || args.observeNetwork !== true || address !== grant.url)
        )
          throw new Error("Invalid inspection scope");
        const inspection = approvals.consume(key, args.inspection);
        let native = !!owner && options.nativeWindow === true && args.native === true;
        if (!entry) {
          const pending = [...busy].filter((id) => !active.has(id)).length;
          if (active.size + pending > options.maxContexts) {
            const victim = [...active].find(([id, item]) => !busy.has(id) && item.tab?.reuse?.idle);
            if (!victim) throw new Error("Capacity");
            await retire(...victim);
            if (revoked(key) || grant.expiresAt <= Date.now()) throw new Error("Unavailable");
          }
          const acquire = () =>
            runtime.open(
              key,
              grant.origins,
              store,
              grant.watchers === true || canSignIn(grant),
              native,
              !!owner && !native,
              owner && !native && canSignIn(grant) ? publicSignIn : undefined,
            );
          const context = await acquire().catch((error) => {
            if (!native || !(error instanceof NativeWindowUnavailable)) throw error;
            native = false;
            return acquire();
          });
          if (revoked(key)) {
            await runtime.release(key, false);
            throw new Error("Deleted profile");
          }
          entry = { context };
          active.set(key, entry);
        }
        try {
          const origin = new URL(address).origin;
          const page = await runtime.page(
            key,
            native ? origin : undefined,
            !!grant.declared,
            !!owner,
          );
          const watcher = sources ? await startWatcher(page, origin, sources) : undefined;
          const network =
            !owner && args.observeNetwork === true ? observe(page, origin) : undefined;
          const detail = inspection ? await inspect(page, origin, inspection) : undefined;
          const size = viewport(args.width, args.height);
          const audio = owner && !native ? await tabAudio(page) : undefined;
          if (owner && !native) await page.setViewportSize(size);
          const response = await page.goto(address, {
            waitUntil: owner ? "commit" : "domcontentloaded",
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
          if (revoked(key)) throw new Error("Deleted profile");
          entry.tab = {
            page,
            ...(reusable
              ? {
                  reuse: {
                    idle: false,
                    grantDeadline: grant.expiresAt,
                  },
                }
              : {}),
            ...(watcher ? { watcher } : {}),
            ...(viewer ? { viewer } : {}),
            ...(native && owner ? { nativeOwner: owner } : {}),
            id,
            origin,
            ...(network ? { network } : {}),
            ...(detail ? { detail } : {}),
            expires,
          };
          if (native) {
            entry.tab.expires = Math.min(Date.now() + 1800000, grant.expiresAt);
            const current = entry;
            page.once("close", () => {
              if (!stopped && !busy.has(key) && active.get(key) === current) {
                const saving = track(retire(key, current, true)).finally(() =>
                  checkpoints.delete(key),
                );
                checkpoints.set(key, saving);
                void saving.catch(() => console.error("Browser window checkpoint failed"));
              }
            });
            return { ...metadata, tabId: "", native: true };
          }
          if (hook && watcher && target) {
            const tab = entry.tab;
            tab.delivery = deliverActivity(
              target,
              grant.app,
              hook,
              watcher,
              () =>
                !revoked(key) &&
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
        tab.nativeOwner ||
        tab.reuse?.idle ||
        tab.viewer?.owner !== owner ||
        tab.id !== args.tabId ||
        tab.expires <= Date.now()
      )
        throw new ViewerEnded("Unknown tab");
      const tabId = tab.id;
      if (method === "browser_close_tab") {
        if (tab.reuse && args.keepWarm === true && allowed(tab.page.url(), [tab.origin])) {
          tab.reuse.idle = true;
          tab.expires = Math.min(tab.reuse.grantDeadline, grant.expiresAt, Date.now() + 900_000);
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
          await tab.viewer.stream.signal(args.answer);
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
          return {
            ...frame,
            url: new URL(frame.url).origin,
            tabId,
            blockedOrigin: viewer.controller.blockedOrigin(),
          };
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
      if (!grant.url || !owner) throw new Error("No viewer");
      const origin = new URL(grant.url).origin;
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
            url: grant.url,
            tabId: args.session,
            native: args.native === true,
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
        const generation = Symbol();
        viewer.generation = generation;
        const controller = viewer.controller;
        const valid = () =>
          viewer.generation === generation &&
          controller === viewer.controller &&
          !revoked(key) &&
          active.get(key)?.tab === tab &&
          tab.id === args.session &&
          !tab.page.isClosed() &&
          tab.expires > Date.now() &&
          !!allowed(tab.page.url(), viewerOrigins(grant, tab.origin));
        const extension = viewerExtension(tab.page);
        const offered = args.codecs;
        const codecs = ["avc1.42E033", "avc1.42E028", "vp8"].filter(
          (codec) => Array.isArray(offered) && offered.includes(codec),
        );
        let stream: ReturnType<typeof liveStream> | undefined;
        let capture: TabCapture | undefined;
        let initialRate: number | undefined;
        // Chromium's tab-capture autoscaler can double the layout viewport of an
        // out-of-process frame without growing its owner. Use screencast instead.
        const hasCrossOriginFrame = () => {
          const main = tab.page.mainFrame();
          const origin = parseUrl(main.url())?.origin;
          return tab.page.frames().some((frame) => {
            if (frame === main) return false;
            const url = parseUrl(frame.url());
            return url?.protocol === "https:" && url.origin !== origin;
          });
        };
        if (extension && codecs.length && !hasCrossOriginFrame()) {
          const pixels = await controller.density(
            args.pixelRatio,
            viewport(args.width, args.height, true),
          );
          initialRate = videoBudget(pixels.width, pixels.height);
          const starting = captureTab(tab.page, extension, {
            ...pixels,
            codecs,
            bitrate: initialRate,
            video: (chunk) => (capture ? (stream?.video(chunk) ?? false) : true),
            audio: (pcm) => {
              if (capture) stream?.sound(pcm);
            },
          });
          try {
            capture = await bounded(starting, 3000);
          } catch {
            void starting.then((late) => late.close()).catch(() => undefined);
          }
        }
        if (!capture && valid()) await controller.density(1, viewport(args.width, args.height));
        if (!valid() || response.destroyed) {
          await capture?.close();
          throw new ViewerEnded("Unknown tab");
        }
        stream = liveStream(
          response,
          viewer.controller,
          viewer.audio,
          valid,
          (event) => this.view(grant, owner, "input", { session: args.session, event }),
          args.rtc === true ? (options.turn ?? options.localPeer ?? false) : false,
          capture,
          args.lossless === true,
          args.adaptive === true ? initialRate : undefined,
        );
        viewer.stream = stream;
        if (capture) {
          // The viewer reconnects without video codecs when a stream ends. Keep
          // the tab and profile alive, including frames added after sign-in starts.
          const video = capture;
          const fallback = () => {
            if (valid() && hasCrossOriginFrame()) stream?.close();
          };
          const detach = () => tab.page.off("framenavigated", fallback);
          tab.page.on("framenavigated", fallback);
          void video.closed.then(detach, detach);
          fallback();
        }
        return {};
      }
      if (action === "open")
        return "native" in result && result.native
          ? { native: true, origin }
          : {
              session: result.tabId,
              origin:
                "url" in result && typeof result.url === "string"
                  ? new URL(result.url).origin
                  : origin,
              ...(canSignIn(grant) ? { publicSignIn: true } : {}),
            };
      if (action === "close" && "session" in result) return { saved: result.session === "saved" };
      if ("image" in result)
        return {
          image: result.image,
          blockedOrigin: result.blockedOrigin,
          width: result.width,
          height: result.height,
          url: result.url,
        };
      return {};
    },
    async erase(account?: string) {
      const prefix = account && digest(account);
      if (prefix) {
        erased.add(prefix);
      } else stopped = true;
      const matches = (key: string) => !prefix || key.startsWith(prefix + ".");
      for (const key of subscriptions.keys()) if (matches(key)) subscriptions.delete(key);
      await store.erase(prefix);
      await runtime.forget(matches);
      for (const key of active.keys()) if (matches(key)) await discard(key);
      for (const key of subscriptions.keys()) if (matches(key)) subscriptions.delete(key);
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
