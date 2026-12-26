import { parseUrl } from "./url.ts";
import type { Frame, Locator, Page } from "playwright-core";

export class FillRefused extends Error {}

type Args = Readonly<Record<string, unknown>>;
const timeout = 5000;
const fileLimit = 512 * 1024;
const uploadLimit = 64 * 1024;
export const namedKeys = [
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
] as const;
export const pageKeys = [...namedKeys, "Shift+Tab", "Space", "ControlOrMeta+a"] as const;

export const target = (page: Page, selector: unknown) => {
  if (
    typeof selector !== "string" ||
    !selector.trim() ||
    selector.length > 2048 ||
    selector.includes(">>")
  )
    throw new Error("Invalid selector");
  return page.locator("css=" + selector);
};

export interface SnapshotNode {
  role: string;
  name: string;
  selector: string;
}

export const snapshot = (
  page: Page,
  origin: string,
  { wanted = [], limit = 200 }: { wanted?: readonly string[]; limit?: number } = {},
) =>
  page.evaluate(
    ({ origin, wanted, limit }) => {
      if (location.origin !== origin) throw new Error("Unexpected origin");
      const nodes: SnapshotNode[] = [];
      const scores: { node: SnapshotNode; score: number }[] = [];
      const wordsOf = (...texts: (string | null)[]) =>
        texts.flatMap(
          (text) =>
            text
              ?.replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 ")
              .toLowerCase()
              .match(/[\p{L}\p{N}]{2,}/gu) ?? [],
        );
      const words = new Set(wordsOf(...wanted));
      const shared = (values: string[]) => new Set(values.filter((value) => words.has(value))).size;
      const rate = (element: HTMLElement, node: SnapshotNode) => {
        const attributes = ["id", "class", "name", "type", "placeholder", "title", "aria-label"];
        const own = wordsOf(
          node.name,
          ...[...attributes, "data-testid", "data-test", "data-qa"].map((name) =>
            element.getAttribute(name),
          ),
        );
        const score = 2 * shared(own);
        if (score) scores.push({ node, score: score + shared([element.localName, node.role]) });
      };
      const roles: Record<string, string> = {
        button: "button",
        summary: "button",
        textarea: "textbox",
        select: "combobox",
        img: "img",
        nav: "navigation",
        main: "main",
        form: "form",
        dialog: "dialog",
        p: "paragraph",
        li: "listitem",
        th: "columnheader",
        td: "cell",
      };
      const roleOf = (element: HTMLElement) => {
        const explicit = element.getAttribute("role")?.trim().split(/\s+/, 1)[0];
        if (explicit) return explicit;
        if (element instanceof HTMLInputElement) {
          switch (element.type) {
            case "radio":
            case "checkbox":
              return element.type;
            case "button":
            case "reset":
            case "submit":
            case "file":
            case "image":
              return "button";
            case "number":
              return "spinbutton";
            case "range":
              return "slider";
            case "search":
              return "searchbox";
            default:
              return "textbox";
          }
        }
        if (element instanceof HTMLSelectElement && element.multiple) return "listbox";
        if (element.matches("a[href]")) return "link";
        if (element.matches("h1,h2,h3,h4,h5,h6")) return "heading";
        if (element.isContentEditable) return "textbox";
        return Object.hasOwn(roles, element.localName) ? roles[element.localName] : undefined;
      };
      const privateText =
        "input,textarea,select,option,output,[contenteditable],[role~=textbox i],[role~=searchbox i],[role~=combobox i],[role~=spinbutton i]";
      const hidden = "script,style,template,noscript,[hidden],[inert],[aria-hidden=true]";
      const text = (element: Element) => {
        if (element.closest(privateText + "," + hidden)) return "";
        const walker = document.createTreeWalker(
          element,
          NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          {
            acceptNode(node) {
              if (node instanceof Element && node.matches(privateText + "," + hidden))
                return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_ACCEPT;
            },
          },
        );
        let value = "";
        for (let i = 0; i < 128 && value.length < 256; i++) {
          const node = walker.nextNode();
          if (!node) break;
          if (
            node instanceof Text &&
            node.parentElement?.checkVisibility({ visibilityProperty: true })
          )
            value += node.data.slice(0, 256) + " ";
        }
        return value.trim();
      };
      const nameOf = (element: HTMLElement) => {
        const label = element
          .getAttribute("aria-labelledby")
          ?.slice(0, 512)
          .split(/\s+/)
          .slice(0, 8)
          .map((id) => document.getElementById(id))
          .map((node) => (node ? text(node) : ""))
          .join(" ")
          .trim();
        const native =
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement ||
          element instanceof HTMLSelectElement
            ? element.labels?.[0]
            : undefined;
        const name =
          label ||
          element.getAttribute("aria-label") ||
          (native && text(native)) ||
          element.getAttribute("alt") ||
          (!element.matches("main,nav,form,dialog") && text(element)) ||
          element.getAttribute("title") ||
          "";
        return name.slice(0, 256).replace(/\s+/g, " ").trim();
      };

      let remaining = limit * 25;
      let truncated = false;
      const visit = (element: Element, selector: string) => {
        if (!(element instanceof HTMLElement) || element.matches(hidden)) return;
        if (selector.length > 768) {
          truncated = true;
          return;
        }
        const role = roleOf(element);
        if (
          role &&
          role !== "none" &&
          role !== "presentation" &&
          element.checkVisibility({ visibilityProperty: true })
        ) {
          const node = { role: role.slice(0, 64), name: nameOf(element), selector };
          nodes.push(node);
          if (words.size) rate(element, node);
        }
        if (element.isContentEditable || element.matches(privateText)) return;
        let index = 0;
        for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
          if (--remaining < 0 || nodes.length >= limit) {
            truncated = true;
            return;
          }
          visit(child, selector + " > :nth-child(" + ++index + ")");
        }
      };
      visit(document.documentElement, ":root");
      const closest = scores.sort((a, b) => b.score - a.score).slice(0, 3);
      return { nodes, truncated, closest: closest.map(({ node }) => node) };
    },
    { origin, wanted, limit },
  );

const screenshot = async (page: Page) => {
  const size = page.viewportSize();
  if (!size || size.width > 1920 || size.height > 1440) throw new Error("Invalid viewport");
  const bytes = await page.screenshot({ type: "jpeg", quality: 60, scale: "css", timeout });
  if (bytes.length > fileLimit) throw new Error("Screenshot exceeds limit");
  return { ...size, mimeType: "image/jpeg", base64: bytes.toString("base64") };
};

const validName = (name: unknown): name is string =>
  typeof name === "string" &&
  /^[^/\\:\p{Cc}\p{Cs}]{1,200}$/u.test(name) &&
  !/^\.*$/u.test(name.trim());
const validType = (type: unknown): type is string =>
  typeof type === "string" && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/u.test(type);

const bytes = (base64: unknown, limit: number) => {
  if (typeof base64 !== "string" || base64.length > 4 * Math.ceil(limit / 3))
    throw new Error("Invalid bytes");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > limit || base64 !== buffer.toString("base64"))
    throw new Error("Invalid bytes");
  return buffer;
};

const upload = async (locator: Locator, { name, mimeType, base64 }: Args, signal: AbortSignal) => {
  if (!validName(name) || !validType(mimeType)) throw new Error("Invalid upload");
  const buffer = bytes(base64, uploadLimit);
  await locator.setInputFiles({ name, mimeType, buffer }, { timeout, signal });
  return true;
};

const download = async (locator: Locator, origin: string) => {
  const file = await locator.evaluate(
    async (element, { origin, limit, timeout }) => {
      if (
        location.origin !== origin ||
        !(element instanceof HTMLAnchorElement) ||
        !element.hasAttribute("href")
      )
        throw new Error("Expected a download link");
      const url = new URL(element.href);
      if (
        url.origin !== origin ||
        url.username ||
        url.password ||
        !["https:", "blob:"].includes(url.protocol)
      )
        throw new Error("Unexpected download origin");
      element.addEventListener("click", (event) => event.preventDefault(), {
        capture: true,
        once: true,
      });
      element.click();
      const response = await fetch(url, {
        mode: "same-origin",
        credentials: "same-origin",
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok || !response.body) throw new Error("Download failed");
      const reader = response.body.getReader();
      let data = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (data.length + value.byteLength > limit) throw new Error("Download exceeds limit");
          for (let i = 0; i < value.length; i += 8192)
            data += String.fromCharCode(...value.subarray(i, i + 8192));
        }
      } finally {
        await reader.cancel();
      }
      const filename = response.headers
        .get("content-disposition")
        ?.match(/;\s*filename="?([^";]+)/i)?.[1];
      return {
        name: (element.download || filename || "").slice(0, 201),
        mimeType: response.headers.get("content-type")?.split(";", 1)[0]?.slice(0, 194),
        base64: btoa(data),
      };
    },
    { origin, limit: fileLimit, timeout },
    { timeout },
  );
  bytes(file.base64, fileLimit);
  return {
    name: validName(file.name) ? file.name : "download",
    mimeType: validType(file.mimeType) ? file.mimeType : "application/octet-stream",
    base64: file.base64,
  };
};

const webMcp = async (page: Page, origin: string, args: Args) => {
  const list = args.action === "webmcp-list";
  const session = await page.context().newCDPSession(page);
  try {
    const {
      frameTree: { frame },
    } = await session.send("Page.getFrameTree");
    if (new URL(frame.url).origin !== origin) throw new Error("Unexpected origin");
    const checkDocument = async () => {
      const current = (await session.send("Page.getFrameTree")).frameTree.frame;
      if (
        current.id !== frame.id ||
        current.loaderId !== frame.loaderId ||
        new URL(current.url).origin !== origin
      )
        throw new Error("WebMCP document changed");
    };
    const tools = new Map<string, { name: string; description: string; inputSchema: unknown }>();
    session.on("WebMCP.toolsAdded", ({ tools: added }) => {
      for (const { name, description, inputSchema, frameId } of added) {
        if (frameId === frame.id && tools.size <= 128)
          tools.set(name, { name, description, inputSchema: inputSchema ?? {} });
      }
    });
    session.on("WebMCP.toolsRemoved", ({ tools: removed }) => {
      for (const { name, frameId } of removed) if (frameId === frame.id) tools.delete(name);
    });
    try {
      await session.send("WebMCP.enable");
    } catch {
      if (list && !page.isClosed()) return { supported: false, tools: [] };
      throw new Error("WebMCP unavailable");
    }
    await checkDocument();
    if (tools.size > 128) throw new Error("Too many tools");
    if (list) return { supported: true, tools: [...tools.values()] };
    const { name, arguments: input } = args;
    if (
      typeof name !== "string" ||
      !tools.has(name) ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Buffer.byteLength(JSON.stringify(input)) > 64 * 1024
    )
      throw new Error("Invalid WebMCP call");
    const output = await new Promise<unknown>((resolve, reject) => {
      const invocation = Promise.resolve().then(() =>
        session.send("WebMCP.invokeTool", {
          toolName: name,
          frameId: frame.id,
          // external: Playwright types CDP's arbitrary JSON dictionary as string-valued.
          input: input as Record<string, string>,
        }),
      );
      const timer = setTimeout(() => {
        void invocation
          .then(({ invocationId }) => session.send("WebMCP.cancelInvocation", { invocationId }))
          .catch(() => undefined);
        reject(new Error("WebMCP deadline exceeded"));
      }, timeout);
      session.on("WebMCP.toolResponded", (event) => {
        void invocation.then(({ invocationId }) => {
          if (event.invocationId !== invocationId) return;
          clearTimeout(timer);
          if (event.status !== "Completed") reject(new Error("WebMCP failed"));
          else resolve(event.output ?? null);
        }, reject);
      });
      session.once("close", () => {
        clearTimeout(timer);
        reject(new Error("WebMCP closed"));
      });
      void invocation.catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    await checkDocument();
    return output;
  } finally {
    await session.detach().catch(() => undefined);
  }
};

const delta = (value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 4000)
    throw new Error("Invalid scroll delta");
  return value;
};

const perform = async (page: Page, origin: string, args: Args, signal: AbortSignal) => {
  const { action, selector, key, value } = args;
  switch (action) {
    case "click":
      await target(page, selector).click({ timeout, signal });
      return true;
    case "wait":
      await target(page, selector).first().waitFor({ state: "attached", timeout, signal });
      return true;
    case "fill": {
      if (typeof args.text !== "string") throw new Error("Invalid text");
      // external: Playwright follows labels to their controls after matching the locator.
      const editable = page.locator(
        ':is(input,textarea,[contenteditable=""],[contenteditable="true" i],[contenteditable="plaintext-only" i]):not([type="password" i],[type="hidden" i],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i])',
      );
      const matched = target(page, selector);
      const field = matched.and(editable);
      try {
        await field.fill(args.text, { timeout, signal });
      } catch (error) {
        if ((await matched.count()) && !(await field.count())) throw new FillRefused();
        throw error;
      }
      return true;
    }
    case "snapshot": {
      const { nodes, truncated } = await snapshot(page, origin);
      return { nodes, truncated };
    }
    case "screenshot":
      return screenshot(page);
    case "scroll": {
      const offset = {
        left: delta(args.deltaX === undefined ? 0 : args.deltaX),
        top: delta(args.deltaY),
      };
      if (selector === undefined) await page.evaluate((offset) => window.scrollBy(offset), offset);
      else
        await target(page, selector).evaluate(
          (element, offset) => element.scrollBy(offset),
          offset,
          { timeout, signal },
        );
      return true;
    }
    case "select":
      if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid option");
      await target(page, selector).selectOption({ value }, { timeout, signal });
      return true;
    case "press":
      if (!pageKeys.some((name) => name === key) || typeof key !== "string")
        throw new Error("Invalid key");
      if (selector === undefined) await page.keyboard.press(key);
      else await target(page, selector).press(key, { timeout, signal });
      return true;
    case "hover":
      await target(page, selector).hover({ timeout, signal });
      return true;
    case "upload":
      return upload(target(page, selector), args, signal);
    case "download":
      return download(target(page, selector), origin);
    case "webmcp-list":
    case "webmcp-call":
      return webMcp(page, origin, args);
    default:
      throw new Error("Unsupported action");
  }
};

export async function primitive(page: Page, origin: string, args: Args): Promise<unknown> {
  const valid = () => {
    const url = parseUrl(page.url());
    return (
      !page.isClosed() &&
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.origin === origin
    );
  };
  if (!valid()) throw new Error("Unexpected origin");
  const controller = new AbortController();
  const navigate = (frame: Frame) => {
    if (frame === page.mainFrame() && !valid()) controller.abort();
  };
  page.on("framenavigated", navigate);
  try {
    const result: unknown = await perform(page, origin, args, controller.signal);
    if (controller.signal.aborted || !valid()) throw new Error("Unexpected origin");
    if (Buffer.byteLength(JSON.stringify(result)) > 768 * 1024)
      throw new Error("Result exceeds limit");
    return result;
  } finally {
    page.off("framenavigated", navigate);
  }
}
