import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { Page } from "playwright-core";

const Sources = Schema.Struct({
  notifications: Schema.optionalKey(Schema.Boolean),
  selector: Schema.optionalKey(Schema.String),
  responsePath: Schema.optionalKey(Schema.String),
  socketPath: Schema.optionalKey(Schema.String),
});
type Sources = typeof Sources.Type;

export const watcherSources = (input: unknown): Sources => {
  const value = Schema.decodeUnknownSync(Sources)(input, { onExcessProperty: "error" });
  if (!value.notifications && !value.selector && !value.responsePath && !value.socketPath)
    throw new Error("Missing watcher source");
  if (value.selector !== undefined && (!value.selector.trim() || value.selector.length > 512))
    throw new Error("Invalid watcher selector");
  for (const path of [value.responsePath, value.socketPath]) {
    if (
      path !== undefined &&
      (path.length > 512 ||
        !/^\/(?!\/)[^?#\\\s]*$/u.test(path) ||
        new URL(path, "https://example.org").pathname !== path)
    )
      throw new Error("Expected an exact path");
  }
  return value;
};

type Source = "notification" | "dom" | "response" | "websocket";

export const startWatcher = async (page: Page, origin: string, sources: Sources) => {
  const binding = "__executorWatch" + randomUUID().replaceAll("-", "");
  let beforeFirst: string = randomUUID();
  let notify: (() => void) | undefined;
  const events: { id: string; source: Source; occurredAt: number }[] = [];
  const last = new Map<Source, number>();
  const enabled = new Set<string>();
  if (sources.notifications) enabled.add("notification");
  if (sources.selector) enabled.add("dom");
  if (sources.socketPath) enabled.add("websocket");
  const record = (source: Source) => {
    const now = Date.now();
    if (new URL(page.url()).origin !== origin || now - (last.get(source) ?? 0) < 250) return;
    last.set(source, now);
    events.push({ id: randomUUID(), source, occurredAt: now });
    if (events.length > 64) beforeFirst = events.shift()?.id ?? beforeFirst;
    notify?.();
  };
  const session = await page.context().newCDPSession(page);
  session.on("Runtime.bindingCalled", ({ name, payload: kind }) => {
    if (name !== binding || !enabled.has(kind)) return;
    if (kind === "notification" || kind === "dom" || kind === "websocket") record(kind);
  });
  await session.send("Runtime.enable");
  await session.send("Runtime.addBinding", { name: binding });
  if (sources.responsePath)
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (
        url.origin === origin &&
        url.pathname === sources.responsePath &&
        ["xhr", "fetch"].includes(response.request().resourceType()) &&
        response.ok()
      )
        record("response");
    });
  await page.addInitScript(
    ({ origin, binding, sources }) => {
      const signal = Reflect.get(window, binding);
      Reflect.deleteProperty(window, binding);
      if (window !== window.top || location.origin !== origin) return;
      if (typeof signal !== "function") return;
      const pending = new Set<string>();
      const notify = (kind: string) => {
        if (pending.has(kind)) return;
        pending.add(kind);
        signal(kind);
        setTimeout(() => pending.delete(kind), 250);
      };
      if (sources.notifications && typeof Notification === "function") {
        window.Notification = new Proxy(Notification, {
          construct(target, args, receiver) {
            const result = Reflect.construct(target, args, receiver);
            notify("notification");
            return result;
          },
        });
      }
      if (sources.socketPath && typeof WebSocket === "function") {
        window.WebSocket = new Proxy(WebSocket, {
          construct(target, args, receiver) {
            const socket = Reflect.construct(target, args, receiver);
            const url = new URL(socket.url);
            if (
              url.protocol === "wss:" &&
              url.host === location.host &&
              url.pathname === sources.socketPath
            )
              socket.addEventListener("message", () => notify("websocket"));
            return socket;
          },
        });
      }
      const selector = sources.selector;
      if (selector)
        document.addEventListener(
          "DOMContentLoaded",
          () => {
            const observer = new MutationObserver((records) => {
              for (const change of records) {
                const element =
                  change.target instanceof Element ? change.target : change.target.parentElement;
                if (
                  element?.closest(selector) ||
                  [...change.addedNodes, ...change.removedNodes].some(
                    (node) =>
                      node instanceof Element &&
                      (node.matches(selector) || node.querySelector(selector)),
                  )
                ) {
                  notify("dom");
                  break;
                }
              }
            });
            observer.observe(document, {
              childList: true,
              subtree: true,
              characterData: true,
              attributes: true,
            });
          },
          { once: true },
        );
    },
    { origin, binding, sources },
  );

  return {
    sources: JSON.stringify(sources),
    onActivity(callback: () => void) {
      notify = callback;
    },
    read(after?: unknown) {
      const index = events.findIndex((event) => event.id === after);
      const found = after === beforeFirst || index >= 0;
      return {
        events: events.slice(index + 1),
        cursor: events.at(-1)?.id ?? beforeFirst,
        gap: after !== undefined && !found,
      };
    },
  };
};
