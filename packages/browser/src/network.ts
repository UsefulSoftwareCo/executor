import { parseUrl } from "./url.ts";
import { searchPath } from "./inspection.ts";
import { digest } from "./state.ts";
import type { Page, Request } from "playwright";

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const observedMethods = new Set([...methods, "HEAD", "OPTIONS"]);
const refusals = new Set(["origin", "late", "redirect", "size", "network"]);
const requestBytes = 128 * 1024;
const responseBytes = 512 * 1024;
const fetchMs = 8000;
const maxRows = 200;
const maxSegments = 12;
const maxKeys = 16;

const exact = (origin: string) => {
  const url = parseUrl(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin) throw new Error("Invalid origin");
};

const routeWord =
  /^(?:v\d{1,2}|[A-Z]?[a-z]+(?:[A-Z][a-z]{2,})*(?:[._-][A-Z]?[a-z]+(?:[A-Z][a-z]{2,})*)*)$/u;
const routeWordOr = (value: string, placeholder: string) =>
  value.length <= 32 && routeWord.test(value) ? value : placeholder;

const route = (url: URL) => {
  const segments = url.pathname.split("/").slice(1);
  const path = segments
    .slice(0, maxSegments)
    .map((segment) => (segment ? routeWordOr(segment, ":id") : ""))
    .concat(segments.length > maxSegments ? ["*"] : [])
    .join("/");
  const keys = new Set<string>();
  for (const pair of url.search.slice(1).split("&")) {
    if (keys.size === maxKeys) break;
    const named = pair.indexOf("=");
    if (pair)
      keys.add(
        named < 0 ? ":key" : routeWordOr(pair.slice(0, named).split("[", 1)[0] ?? "", ":key"),
      );
  }
  return { path: "/" + path, query: [...keys].sort() };
};

const contentKind = (header: string | undefined) => {
  const type = header?.split(";", 1)[0]?.trim().toLowerCase();
  if (!type) return "none";
  if (type === "application/json" || type.endsWith("+json")) return "json";
  if (type === "text/html") return "html";
  if (type === "text/plain") return "text";
  if (type === "text/event-stream") return "stream";
  if (type === "application/xml" || type === "text/xml" || type.endsWith("+xml")) return "xml";
  if (type === "application/x-www-form-urlencoded" || type === "multipart/form-data") return "form";
  return type === "application/octet-stream" ? "binary" : "other";
};

interface Row {
  method: string;
  path: string;
  query: string[];
  status: number;
  type: string;
  resource: "xhr" | "fetch";
  count: number;
}

export const stepActions = new Set(["click", "fill", "press", "scroll", "wait", "hover", "select"]);
const queryName = /^(?:q|query|search|term|keyword|filter|sort|category)$/iu;

const safeField = async (page: Page, selector: unknown) => {
  if (typeof selector !== "string" || selector.length > 2048 || selector.includes(">>"))
    return false;
  return page
    .locator("css=" + selector)
    .evaluate(
      (element) => {
        if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement))
          return false;
        if (element instanceof HTMLInputElement && !["text", "search"].includes(element.type))
          return false;
        if (element.form?.querySelector('input[type="password" i]')) return false;
        if (!["", "off"].includes(element.autocomplete)) return false;
        const identity = [
          element.name,
          element.id,
          element.getAttribute("aria-label"),
          element.getAttribute("placeholder"),
          element.labels?.[0]?.textContent,
        ].join(" ");
        return (
          !/pass|pin|otp|token|code|secret|login|auth|user|mail|phone|card|credential|session|key|address|account|verification/iu.test(
            identity,
          ) &&
          (element.type === "search" ||
            /^(q|query|search|term|filter|sort|category)$/iu.test(element.name || element.id))
        );
      },
      { timeout: 500 },
    )
    .catch(() => false);
};

type Trace = {
  entry: number;
  timing: "initial" | "during" | "nearby" | "background";
  step?: number;
  concurrent: boolean;
  delayed: boolean;
  candidate?: { method: "GET"; path: string; parameters: { key: string; inputFromStep: number }[] };
};

export const observe = (page: Page, origin: string) => {
  exact(origin);
  const rows = new Map<string, Row>();
  const indices = new Map<string, number>();
  const traces: Trace[] = [];
  const inputs = new Map<string, number>();
  const pending = new Map<
    Request,
    { trace: Trace; started: number; candidate?: Trace["candidate"] }
  >();
  const answered = new WeakSet<Request>();
  let dropped = 0;
  let closed = false;
  let initialUntil = Number.POSITIVE_INFINITY;
  let step = 0;
  let trigger = 0;
  let acting = false;
  let until = 0;
  let lastStart = 0;

  const start = (request: Request) => {
    if (closed || !["xhr", "fetch"].includes(request.resourceType())) return;
    const url = parseUrl(request.url());
    if (!url || url.origin !== origin || url.protocol !== "https:" || url.username || url.password)
      return;
    if (pending.size + traces.length >= maxRows) return;
    const started = performance.now();
    const timing =
      started < initialUntil
        ? "initial"
        : acting
          ? "during"
          : started < until
            ? "nearby"
            : "background";
    const related = timing === "during" || timing === "nearby";
    const trace: Trace = {
      entry: -1,
      timing,
      ...(related ? { step: trigger } : {}),
      concurrent: pending.size > 0,
      delayed: false,
    };
    for (const other of pending.values()) other.trace.concurrent = true;
    const item: { trace: Trace; started: number; candidate?: Trace["candidate"] } = {
      trace,
      started,
    };
    pending.set(request, item);
    lastStart = started;
    if (
      !related ||
      request.method() !== "GET" ||
      request.redirectedFrom() ||
      url.href.length > 2048 ||
      !searchPath.test(url.pathname) ||
      url.hash ||
      !url.searchParams.size ||
      url.searchParams.size > maxKeys ||
      url.search.includes(";")
    )
      return;
    const parameters = [];
    for (const [key, value] of url.searchParams) {
      const inputFromStep = inputs.get(digest(value));
      if (!queryName.test(key) || !inputFromStep || url.searchParams.getAll(key).length !== 1)
        return;
      parameters.push({ key, inputFromStep });
    }
    item.candidate = { method: "GET", path: url.pathname, parameters };
  };
  const record = (request: Request, status: number, type: string) => {
    const item = pending.get(request);
    pending.delete(request);
    const resource = request.resourceType();
    if (closed || (resource !== "xhr" && resource !== "fetch")) return;
    const url = parseUrl(request.url());
    if (!url || url.protocol !== "https:" || url.origin !== origin || url.username || url.password)
      return;
    const method = observedMethods.has(request.method()) ? request.method() : "OTHER";
    const safe = route(url);
    if (inputs.size) {
      safe.path = safe.path
        .split("/")
        .map((part) => (inputs.has(digest(part)) ? ":id" : part))
        .join("/");
      safe.query = safe.query.map((key) => (inputs.has(digest(key)) ? ":key" : key));
    }
    const row: Row = { method, ...safe, status, type, resource, count: 1 };
    const key = JSON.stringify([method, row.path, row.query, status, type, resource]);
    const seen = rows.get(key);
    if (seen) seen.count++;
    else if (rows.size < maxRows) {
      indices.set(key, rows.size);
      rows.set(key, row);
    } else {
      dropped++;
      return;
    }
    if (item) {
      const { trace, started, candidate } = item;
      trace.entry = indices.get(key) ?? -1;
      trace.delayed =
        performance.now() - started > 750 || (trace.step !== undefined && step !== trace.step);
      if (candidate && type === "json" && status >= 200 && status < 300)
        trace.candidate = candidate;
      traces.push(trace);
    }
  };
  // external: Playwright emits events synchronously, so a throwing listener is an uncaught exception.
  const quiet = (run: () => void) => {
    try {
      run();
    } catch {
      dropped++;
    }
  };
  const onRequest = (request: Request) => quiet(() => start(request));
  const onResponse = (response: Awaited<ReturnType<Request["response"]>>) =>
    quiet(() => {
      if (!response) return;
      answered.add(response.request());
      record(
        response.request(),
        response.status(),
        contentKind(response.headers()["content-type"]),
      );
    });
  const onFailed = (request: Request) =>
    quiet(() => {
      if (!answered.has(request)) record(request, 0, "none");
    });
  const close = () => {
    closed = true;
    inputs.clear();
    pending.clear();
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
    page.off("close", close);
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  page.once("close", close);

  return {
    ready: () => {
      initialUntil = performance.now() + 300;
    },
    async action(args: Readonly<Record<string, unknown>>, run: () => Promise<unknown>) {
      if (typeof args.action !== "string" || !stepActions.has(args.action)) {
        initialUntil = 0;
        until = 0;
        return run();
      }
      step++;
      if (args.action === "wait") return run();
      const value =
        args.action === "fill" ? args.text : args.action === "select" ? args.value : undefined;
      if (
        typeof value === "string" &&
        value.length >= 3 &&
        value.length <= 96 &&
        inputs.size < 25
      ) {
        const hash = digest(value);
        const eligible =
          !inputs.has(hash) &&
          /^[\p{L}][\p{L} .+&'-]+$/u.test(value) &&
          (await safeField(page, args.selector));
        inputs.set(hash, eligible ? step : 0);
      }
      initialUntil = 0;
      trigger = step;
      acting = true;
      until = 0;
      try {
        return await run();
      } finally {
        until = acting ? performance.now() + 750 : 0;
        acting = false;
      }
    },
    async settle() {
      const deadline = performance.now() + 1250;
      while (
        !closed &&
        performance.now() < deadline &&
        (pending.size || performance.now() < Math.max(initialUntil, until, lastStart + 100))
      )
        await new Promise((resolve) => setTimeout(resolve, 40));
    },
    list: () => ({
      entries: [...rows.values()].map((row) => ({ ...row, query: [...row.query] })),
      observations: traces.slice(),
      dropped,
    }),
    close,
  };
};

interface Sent {
  origin: string;
  url: string;
  method: string;
  body: string | null;
  limit: number;
  deadline: number;
}

// external: Chromium runs this from its source text in an isolated world, so it cannot close over this module.
const fetchInIsolatedWorld = async (input: Sent) => {
  if (self.origin !== input.origin) return { error: "origin" };
  const remaining = input.deadline - Date.now();
  if (remaining <= 0) return { error: "late" };
  const controller = new AbortController();
  try {
    const response = await fetch(input.url, {
      method: input.method,
      mode: "same-origin",
      credentials: "same-origin",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(remaining)]),
      headers:
        input.body === null
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      body: input.body,
    });
    if (response.type !== "basic") return { error: "redirect" };
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const reader = response.body?.getReader();
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > input.limit) {
        controller.abort();
        return { error: "size" };
      }
      chunks.push(value);
    }
    return { status: response.status, text: await new Blob(chunks).text() };
  } catch {
    return { error: "network" };
  }
};

export class RequestDeadlineExceeded extends Error {}

const active = new WeakSet<Page>();

export const requestJson = async (
  page: Page,
  origin: string,
  args: Readonly<Record<string, unknown>>,
  expiresAt = Number.MAX_SAFE_INTEGER,
): Promise<unknown> => {
  exact(origin);
  const deadline = Math.min(expiresAt, Date.now() + fetchMs);
  if (deadline <= Date.now()) throw new RequestDeadlineExceeded("Request deadline exceeded");
  const { path, method = "GET", body: json } = args;
  if (typeof method !== "string" || !methods.has(method)) throw new Error("Invalid method");
  if (args.headers !== undefined) throw new Error("Headers are fixed");
  if (
    typeof path !== "string" ||
    path.length > 2048 ||
    !/^\/(?!\/)[!-~]*$/u.test(path) ||
    /[#\\|]/u.test(path)
  )
    throw new Error("Invalid path");
  const url = parseUrl(path, origin);
  const rewrittenByParser = url?.href !== origin + path;
  if (!url || url.origin !== origin || rewrittenByParser) throw new Error("Invalid path");
  let body: string | null = null;
  if (json !== undefined) {
    const text: unknown = JSON.stringify(json);
    if (method === "GET" || typeof text !== "string" || Buffer.byteLength(text) > requestBytes)
      throw new Error("Invalid body");
    body = text;
  }
  if (active.has(page)) throw new Error("Request already in flight");
  active.add(page);
  const run = async () => {
    try {
      const session = await page.context().newCDPSession(page);
      try {
        const { frameTree } = await session.send("Page.getFrameTree");
        const world = await session.send("Page.createIsolatedWorld", {
          frameId: frameTree.frame.id,
          worldName: "executor-request",
        });
        const input: Sent = { origin, url: url.href, method, body, limit: responseBytes, deadline };
        return await session.send("Runtime.callFunctionOn", {
          functionDeclaration: String(fetchInIsolatedWorld),
          executionContextId: world.executionContextId,
          arguments: [{ value: input }],
          awaitPromise: true,
          returnByValue: true,
        });
      } finally {
        void session.detach().catch(() => undefined);
      }
    } catch {
      throw new Error("Request interrupted and may have been sent");
    }
  };
  const pending = run();
  const release = () => void active.delete(page);
  pending.then(release, release);
  let timer: NodeJS.Timeout | undefined;
  try {
    const reply = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new RequestDeadlineExceeded("Request deadline exceeded")),
          fetchMs + 1500,
        );
      }),
    ]);
    const value: unknown = reply.exceptionDetails ? undefined : reply.result.value;
    if (typeof value !== "object" || value === null) throw new Error("Request failed");
    if ("error" in value)
      throw new Error(
        "Request refused: " +
          (typeof value.error === "string" && refusals.has(value.error) ? value.error : "unknown"),
      );
    if (
      !("status" in value) ||
      !("text" in value) ||
      typeof value.status !== "number" ||
      typeof value.text !== "string"
    )
      throw new Error("Request failed");
    if (parseUrl(page.url())?.origin !== origin) throw new Error("Origin changed");
    const { status, text } = value;
    if (!text) return { status, json: null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      if (status >= 200 && status < 300) throw new Error("Response was not JSON");
      return { status, json: null };
    }
    if (Buffer.byteLength(JSON.stringify(parsed)) > responseBytes)
      throw new Error("Request refused: size");
    return { status, json: parsed };
  } finally {
    clearTimeout(timer);
  }
};
