import { parseUrl } from "./url.ts";

const unsafeCharacter = (character: string) => {
  const code = character.charCodeAt(0);
  return character === "\\" || code <= 0x1f || (code >= 0x7f && code <= 0x9f);
};

export const redirectTarget = (value: unknown, origin: string): URL | null => {
  if (typeof value !== "string" || value === "" || [...value].some(unsafeCharacter)) return null;
  const target = parseUrl(value, origin);
  if (
    target === null ||
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    target.username !== "" ||
    target.password !== "" ||
    target.pathname.startsWith("//")
  )
    return null;
  const withoutBase = parseUrl(value);
  const unambiguous = withoutBase === null || withoutBase.href === target.href;
  return unambiguous ? target : null;
};

export const sameOriginTarget = (value: unknown, origin: string): URL | null => {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;
  const target = redirectTarget(value, origin);
  return target !== null && target.origin === new URL(origin).origin ? target : null;
};
