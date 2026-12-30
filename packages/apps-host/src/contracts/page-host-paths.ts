export const HOST_PATH_PREFIX = "/_executor/";

export const PAGE_HOST_PATHS = {
  session: "/_executor/session",
  changes: "/_executor/changes",
  menubar: "/_executor/menubar",
  icon: "/_executor/icon.svg",
  accountLink: "/_executor/accounts/link",
} as const;

export type PageHostPath = keyof typeof PAGE_HOST_PATHS;

const hostOwned = new Set<string>(Object.values(PAGE_HOST_PATHS));

export const servedByAppHost = (pathname: string): boolean =>
  !pathname.startsWith(HOST_PATH_PREFIX) || hostOwned.has(pathname);
