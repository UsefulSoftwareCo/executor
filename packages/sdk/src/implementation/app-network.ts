import { Schema } from "effect";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import { hostApiChangingCode } from "../contracts/host-api.ts";

export class NetworkUnreachable extends Schema.TaggedError<NetworkUnreachable>()(
  "NetworkUnreachable",
  {},
) {
  override get message() {
    return "Executor's connection to the service failed before it answered. The request may have reached the service.";
  }
  get [RecordedMessage]() {
    return this.message;
  }
}

export const networkUnreachableStatus = 502;
export const networkUnreachableHeader = "x-executor-unreachable";

const subrequestLimitMessage =
  "Cloudflare refused this request: the call reached its limit on outbound requests (subrequests). " +
  "Calls that run at the same time in an app with a database share one limit. Make fewer requests " +
  "in one call, for example by caching or batching them, or spread the work over several calls.";

export const networkUnreachableResponse = (unreachable: NetworkUnreachable) =>
  new Response(null, {
    status: networkUnreachableStatus,
    statusText: "Not answered",
    headers: { [networkUnreachableHeader]: encodeURIComponent(unreachable.message) },
  });

export const hostApiChangingStatus = 503;
export const hostApiChangingHeader = "x-executor-api-changing";
export const hostApiChangingMessage =
  "Executor's API is changing (a deploy is in progress). Retry shortly.";

export const hostApiChangingResponse = () =>
  new Response(null, {
    status: hostApiChangingStatus,
    statusText: "API changing",
    headers: { [hostApiChangingHeader]: "1", "retry-after": "1" },
  });

export const outboundGroupHeader = "x-executor-outbound-group";

export const plainCredentialsHeader = "x-executor-plain-credentials";

export const appNetworkModule = `
import { AsyncLocalStorage } from "node:async_hooks";
const { apply, defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Reflect;
/** The group of the call running; see \`outboundGroupHeader\`. */
export const outboundGroup = new AsyncLocalStorage();
const accessor = (type, name) => {
  for (let scope = type.prototype; ; scope = getPrototypeOf(scope)) {
    const own = getOwnPropertyDescriptor(scope, name);
    if (own !== undefined) return own.get;
  }
};
const status = accessor(Response, "status");
const headers = accessor(Response, "headers");
const body = accessor(Response, "body");
const header = Headers.prototype.get;
const setHeader = Headers.prototype.set;
const Outgoing = Request;
const outgoingHeaders = accessor(Request, "headers");
const groupStore = outboundGroup.getStore;
/** The arguments \`fetch(input, init)\` sends with, its request named for the call's group. */
const grouped = (input, init) => {
  const group = apply(groupStore, outboundGroup, []);
  if (typeof group !== "string") return [input, init];
  const request = new Outgoing(input, init);
  apply(setHeader, apply(outgoingHeaders, request, []), [${JSON.stringify(outboundGroupHeader)}, group]);
  return [request];
};
const cancel = ReadableStream.prototype.cancel;
/**
 * The credential values this app was given in the plain, not as handles: its provider declares no
 * hosts, or its method hands the app a raw field. \`guarded\` keeps them with the origin they were
 * configured for.
 */
const plainCredentials = new Set();
export const holdPlainCredentials = (values) => { for (const value of values) if (value.trim() !== "") plainCredentials.add(value.trim()); };
const Decoder = TextDecoder, Encoder = TextEncoder, Bytes = Uint8Array;
const toBase64 = btoa;
const percentDecoded = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => new Decoder().decode(Bytes.from(run.slice(1).split("%"), (byte) => parseInt(byte, 16))));
const readings = (text) => {
  const found = new Set([text]);
  let latest = [text];
  for (let decoded = 0; decoded < 3 && latest.length > 0; decoded++) {
    latest = [...new Set(latest.flatMap((each) => [percentDecoded(each), percentDecoded(each.replaceAll("+", " "))]))].filter((each) => !found.has(each));
    for (const each of latest) found.add(each);
  }
  return [...found];
};
const writings = (value) => {
  let binary = "";
  for (const byte of new Encoder().encode(value)) binary += String.fromCharCode(byte);
  const base64 = toBase64(binary).replace(/=+$/, "");
  return [value, base64, base64.replaceAll("+", "-").replaceAll("/", "_")];
};
/** Whether text contains one of the values, plain or encoded. */
export const containsAny = (text, values) => {
  const found = readings(text);
  return [...values].some((value) => value.trim() !== "" && writings(value.trim()).some((written) => found.some((reading) => reading.includes(written))));
};
const outgoing = (name) => accessor(Request, name);
const outgoingUrl = outgoing("url"), outgoingMethod = outgoing("method"), outgoingBody = outgoing("body");
const outgoingRedirect = outgoing("redirect"), outgoingSignal = outgoing("signal");
const copy = Request.prototype.clone;
const deleteHeader = Headers.prototype.delete;
const names = Headers.prototype.keys;
const Address = URL;
const Stream = ReadableStream;
/** The headers a request keeps at another origin, besides handles, which the proxy checks. */
const harmless = /^(?:accept|accept-encoding|accept-language|content-type|if-modified-since|if-none-match|if-range|range|user-agent)$/;
const handle = /exsec2?_[0-9a-f]+_/;
const maxRedirects = 20;
const upgraded = (from, to) => from.hostname === to.hostname && from.protocol === "http:" && from.port === "" && to.protocol === "https:" && to.port === "";
/**
 * \`fetch\` for an app that holds a plain credential. It follows redirects as the platform does, and
 * keeps the credential with its origin. A redirect that needs the body at another origin is
 * returned as the answer.
 */
const refused = (to, request) => {
  const carried = [...plainCredentials, ...new Address(apply(outgoingUrl, request, [])).searchParams.values()];
  const address = containsAny(to.origin, carried) ? "a different address" : "a different address, " + to.origin + (containsAny(to.pathname, carried) ? "" : to.pathname);
  return new Rejection("The service redirected this request to " + address + ". Executor did not follow it, because the new address contains a credential.");
};
const guarded = async (input, init) => {
  let request = new Outgoing(input, init);
  const home = new Address(apply(outgoingUrl, request, []));
  if (apply(outgoingRedirect, request, []) !== "follow") return apply(platformFetch, globalThis, grouped(request));
  const signal = apply(outgoingSignal, request, []);
  const given = init?.body;
  for (let hop = 0; ; hop++) {
    const holdsBody = apply(outgoingBody, request, []) !== null;
    const replay = !holdsBody ? null : given == null ? apply(copy, request, []) : given instanceof Stream ? null : given;
    const response = await apply(platformFetch, globalThis, grouped(request, { redirect: "manual" }));
    const code = apply(status, response, []);
    const location = apply(header, apply(headers, response, []), ["location"]);
    if (location === null || (code !== 301 && code !== 302 && code !== 303 && code !== 307 && code !== 308)) {
      if (hop > 0) defineProperty(response, "redirected", { value: true, configurable: true });
      return response;
    }
    if (hop === maxRedirects) throw new Rejection("Too many redirects.");
    const from = new Address(apply(outgoingUrl, request, []));
    const to = new Address(location, from);
    to.username = "";
    to.password = "";
    const method = apply(outgoingMethod, request, []);
    const asGet = (code === 303 && method !== "HEAD") || ((code === 301 || code === 302) && method === "POST");
    const crosses = from.origin !== to.origin && !upgraded(from, to);
    if (home.origin !== to.origin && !upgraded(home, to) && containsAny(location, plainCredentials)) {
      const unread = apply(body, response, []);
      if (unread !== null) await apply(cancel, unread, []);
      throw refused(to, request);
    }
    if (holdsBody && !asGet && crosses) return response;
    if (holdsBody && !asGet && replay === null) throw new Rejection("A request with a one-time body was redirected and cannot be sent again.");
    const kept = new Headers(apply(outgoingHeaders, request, []));
    for (const name of [...apply(names, kept, [])]) {
      const contents = name === "content-type" || name === "content-length";
      const credentials = name === "authorization" || name === "cookie" || name === "proxy-authorization";
      const value = apply(header, kept, [name]);
      if ((asGet && contents) || (credentials && from.origin !== to.origin) || (crosses && !apply(test, handle, [value]) && !(apply(test, harmless, [name]) && !containsAny(value, plainCredentials))))
        apply(deleteHeader, kept, [name]);
    }
    const stream = apply(body, response, []);
    if (stream !== null) await apply(cancel, stream, []);
    const content = !holdsBody || asGet ? undefined : replay instanceof Outgoing ? apply(outgoingBody, replay, []) : replay;
    request = new Outgoing(to, { method: asGet ? "GET" : method, headers: kept, body: content, signal });
  }
};
const decode = decodeURIComponent;
const Rejection = TypeError;
const PlatformError = Error;
const test = RegExp.prototype.test;
const limited = /^Too many subrequests\\b/;
class SubrequestLimitReached extends PlatformError {
  constructor(cause) {
    super(${JSON.stringify(subrequestLimitMessage)}, { cause });
    this.name = "SubrequestLimitReached";
  }
}
const platformFetch = globalThis.fetch;
async function fetch(input, init) {
  let response;
  try {
    response = plainCredentials.size > 0 ? await guarded(input, init) : await apply(platformFetch, globalThis, grouped(input, init));
  } catch (error) {
    if (error instanceof PlatformError && apply(test, limited, [error.message])) throw new SubrequestLimitReached(error);
    throw error;
  }
  const code = apply(status, response, []);
  const message = code === ${networkUnreachableStatus} ? apply(header, apply(headers, response, []), [${JSON.stringify(networkUnreachableHeader)}]) : null;
  const changing = code === ${hostApiChangingStatus} && apply(header, apply(headers, response, []), [${JSON.stringify(hostApiChangingHeader)}]) !== null;
  if (message === null && !changing) return response;
  const stream = apply(body, response, []);
  if (stream !== null) await apply(cancel, stream, []);
  if (message !== null) throw new Rejection(decode(message));
  const rejection = new Rejection(${JSON.stringify(hostApiChangingMessage)});
  defineProperty(rejection, "code", { value: ${JSON.stringify(hostApiChangingCode)}, enumerable: true, writable: true, configurable: true });
  throw rejection;
}
for (let scope = globalThis; scope !== null; scope = getPrototypeOf(scope)) {
  const own = getOwnPropertyDescriptor(scope, "fetch");
  if (own !== undefined) defineProperty(scope, "fetch", { ...own, value: fetch });
}`;
