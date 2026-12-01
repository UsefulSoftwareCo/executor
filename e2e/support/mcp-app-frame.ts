import { expect } from "@effect/vitest";
import { Effect } from "effect";
import type { ConsoleMessage } from "playwright";
import { Browser } from "./browser.ts";

const hostShell = `<!doctype html><html><body style="margin:0;font-family:system-ui">
<div style="padding:8px 12px;background:#eee;border-bottom:1px solid #ccc">Chat client: list_inbox</div>
<iframe id="app" sandbox="allow-scripts" style="width:100%;height:640px;border:0"></iframe>
</body></html>`;

export interface Rendered {
  readonly shown: ReadonlyArray<string>;
  readonly count: string;
  readonly bridge: ReadonlyArray<string>;
  readonly screenshot: Buffer;
  readonly errors: ReadonlyArray<string>;
}

export const renderInHostFrame = (html: string, result: unknown, input: unknown) =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    return yield* browser.use(
      "Render the inbox page as an MCP Apps host does",
      (page): Promise<Rendered> => {
        const errors: Array<string> = [];
        const onConsole = (message: ConsoleMessage) => {
          if (message.type() === "error") errors.push(message.text());
        };
        const onPageError = (error: Error) => errors.push(`pageerror: ${error.message}`);
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        return page
          .setViewportSize({ width: 900, height: 700 })
          .then(() => page.setContent(hostShell))
          .then(() =>
            page.evaluate(
              ({ html, result, input }) => {
                const frame = document.getElementById("app") as HTMLIFrameElement;
                const bridge: Array<string> = [];
                (window as unknown as { bridge: Array<string> }).bridge = bridge;
                window.addEventListener("message", (event) => {
                  if (event.source !== frame.contentWindow) return;
                  const message = event.data as {
                    jsonrpc?: string;
                    id?: number | string;
                    method?: string;
                    params?: { protocolVersion?: string };
                  };
                  if (!message || message.jsonrpc !== "2.0") return;
                  bridge.push(`app -> host: ${message.method ?? `response ${message.id}`}`);
                  const post = (value: unknown) => frame.contentWindow?.postMessage(value, "*");
                  if (message.method === "ui/initialize")
                    post({
                      jsonrpc: "2.0",
                      id: message.id,
                      result: {
                        protocolVersion: message.params?.protocolVersion,
                        hostInfo: { name: "executor-e2e-chat-client", version: "1" },
                        hostCapabilities: {},
                        hostContext: {},
                      },
                    });
                  else if (message.method === "ui/notifications/initialized") {
                    post({
                      jsonrpc: "2.0",
                      method: "ui/notifications/tool-input",
                      params: { arguments: input },
                    });
                    post({
                      jsonrpc: "2.0",
                      method: "ui/notifications/tool-result",
                      params: result,
                    });
                    bridge.push("host -> app: tool-input and tool-result");
                  }
                });
                frame.srcdoc = html;
              },
              { html, result, input },
            ),
          )
          .then(() =>
            page
              .frameLocator("#app")
              .locator("body[data-rendered='true']")
              .waitFor({ timeout: 10_000 }),
          )
          .then(() =>
            Promise.all([
              page.frameLocator("#app").locator("#messages li span").allInnerTexts(),
              page.frameLocator("#app").locator("#count").innerText(),
              page.evaluate(() => (window as unknown as { bridge: Array<string> }).bridge),
              page.screenshot({ type: "png" }),
            ]),
          )
          .then(([shown, count, bridge, screenshot]) => ({
            shown,
            count,
            bridge,
            screenshot,
            errors: [...errors],
          }))
          .finally(() => {
            page.off("console", onConsole);
            page.off("pageerror", onPageError);
          });
      },
    );
  });

export const expectRenderedRows = (rendered: Rendered, subjects: ReadonlyArray<string>) => {
  expect(rendered.shown).toEqual(subjects);
  expect(rendered.count).toBe(String(subjects.length));
  expect(rendered.bridge).toContain("app -> host: ui/initialize");
  expect(rendered.bridge).toContain("app -> host: ui/notifications/initialized");
  expect(rendered.errors).toEqual([]);
};
