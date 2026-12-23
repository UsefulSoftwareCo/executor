import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { Schema } from "effect";
import { allowed, sameSite, type Grant } from "./policy.ts";
import { publicAddress } from "./proxy.ts";
import {
  changedCookies,
  cookieHeader,
  mergeCookies,
  parseCookie,
  type Cookies,
} from "./cookies.ts";
import { parseUrl } from "./url.ts";

const responseBytes = 3 * 1024 * 1024;
const requestMs = 25_000;
const maxRedirects = 5;
const redirects = new Set([301, 302, 303, 307, 308]);
const refusedHeaders =
  /^(?:host|cookie|connection|content-length|transfer-encoding|upgrade|te|trailer|expect|keep-alive|accept-encoding|proxy-.*)$/u;
const hiddenHeaders = new Set(["set-cookie", "content-encoding", "content-length"]);

const Request = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(8192)),
  method: Schema.Literals(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  headers: Schema.Record(
    Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,64}$/u)),
    Schema.String.check(Schema.isMaxLength(8192)),
  ),
  body: Schema.optionalKey(Schema.String),
});

interface Session {
  cookies: Cookies;
  browserMajor?: number | undefined;
}

const agent = (major: number | undefined) =>
  `Mozilla/5.0 (${process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64"}) AppleWebKit/537.36 (KHTML, like Gecko)` +
  (major ? ` Chrome/${major}.0.0.0 Safari/537.36` : "");

const publicLookup: RequestOptions["lookup"] = (host, options, callback) => {
  void lookup(host, { all: true, family: 4 }).then(
    (addresses) => {
      const [first] = addresses;
      // external: With Internet disabled, Cloudflare supplies synthetic addresses for the HTTPS intercept.
      const intercepted = process.env.BROWSER_CLOUDFLARE_EGRESS === "1";
      if (!first || (!intercepted && !addresses.every((row) => publicAddress(row.address))))
        return callback(new Error("Private address"), "", 4);
      return options.all ? callback(null, addresses) : callback(null, first.address, first.family);
    },
    (error: NodeJS.ErrnoException) => callback(error, "", 4),
  );
};

const decoders: Readonly<Record<string, () => NodeJS.ReadWriteStream>> = {
  gzip: createGunzip,
  br: createBrotliDecompress,
  deflate: createInflate,
};
const readText = async (response: Readable, encoding: string | undefined) => {
  const decoder = decoders[encoding ?? ""]?.();
  if (decoder) response.once("error", () => decoder.end());
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of decoder ? response.pipe(decoder) : response) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > responseBytes) {
      response.destroy();
      throw new Error("Response exceeds limit");
    }
    chunks.push(bytes);
  }
  if (!response.readableEnded) throw new Error("Response interrupted");
  return Buffer.concat(chunks).toString("utf8");
};

export const sendPublic = (
  url: URL,
  { method, headers, body }: { method: string; headers: Record<string, string>; body?: string },
  signal: AbortSignal,
) =>
  new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const outgoing = request(url, { method, headers, signal, lookup: publicLookup }, resolve);
    outgoing.once("error", reject);
    outgoing.end(body);
  });

export const directRequest = async (
  grant: Grant,
  args: unknown,
  session: Session,
  signal?: AbortSignal,
  send: typeof sendPublic = sendPublic,
) => {
  const input = Schema.decodeUnknownSync(Request)(args);
  if (Object.keys(input.headers).some((name) => refusedHeaders.test(name)))
    throw new Error("Refused header");
  const deadline = AbortSignal.timeout(requestMs);
  const ended = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let url = parseUrl(input.url);
  let { method, body } = input;
  const headers: Record<string, string> = {
    accept: "*/*",
    "accept-language": "en-US,en;q=0.9",
    "user-agent": agent(session.browserMajor),
    ...input.headers,
    "accept-encoding": "gzip, deflate, br",
  };
  let { cookies } = session;
  for (let hop = 0; ; hop++) {
    if (!url || !allowed(url.href, grant.origins)) throw new Error("Refused destination");
    const ownSite = sameSite(url.href, grant.url);
    const cookie = ownSite ? cookieHeader(cookies, url) : "";
    const writes = method !== "GET" && method !== "HEAD";
    const response = await send(
      url,
      {
        method,
        headers: {
          ...(writes ? { origin: new URL(grant.url).origin } : {}),
          ...headers,
          ...(cookie ? { cookie } : {}),
          ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
        },
        ...(body === undefined ? {} : { body }),
      },
      ended,
    );
    const source = url;
    if (ownSite)
      cookies = mergeCookies(
        cookies,
        (response.headers["set-cookie"] ?? []).flatMap((line) => parseCookie(line, source) ?? []),
      );
    const status = response.statusCode ?? 0;
    const next = redirects.has(status) ? parseUrl(response.headers.location ?? "", url) : undefined;
    if (next && hop < maxRedirects && allowed(next.href, grant.origins)) {
      response.resume();
      if (next.origin !== url.origin) delete headers.authorization;
      if (status === 303 ? method !== "HEAD" : status < 303 && method === "POST") {
        method = "GET";
        body = undefined;
        delete headers["content-type"];
      }
      url = next;
      continue;
    }
    const text = await readText(response, response.headers["content-encoding"]);
    return {
      changed: changedCookies(session.cookies, cookies),
      response: {
        status,
        url: url.href,
        headers: Object.fromEntries(
          Object.entries(response.headers).flatMap(([name, value]) =>
            value === undefined || hiddenHeaders.has(name) ? [] : [[name, String(value)]],
          ),
        ),
        text,
      },
    };
  }
};
