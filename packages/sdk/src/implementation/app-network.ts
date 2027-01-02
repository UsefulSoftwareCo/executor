import { networkRefusalHeader, networkRefusalStatus } from "apps/contracts";
import { Schema } from "effect";
import { redirectErrorSource } from "@executor-js/app-data/redirect-error";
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

export const remoteSessionsHeader = "x-executor-remote-sessions";

export interface RemoteSessionScope {
  readonly call: string;
  readonly caller: string;
  readonly accounts: ReadonlyArray<{ readonly id: string; readonly marks: ReadonlyArray<string> }>;
  readonly key?: string;
}

const networkRefusedRedirect = `(() => {
  const headers = accessor(Response, "headers"), header = Headers.prototype.get, address = accessor(Response, "url");
  const Address = URL, addressHost = accessor(URL, "host"), { parse } = JSON, decoded = decodeURIComponent;
  return (response) => {
    if (apply(status, response, []) !== ${networkRefusalStatus}) return false;
    const refusal = apply(header, apply(headers, response, []), [${JSON.stringify(networkRefusalHeader)}]);
    return refusal !== null && parse(decoded(refusal)).host !== apply(addressHost, new Address(apply(address, response, [])), []);
  };
})()`;

export const appNetworkModule = `
import { AsyncLocalStorage } from "node:async_hooks";
${redirectErrorSource(networkRefusedRedirect)}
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
/** Whose remote MCP sessions the call running may use; see \`remoteSessionsHeader\`. */
const remoteSessions = new AsyncLocalStorage();
const scopeStore = remoteSessions.getStore;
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
const sessionHeader = "mcp-session-id";
const Answer = Response;
const copyAnswer = Response.prototype.clone;
const readerOf = ReadableStream.prototype.getReader;
const { read: readNext, cancel: cancelReader } = ReadableStreamDefaultReader.prototype;
const decodeNext = TextDecoder.prototype.decode;
const removeAt = Array.prototype.splice;
const HeaderList = Headers;
const Locator = URL;
const locatorOrigin = accessor(URL, "origin");
const { parse, stringify } = JSON;
const { create } = Object;
const { deleteProperty, ownKeys } = Reflect;
const timeoutAfter = AbortSignal.timeout.bind(AbortSignal);
const randomHandle = crypto.randomUUID.bind(crypto);
const subtle = crypto.subtle;
const importKey = subtle.importKey.bind(subtle);
const encrypt = subtle.encrypt.bind(subtle);
const decrypt = subtle.decrypt.bind(subtle);
const randomBytes = crypto.getRandomValues.bind(crypto);
const mapGet = Map.prototype.get, mapSet = Map.prototype.set;
const startsWith = String.prototype.startsWith, endsWith = String.prototype.endsWith;
const slice = String.prototype.slice;
const subarray = Uint8Array.prototype.subarray, setBytes = Uint8Array.prototype.set;
const textEncode = TextEncoder.prototype.encode, textDecode = TextDecoder.prototype.decode;
const sessionPrefix = "exmcp_";
const sessionAad = apply(textEncode, new Encoder(), ["executor.remote-mcp-session.v1"]);
const hexDigits = "0123456789abcdef";
const hexPattern = /^[0-9a-f]+$/;
const maxSessionHandleHex = 1024;
const parseIntHex = globalThis.parseInt;
const sessionKeys = new Map();
const toHex = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += hexDigits[bytes[i] >> 4] + hexDigits[bytes[i] & 15];
  return out;
};
const fromHex = (hex) => {
  const bytes = new Bytes(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseIntHex(apply(slice, hex, [i * 2, i * 2 + 2]), 16);
  return bytes;
};
const loadSessionKey = (keyHex) => {
  let promise = apply(mapGet, sessionKeys, [keyHex]);
  if (promise === undefined) {
    promise = importKey("raw", fromHex(keyHex), "AES-GCM", false, ["encrypt", "decrypt"]);
    apply(mapSet, sessionKeys, [keyHex, promise]);
  }
  return promise;
};
const validSessionKey = (keyHex) => typeof keyHex === "string" && keyHex.length === 64 && apply(test, hexPattern, [keyHex]);
const sealSession = async (keyHex, payload) => {
  const key = await loadSessionKey(keyHex);
  const iv = randomBytes(new Bytes(12));
  const plain = apply(textEncode, new Encoder(), [stringify(payload)]);
  const ct = new Bytes(await encrypt({ name: "AES-GCM", iv, additionalData: sessionAad }, key, plain));
  const packed = new Bytes(iv.length + ct.length);
  apply(setBytes, packed, [iv]);
  apply(setBytes, packed, [ct, iv.length]);
  return sessionPrefix + toHex(packed) + "_";
};
const openSession = async (keyHex, handle) => {
  if (!apply(startsWith, handle, [sessionPrefix]) || !apply(endsWith, handle, ["_"])) return undefined;
  const bodyHex = apply(slice, handle, [sessionPrefix.length, -1]);
  if (bodyHex.length < 56 || bodyHex.length > maxSessionHandleHex || bodyHex.length % 2 !== 0 || !apply(test, hexPattern, [bodyHex])) return undefined;
  try {
    const packed = fromHex(bodyHex);
    const key = await loadSessionKey(keyHex);
    const plain = await decrypt({ name: "AES-GCM", iv: apply(subarray, packed, [0, 12]), additionalData: sessionAad }, key, apply(subarray, packed, [12]));
    const parsed = parse(apply(textDecode, new Decoder(), [new Bytes(plain)]));
    if (parsed === null || typeof parsed !== "object") return undefined;
    if (typeof parsed.id !== "string" || typeof parsed.owner !== "string" || typeof parsed.place !== "string") return undefined;
    return parsed;
  } catch {
    return undefined;
  }
};
const evictIdle = () => {
  const all = ownKeys(sessions);
  for (let at = 0; all.length > keptSessions && at < all.length; at++) {
    if (sessions[all[at]].calls === 0) { forgotten(all[at]); break; }
  }
};
const runIn = AsyncLocalStorage.prototype.run;
const eachHeader = Headers.prototype.forEach;
const includes = String.prototype.includes, replaced = String.prototype.replace;
const sealed = /exsec2?_[0-9a-f]+_/g;
const perRequest = /^(?:accept|b3|baggage|content-length|content-type|last-event-id|mcp-protocol-version|mcp-session-id|traceparent|tracestate|user-agent|x-b3-.*|x-executor-.*)$/;
/**
 * Runs a call with the remote sessions it may use, and notes in \`used\` those it sends a request on.
 * When the app closed one of them meanwhile, the last call on it to end also ends it at the server,
 * at the address and with the headers it last used there.
 */
export const withRemoteSessions = async (scope, send, waitUntil) => {
  if (scope === undefined) return send();
  const used = create(null);
  const call = { ...parse(scope), used, refusals: [] };
  try {
    return await apply(runIn, remoteSessions, [call, send]);
  } finally {
    call.used = undefined;
    for (let at = 0; at < call.refusals.length; at++) call.refusals[at].stop();
    for (let at = 0, handles = ownKeys(used); at < handles.length; at++) {
      const { session, url, sentHeaders } = used[handles[at]];
      session.calls -= 1;
      if (session.closed && session.calls === 0) {
        forgotten(handles[at], true);
        try { waitUntil(ended(url, sentHeaders)); } catch {}
      }
    }
  }
};
/** The tool and arguments a request asks a remote server for, or undefined when it is not a tool call. */
const toolCallIn = (init) => {
  if (typeof init?.body !== "string") return undefined;
  try {
    const { method, params } = parse(init.body);
    return method === "tools/call" ? stringify([params?.name, params?.arguments]) : undefined;
  } catch {
    return undefined;
  }
};
/**
 * Apps built with apps 0.0.1-beta.149 to 0.0.1-beta.164 send a tool call again, on another session,
 * after a 401 or 403 to it, though the tool may have run. A call keeps such a refusal and gives it to
 * the first repeat of the same tool call with the same account, so the server gets it once.
 */
const keptRefusals = 8, keptRefusalBytes = 65536;
const refusalOf = ({ refusals }, handle, place, toolCall) => {
  for (let at = 0; at < refusals.length; at++) {
    const refusal = refusals[at];
    if (refusal.handle === handle || refusal.place !== place || refusal.toolCall !== toolCall) continue;
    apply(removeAt, refusals, [at, 1]);
    refusal.stop();
    return new Answer(refusal.text, { status: refusal.code, headers: refusal.headers });
  }
  return undefined;
};
const keepRefusal = ({ refusals }, refusal, response) => {
  if (refusals.length === keptRefusals) apply(removeAt, refusals, [0, 1])[0].stop();
  refusals[refusals.length] = refusal;
  refusal.code = apply(status, response, []);
  refusal.headers = new HeaderList(apply(headers, response, []));
  apply(deleteHeader, refusal.headers, ["content-length"]);
  apply(deleteHeader, refusal.headers, ["content-encoding"]);
  apply(deleteHeader, refusal.headers, [sessionHeader]);
  refusal.text = null;
  refusal.stop = () => {};
  if (apply(body, response, []) !== null) keepText(refusal, apply(readerOf, apply(body, apply(copyAnswer, response, []), []), []));
};
const dropped = async (reader) => {
  try { await apply(cancelReader, reader, []); } catch {}
};
/** Keeps a short refusal's text once it has all arrived. The copy it reads is dropped at the limit. */
const keepText = async (refusal, reader) => {
  const decoder = new Decoder();
  let text = "", size = 0;
  refusal.stop = () => { dropped(reader); };
  try {
    for (;;) {
      const { done, value } = await apply(readNext, reader, []);
      if (done) break;
      size += value.byteLength;
      if (size > keptRefusalBytes) return refusal.stop();
      text += apply(decodeNext, decoder, [value, { stream: true }]);
    }
    refusal.text = text + apply(decodeNext, decoder, []);
  } catch {}
};
const ended = async (url, sentHeaders) => {
  apply(deleteHeader, sentHeaders, ["content-type"]);
  apply(deleteHeader, sentHeaders, ["content-length"]);
  try {
    const response = await sent(url, { __proto__: null, method: "DELETE", headers: sentHeaders, redirect: "manual", signal: timeoutAfter(5000) });
    const unread = apply(body, response, []);
    if (unread !== null) await apply(cancel, unread, []);
  } catch {}
};
/**
 * The remote sessions this isolate's calls opened, by the opaque handle the app knows each by, the
 * most recent of at most \`keptSessions\`, and the handle last given at each \`place\`.
 */
const sessions = create(null), latest = create(null), revoked = create(null);
const keptSessions = 256, maxRevoked = 512;
const forgotten = (handle, revoke = false) => {
  const session = sessions[handle];
  deleteProperty(sessions, handle);
  if (session !== undefined && latest[session.place] === handle) deleteProperty(latest, session.place);
  if (revoke) {
    revoked[handle] = true;
    const keys = ownKeys(revoked);
    if (keys.length > maxRevoked) deleteProperty(revoked, keys[0]);
  }
};
/**
 * Whose session a request may use: the caller's with the one account it sends, and the call's own
 * when that is not certain. \`place\` adds the address and the headers that do not vary by request.
 */
const ownerOf = (scope, url, given) => {
  let text = url, kept = "";
  apply(eachHeader, given, [(value, name) => {
    text += "\\n" + value;
    if (!apply(test, perRequest, [name])) kept += "\\n" + name + ":" + apply(replaced, value, [sealed, "sealed_"]);
  }]);
  let account = scope.accounts.length === 0 ? "none" : scope.accounts.length === 1 ? scope.accounts[0].id : undefined;
  for (let at = 0, seen = 0; scope.accounts.length > 1 && at < scope.accounts.length; at++) {
    const held = scope.accounts[at];
    let sends = false;
    for (let mark = 0; mark < held.marks.length; mark++) sends ||= apply(includes, text, [held.marks[mark]]);
    if (sends) account = ++seen === 1 ? held.id : undefined;
  }
  const owner = (account === undefined ? "call\\n" + scope.call : "caller\\n" + scope.caller + "\\n" + account) + "\\n" + apply(locatorOrigin, new Locator(url), []);
  return { owner, place: owner + "\\n" + url + kept, certain: account !== undefined };
};
/**
 * \`fetch\` for an app that speaks MCP to a remote server. The app knows a session the server opens
 * by an opaque handle (AES-GCM sealed when the host provides a session key, random otherwise); its
 * id stays hidden with whose it is. A request on a session of another owner
 * goes on its own owner's at that place, or is answered as a server answers a session it no longer
 * knows, so the app opens one. A server that ends a session cuts off the answers it still owes on
 * it, so a session the app closes while another call is on it stays open until that call has ended.
 */
async function fetch(input, init) {
  const scope = apply(scopeStore, remoteSessions, []);
  if (scope === undefined) return sent(input, init);
  const given = new HeaderList(init?.headers ?? (input instanceof Outgoing ? apply(outgoingHeaders, input, []) : undefined));
  let handle = apply(header, given, [sessionHeader]);
  let request, asked, repeatable = false;
  if (handle !== null) {
    request = new Outgoing(input, init);
    asked = ownerOf(scope, apply(outgoingUrl, request, []), given);
    const closing = apply(outgoingMethod, request, []) === "DELETE";
    let session = sessions[handle];
    let hydrated = false;
    if (session === undefined && revoked[handle] === undefined && validSessionKey(scope.key)) {
      const reopened = await openSession(scope.key, handle);
      if (reopened !== undefined && reopened.owner === asked.owner) {
        const existing = sessions[handle];
        if (existing !== undefined && existing.owner === asked.owner) {
          session = existing;
        } else if (revoked[handle] === undefined) {
          session = { id: reopened.id, owner: reopened.owner, place: reopened.place, calls: 0, closed: false };
          hydrated = true;
          if (!closing) {
            sessions[handle] = session;
            latest[session.place] = handle;
          }
        }
      }
    }
    if (!hydrated && session?.owner !== asked.owner) {
      if (closing) return new Answer(null, { status: 204 });
      handle = latest[asked.place];
      session = handle === undefined ? undefined : sessions[handle];
    }
    if (session === undefined) return new Answer(stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } }), { status: 404, headers: { "content-type": "application/json" } });
    const { used } = scope;
    if (closing && session.calls > (used?.[handle] === undefined ? 0 : 1)) {
      session.closed = true;
      return new Answer(null, { status: 204 });
    }
    repeatable = asked.certain && !closing;
    const refusal = repeatable && scope.refusals.length > 0 ? refusalOf(scope, handle, asked.place, toolCallIn(init)) : undefined;
    if (refusal !== undefined) return refusal;
    const sentHeaders = apply(outgoingHeaders, request, []);
    apply(setHeader, sentHeaders, [sessionHeader, session.id]);
    if (closing) {
      session.closed = false;
      forgotten(handle, true);
    } else {
      deleteProperty(sessions, handle);
      sessions[handle] = session;
      latest[session.place] = handle;
      if (used !== undefined) {
        if (used[handle] === undefined) session.calls += 1;
        used[handle] = { session, url: apply(outgoingUrl, request, []), sentHeaders };
      }
      if (hydrated) evictIdle();
    }
  }
  const response = await (request === undefined ? sent(input, init) : sent(request));
  const code = apply(status, response, []);
  if (code === 404 && handle !== null) forgotten(handle, true);
  const toolCall = repeatable && (code === 401 || code === 403) ? toolCallIn(init) : undefined;
  if (toolCall !== undefined) keepRefusal(scope, { handle, place: asked.place, toolCall }, response);
  const id = apply(header, apply(headers, response, []), [sessionHeader]);
  if (id === null) return response;
  if (handle === null || sessions[handle]?.id !== id) {
    asked ??= ownerOf(scope, apply(outgoingUrl, new Outgoing(input instanceof Outgoing ? apply(outgoingUrl, input, []) : input), []), given);
    handle = validSessionKey(scope.key)
      ? await sealSession(scope.key, { id, owner: asked.owner, place: asked.place })
      : randomHandle();
    sessions[handle] = { id, owner: asked.owner, place: asked.place, calls: 0, closed: false };
    latest[asked.place] = handle;
    evictIdle();
  }
  const copied = new HeaderList(apply(headers, response, []));
  apply(setHeader, copied, [sessionHeader, handle]);
  const answer = new Answer(apply(body, response, []), { status: code, statusText: response.statusText, headers: copied });
  defineProperty(answer, "url", { value: response.url, configurable: true });
  defineProperty(answer, "redirected", { value: response.redirected, configurable: true });
  return answer;
}
async function sent(input, init) {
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
