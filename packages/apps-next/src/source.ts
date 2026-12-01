/**
 * This deployed version's own text files, read at run time: a path chosen from input, or a
 * folder listed. Read-only, and always this version's: a redeploy reads the new version's files.
 *
 * ```ts
 * import * as Source from "apps/source"
 *
 * const guide = yield* Source.read(`guides/${topic}.md`)
 * const topics = yield* Source.list("guides")
 * ```
 *
 * The host's build bundles the files into the app when it imports `apps/source`, and only then.
 * They are text files outside `ui/`, `node_modules/` and `skills/` (Executor serves skills), with
 * one of the extensions in {@link textExtensions}. A file whose name marks it as a secret
 * (`.env`, `.env.*`, `*.pem`, `*.key`) is never bundled. A file known at build time is simpler as
 * an import (`import guide from "./guides/setup.md"`).
 */
import { Effect, Schema } from "effect";
import { sourceFiles as files } from "./internal/source-files.ts";

export { textExtensions } from "./internal/source-rule.ts";

/** No file of this version at that path, or the path is not one this view serves. */
export class SourceFileNotFound extends Schema.TaggedError<SourceFileNotFound>()(
  "SourceFileNotFound",
  { path: Schema.String, message: Schema.String },
) {}

const normalized = (path: string) => {
  const parts = path
    .replace(/^\.\//u, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  return parts.some((part) => part === "..") || path.startsWith("/") ? undefined : parts.join("/");
};

/** The text of one of this version's files, by its path from the app's root, e.g. `guides/setup.md`. */
export const read = (path: string): Effect.Effect<string, SourceFileNotFound> => {
  const at = normalized(path);
  const text = at === undefined ? undefined : files[at];
  return text === undefined
    ? Effect.fail(
        new SourceFileNotFound({
          path,
          message:
            at === undefined
              ? `${path} is not a path from the app's root: it is absolute or leaves the app.`
              : `This version has no file ${at} that apps/source serves.`,
        }),
      )
    : Effect.succeed(text);
};

/**
 * The names directly inside a folder of this version, sorted: files by name, folders with a
 * trailing `/`. `""` lists the app's root. A folder with nothing served lists as empty.
 */
export const list = (dir: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.sync(() => {
    const at = normalized(dir);
    if (at === undefined) return [];
    const prefix = at === "" ? "" : `${at}/`;
    const names = new Set<string>();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      names.add(slash === -1 ? rest : `${rest.slice(0, slash + 1)}`);
    }
    return [...names].sort();
  });
