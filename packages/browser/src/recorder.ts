import type { Page, Request } from "playwright-core";
import { bounded } from "./live-profiles.ts";
import { allowsDestination } from "./policy.ts";
import { parseUrl } from "./url.ts";

const maxRequests = 400;
const maxEntries = 120;
const bodyBytes = 1024 * 1024;
const maxScripts = 60;
const scriptBytes = 6 * 1024 * 1024;
const outputBytes = 90_000;
const entryBytes = 5000;
const replies = { quietMs: 500, limitMs: 6000 };
const betweenSteps = { quietMs: 200, limitMs: 1500 };

const observed = new Set(["xhr", "fetch", "eventsource"]);
const routineHeaders =
  /^(?::.*|accept.*|cache-control|connection|content-length|cookie|dnt|host|origin|pragma|priority|referer|sec-.*|user-agent|x-client-data|traceparent|upgrade-insecure-requests|tracestate|baggage|sentry-trace)$/u;
const credentialName =
  /token|secret|passw|csrf|xsrf|api[_-]?key|authorization|session[_-]?id|signature|credential|jwt|bearer/iu;
const cursorName = /page|cursor|next|sync|continu/iu;
const formText = /^(?![^&=]*=+$)[\w.%[\]-]+=[^&\s]*(?:&[\w.%[\]-]+=[^&\s]*)*$/u;
const nameBefore =
  /(?<![\w$-])([a-z_$][\w$-]{0,39})(?:\\{0,3}["'`]\s?[:=]\s?(?:\\{0,3}["'`])?|\s?:\s?\\{0,3}["'`]|\s?=\s?(?:\\{0,3}["'`])?)(?:Bearer\s)?$/iu;
const credentialValue = /^(?:xox[a-z]-|eyJ[\w-]+\.|gh[a-z]_|sk[-_]|Bearer\s)/u;

export const stepActions = new Set(["click", "fill", "press", "scroll", "wait", "hover", "select"]);

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const leaves = function* (value: unknown, path = ""): Generator<[string, string, string]> {
  if (typeof value === "string") {
    yield [path, path.split(".").at(-1) ?? "", value];
    const nested = /^\s*[[{]/u.test(value) ? parseJson(value) : undefined;
    if (typeof nested === "object") yield* leaves(nested, path);
  } else if (Array.isArray(value))
    for (const [index, item] of value.entries()) yield* leaves(item, `${path}[${index}]`);
  else if (isObject(value))
    for (const [key, item] of Object.entries(value))
      yield* leaves(item, path ? `${path}.${key}` : key);
};
const isCredential = (name: string, value: string) =>
  value.length >= 8 &&
  !/\s/u.test(value.replace(/^\w+\s/u, "")) &&
  (credentialValue.test(value) ||
    (value.length >= 12 && credentialName.test(name) && !cursorName.test(name)));

const sample = (value: unknown, depth = 0): Json => {
  if (typeof value === "string") return value.length > 160 ? value.slice(0, 160) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (depth > 6) return `[${value.length} items]`;
    const items = value.slice(0, 2).map((item) => sample(item, depth + 1));
    return value.length > 2 ? [...items, `…${value.length - 2} more`] : items;
  }
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  if (depth > 6) return `{${entries.length} keys}`;
  const kept = entries.slice(0, 40).map(([key, item]) => [key, sample(item, depth + 1)] as const);
  return Object.fromEntries(
    entries.length > 40 ? [...kept, ["…", `${entries.length - 40} more keys`] as const] : kept,
  );
};

const sentBody = async (request: Request) => {
  const buffer = request.postDataBuffer();
  if (!buffer?.length) return undefined;
  if (buffer.length > bodyBytes) return { kind: "large", value: undefined };
  const type = (await request.headerValue("content-type").catch(() => null)) ?? "";
  const text = buffer.toString("utf8");
  const json = /^\s*[[{]/u.test(text) ? parseJson(text) : undefined;
  if (json !== undefined) return { kind: "json", value: json };
  if (/^(?:multipart\/form-data|application\/x-www-form-urlencoded)\b/iu.test(type)) {
    const form = await new Response(new Uint8Array(buffer), { headers: { "content-type": type } })
      .formData()
      .catch(() => undefined);
    if (form)
      return {
        kind: "form",
        value: Object.fromEntries(
          [...form].map(([key, value]) => [key, typeof value === "string" ? value : "[file]"]),
        ),
      };
  }
  if (formText.test(text))
    return { kind: "form", value: Object.fromEntries(new URLSearchParams(text)) };
  return { kind: "text", value: text };
};

interface Exchange {
  step: number;
  request: Request;
  detail?: Promise<Detail | undefined>;
}
interface Detail {
  step: number;
  method: string;
  url: URL;
  query: Record<string, string>;
  headers: Record<string, string>;
  cookies: string[];
  sent: Awaited<ReturnType<typeof sentBody>>;
  status: number;
  type: string;
  text: string;
  count: number;
}

const inspect = async ({ step, request }: Exchange): Promise<Detail | undefined> => {
  const url = parseUrl(request.url());
  if (!url) return undefined;
  const [headers, response, sent] = await Promise.all([
    request.allHeaders().catch(() => request.headers()),
    request.response().catch(() => null),
    sentBody(request),
  ]);
  const type = response?.headers()["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const readable = /json|html|text|javascript|xml/u.test(type) && type !== "text/event-stream";
  const body =
    response && readable
      ? await bounded(response.body(), 2000).catch(() => Buffer.alloc(0))
      : Buffer.alloc(0);
  return {
    step,
    method: request.method(),
    url,
    query: Object.fromEntries(url.searchParams),
    headers: Object.fromEntries(
      Object.entries(headers).filter(([name]) => !routineHeaders.test(name)),
    ),
    cookies: (headers.cookie ?? "").split("; ").filter(Boolean),
    sent,
    status: response?.status() ?? 0,
    type,
    text: body.length > bodyBytes ? "" : body.toString("utf8"),
    count: 1,
  };
};

const scriptText = async (request: Request) => {
  const response = await request.response().catch(() => null);
  const body = response && (await bounded(response.body(), 2000).catch(() => undefined));
  return body && body.length <= scriptBytes ? body.toString("utf8") : "";
};

const shapeOf = ({ method, url, sent }: Detail) => {
  const value = isObject(sent?.value) ? sent.value : {};
  const operation = value.operationName ?? value.method ?? "";
  return JSON.stringify([method, url.origin, url.pathname, operation, Object.keys(value).sort()]);
};

const requestStrings = function* ({ headers, query, sent }: Detail) {
  for (const [name, value] of Object.entries(headers)) yield [name, value] as const;
  for (const [name, value] of Object.entries(query)) yield [name, value] as const;
  for (const [, name, value] of leaves(sent?.value)) yield [name, value] as const;
};

const pageStorage = () => {
  const read = (area: Storage) => Object.entries(area).filter(([, value]) => value.length < 1e6);
  return { localStorage: read(window.localStorage), sessionStorage: read(window.sessionStorage) };
};

const searchable = (text: string) => {
  const json = parseJson(text);
  return { text, json, fields: [...leaves(json)] };
};
const locate = (value: string, { text, fields }: ReturnType<typeof searchable>) => {
  const field = fields.find(([, , leaf]) => leaf === value);
  if (field) return field[0] || "the value itself";
  const at = text.indexOf(value);
  if (at < 0) return undefined;
  return nameBefore.exec(text.slice(Math.max(0, at - 80), at))?.[1] ?? "in its text";
};

export const record = (page: Page, origins: readonly string[]) => {
  const exchanges: Exchange[] = [];
  const pending = new Map<Request, Exchange>();
  const blocked = new Map<string, Set<string>>();
  const scripts = new Map<string, Promise<string>>();
  let step = 0;
  let dropped = 0;
  let lastActivity = performance.now();

  const onRequest = (request: Request) => {
    const url = parseUrl(request.url());
    if (!url || url.protocol !== "https:") return;
    const kind = request.resourceType();
    if (!allowsDestination(origins, url.origin)) {
      const kinds = blocked.get(url.origin) ?? new Set();
      if (blocked.size < 60 || kinds.size) blocked.set(url.origin, kinds.add(kind));
      return;
    }
    let main = false;
    try {
      main = request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return;
    }
    if ((!observed.has(kind) && !main) || request.method() === "OPTIONS") return;
    if (exchanges.length >= maxRequests) return void dropped++;
    lastActivity = performance.now();
    const exchange = { step, request };
    pending.set(request, exchange);
    exchanges.push(exchange);
  };
  const onDone = (request: Request) => {
    if (request.resourceType() === "script" && scripts.size < maxScripts) {
      const url = parseUrl(request.url());
      if (url && allowsDestination(origins, url.origin))
        scripts.set(url.origin + url.pathname, scriptText(request));
    }
    const exchange = pending.get(request);
    if (!exchange) return;
    pending.delete(request);
    lastActivity = performance.now();
    exchange.detail = inspect(exchange).catch(() => undefined);
  };
  const close = () => {
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
    exchanges.length = 0;
    pending.clear();
    scripts.clear();
  };
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);

  const settle = async ({ quietMs, limitMs }: typeof replies) => {
    // external: Playwright can report a click as done before the request it caused.
    const started = performance.now();
    while (
      performance.now() < started + limitMs &&
      (pending.size || performance.now() - Math.max(started, lastActivity) < quietMs)
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
  };

  return {
    async begin() {
      await settle(betweenSteps);
      step++;
    },
    close,
    async list() {
      await settle(replies);
      const inspected = await Promise.all(
        exchanges.map((exchange) => exchange.detail ?? inspect(exchange).catch(() => undefined)),
      );
      const unique = new Map<string, Detail>();
      for (const detail of inspected) {
        if (!detail) continue;
        const shape = shapeOf(detail);
        const seen = unique.get(shape);
        if (seen) seen.count++;
        else unique.set(shape, detail);
      }
      const details = [...unique.values()];
      const scriptTexts = await Promise.all(
        [...scripts].map(async ([url, text]) => [url, searchable(await text)] as const),
      );
      const areas = await bounded(page.evaluate(pageStorage), 2000).catch(() => undefined);
      const stored = Object.entries(areas ?? {}).flatMap(([area, items]) =>
        items.map(([key, text]) => [`${area} key ${key}`, searchable(text)] as const),
      );

      const labels = new Map<string, string>();
      const hide = (value: string) => {
        if (!labels.has(value)) labels.set(value, `<credential-${labels.size + 1}>`);
      };
      const bare = (value: string) => value.replace(/^(?:Bearer|Basic|Token)\s+/iu, "");
      const jar = new Map(
        details.flatMap(({ cookies }) =>
          cookies.map((pair) => {
            const equals = pair.indexOf("=");
            return [pair.slice(equals + 1), pair.slice(0, equals)] as const;
          }),
        ),
      );
      const sentCredentials = new Set<string>();
      for (const detail of details)
        for (const [name, value] of requestStrings(detail))
          if (isCredential(name, value) || (value.length >= 12 && jar.has(value))) {
            hide(bare(value));
            sentCredentials.add(bare(value));
          }
      const bodies = details.map((detail) => [detail, searchable(detail.text)] as const);
      for (const [, { fields }] of bodies)
        for (const [, name, value] of fields) if (isCredential(name, value)) hide(bare(value));
      for (const value of jar.keys()) if (value.length >= 12) hide(value);
      const secrets = [...labels].sort(([a], [b]) => b.length - a.length);
      const mask = (text: string) =>
        secrets.reduce(
          (all, [value, label]) =>
            all.replaceAll(value, label).replaceAll(encodeURIComponent(value), label),
          text,
        );
      const masked = (value: unknown): unknown =>
        typeof value === "string"
          ? mask(value)
          : Array.isArray(value)
            ? value.map(masked)
            : isObject(value)
              ? Object.fromEntries(
                  Object.entries(value).map(([key, item]) => [mask(key), masked(item)]),
                )
              : value;
      const show = (value: unknown) => sample(masked(value));
      const address = (url: URL) => mask(url.origin + url.pathname);

      const credentials = [...sentCredentials].map((value) => {
        const sources: string[] = [];
        const cookie = jar.get(value);
        if (cookie) sources.push(`cookie ${cookie}`);
        for (const [key, source] of stored) {
          const found = locate(value, source);
          if (found) sources.push(mask(`${key}: ${found}`));
        }
        for (const [{ method, url }, source] of bodies) {
          const found = locate(value, source);
          if (found)
            sources.push(mask(`response of ${method} ${url.origin + url.pathname}: ${found}`));
        }
        for (const [url, source] of scriptTexts) {
          const found = locate(value, source);
          if (found) sources.push(mask(`script ${url}: ${found}`));
        }
        return { name: labels.get(value) ?? "", sources: sources.slice(0, 6) };
      });

      let budget = outputBytes;
      const requests = bodies.slice(0, maxEntries).map(([detail, { json }]) => {
        const { method, url, query, headers, sent, status, type, text, count, cookies } = detail;
        const response =
          json === undefined
            ? text
              ? `${text.length} characters of ${type}`
              : undefined
            : show(json);
        const size = response === undefined ? 0 : JSON.stringify(response).length;
        const fits = size <= entryBytes && size <= budget;
        if (fits) budget -= size;
        return {
          step: detail.step,
          method,
          url: address(url),
          ...(Object.keys(query).length ? { query: show(query) } : {}),
          ...(Object.keys(headers).length ? { headers: show(headers) } : {}),
          ...(sent ? { [sent.kind]: show(sent.value) } : {}),
          sendsCookies: cookies.length > 0,
          status,
          ...(response === undefined ? {} : { response: fits ? response : outline(json) }),
          ...(count > 1 ? { count } : {}),
        };
      });
      return {
        requests,
        credentials,
        blockedHosts: [...blocked].map(([host, kinds]) => ({ host, kinds: [...kinds].sort() })),
        dropped: dropped + Math.max(0, details.length - maxEntries),
      };
    },
  };
};

const outline = (value: unknown): Json => {
  if (Array.isArray(value)) return [`${value.length} items`, outline(value[0])];
  if (!isObject(value)) return value === null ? null : typeof value;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 60)
      .map(([key, item]) => [
        key,
        Array.isArray(item)
          ? `${item.length} items` +
            (isObject(item[0]) ? `: ${Object.keys(item[0]).slice(0, 30).join(", ")}` : "")
          : isObject(item)
            ? `{ ${Object.keys(item).slice(0, 30).join(", ")} }`
            : typeof item,
      ]),
  );
};
