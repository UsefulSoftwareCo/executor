import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { SurfaceFile } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { sortLines } from "./schema-lines.ts";

const filesUnder = (directory: string): Array<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(directory, entry.name)) : [join(directory, entry.name)],
  );

const segment = (part: string) =>
  part.startsWith("[...") ? "$" : part.startsWith("[") ? `$${part.slice(1, -1)}` : part;

const marketingRoute = (file: string) => {
  const path = file
    .replace(/\.astro$/u, "")
    .replace(/\.ts$/u, "")
    .split("/")
    .map(segment)
    .filter((part, index, parts) => !(part === "index" && index === parts.length - 1))
    .join("/");
  return path === "" ? "/" : `/${path}`;
};

const docsRoute = (file: string) => {
  const path = file
    .replace(/\.mdx?$/u, "")
    .split("/")
    .filter((part, index, parts) => !(part === "index" && index === parts.length - 1))
    .join("/");
  return path === "" ? "/docs" : `/docs/${path}`;
};

export type DocsEntry = {
  readonly route: string;
  readonly source: string;
};

export const docsEntries = (input: {
  readonly content: ReadonlyArray<string>;
  readonly publicFiles: ReadonlyArray<string>;
  readonly generated: ReadonlyArray<string>;
}): ReadonlyArray<DocsEntry> => {
  const generated = [...new Set(input.generated.map((page) => `/docs${page}`))];
  const written = new Set(generated);
  return [
    ...input.content
      .filter((file) => /\.mdx?$/u.test(file))
      .map((file) => ({ route: docsRoute(file), source: `file content/${file}` }))
      .filter((entry) => !written.has(entry.route)),
    ...generated.map((route) => ({ route, source: "generated reference/pages.json" })),
    ...input.publicFiles.map((file) => ({ route: `/docs/${file}`, source: `file public/${file}` })),
  ];
};

const generatedDocs = (root: string): ReadonlyArray<string> => {
  const manifest = join(root, "apps/docs/reference/pages.json");
  const parsed: { readonly pages: Readonly<Record<string, string>> } = JSON.parse(
    readFileSync(manifest, "utf8"),
  );
  return Object.keys(parsed.pages);
};

export type SiteRoutes = {
  readonly docs: ReadonlyArray<string>;
  readonly marketing: ReadonlyArray<string>;
};

export const siteSurface = (root: string): { files: Array<SurfaceFile>; routes: SiteRoutes } => {
  const pages = join(root, "apps/marketing/src/pages");
  const marketing = filesUnder(pages)
    .map((file) => relative(pages, file))
    .filter((file) => /\.(?:astro|ts)$/u.test(file))
    .map((file) => ({ file, route: marketingRoute(file) }));
  const content = join(root, "apps/docs/content");
  const publicFiles = join(root, "apps/docs/public");
  const docs = docsEntries({
    content: filesUnder(content).map((file) => relative(content, file)),
    publicFiles: filesUnder(publicFiles).map((file) => relative(publicFiles, file)),
    generated: generatedDocs(root),
  });
  return {
    files: [
      textFile(
        "web/marketing.txt",
        [
          `Pages of the marketing site (apps/marketing): ${marketing.length} page files, by Astro's file routing.`,
          "Each line is `URL  file`. `$` stands for a rest parameter such as [...slug]. Cloud serves the built site.",
        ],
        sortLines(marketing.map(({ file, route }) => `${route}  file ${file}`)),
      ),
      textFile(
        "web/docs.txt",
        [
          `Pages and files of the docs site (apps/docs), served under /docs: ${docs.length} entries.`,
          "Each line is `URL  file`: content pages from content/ and files copied as they are from public/.",
          "`URL  generated reference/pages.json` is a page the docs build writes; that file lists them, and a copy a build left in content/ is not listed twice.",
        ],
        sortLines(docs.map(({ route, source }) => `${route}  ${source}`)),
      ),
    ],
    routes: {
      docs: docs.map((entry) => entry.route),
      marketing: marketing.map((entry) => entry.route),
    },
  };
};
