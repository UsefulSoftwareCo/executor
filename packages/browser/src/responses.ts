import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import type { Page, Request, Response } from "playwright-core";
import { bounded, DeadlineExceeded } from "./live-profiles.ts";
import { allowsOrigin, wildcardOrigin } from "./policy.ts";
import { parseUrl } from "./url.ts";

const requestBytes = 128 * 1024;
const responseBytes = 512 * 1024;
const maxWaits = 16;

const Match = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(512)),
  origin: Schema.optionalKey(Schema.String),
  method: Schema.optionalKey(Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"])),
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
});
type Match = typeof Match.Type;

const decodeMatch = (input: unknown, pageOrigin: string) => {
  const match = Schema.decodeUnknownSync(Match)(input, { onExcessProperty: "error" });
  const origin = match.origin ?? pageOrigin;
  if (
    !/^\/(?!\/)[^?#\\\s]*$/u.test(match.path) ||
    parseUrl(match.path, pageOrigin)?.pathname !== match.path
  )
    throw new Error("Expected an exact path");
  if (!allowsOrigin([origin], origin) && !wildcardOrigin(origin)) throw new Error("Invalid origin");
  if (Object.keys(match.fields ?? {}).length > 16) throw new Error("Too many fields");
  return { ...match, origin };
};

const bodyFields = async (request: Request) => {
  const fields = new Map<string, string>();
  const add = (key: string, value: unknown) => {
    if (["string", "number", "boolean"].includes(typeof value) && !fields.has(key))
      fields.set(key, String(value));
  };
  for (const [key, value] of new URL(request.url()).searchParams) add(key, value);
  const body = request.postDataBuffer();
  if (!body || body.length > requestBytes) return fields;
  const type = (await request.headerValue("content-type")) ?? "";
  if (/^application\/(?:[\w.-]+\+)?json\b/iu.test(type)) {
    const json: unknown = JSON.parse(body.toString("utf8"));
    if (json && typeof json === "object")
      for (const [key, value] of Object.entries(json)) add(key, value);
  } else if (/^(?:multipart\/form-data|application\/x-www-form-urlencoded)\b/iu.test(type)) {
    const form = await new globalThis.Response(new Uint8Array(body), {
      headers: { "content-type": type },
    }).formData();
    for (const [key, value] of form) add(key, value);
  }
  return fields;
};

const sends = async (request: Request, expected: NonNullable<Match["fields"]>) => {
  const wanted = Object.entries(expected);
  if (!wanted.length) return true;
  const fields = await bodyFields(request);
  return wanted.every(([key, value]) =>
    value === null ? !fields.get(key) : fields.get(key) === value,
  );
};

const readableByPage = (response: Response, pageOrigin: string) => {
  if (parseUrl(response.url())?.origin === pageOrigin) return true;
  const shared = response.headers()["access-control-allow-origin"];
  return shared === "*" || shared === pageOrigin;
};

interface Wait {
  readonly match: ReturnType<typeof decodeMatch>;
  readonly requests: WeakSet<Request>;
  readonly found: Promise<Response>;
  readonly resolve: (response: Response) => void;
}

export const responseWaits = (
  page: Page,
  pageOrigin: string,
  allows: (origin: string) => boolean,
) => {
  const waits = new Map<string, Wait>();
  const target = (request: Request) => {
    const url = parseUrl(request.url());
    try {
      return url &&
        !url.username &&
        !url.password &&
        ["xhr", "fetch"].includes(request.resourceType()) &&
        request.frame() === page.mainFrame() &&
        allows(url.origin)
        ? url
        : undefined;
    } catch {
      return undefined;
    }
  };
  const onRequest = (request: Request) => {
    if (!waits.size) return;
    const url = target(request);
    if (!url) return;
    for (const { match, requests } of waits.values())
      if (
        url.pathname === match.path &&
        (url.origin === match.origin || allowsOrigin([match.origin], url.origin)) &&
        request.method() !== "OPTIONS" &&
        (!match.method || match.method === request.method())
      )
        requests.add(request);
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    if (response.status() >= 300 && response.status() < 400) return;
    for (const wait of waits.values())
      if (wait.requests.has(request) && readableByPage(response, pageOrigin))
        void sends(request, wait.match.fields ?? {}).then(
          (matches) => {
            if (matches) wait.resolve(response);
          },
          () => undefined,
        );
  };
  const close = () => {
    waits.clear();
    page.off("request", onRequest);
    page.off("response", onResponse);
  };
  return {
    start(input: unknown) {
      const match = decodeMatch(input, pageOrigin);
      const [oldest] = waits.keys();
      if (oldest !== undefined && waits.size >= maxWaits) this.stop(oldest);
      if (!waits.size) {
        page.on("request", onRequest);
        page.on("response", onResponse);
      }
      let resolve!: (response: Response) => void;
      const promise = new Promise<Response>((settle) => {
        resolve = settle;
      });
      const id = randomUUID();
      waits.set(id, { match, requests: new WeakSet(), found: promise, resolve });
      return id;
    },
    async read(id: unknown, ms: number, last = false) {
      const wait = typeof id === "string" ? waits.get(id) : undefined;
      if (!wait || typeof id !== "string") throw new Error("Unknown response wait");
      const response = await bounded(wait.found, ms).catch((error) => {
        if (error instanceof DeadlineExceeded) return undefined;
        throw error;
      });
      if (response || last) this.stop(id);
      if (!response) return { pending: true };
      const body = await response.body();
      if (body.length > responseBytes) throw new Error("Response exceeds limit");
      const json: unknown = body.length ? JSON.parse(body.toString("utf8")) : null;
      return { status: response.status(), json };
    },
    stop(id: string) {
      waits.delete(id);
      if (!waits.size) close();
    },
    close,
  };
};
