import { exactCookies, withoutBlanksAround } from "../contracts/browser.ts";

export const exactCookie = (header: string | undefined, name: string): string | undefined => {
  const values = (header ?? "").split(";").flatMap((pair) => {
    const cookie = withoutBlanksAround(pair);
    return cookie.startsWith(`${name}=`) ? [cookie.slice(name.length + 1)] : [];
  });
  return values.length === 1 ? values[0] : undefined;
};

export const withExactCookies = (headers: Headers): Headers => {
  const sent = headers.get("cookie");
  if (sent === null) return headers;
  const exact = new Headers(headers);
  const kept = exactCookies(sent);
  if (kept === "") exact.delete("cookie");
  else exact.set("cookie", kept);
  return exact;
};
