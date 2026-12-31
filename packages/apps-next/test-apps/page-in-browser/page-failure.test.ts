/** What a person sees when an app's own scripts leave its page blank. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { cpuUsage } from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withFailureNotice } from "../../../apps-host/src/contracts/page-notice.ts";
import { pageBrowser, type Browser } from "./browser.ts";

const noticed = (html: string) => withFailureNotice(new TextEncoder().encode(html));

const document = (body: string) =>
  noticed(`<!doctype html><html><head><title>Tasks</title></head><body>${body}</body></html>`);

const pages: Readonly<Record<string, Uint8Array>> = {
  "/crashes": document(`<div id="root"></div><script type="module">undefined.title;</script>`),
  "/rejects": document(
    `<div id="root"></div><script type="module">Promise.reject(new Error("No answer"));</script>`,
  ),
  "/file-missing": document(
    `<div id="root"></div><script type="module" src="/missing.js"></script>`,
  ),
  "/still-works": document(
    `<div id="root"><h1>Tasks</h1></div><script type="module">undefined.title;</script><script src="/missing.js"></script>`,
  ),
  "/elsewhere-missing": document(
    `<div id="root"></div><script src="http://127.0.0.1:9/analytics.js"></script>`,
  ),
  "/draws-later": document(
    `<div id="root"></div><script type="module">
      window.draw = () => { document.getElementById("root").textContent = "Tasks"; };
      undefined.title;
    </script>`,
  ),
  "/canvas-only": document(
    `<canvas width="300" height="200"></canvas><script type="module">
      document.querySelector("canvas").getContext("2d").fillRect(0, 0, 200, 100);
      undefined.title;
    </script>`,
  ),
  "/web-component": document(
    `<my-tasks></my-tasks><script type="module">
      customElements.define("my-tasks", class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<h1>Tasks</h1>"; }
      });
      undefined.title;
    </script>`,
  ),
  "/sealed-component": document(
    `<my-tasks style="display: block"></my-tasks><script type="module">
      customElements.define("my-tasks", class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: "closed" }).innerHTML = "<h1>Tasks</h1>"; }
      });
      undefined.title;
    </script>`,
  ),
  "/colours-only": document(
    `<div id="root"></div><script type="module">
      document.getElementById("root").innerHTML = '<div style="width: 50px; height: 50px; background: teal"></div>';
      undefined.title;
    </script>`,
  ),
  "/text-in-body": document(
    `<script type="module">document.body.append("Tasks"); undefined.title;</script>`,
  ),
  "/handles-errors": document(
    `<div id="root"></div><script type="module">
      addEventListener("error", (event) => event.preventDefault());
      addEventListener("unhandledrejection", (event) => event.preventDefault());
      Promise.reject(new Error("No answer"));
      undefined.title;
    </script>`,
  ),
  "/handles-errors-the-old-way": document(
    `<div id="root"></div><script type="module">window.onerror = () => true; undefined.title;</script>`,
  ),
  "/error-from-elsewhere": document(
    `<div id="root"></div><script type="module">
      dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    </script>`,
  ),
  "/empty-on-purpose": document(`<div id="root"></div><script type="module">1 + 1;</script>`),
  "/slow-with-a-stray-error": document(
    `<div id="root"></div><script type="module">
      setTimeout(() => { document.getElementById("root").textContent = "Tasks"; }, 3000);
      Promise.reject(new Error("No answer"));
    </script>`,
  ),
  "/very-slow": document(
    `<div id="root"></div><script type="module">
      setTimeout(() => { document.getElementById("root").textContent = "Tasks"; }, 10_000);
    </script>`,
  ),
  "/cannot-be-read": document(`<div id="root"></div><script type="module">const = 1;</script>`),
  "/throws-a-number": document(`<div id="root"></div><script type="module">throw 0;</script>`),
  "/reports-its-error": document(
    `<div id="root"></div><script type="module">reportError(new Error("No answer"));</script>`,
  ),
  "/never-finishes-loading": document(
    `<div id="root"></div><script>new Image().src = "/hangs"; undefined.title;</script><link rel="stylesheet" href="/hangs" media="print">`,
  ),
  "/hidden-text": document(
    `<div style="display: none">Loading</div><p style="opacity: 0">Loading</p><p style="visibility: hidden">Loading</p><img hidden><div id="root"></div>
    <script type="module">undefined.title;</script>`,
  ),
  "/shown-inside-hidden": document(
    `<div style="visibility: hidden"><p style="visibility: visible">Tasks</p></div><script type="module">undefined.title;</script>`,
  ),
  "/no-box-of-its-own": document(
    `<div style="display: contents"><p>Tasks</p></div><script type="module">undefined.title;</script>`,
  ),
  "/coloured-root": document(
    `<style>#root { min-height: 100vh; background: teal; }</style><div id="root"></div><script type="module">undefined.title;</script>`,
  ),
  "/comment-first": noticed(
    `<!-- The <head> is below --><!doctype html><!-- > --><html lang="en"><head data-note="a > b"><title>Tasks</title></head><body><div id="root"></div><script type="module">undefined.title;</script></body></html>`,
  ),
  "/long-doctype": noticed(
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN"\n  "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">\n<html lang="en"><head><title>Tasks</title></head><body><div id="root"></div><script type="module">undefined.title;</script></body></html>`,
  ),
  "/mentions-head": noticed(
    `<!doctype html><title>Tasks</title><div id="root"></div><script type="module">document.getElementById("root").textContent = "Where is <head>?"; undefined.title;</script>`,
  ),
  "/fragment": noticed(`<div id="root"></div><script type="module">undefined.title;</script>`),
};

describe("a page whose scripts fail", () => {
  let server: Server;
  let browser: Browser;
  let origin = "";
  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === "/hangs") return;
      const page = pages[request.url ?? ""];
      response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html" });
      response.end(page);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await pageBrowser();
  });
  afterAll(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const open = async (path: string) => {
    const page = await browser.newPage();
    await page.clock.install();
    await page.goto(origin + path);
    return page;
  };

  it.each([
    ["/crashes", "This app stopped working"],
    ["/rejects", "This app stopped working"],
    ["/fragment", "This app stopped working"],
    ["/cannot-be-read", "This app stopped working"],
    ["/coloured-root", "This app stopped working"],
    ["/comment-first", "This app stopped working"],
    ["/long-doctype", "This app stopped working"],
    ["/throws-a-number", "This app stopped working"],
    ["/reports-its-error", "This app stopped working"],
    ["/never-finishes-loading", "This app stopped working"],
    ["/hidden-text", "This app stopped working"],
    ["/file-missing", "This app could not load"],
  ])("says so when %s leaves it blank, and offers to reload", async (path, title) => {
    const page = await browser.newPage();
    await page.clock.install();
    await page.goto(origin + path, { waitUntil: "commit" });
    await page.locator("#root").waitFor({ state: "attached" });
    await page.clock.runFor("00:20");
    await page.getByRole("heading", { name: title }).waitFor();
    await Promise.all([
      page.waitForEvent("framenavigated"),
      page.getByRole("button", { name: "Reload page" }).click(),
    ]);
  });

  it.each([
    "/still-works",
    "/elsewhere-missing",
    "/mentions-head",
    "/shown-inside-hidden",
    "/no-box-of-its-own",
    "/canvas-only",
    "/web-component",
    "/sealed-component",
    "/colours-only",
    "/text-in-body",
    "/handles-errors",
    "/handles-errors-the-old-way",
    "/error-from-elsewhere",
    "/empty-on-purpose",
    "/slow-with-a-stray-error",
    "/very-slow",
  ])("says nothing at any moment on %s", async (path) => {
    const page = await browser.newPage();
    await page.clock.install();
    await page.addInitScript(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) {
        const root = attach.call(this, options);
        new MutationObserver(() => {
          if (root.querySelector("[role=alert]") !== null) globalThis.document.title = "spoke up";
        }).observe(root, { childList: true });
        return root;
      };
    });
    await page.goto(origin + path);
    await page.clock.runFor("01:00");
    expect(await page.title()).toBe("Tasks");
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("makes way once the page draws after all", async () => {
    const page = await open("/draws-later");
    await page.getByRole("alert").waitFor();
    await page.evaluate("window.draw()");
    await page.getByRole("alert").waitFor({ state: "detached" });
    expect(await page.locator("body").innerText()).toBe("Tasks");
  });

  it.each(["/comment-first", "/long-doctype"])("keeps the page of %s as written", async (path) => {
    const page = await open(path);
    expect(await page.evaluate(() => globalThis.document.compatMode)).toBe("CSS1Compat");
    expect(await page.locator("html").getAttribute("lang")).toBe("en");
    expect(await page.locator("head > script").count()).toBe(1);
  });
});

describe("the place for the notice", () => {
  const text = (html: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(html);
  const notice = text(noticed(""));

  it.each(["<head ", "<html ", "<!doctype ", "<!--", "<!---->", "<?", "<p>Tasks</p>"])(
    "is looked for near the start of a document that repeats %s",
    (part) => {
      const html = part.repeat(400_000 / part.length);
      const before = cpuUsage();
      const shown = text(noticed(html));
      const { user, system } = cpuUsage(before);
      expect(shown.replace(notice, "")).toBe(html);
      expect(user + system).toBeLessThan(500_000);
    },
  );

  it.each([
    ["in the head", "<!doctype html><html><head>", "<title>Tasks</title>"],
    [
      "after a comment and a head with values",
      `<!-- a --><!doctype html><head a="1>2">`,
      "<title>",
    ],
    ["after <html> without a head", "<!doctype html><html lang=en>", "<body><h1>Tasks</h1>"],
    ["after the doctype when the tags are odd", "<!doctype html>", `<html lang="en><head>`],
    ["after the doctype and not in a header", "<!doctype html>", "<header>Tasks</header>"],
    ["after a byte order mark", "\ufeff", "<h1>Tasks</h1>"],
    ["at the start of a fragment", "", `<div id="root"></div>`],
  ])("is %s", (_, before, after) => {
    expect(text(noticed(before + after))).toBe(before + notice + after);
  });

  it.each([
    ["with a comment that has no end", "<!-- <!doctype html><html><head>"],
    ["with more than comments before its doctype", "<!note><!doctype html><html><head>"],
    ["with a very long comment first", `<!--${" ".repeat(70_000)}--><!doctype html><head>`],
  ])("is nowhere in a document %s", (_, html) => {
    expect(text(noticed(html))).toBe(html);
  });

  it("leaves every other byte alone", () => {
    const html = Uint8Array.from([...new TextEncoder().encode("<!doctype html><p>"), 0xe9, 0xff]);
    expect(withFailureNotice(html).subarray(-2)).toEqual(Uint8Array.from([0xe9, 0xff]));
    const wide = Uint8Array.from([0xff, 0xfe, 0x3c, 0x00]);
    expect(withFailureNotice(wide)).toEqual(wide);
  });
});
