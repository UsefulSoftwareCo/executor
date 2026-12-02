import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Generator, getConfig, inferFullPath, type RouteNode } from "@tanstack/router-generator";
import type { SurfaceFile } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { sortLines } from "./schema-lines.ts";

const dashboards = [
  { product: "local", directory: "apps/local/web" },
  { product: "cloud", directory: "apps/hosted/cloud/web" },
  { product: "self-host", directory: "apps/hosted/self-host/web" },
] as const;

const routesDirectory = "implementation/routes";

const inMemoryWrites = () => {
  const written = new Map<string, string>();
  const writtenStat = { mtimeMs: 0n, mode: 0o644, uid: 0, gid: 0 };
  return {
    stat: async (path: string) => {
      if (written.has(path)) return writtenStat;
      const found = await stat(path, { bigint: true });
      return {
        mtimeMs: found.mtimeMs,
        mode: Number(found.mode),
        uid: Number(found.uid),
        gid: Number(found.gid),
      };
    },
    readFile: async (path: string) => {
      const pending = written.get(path);
      if (pending !== undefined) return { stat: { mtimeMs: 0n }, fileContent: pending };
      try {
        const [found, fileContent] = await Promise.all([
          stat(path, { bigint: true }),
          readFile(path, "utf8"),
        ]);
        return { stat: { mtimeMs: found.mtimeMs }, fileContent };
      } catch {
        return "file-not-existing" as const;
      }
    },
    writeFile: async (path: string, content: string) => {
      written.set(path, content);
    },
    rename: async (from: string, to: string) => {
      const content = written.get(from);
      written.delete(from);
      if (content !== undefined) written.set(to, content);
    },
    chmod: async () => undefined,
    chown: async () => undefined,
  };
};

const routeNodes = async (root: string) => {
  let captured: ReadonlyArray<RouteNode> | undefined;
  let files = 0;
  const tmpDir = await mkdtemp(join(tmpdir(), "executor-surface-routes-"));
  const config = getConfig(
    {
      routesDirectory,
      tmpDir,
      generatedRouteTree: "implementation/routeTree.gen.ts",
      disableLogging: true,
      plugins: [
        {
          name: "executor-surface",
          onRouteTreeChanged: ({ routeNodes: nodes }) => {
            captured = nodes;
          },
        },
      ],
    },
    root,
  );
  try {
    const generator = new Generator({ config, root, fs: inMemoryWrites() });
    await generator.run();
    files = [...generator.getRoutesByFileMap().keys()].filter(
      (file) => !file.endsWith("__root.tsx"),
    ).length;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
  if (captured === undefined) throw new Error(`The route generator found no routes under ${root}`);
  if (captured.length !== files)
    throw new Error(`${root} has ${files} route files but the generator placed ${captured.length}`);
  return captured;
};

const routeLines = (routes: string, node: RouteNode) => {
  const key = node.routePath ?? node.variableName;
  return [
    ...(node._fsRouteType === "pathless_layout"
      ? []
      : [`${key}  url ${inferFullPath(node) || "/"}`]),
    `${key}  kind ${node._fsRouteType}${node.isNonPath === true ? ", no path segment" : ""}`,
    `${key}  file ${relative(routes, node.filePath.startsWith("/") ? node.filePath : join(routes, node.filePath))}`,
  ];
};

export type DashboardRoutes = Readonly<
  Record<(typeof dashboards)[number]["product"], ReadonlyArray<string>>
>;

const routeUrl = (node: RouteNode) => {
  const url = inferFullPath(node) || "/";
  return url.length > 1 && url.endsWith("/") ? url.slice(0, -1) : url;
};

export const webFiles = async (
  root: string,
): Promise<{ files: Array<SurfaceFile>; routes: DashboardRoutes }> => {
  const read = await Promise.all(
    dashboards.map(async ({ product, directory }) => {
      const source = join(root, directory, "src");
      const nodes = await routeNodes(source);
      const routes = join(source, routesDirectory);
      return {
        product,
        urls: nodes.filter((node) => node._fsRouteType !== "pathless_layout").map(routeUrl),
        file: textFile(
          `web/${product}.txt`,
          [
            `Routes of the ${product} dashboard (${directory}): ${nodes.length} route files.`,
            "Read with TanStack Router's own generator over its routes directory, the way the dashboard build reads it.",
            "Each line is `ROUTE ID  fact`. Search parameters, loaders and components live in route code and are not listed.",
          ],
          sortLines(nodes.flatMap((node) => routeLines(routes, node))),
        ),
      };
    }),
  );
  const urlsOf = (product: (typeof dashboards)[number]["product"]) =>
    read.find((entry) => entry.product === product)?.urls ?? [];
  return {
    files: read.map((entry) => entry.file),
    routes: { local: urlsOf("local"), cloud: urlsOf("cloud"), "self-host": urlsOf("self-host") },
  };
};
