import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { Schema } from "effect";
import type { Page } from "playwright";
import { interactive, isMove, viewport } from "./interactive.ts";
import {
  bounded,
  ViewerEnded,
  type Args,
  type LiveProfiles,
  type ViewerTab,
} from "./live-profiles.ts";
import { allowed, publicSignIn, type Grant, type OriginPolicy } from "./policy.ts";
import { viewerExtension } from "./browse.ts";
import type { createRuntime } from "./runtime.ts";
import { liveStream } from "./stream.ts";
import { ProfileBusy } from "./turns.ts";

const viewerMs = 1_800_000;
const closesPopup = Schema.is(Schema.Struct({ type: Schema.Literal("close-popup") }));
const codecNames = ["av01.0.13M.08", "avc1.42E033", "avc1.42E028", "vp8"];

interface ViewerReply {
  origin?: string;
  session?: string;
  publicSignIn?: true;
  saved?: boolean;
}

export const viewerTabs = (profiles: LiveProfiles, runtime: ReturnType<typeof createRuntime>) => {
  const { active, lanes, options } = profiles;
  const originsFor = (grant: Grant): OriginPolicy =>
    options.publicViewer ? publicSignIn : grant.origins;

  const leased = (key: string, owner: string, id: unknown) => {
    const tab = active.get(key)?.tab;
    if (tab?.kind !== "viewer" || tab.owner !== owner || tab.id !== id || tab.expires <= Date.now())
      throw new ViewerEnded("Unknown tab");
    return tab;
  };

  const resume = async (key: string, grant: Grant, owner: string) => {
    const tab = await profiles.yieldTab(key);
    if (!tab) return undefined;
    if (tab.kind !== "viewer" || tab.owner !== owner) throw new ProfileBusy("Denied");
    if (tab.deadline <= Date.now() || tab.expires <= Date.now()) {
      await profiles.discard(key, true);
      return undefined;
    }
    if (!allowed(tab.page.url(), originsFor(grant))) throw new Error("Origin changed");
    // external: pagehide can deliver a keepalive close after the next window opens.
    tab.stream?.close();
    tab.id = randomUUID();
    tab.expires = Math.min(tab.deadline, grant.expiresAt, Date.now() + options.tabMs);
    return tab;
  };

  const show = (tab: ViewerTab, page: Page) => {
    const { width, height, display, scale } = tab.controller;
    tab.page = page;
    // external: A stream refuses to write for a closed page, so the popup must already be replaced here.
    tab.stream?.switched();
    void tab.controller.close();
    tab.controller = interactive(page, { width, height }, { display, pixelRatio: scale });
  };

  const showPopup = (tab: ViewerTab, popup: Page) => {
    if (popup.isClosed()) return;
    tab.behind.push(tab.page);
    show(tab, popup);
    popup.once("close", () => {
      if (tab.page === popup) {
        const previous = tab.behind.pop();
        if (previous) show(tab, previous);
      } else tab.behind = tab.behind.filter((page) => page !== popup);
    });
  };

  const start = async (key: string, grant: Grant, owner: string, args: Args) => {
    const profile = await profiles.acquire(key, grant, true);
    try {
      const page = await runtime.page(key, true, (popup) => {
        const { tab } = profile;
        if (tab?.kind !== "viewer") return void popup.close().catch(() => undefined);
        showPopup(tab, popup);
      });
      const controller = interactive(page, viewport(args.width, args.height), {
        display: args.screen,
        pixelRatio: args.pixelRatio,
      });
      await controller.ready;
      await profiles.visit(page, grant.url, grant, originsFor(grant), { viewer: true });
      if (profiles.revoked(key)) throw new Error("Deleted profile");
      const deadline = Math.min(Date.now() + viewerMs, grant.expiresAt);
      const tab: ViewerTab = {
        kind: "viewer",
        page,
        id: randomUUID(),
        owner,
        expires: Math.min(grant.expiresAt, Date.now() + options.tabMs),
        deadline,
        behind: [],
        controller,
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
    args: Args,
  ): Promise<ViewerReply> => {
    await profiles.current(key, grant);
    const tab = (await resume(key, grant, owner)) ?? (await start(key, grant, owner, args));
    return {
      session: tab.id,
      origin: new URL(tab.page.url()).origin,
      ...(options.publicViewer ? { publicSignIn: true } : {}),
    };
  };

  const fit = async (tab: ViewerTab, args: Args) => {
    const size = viewport(args.width, args.height);
    if (tab.controller.width === size.width && tab.controller.height === size.height) return;
    tab.stream?.close();
    await tab.controller.close();
    tab.controller = interactive(tab.page, size, {
      display: tab.controller.display,
      pixelRatio: tab.controller.scale,
    });
  };

  const act = async (
    tab: ViewerTab,
    grant: Grant,
    action: string,
    args: Args,
  ): Promise<ViewerReply> => {
    const origins = originsFor(grant);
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
      case "input":
        if (!Array.isArray(args.events) || args.events.length > 32)
          throw new Error("Invalid input");
        let path: Promise<unknown> = Promise.resolve();
        for (const event of args.events) {
          if (!allowed(tab.page.url(), origins)) throw new Error("Origin changed");
          const relayed = isMove(event) && tab.controller.relay(event);
          if (relayed) {
            path = Promise.all([path, relayed]);
            path.catch(() => undefined);
            continue;
          }
          await path;
          if (closesPopup(event)) {
            if (tab.behind.length) await bounded(tab.page.close(), 5000);
          } else await bounded(tab.controller.input(event), 10000);
        }
        await path;
        return {};
      default:
        throw new Error("Unavailable");
    }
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
      allowed(tab.page.url(), originsFor(grant));
    await controller.density(args.pixelRatio, viewport(args.width, args.height));
    if (!valid() || response.destroyed) throw new ViewerEnded("Unknown tab");
    const offered = args.codecs;
    tab.stream = liveStream(response, {
      page: tab.page,
      controller,
      extension: viewerExtension(tab.page),
      codecs: codecNames.filter((codec) => Array.isArray(offered) && offered.includes(codec)),
      valid,
      input,
      rtc: args.rtc === true ? (options.turn ?? options.localPeer ?? false) : false,
      popup: tab.behind.length > 0,
    });
    return {};
  };

  const request = async (
    grant: Grant,
    owner: string,
    action: string,
    args: Args,
  ): Promise<ViewerReply> => {
    const key = profiles.keyOf(grant);
    if (action === "open") {
      const tab = active.get(key)?.tab;
      if (tab?.kind === "tool" && !tab.reuse?.idle && !tab.page.isClosed())
        throw new ProfileBusy("Denied");
    }
    // external: an answer that waited behind slow input would look like a slow network.
    if (action === "signal") {
      profiles.requireAccess(key, grant);
      return act(leased(key, owner, args.session), grant, action, args);
    }
    return lanes.run(key, async () => {
      profiles.requireAccess(key, grant);
      if (action === "open") return open(key, grant, owner, args);
      const tab = leased(key, owner, args.session);
      if (action === "close") return { saved: (await profiles.finish(key, tab)) === "saved" };
      return act(tab, grant, action, args);
    });
  };

  return {
    async view(grant: Grant, owner: string, action: string, args: Args, response?: ServerResponse) {
      const result = await request(grant, owner, action, args);
      if (action !== "stream" || !response) return result;
      return stream(profiles.keyOf(grant), grant, owner, args, response, (event) =>
        request(grant, owner, "input", { session: args.session, events: [event] }),
      );
    },
  };
};
