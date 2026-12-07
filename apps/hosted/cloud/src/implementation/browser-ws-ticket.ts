import { Effect, Option } from "effect";
import type { McpSessionKeys } from "./mcp-session-id.ts";

export const BROWSER_WS_TICKET_TTL_MS = 30_000;
export const BROWSER_WS_MAX_AGE_MS = 30 * 60_000;

export interface BrowserWsTicketPayload {
  readonly userId: string;
  readonly organizationId?: string;
  readonly sessionId: string;
  readonly nonce: string;
  readonly exp: number;
  readonly credentialRef?: string;
}

const macPattern = /^[A-Za-z0-9_-]{43}$/u;
const noncePattern = /^[A-Za-z0-9_-]{8,128}$/u;
const MAX_FIELD_LENGTH = 512;

const signed = (payload: BrowserWsTicketPayload) =>
  new TextEncoder().encode(
    `executor browser ws ticket\n${payload.userId}\n${payload.organizationId ?? ""}\n${payload.sessionId}\n${payload.nonce}\n${payload.exp}\n${payload.credentialRef ?? ""}`,
  );

const encodeBody = (payload: BrowserWsTicketPayload) =>
  Buffer.from(
    JSON.stringify([
      payload.userId,
      payload.organizationId ?? "",
      payload.sessionId,
      payload.nonce,
      payload.exp,
      payload.credentialRef ?? "",
    ]),
  ).toString("base64url");

const decodeBody = (body: string): Option.Option<BrowserWsTicketPayload> => {
  let parsed: unknown;
  try {
    const raw = Buffer.from(body, "base64url");
    if (raw.toString("base64url") !== body) return Option.none();
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return Option.none();
  }
  if (!Array.isArray(parsed) || parsed.length !== 6) return Option.none();
  const [userId, organizationId, sessionId, nonce, exp, credentialRef] = parsed as unknown[];
  if (
    typeof userId !== "string" ||
    typeof organizationId !== "string" ||
    typeof sessionId !== "string" ||
    typeof nonce !== "string" ||
    typeof exp !== "number" ||
    typeof credentialRef !== "string" ||
    !Number.isSafeInteger(exp) ||
    userId.length === 0 ||
    sessionId.length === 0 ||
    userId.length > MAX_FIELD_LENGTH ||
    organizationId.length > MAX_FIELD_LENGTH ||
    sessionId.length > MAX_FIELD_LENGTH ||
    credentialRef.length > MAX_FIELD_LENGTH ||
    [userId, organizationId, sessionId, credentialRef].some((field) => field.includes("\n")) ||
    !noncePattern.test(nonce)
  ) {
    return Option.none();
  }
  return Option.some({
    userId,
    ...(organizationId.length > 0 ? { organizationId } : {}),
    sessionId,
    nonce,
    exp,
    ...(credentialRef.length > 0 ? { credentialRef } : {}),
  });
};

export const signBrowserWsTicket = (keys: McpSessionKeys, payload: BrowserWsTicketPayload) =>
  Effect.promise(() => crypto.subtle.sign("HMAC", keys.current, signed(payload))).pipe(
    Effect.map((mac) => `${encodeBody(payload)}.${Buffer.from(mac).toString("base64url")}`),
  );

export const verifyBrowserWsTicket = (
  keys: McpSessionKeys,
  ticket: string,
  expectedSessionId: string,
  now: number,
) =>
  Effect.gen(function* () {
    const parts = ticket.split(".");
    if (parts.length !== 2) return Option.none<BrowserWsTicketPayload>();
    const [body = "", mac = ""] = parts;
    if (!macPattern.test(mac)) return Option.none<BrowserWsTicketPayload>();
    const decoded = decodeBody(body);
    if (Option.isNone(decoded)) return Option.none<BrowserWsTicketPayload>();
    const payload = decoded.value;
    if (payload.sessionId !== expectedSessionId) return Option.none<BrowserWsTicketPayload>();
    if (!(payload.exp > now)) return Option.none<BrowserWsTicketPayload>();
    const signature = Buffer.from(mac, "base64url");
    if (signature.toString("base64url") !== mac) return Option.none<BrowserWsTicketPayload>();
    const data = signed(payload);
    for (const key of [keys.current, keys.previous]) {
      const valid = yield* Effect.promise(() => crypto.subtle.verify("HMAC", key, signature, data));
      if (valid) return Option.some(payload);
    }
    return Option.none<BrowserWsTicketPayload>();
  });
