/** The extensions of the files the host's build bundles for `apps/source`. */
export const textExtensions = [
  ".md",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".tsv",
  ".sql",
  ".html",
  ".xml",
  ".toml",
] as const;

const secretName = (name: string) =>
  name === ".env" || name.startsWith(".env.") || name.endsWith(".pem") || name.endsWith(".key");

/**
 * Whether the build bundles this source file for `apps/source`: a text file by extension, outside
 * `ui/`, `node_modules/` and `skills/`, and not named like a secret.
 */
export const servedSourceFile = (path: string) => {
  if (path.startsWith("ui/") || path.startsWith("node_modules/") || path.startsWith("skills/"))
    return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (secretName(name)) return false;
  return textExtensions.some((extension) => name.endsWith(extension));
};
