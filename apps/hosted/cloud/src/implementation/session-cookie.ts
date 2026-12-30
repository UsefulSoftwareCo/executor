import { getSessionCookie } from "better-auth/cookies";

export const hasSessionCookie = (headers: Headers, cookiePrefix: string): boolean =>
  Boolean(getSessionCookie(headers, { cookiePrefix }));
