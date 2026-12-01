const domainAttribute = /^\s*domain\s*=/iu;

export const withoutCookieDomain = (cookie: string): string =>
  cookie
    .split(";")
    .filter((part, index) => index === 0 || !domainAttribute.test(part))
    .join(";");

const hostCookieName = /^(?:__host-|__secure-)?executor_app(?:_|$)/iu;

export const isHostCookie = (cookie: string): boolean =>
  hostCookieName.test((cookie.split(";")[0] ?? "").split("=")[0]?.trim() ?? "");

export const hostOnlyCookies = (response: Response): Response => {
  const cookies = response.headers.getSetCookie();
  if (
    !cookies.some(
      (cookie) =>
        isHostCookie(cookie) ||
        cookie
          .split(";")
          .slice(1)
          .some((part) => domainAttribute.test(part)),
    )
  )
    return response;
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  for (const cookie of cookies)
    if (!isHostCookie(cookie)) headers.append("set-cookie", withoutCookieDomain(cookie));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
