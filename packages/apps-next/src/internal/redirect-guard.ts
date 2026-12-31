import { Base64 } from "effect/encoding";
import { canParseUrl } from "./url.ts";

type Fetch = typeof globalThis.fetch;

const redirectStatuses: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const maxRedirects = 20;
const maxDecodings = 3;
const percentEncoded = /(?:%[0-9a-f]{2})+/giu;

/** The headers a request keeps at another origin, where the account's credential does not belong. */
const harmless: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "range",
  "user-agent",
]);

const percentDecoded = (text: string) =>
  text.replace(percentEncoded, (run) =>
    new TextDecoder().decode(
      Uint8Array.from(run.slice(1).split("%"), (byte) => Number.parseInt(byte, 16)),
    ),
  );

const readings = (text: string): ReadonlyArray<string> => {
  const found = new Set([text]);
  let latest: ReadonlyArray<string> = [text];
  for (let decoded = 0; decoded < maxDecodings && latest.length > 0; decoded += 1) {
    latest = [
      ...new Set(
        latest.flatMap((each) => [percentDecoded(each), percentDecoded(each.replaceAll("+", " "))]),
      ),
    ].filter((each) => !found.has(each));
    for (const each of latest) found.add(each);
  }
  return [...found];
};

const writings = (value: string): ReadonlyArray<string> => {
  const base64 = Base64.encode(value).replace(/=+$/u, "");
  return [value, base64, base64.replaceAll("+", "-").replaceAll("/", "_")];
};

/** Whether text contains one of the values, plain or encoded. */
export const containsAny = (text: string, values: Iterable<string>): boolean => {
  const present = [...values].map((value) => value.trim()).filter((value) => value !== "");
  if (present.length === 0) return false;
  const found = readings(text);
  return present.some((value) =>
    writings(value).some((written) => found.some((reading) => reading.includes(written))),
  );
};

/** Whether a header may go to another origin: one of the few allowed, holding no credential. */
export const crossesWithHeader = (name: string, value: string, secrets: Iterable<string>) =>
  harmless.has(name.toLowerCase()) && !containsAny(value, secrets);

/** The address a redirect names, without userinfo, which is not the account's credential. */
export const redirectTarget = (location: string, from: URL): URL | undefined => {
  if (!canParseUrl(location, from)) return undefined;
  const target = new URL(location, from);
  target.username = "";
  target.password = "";
  return target;
};

const upgraded = (from: URL, to: URL) =>
  from.hostname === to.hostname &&
  from.protocol === "http:" &&
  from.port === "" &&
  to.protocol === "https:" &&
  to.port === "";

export const sameOrigin = (from: URL, to: URL) => from.origin === to.origin || upgraded(from, to);

/** Why a redirect was not followed. Names the address without any credential in it. */
export const refusal = (target: URL, secrets: Iterable<string>, from: URL) => {
  const carried = [...secrets, ...from.searchParams.values()];
  const address = containsAny(target.origin, carried)
    ? ""
    : `, ${target.origin}${containsAny(target.pathname, carried) ? "" : target.pathname}`;
  return `The service redirected this request to a different address${address}. Executor did not follow it, because the new address contains a credential.`;
};

/**
 * A `fetch` that follows redirects as the platform does, and keeps the credentials the app holds
 * with the origin they were configured for.
 */
export const guardRedirects =
  (platform: Fetch, secrets: () => ReadonlyArray<string>): Fetch =>
  async (input, init) => {
    const held = secrets();
    if (held.length === 0) return platform(input, init);
    let request = new Request(input as RequestInfo, init);
    if (request.redirect !== "follow") return platform(request);
    const home = new URL(request.url);
    const given = init?.body;
    for (let hop = 0; ; hop += 1) {
      const holdsBody = request.body !== null;
      const replay = !holdsBody
        ? undefined
        : given === undefined || given === null
          ? request.clone()
          : given instanceof ReadableStream
            ? undefined
            : given;
      const response = await platform(request, { redirect: "manual" });
      const location = response.headers.get("location");
      const from = new URL(request.url);
      const target = location === null ? undefined : redirectTarget(location, from);
      if (location === null || target === undefined || !redirectStatuses.has(response.status)) {
        if (hop > 0) Object.defineProperty(response, "redirected", { value: true });
        return response;
      }
      if (hop === maxRedirects) throw new TypeError("Too many redirects.");
      if (!sameOrigin(home, target) && containsAny(location, held)) {
        await response.body?.cancel();
        throw new TypeError(refusal(target, held, from));
      }
      const asGet =
        (response.status === 303 && request.method !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && request.method === "POST");
      const crosses = !sameOrigin(from, target);
      if (holdsBody && !asGet && crosses) return response;
      if (holdsBody && !asGet && replay === undefined)
        throw new TypeError(
          "A request with a one-time body was redirected and cannot be sent again.",
        );
      const headers = new Headers(request.headers);
      for (const [name, value] of Array.from(headers)) {
        const contents = name === "content-type" || name === "content-length";
        const credentials =
          name === "authorization" || name === "cookie" || name === "proxy-authorization";
        if (
          (asGet && contents) ||
          (credentials && from.origin !== target.origin) ||
          (crosses && !crossesWithHeader(name, value, held))
        )
          headers.delete(name);
      }
      await response.body?.cancel();
      const content = !holdsBody || asGet ? null : replay instanceof Request ? replay.body : replay;
      request = new Request(target, {
        method: asGet ? "GET" : request.method,
        headers,
        signal: request.signal,
        ...(content === null || content === undefined ? {} : { body: content }),
        ...(content instanceof ReadableStream ? { duplex: "half" } : {}),
      } as RequestInit);
    }
  };

const installed = new WeakSet<Fetch>();

/** Puts the guard in front of the isolate's own `fetch`, which Effect's fetch client uses too. */
export const installRedirectGuard = (secrets: () => ReadonlyArray<string>) => {
  if (installed.has(globalThis.fetch)) return;
  const guarded = guardRedirects(globalThis.fetch.bind(globalThis), secrets);
  installed.add(guarded);
  globalThis.fetch = guarded;
};
