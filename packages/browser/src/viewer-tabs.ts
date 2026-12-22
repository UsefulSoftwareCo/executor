import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { tabAudio } from "./audio.ts";
import type { inspections } from "./inspection.ts";
import { interactive, viewport } from "./interactive.ts";
import {
  allowed,
  bounded,
  ViewerEnded,
  type Args,
  type LiveProfile,
  type LiveProfiles,
  type ViewerTab,
} from "./live-profiles.ts";
import { focusWindow } from "./partitions.ts";
import { publicSignIn, toolOrigins, type Grant, type OriginPolicy } from "./policy.ts";
import { viewerExtension, type createRuntime } from "./runtime.ts";
import { liveStream, videoBudget } from "./stream.ts";
import { captureTab, type TabCapture } from "./tab-capture.ts";
import { ProfileBusy } from "./turns.ts";
import { parseUrl } from "./url.ts";

const viewerMs = 1_800_000;
const codecNames = ["avc1.42E033", "avc1.42E028", "vp8"];

interface ViewerReply {
  origin?: string;
  inspection?: unknown;
  reviewed?: boolean;
  native?: true;
  session?: string;
  publicSignIn?: true;
  saved?: boolean;
  image?: string;
  blockedOrigin?: string;
  width?: number;
  height?: number;
  url?: string;
}

export const viewerTabs = (
  profiles: LiveProfiles,
  runtime: ReturnType<typeof createRuntime>,
  approvals: ReturnType<typeof inspections>,
) => {
  const { active, lanes, options } = profiles;
  const originsFor = (grant: Grant, origin: string): OriginPolicy =>
    profiles.publicSignInFor(grant) ? publicSignIn : grant.declared ? grant.origins : [origin];

  const leased = (key: string, owner: string, id: unknown) => {
    const tab = active.get(key)?.tab;
    if (tab?.kind !== "viewer" || tab.owner !== owner || tab.id !== id || tab.expires <= Date.now())
      throw new ViewerEnded("Unknown tab");
    return tab;
  };

  const resume = async (key: string, grant: Grant, owner: string) => {
    const tab = await profiles.yieldTab(key);
    if (!tab) return undefined;
    if (tab.kind === "native" && tab.owner === owner && tab.expires > Date.now()) {
      await focusWindow(tab.page);
      return { native: true as const };
    }
    if (tab.kind !== "viewer" || tab.owner !== owner) throw new ProfileBusy("Denied");
    if (tab.deadline <= Date.now() || tab.expires <= Date.now()) {
      await profiles.discard(key, true);
      return undefined;
    }
    if (!allowed(tab.page.url(), originsFor(grant, tab.origin))) throw new Error("Origin changed");
    // external: pagehide can deliver a keepalive close after the next window opens.
    tab.stream?.close();
    tab.id = randomUUID();
    tab.expires = Math.min(tab.deadline, grant.expiresAt, Date.now() + options.tabMs);
    return tab;
  };

  const saveOnClose = (key: string, profile: LiveProfile, page: ViewerTab["page"]) =>
    page.once("close", () => {
      if (!profiles.stopped() && active.get(key) === profile)
        void profiles
          .track(profiles.retire(key, profile, true))
          .catch(() => console.error("Browser window checkpoint failed"));
    });

  const start = async (key: string, grant: Grant, owner: string, address: string, args: Args) => {
    const { profile, native } = await profiles.acquire(key, grant, {
      viewer: true,
      native: options.nativeWindow === true && args.native === true,
    });
    try {
      const { origin } = new URL(address);
      const page = await runtime.page(key, native ? origin : undefined, !!grant.declared, true);
      const size = viewport(args.width, args.height);
      const audio = native ? undefined : await tabAudio(page);
      if (!native) await page.setViewportSize(size);
      await profiles.visit(page, address, grant, originsFor(grant, origin), { viewer: true });
      if (profiles.revoked(key)) throw new Error("Deleted profile");
      const deadline = Math.min(Date.now() + viewerMs, grant.expiresAt);
      const shared = { page, id: randomUUID(), origin, owner };
      if (!audio) {
        profile.tab = { ...shared, kind: "native", expires: deadline };
        saveOnClose(key, profile, page);
        return { native: true as const };
      }
      const tab: ViewerTab = {
        ...shared,
        kind: "viewer",
        expires: Math.min(grant.expiresAt, Date.now() + options.tabMs),
        deadline,
        audio,
        controller: interactive(page, size),
      };
      profile.tab = tab;
      return tab;
    } catch (error) {
      await profiles.discard(key);
      throw error;
    }
  };

  const open = async (
    key: string,
    grant: Grant,
    owner: string,
    address: string,
    args: Args,
  ): Promise<ViewerReply> => {
    if (!allowed(address, toolOrigins(grant))) throw new Error("Denied");
    await profiles.current(key);
    const { origin } = new URL(address);
    const tab =
      (await resume(key, grant, owner)) ?? (await start(key, grant, owner, address, args));
    if ("native" in tab) return { native: true, origin };
    return {
      session: tab.id,
      origin: new URL(tab.page.url()).origin,
      ...(profiles.publicSignInFor(grant) ? { publicSignIn: true } : {}),
    };
  };

  const close = async (key: string, tab: ViewerTab) => {
    try {
      tab.stream?.close();
      await bounded(tab.controller.close(), 2000);
      await bounded(tab.page.close(), 2000);
      active.delete(key);
      const session = await runtime.release(key, true);
      if (!session) throw new Error("Unconfirmed browser release");
      lanes.wake(key);
      return { saved: session === "saved" };
    } catch (error) {
      await profiles.discard(key);
      throw error;
    }
  };

  const fit = async (tab: ViewerTab, args: Args) => {
    const size = viewport(args.width, args.height);
    if (tab.controller.width === size.width && tab.controller.height === size.height) return;
    tab.stream?.close();
    await tab.controller.close();
    tab.controller = interactive(tab.page, size);
  };

  const act = async (
    tab: ViewerTab,
    grant: Grant,
    action: string,
    args: Args,
  ): Promise<ViewerReply> => {
    const origins = originsFor(grant, tab.origin);
    if (!allowed(tab.page.url(), origins)) throw new Error("Origin changed");
    tab.expires = Math.min(tab.deadline, Date.now() + options.tabMs);
    switch (action) {
      case "signal":
        if (!tab.stream) throw new ViewerEnded("Unknown stream");
        await tab.stream.signal(args.answer);
        return {};
      case "stream":
        await fit(tab, args);
        tab.stream?.close();
        return {};
      case "frame": {
        await fit(tab, args);
        const frame = await bounded(tab.controller.frame(), 5000);
        if (frame.image.length > 2 * 1024 * 1024 || !allowed(frame.url, origins))
          throw new Error("Origin changed");
        return {
          image: frame.image,
          blockedOrigin: tab.controller.blockedOrigin(),
          width: frame.width,
          height: frame.height,
          url: new URL(frame.url).origin,
        };
      }
      case "input":
        await bounded(tab.controller.input(args.event), 10000);
        return {};
      default:
        throw new Error("Unavailable");
    }
  };

  // external: Chromium's tab-capture autoscaler can double the layout viewport of an out-of-process frame without growing its owner.
  const hasCrossOriginFrame = (tab: ViewerTab) => {
    const main = tab.page.mainFrame();
    const origin = parseUrl(main.url())?.origin;
    return tab.page.frames().some((frame) => {
      if (frame === main) return false;
      const url = parseUrl(frame.url());
      return url?.protocol === "https:" && url.origin !== origin;
    });
  };

  const stream = async (
    key: string,
    grant: Grant,
    owner: string,
    args: Args,
    response: ServerResponse,
    input: (event: unknown) => Promise<unknown>,
  ): Promise<ViewerReply> => {
    const tab = leased(key, owner, args.session);
    if (response.destroyed) throw new ViewerEnded("Unknown tab");
    const generation = Symbol();
    tab.generation = generation;
    const { controller } = tab;
    const valid = () =>
      tab.generation === generation &&
      controller === tab.controller &&
      !profiles.revoked(key) &&
      active.get(key)?.tab === tab &&
      tab.id === args.session &&
      !tab.page.isClosed() &&
      tab.expires > Date.now() &&
      allowed(tab.page.url(), originsFor(grant, tab.origin));
    const extension = viewerExtension(tab.page);
    const offered = args.codecs;
    const codecs = codecNames.filter((codec) => Array.isArray(offered) && offered.includes(codec));
    let live: ReturnType<typeof liveStream> | undefined;
    let capture: TabCapture | undefined;
    let initialRate: number | undefined;
    if (extension && codecs.length && !hasCrossOriginFrame(tab)) {
      const pixels = await controller.density(
        args.pixelRatio,
        viewport(args.width, args.height, true),
      );
      initialRate = videoBudget(pixels.width, pixels.height);
      const starting = captureTab(tab.page, extension, {
        ...pixels,
        codecs,
        bitrate: initialRate,
        video: (chunk) => (capture ? (live?.video(chunk) ?? false) : true),
        audio: (pcm) => {
          if (capture) live?.sound(pcm);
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
    live = liveStream(
      response,
      controller,
      tab.audio,
      valid,
      input,
      args.rtc === true ? (options.turn ?? options.localPeer ?? false) : false,
      capture,
      args.lossless === true,
      args.adaptive === true ? initialRate : undefined,
    );
    tab.stream = live;
    if (capture) {
      const reconnectWithoutVideo = () => {
        if (valid() && hasCrossOriginFrame(tab)) live?.close();
      };
      const detach = () => tab.page.off("framenavigated", reconnectWithoutVideo);
      tab.page.on("framenavigated", reconnectWithoutVideo);
      void capture.closed.then(detach, detach);
      reconnectWithoutVideo();
    }
    return {};
  };

  const request = async (
    grant: Grant,
    owner: string,
    action: string,
    args: Args,
  ): Promise<ViewerReply> => {
    const address = grant.url;
    if (!address || !owner) throw new Error("No viewer");
    const key = profiles.keyOf(grant);
    if (action === "open") {
      const review = approvals.review(key, args.decision);
      if (review) return { ...review, origin: new URL(address).origin };
      const tab = active.get(key)?.tab;
      if (tab?.kind === "tool" && !tab.reuse?.idle && !tab.page.isClosed())
        throw new ProfileBusy("Denied");
    }
    return lanes.run(key, async () => {
      profiles.requireAccess(key, grant);
      if (action === "open") return open(key, grant, owner, address, args);
      const tab = leased(key, owner, args.session);
      return action === "close" ? close(key, tab) : act(tab, grant, action, args);
    });
  };

  return {
    async view(grant: Grant, owner: string, action: string, args: Args, response?: ServerResponse) {
      const result = await request(grant, owner, action, args);
      if (action !== "stream" || !response) return result;
      return stream(profiles.keyOf(grant), grant, owner, args, response, (event) =>
        request(grant, owner, "input", { session: args.session, event }),
      );
    },
  };
};
