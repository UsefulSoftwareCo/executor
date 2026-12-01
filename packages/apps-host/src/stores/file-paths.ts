export const appIdPattern = /^[A-Za-z0-9_-]+$/u;

const segment = /^[^\0/\\]+$/u;

export type ParsedPath =
  | { readonly ok: true; readonly parts: ReadonlyArray<string>; readonly display: string }
  | { readonly ok: false; readonly message: string };

export const validAppId = (app: string) => appIdPattern.test(app);

export const parseFilePath = (requested: string | null): ParsedPath => {
  if (requested === null || !requested.startsWith("/"))
    return { ok: false, message: "A path must be absolute within the app's files." };
  const parts = requested.split("/").filter((part) => part !== "");
  if (parts.some((part) => part === "." || part === ".." || !segment.test(part)))
    return {
      ok: false,
      message: `${requested} is not a valid path: it may not contain "." or ".." segments, backslashes or NUL.`,
    };
  return { ok: true, parts, display: `/${parts.join("/")}` };
};

export const fileCallUrl = (
  app: string,
  operation: string,
  query: Readonly<Record<string, string | boolean | number | undefined>>,
) => {
  const target = new URL(`https://control.internal/files/${encodeURIComponent(app)}/${operation}`);
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) target.searchParams.set(key, String(value));
  return target.href;
};
