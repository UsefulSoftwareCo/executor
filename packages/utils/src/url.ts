export const parseUrl = (url: string | URL, base?: string | URL): URL | null => {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
};

export const canParseUrl = (url: string | URL, base?: string | URL): boolean =>
  parseUrl(url, base) !== null;
