export interface PageNotice {
  readonly title: string;
  readonly message: string;
  readonly retry: boolean;
}

export const APP_NOT_AVAILABLE: PageNotice = {
  title: "This app isn’t available",
  message: "It may have been removed, or your account may not have access to it.",
  retry: false,
};

export const APP_NOT_OPENED: PageNotice = {
  title: "This app couldn’t be opened",
  message: "Try again in a moment. If it keeps happening, tell the person who runs the app.",
  retry: true,
};

export const APP_NOT_ANSWERING: PageNotice = {
  title: "This app isn’t answering",
  message: "Try again in a moment. If it keeps happening, tell the person who runs the app.",
  retry: true,
};

const STYLE = `
:host, body { --background: #fff; --foreground: #111; --muted: #666; --border: #d4d4d4; --hover: #f5f5f5; }
@media (prefers-color-scheme: dark) {
  :host, body { --background: #0a0a0a; --foreground: #ededed; --muted: #9a9a9a; --border: #333; --hover: #1a1a1a; }
}
body { margin: 0; }
main { box-sizing: border-box; min-height: 100dvh; padding: 24px; display: grid; place-content: center; justify-items: center;
  gap: 8px; background: var(--background); color: var(--foreground); text-align: center;
  font: 14px/1.5 "Geist", ui-sans-serif, system-ui, sans-serif; }
h1 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
p { margin: 0; max-width: 44ch; color: var(--muted); }
.action { margin-top: 12px; padding: 7px 14px; border: 1px solid var(--border); border-radius: 6px; background: transparent;
  color: inherit; font: inherit; font-weight: 500; text-decoration: none; cursor: pointer; }
.action:hover { background: var(--hover); }
.action:focus-visible, summary:focus-visible { outline: 2px solid var(--muted); outline-offset: 2px; }
details { margin-top: 16px; max-width: min(72ch, calc(100vw - 48px)); color: var(--muted); font-size: 13px; }
summary { cursor: pointer; }
pre { margin: 12px 0 0; max-height: 40dvh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; font-size: 12px; }
`;

export const noticeDocument = (notice: PageNotice) =>
  `<!doctype html><html lang="en" data-hydrated data-settling="0"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${notice.title}</title><style>${STYLE}</style></head><body><main><h1>${notice.title}</h1><p>${notice.message}</p>${notice.retry ? `<a class="action" href="">Try again</a>` : ""}</main></body></html>`;

export const NOTICE_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

/**
 * Plain browser JavaScript kept as text, because a bundler may rewrite a function's own source with
 * helpers the page does not have. It runs before the app's scripts and speaks up only when a page is
 * still blank five seconds after an error the app did not handle itself, counted from when it finished
 * loading, or 15 seconds after the error when it never does. An error from another site's script
 * comes without the error and without a line. Anything a person could see
 * counts as drawn: a page that still shows something keeps showing it, and one that draws later wins.
 */
const FAILURE_SCRIPT = String.raw`(() => {
  let failure, host;
  const nothing = /^(?:SCRIPT|STYLE|TEMPLATE|NOSCRIPT|LINK|META|TITLE)$/;
  const media = /^(?:IMG|SVG|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|EMBED|INPUT|BUTTON|TEXTAREA|SELECT|PROGRESS|METER|HR)$/i;
  const painted = (style) => style.backgroundImage !== "none" || style.boxShadow !== "none" ||
    !/^(?:transparent|rgba\(.*, 0\))$/.test(style.backgroundColor) || parseFloat(style.borderTopWidth) > 0;
  const seen = (node) => {
    if (node === host) return false;
    if (node.nodeType === Node.TEXT_NODE)
      return node.data.trim() !== "" && (node.parentElement === null || getComputedStyle(node.parentElement).visibility === "visible");
    if (node.nodeType !== Node.ELEMENT_NODE || nothing.test(node.tagName)) return false;
    const style = getComputedStyle(node), shown = style.visibility === "visible";
    if (style.display === "none" || style.opacity === "0") return false;
    if (shown && media.test(node.tagName)) return true;
    const box = node.getBoundingClientRect(), hasSize = shown && box.width > 0 && box.height > 0;
    const mount = node.parentNode === document.body && node.childNodes.length === 0;
    if (hasSize && !mount && painted(style)) return true;
    if (node.shadowRoot !== null) return [...node.shadowRoot.childNodes].some(seen);
    return (node.tagName.includes("-") && hasSize) || [...node.childNodes].some(seen);
  };
  const drawn = () => [...document.body.childNodes].some(seen);
  const show = () => {
    if (host !== undefined || document.body === null || drawn()) return;
    host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = STYLE_AND_MARKUP;
    root.querySelector("h1").textContent = failure.title;
    root.querySelector("p").textContent = failure.message;
    root.querySelector("pre").textContent = failure.details;
    root.querySelector("button").addEventListener("click", () => location.reload());
    document.body.append(host);
    const watch = setInterval(() => {
      if (!drawn()) return;
      clearInterval(watch);
      host.remove();
    }, 100);
  };
  const failed = (title, message, details) => {
    failure ??= { title, message, details: String(details).slice(0, 12000) };
    const later = () => setTimeout(show, 5000);
    if (document.readyState === "complete") later();
    else {
      addEventListener("load", later, { once: true });
      setTimeout(show, 15000);
    }
  };
  const stopped = (details) =>
    failed("This app stopped working", "The app ran into an unexpected error. Reload the page to try again.", details);
  const unlessHandled = (event, details) => setTimeout(() => event.defaultPrevented || stopped(details));
  addEventListener("error", (event) => {
    if (event instanceof ErrorEvent) {
      if (event.error != null || event.lineno > 0) unlessHandled(event, event.error?.stack ?? event.message);
    } else if (event.target instanceof HTMLScriptElement && event.target.src.startsWith(location.origin + "/"))
      failed("This app could not load", "A file this page needs did not load. Reload the page to try again.", "Could not load " + event.target.src);
  }, true);
  addEventListener("unhandledrejection", (event) => unlessHandled(event, event.reason?.stack ?? event.reason));
})();`;

const FAILURE_MARKUP = `<style>${STYLE}</style><main role="alert"><h1></h1><p></p><button class="action" type="button">Reload page</button><details><summary>Error details</summary><pre></pre></details></main>`;

const FAILURE_NOTICE = new TextEncoder().encode(
  `<script>${FAILURE_SCRIPT.replace("STYLE_AND_MARKUP", () => JSON.stringify(FAILURE_MARKUP).replaceAll("<", "\\u003c"))}</script>`,
);

const LOOKED_AT = 65_536;
const SPACES = "\t\n\f\r ";
const ATTRIBUTES = String.raw`(?:[\t\n\f\r ]+[^\t\n\f\r "'<>/=]+(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'<>=]+))?)*[\t\n\f\r ]*>`;
const HTML = new RegExp(`<html${ATTRIBUTES}`, "iy");
const HEAD = new RegExp(`<head${ATTRIBUTES}`, "iy");

const pastComments = (text: string, from: number) => {
  let at = from;
  while (at < text.length) {
    if (SPACES.includes(text.charAt(at))) at += 1;
    else if (text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at + 2);
      if (end === -1 || text.slice(at, end).includes("--!>")) return at;
      at = end + 3;
    } else if (text.startsWith("<?", at)) {
      const end = text.indexOf(">", at);
      if (end === -1) return at;
      at = end + 1;
    } else return at;
  }
  return at;
};

const pastDoctype = (text: string, at: number) => {
  if (text.slice(at, at + 9).toLowerCase() !== "<!doctype") return undefined;
  const end = text.indexOf(">", at);
  return end === -1 ? undefined : end + 1;
};

const pastTag = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : undefined;
};

/**
 * Looks for the place near the start of the document where a script runs before the app's own: in its
 * head, or after the doctype when the tags before the head are not written as usual. There is no such
 * place when a doctype may still follow, or when the document is in UTF-16.
 */
const scriptPlace = (html: Uint8Array) => {
  const text = new TextDecoder("latin1").decode(html.subarray(0, LOOKED_AT));
  if (text.startsWith("\xff\xfe") || text.startsWith("\xfe\xff")) return undefined;
  const start = text.startsWith("\xef\xbb\xbf") ? 3 : 0;
  const first = pastComments(text, start);
  const doctype = pastDoctype(text, first);
  if (doctype === undefined) {
    const next = text.slice(first, first + 2);
    if (first === LOOKED_AT || next === "<!" || next === "<?" || next === "</") return undefined;
  }
  const root = pastTag(HTML, text, pastComments(text, doctype ?? start));
  const above = root ?? doctype ?? start;
  return pastTag(HEAD, text, pastComments(text, above)) ?? above;
};

/** The app's document with a notice that shows when its scripts leave the page blank. */
export const withFailureNotice = (html: Uint8Array) => {
  const at = scriptPlace(html);
  if (at === undefined) return html;
  const noticed = new Uint8Array(html.length + FAILURE_NOTICE.length);
  noticed.set(html.subarray(0, at));
  noticed.set(FAILURE_NOTICE, at);
  noticed.set(html.subarray(at), at + FAILURE_NOTICE.length);
  return noticed;
};
