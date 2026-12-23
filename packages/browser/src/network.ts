import { parseUrl } from "./url.ts";
import { bounded, DeadlineExceeded } from "./live-profiles.ts";
import type { Page } from "playwright";

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const refusals = new Set(["origin", "late", "redirect", "size", "network"]);
const requestBytes = 128 * 1024;
const responseBytes = 512 * 1024;
const fetchMs = 8000;

const exact = (origin: string) => {
  const url = parseUrl(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin) throw new Error("Invalid origin");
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

const active = new WeakSet<Page>();

export const requestJson = async (
  page: Page,
  origin: string,
  args: Readonly<Record<string, unknown>>,
  expiresAt = Number.MAX_SAFE_INTEGER,
): Promise<unknown> => {
  exact(origin);
  const deadline = Math.min(expiresAt, Date.now() + fetchMs);
  if (deadline <= Date.now()) throw new DeadlineExceeded("Request deadline exceeded");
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
  const reply = await bounded(pending, fetchMs + 1500);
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
};
