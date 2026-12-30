import { Option, Schema } from "effect";
import { OrganizationId } from "./organization.ts";
import type { ResourceOrigins } from "@executor-js/mcp-auth";
import { sameOriginTarget } from "@executor-js/utils/redirect-target";

const hostOnly = "__Host-";

export const hostOnlyCookiePrefix = (origin: string, prefix: string): string =>
  new URL(origin).protocol === "https:" ? `${hostOnly}${prefix}` : prefix;

export const isHostOnlyCookie = (name: string): boolean => name.startsWith(hostOnly);

export const sessionCookieName = (origin: string, prefix: string): string =>
  `${
    new URL(origin).protocol === "https:" && !isHostOnlyCookie(prefix) ? "__Secure-" : ""
  }${prefix}.session_token`;

const cookieName = /^[!#$%&'*+\-.^_`|~\w]+$/u;

const isBlank = (character: string | undefined) => character === " " || character === "\t";

export const withoutBlanksAround = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start])) start += 1;
  while (end > start && isBlank(text[end - 1])) end -= 1;
  return text.slice(start, end);
};

export const exactCookies = (header: string): string =>
  header
    .split(";")
    .map(withoutBlanksAround)
    .filter((pair) => cookieName.test(pair.slice(0, Math.max(0, pair.indexOf("=")))))
    .join("; ");

export const BrowserSession = Schema.NullOr(
  Schema.Struct({
    user: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      email: Schema.String,
      image: Schema.NullOr(Schema.String),
      role: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
    session: Schema.optionalKey(
      Schema.Struct({ impersonatedBy: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    ),
  }),
);
export type BrowserSession = typeof BrowserSession.Type;

export const browserReturnTo = (value: unknown): string => {
  const target = sameOriginTarget(value, "https://executor.invalid");
  if (
    target === null ||
    /%2f|%5c/i.test(target.pathname) ||
    target.pathname === "/login" ||
    target.pathname.startsWith("/login/") ||
    target.pathname === "/api" ||
    target.pathname.startsWith("/api/")
  )
    return "/";
  return target.pathname + target.search + target.hash;
};

export interface HostedDocumentContext {
  readonly session: BrowserSession;
  readonly lastOrganization: LastOrganization | null;
  readonly resourceOrigins: ResourceOrigins;
}

export const LastOrganization = Schema.Struct({
  user: Schema.String,
  organization: OrganizationId,
});
export type LastOrganization = typeof LastOrganization.Type;

export const lastOrganizationCookie = (host: string) => {
  const port = new URL(`http://${host}`).port;
  return `executor-org${port === "" ? "" : `-${port}`}`;
};

export const readLastOrganization = (
  value: string | undefined,
  session: BrowserSession,
): LastOrganization | null => {
  if (value === undefined || session === null) return null;
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(LastOrganization))(value);
  return Option.isSome(parsed) && parsed.value.user === session.user.id ? parsed.value : null;
};
