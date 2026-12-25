import { getPublicSuffix } from "tldts";
import type { State } from "./state.ts";

export type Cookies = State["cookies"];
type Cookie = Cookies[number];

const renewalWorthSavingSeconds = 86_400;
const now = () => Date.now() / 1000;
export const live = (cookie: Cookie) => cookie.expires === -1 || cookie.expires > now();
const sameCookie = (a: Cookie) => (b: Cookie) =>
  a.name === b.name && a.domain === b.domain && a.path === b.path;
const matchesDomain = (domain: string, host: string) =>
  domain.startsWith(".") ? host === domain.slice(1) || host.endsWith(domain) : host === domain;
const matchesPath = (path: string, pathname: string) =>
  pathname === path || pathname.startsWith(path.endsWith("/") ? path : path + "/");

export const cookieHeader = (cookies: Cookies, { hostname, pathname }: URL) =>
  cookies
    .filter(
      (cookie) =>
        live(cookie) &&
        matchesDomain(cookie.domain, hostname) &&
        matchesPath(cookie.path, pathname),
    )
    .sort((a, b) => b.path.length - a.path.length)
    .map(({ name, value }) => name + "=" + value)
    .join("; ");

export const parseCookie = (line: string, { hostname, pathname }: URL): Cookie | undefined => {
  const [pair = "", ...rest] = line.split(";");
  const equals = pair.indexOf("=");
  const name = pair.slice(0, equals).trim();
  if (equals < 1 || !name) return undefined;
  const attributes = new Map(
    rest.map((part) => {
      const [key = "", ...value] = part.split("=");
      return [key.trim().toLowerCase(), value.join("=").trim()] as const;
    }),
  );
  const declared = attributes.get("domain")?.replace(/^\./u, "").toLowerCase();
  const domain = declared ? "." + declared : hostname;
  if (
    !matchesDomain(domain, hostname) ||
    (declared && getPublicSuffix(declared, { allowPrivateDomains: true }) === declared)
  )
    return undefined;
  const age = attributes.get("max-age");
  const date = Date.parse(attributes.get("expires") ?? "");
  const sameSite = attributes.get("samesite")?.toLowerCase();
  const path = attributes.get("path");
  const secure = attributes.has("secure");
  if (
    (name.startsWith("__Secure-") && !secure) ||
    (name.startsWith("__Host-") && (!secure || declared || path !== "/"))
  )
    return undefined;
  return {
    name,
    value: pair.slice(equals + 1).trim(),
    domain,
    path: path?.startsWith("/") ? path : pathname.slice(0, pathname.lastIndexOf("/")) || "/",
    expires:
      age !== undefined && /^-?\d+$/u.test(age)
        ? Math.max(0, now() + Number(age))
        : Number.isNaN(date)
          ? -1
          : Math.max(0, date / 1000),
    httpOnly: attributes.has("httponly"),
    secure,
    sameSite: sameSite === "strict" ? "Strict" : sameSite === "none" ? "None" : "Lax",
  };
};

export const mergeCookies = (cookies: Cookies, received: Cookies): Cookies =>
  received.reduce(
    (all, cookie) => [...all.filter((item) => !sameCookie(cookie)(item)), cookie],
    cookies,
  );

export const changedCookies = (before: Cookies, after: Cookies) =>
  after.filter((cookie) => {
    const previous = before.find(sameCookie(cookie));
    if (!previous) return live(cookie);
    return (
      previous.value !== cookie.value ||
      live(previous) !== live(cookie) ||
      Math.abs(previous.expires - cookie.expires) > renewalWorthSavingSeconds
    );
  });
