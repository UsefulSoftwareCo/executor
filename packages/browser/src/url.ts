export const parseUrl = (url: string | URL, base?: string | URL): URL | null => {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
};

export const exactPath = (path: string) =>
  path.length <= 512 &&
  /^\/(?!\/)[^?#\\\s]*$/u.test(path) &&
  parseUrl(path, "https://example.org")?.pathname === path;
