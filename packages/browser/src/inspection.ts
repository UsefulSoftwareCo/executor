import { parseUrl } from "./url.ts";
import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { Page } from "playwright";

export const searchPath =
  /^\/(?:api\/)?(?:v\d{1,2}\/)?(?:search|lookup|suggest|suggestions|results|items|products|list)$/u;
const fields = [
  "items",
  "results",
  "data",
  "products",
  "count",
  "total",
  "page",
  "limit",
  "offset",
  "price",
  "amount",
  "currency",
  "available",
  "active",
  "status",
  "sort",
  "category",
  "quantity",
  "success",
  "hasMore",
  "size",
  "type",
  "name",
  "title",
  "query",
  "q",
] as const;
const field = Schema.Literals([
  "count",
  "total",
  "page",
  "limit",
  "offset",
  "price",
  "amount",
  "currency",
  "available",
  "active",
  "status",
  "sort",
  "quantity",
  "success",
  "hasMore",
  "size",
]);
const Scope = Schema.Struct({
  method: Schema.Literals(["GET", "POST"]),
  path: Schema.String.check(Schema.isPattern(searchPath)),
  fields: Schema.Array(field).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
});
const inspection = Schema.Union([
  Schema.Struct({
    level: Schema.Literal("schema"),
    method: Scope.fields.method,
    path: Scope.fields.path,
  }),
  Schema.Struct({ ...Scope.fields, level: Schema.Literal("content"), ticket: Schema.String }),
]);
type Inspection = typeof inspection.Type;

export const inspections = () => {
  const tickets = new Map<
    string,
    { id: string; scope: typeof Scope.Type; expires: number; approved: boolean }
  >();
  const prune = () => {
    for (const [key, value] of tickets) if (value.expires <= Date.now()) tickets.delete(key);
  };
  return {
    request(key: string, input: unknown) {
      prune();
      if (tickets.size >= 64 || tickets.has(key) || !Schema.is(Scope)(input))
        throw new Error("Unavailable inspection");
      const { method, path, fields } = input;
      const id = randomUUID();
      tickets.set(key, {
        id,
        scope: { method, path, fields: [...fields] },
        expires: Date.now() + 120000,
        approved: false,
      });
      return { ticket: id };
    },
    review(key: string, decision: unknown) {
      prune();
      const ticket = tickets.get(key);
      if (decision !== undefined) {
        if (
          !ticket ||
          ticket.approved ||
          !Schema.is(Schema.Struct({ id: Schema.String, allow: Schema.Boolean }))(decision) ||
          decision.id !== ticket.id
        )
          throw new Error("Invalid review");
        if (decision.allow) ticket.approved = true;
        else tickets.delete(key);
        return { reviewed: true };
      }
      if (ticket && !ticket.approved) return { inspection: { id: ticket.id, ...ticket.scope } };
      return undefined;
    },
    consume(key: string, input: unknown) {
      prune();
      if (input === undefined) return undefined;
      if (!Schema.is(inspection)(input)) throw new Error("Invalid inspection");
      if (input.level === "content") {
        const ticket = tickets.get(key);
        if (
          !ticket?.approved ||
          ticket.id !== input.ticket ||
          ticket.scope.method !== input.method ||
          ticket.scope.path !== input.path ||
          JSON.stringify(ticket.scope.fields) !== JSON.stringify(input.fields)
        )
          throw new Error("Unapproved inspection");
        tickets.delete(key);
      }
      return input;
    },
  };
};

const bytes = 32768;
const allowed = new Set<string>(fields);
const project = (text: string, scope: Inspection) => {
  if (Buffer.byteLength(text) > bytes) throw new Error("Size");
  let remaining = 96;
  const visit = (value: unknown, key: string, depth: number): unknown => {
    if (depth > 5 || --remaining < 0) throw new Error("Limit");
    if (Array.isArray(value))
      return value
        .slice(0, 2)
        .map((item) => visit(item, key, depth + 1))
        .filter((item) => item !== undefined);
    if (value && typeof value === "object") {
      const pairs = [];
      for (const [name, item] of Object.entries(value)) {
        if (!allowed.has(name)) continue;
        const result = visit(item, name, depth + 1);
        if (result !== undefined) pairs.push([name, result]);
      }
      return Object.fromEntries(pairs);
    }
    if (scope.level === "schema") return value === null ? "null" : typeof value;
    if (!scope.fields.some((name) => name === key)) return undefined;
    if (typeof value === "boolean" && /^(available|active|success|hasMore)$/u.test(key))
      return value;
    if (
      typeof value === "number" &&
      /^(count|total|page|limit|offset|price|amount|quantity|size)$/u.test(key) &&
      value >= 0 &&
      value <= 1000000 &&
      Math.round(value * 100) === value * 100
    )
      return value;
    if (
      typeof value === "string" &&
      /^(status|currency|sort)$/u.test(key) &&
      /^(active|inactive|pending|available|unavailable|ok|success|asc|desc|USD|EUR|GBP|JPY)$/u.test(
        value,
      )
    )
      return value;
    return undefined;
  };
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object") throw new Error("Expected JSON object or array");
  return visit(parsed, "", 0);
};

const json = (mime: string) => /^application\/(?:[a-z0-9.-]+\+)?json(?:;|$)/iu.test(mime);
export const inspect = async (page: Page, origin: string, scope: Inspection) => {
  const cdp = await page.context().newCDPSession(page);
  let id: string | undefined;
  let matched = false;
  let valid = false;
  let done: Promise<void> | undefined;
  let request: unknown;
  let detail: unknown;
  let closed = false;
  cdp.on("Network.requestWillBeSent", (event) => {
    if (event.requestId === id) {
      matched = false;
      valid = false;
      id = "";
      return;
    }
    if (id !== undefined || event.redirectResponse || !["XHR", "Fetch"].includes(event.type ?? ""))
      return;
    const url = parseUrl(event.request.url);
    if (
      url?.origin !== origin ||
      url.pathname !== scope.path ||
      url.username ||
      url.password ||
      event.request.method !== scope.method ||
      parseUrl(event.documentURL)?.origin !== origin
    )
      return;
    id = event.requestId;
    if (
      url.href.length > 2048 ||
      [...url.searchParams.keys()].some(
        (k) => !/^(q|query|search|term|sort|page|limit|category|filter|offset)$/u.test(k),
      )
    )
      return;
    if (event.request.hasPostData) {
      const type = Object.entries(event.request.headers).find(
        ([k]) => k.toLowerCase() === "content-type",
      )?.[1];
      if (!event.request.postData || typeof type !== "string" || !json(type)) return;
      try {
        request = project(event.request.postData, scope);
      } catch {
        return;
      }
    }
    matched = true;
  });
  cdp.on("Network.responseReceived", ({ requestId, response }) => {
    if (requestId !== id) return;
    const url = parseUrl(response.url);
    valid =
      matched &&
      url?.origin === origin &&
      url.pathname === scope.path &&
      response.status >= 200 &&
      response.status < 300 &&
      json(response.mimeType) &&
      !response.fromServiceWorker;
  });
  cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
    if (requestId !== id || !valid || done || encodedDataLength > bytes) return;
    done = cdp
      .send("Network.getResponseBody", { requestId })
      .then(({ body, base64Encoded }) => {
        if (closed || base64Encoded || !valid || parseUrl(page.url())?.origin !== origin) return;
        detail = {
          level: scope.level,
          method: scope.method,
          path: scope.path,
          request: request ?? null,
          response: project(body, scope),
        };
      })
      .catch(() => undefined);
  });
  await cdp.send("Network.enable", {
    maxResourceBufferSize: bytes,
    maxTotalBufferSize: bytes * 2,
    maxPostDataSize: bytes,
  });
  return {
    async read() {
      await done;
      return detail ?? null;
    },
    close() {
      closed = true;
      request = undefined;
      detail = undefined;
      void cdp.detach().catch(() => undefined);
    },
  };
};
