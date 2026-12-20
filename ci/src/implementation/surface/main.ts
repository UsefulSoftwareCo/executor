import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  blocked,
  claimedEntrypoints,
  featureMap,
  journeys,
  renderCoverage,
  renderFeatureMap,
  unclaimedEntrypoints,
} from "@executor-js/journeys";
import type { DatabaseSchema, HostReport, SurfaceFile } from "../../contracts/surface.ts";
import { routeKey } from "./http-render.ts";
import { joinFeatureMap } from "./join.ts";
import { siteSurface } from "./sites.ts";
import type { CloudRouteReport } from "./cloud-routes.ts";
import { compareSurface, textFile, writeSurface } from "./files.ts";
import { sortLines } from "./schema-lines.ts";
import { readStoredRecords, storedFile } from "./stored-render.ts";
import { startRegistryStandIns } from "./registry-stand-ins.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\/$/u, "");
const check = process.argv.includes("--check");
const started = performance.now();

const registries = await startRegistryStandIns(root);

const run = (command: string, args: ReadonlyArray<string>, label: string) =>
  new Promise<void>((resolve, reject) => {
    const output: Array<Buffer> = [];
    const child = spawn(command, args, {
      cwd: root,
      env: {
        ...Object.fromEntries(
          ["PATH", "HOME", "TMPDIR"].flatMap((key) => {
            const value = process.env[key];
            return value === undefined ? [] : [[key, value]];
          }),
        ),
        ...registries.environment,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `${label} exited with ${code}:\n${Buffer.concat(output).toString("utf8").slice(-6000)}`,
            ),
          ),
    );
  });

const cloudDatabase = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-cloud-"));
  try {
    const report = join(scratch, "schema.json");
    await run(
      process.execPath,
      [
        join(root, "ci/src/implementation/surface/hosts/cloud-database.ts"),
        root,
        join(scratch, "data"),
        report,
      ],
      "The Cloud migration",
    );
    const schema: DatabaseSchema = JSON.parse(readFileSync(report, "utf8"));
    return schema;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const generated = mkdtempSync(join(tmpdir(), "executor-surface-reference-"));
const frameworkReference = join(generated, "framework-reference.json");
const referenceReady = run(
  process.execPath,
  [join(root, "ci/src/implementation/surface/framework-reference.ts"), frameworkReference],
  "The framework reference generation",
);

const bootHost = async (runtime: "node" | "bun", program: string, label: string) => {
  await referenceReady;
  const scratch = mkdtempSync(join(tmpdir(), `executor-surface-${label}-`));
  try {
    const report = join(scratch, "report.json");
    await run(
      runtime === "node" ? process.execPath : "bun",
      [
        join(root, "ci/src/implementation/surface/hosts", program),
        root,
        join(scratch, "data"),
        report,
        frameworkReference,
      ],
      `The ${label} boot`,
    );
    const parsed: HostReport = JSON.parse(readFileSync(report, "utf8"));
    return parsed;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const { cloudDeclaredRoutes } = await import("./cloud-http.ts");
const { cloudHttpFiles, configFile, databaseFile, hostHttpFiles } =
  await import("./host-render.ts");

const { mcpFiles } = await import("./mcp.ts");
const { cliFiles } = await import("./cli.ts");
const { webFiles } = await import("./web.ts");

const desktopPreloads = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-desktop-"));
  try {
    const report = join(scratch, "preloads.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/electron/preloads.ts"), report],
      "The desktop preload recording",
    );
    const lines: ReadonlyArray<string> = JSON.parse(readFileSync(report, "utf8"));
    return textFile(
      "desktop/preloads.txt",
      [
        "What the desktop app's preload scripts expose to renderers and which IPC channels they use.",
        "Recorded by loading each preload under Node with a recording stand-in for the electron module and",
        "calling every exposed function once. What the main process answers is in desktop/main-process.txt.",
      ],
      sortLines(lines),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const cloudRoutes = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-cloud-routes-"));
  try {
    const report = join(scratch, "routes.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/cloud-routes.ts"), root, report],
      "The Cloud route reading",
    );
    const read: CloudRouteReport = JSON.parse(readFileSync(report, "utf8"));
    return read;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const desktopMainProcess = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-desktop-main-"));
  try {
    const report = join(scratch, "main-process.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/electron/main-process.ts"), root, report],
      "The desktop main-process reading",
    );
    const read: { lines: ReadonlyArray<string>; channels: ReadonlyArray<string> } = JSON.parse(
      readFileSync(report, "utf8"),
    );
    const { lines } = read;
    return {
      channels: read.channels,
      file: textFile(
        "desktop/main-process.txt",
        [
          "IPC the desktop app's Electron main process answers and sends, and the requests its call channels accept.",
          "Channels are read from the desktop sources with the TypeScript checker: every ipcMain.handle, on and once",
          "registration and every webContents.send outside the preloads. Requests are the JSON Schema of the HostCall and",
          "AppCall schemas each call channel decodes, one block per method. Running Electron is not needed for either.",
        ],
        sortLines(lines),
      ),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const cloudConfig = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-cloud-config-"));
  try {
    const report = join(scratch, "config.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/cloud-config.ts"), root, report],
      "The Cloud configuration reading",
    );
    const lines: ReadonlyArray<string> = JSON.parse(readFileSync(report, "utf8"));
    return textFile(
      "config/cloud.txt",
      [
        "Configuration keys Executor Cloud reads through Effect Config, at deploy time (infrastructure/) or in the Worker.",
        "Read from source with the TypeScript checker: every Config constructor call with a known name in the modules",
        "apps/hosted/cloud/src/main.ts imports, directly or not. That can include code those modules never run;",
        "`(a name its caller passes)` marks a read whose key a caller supplies. Cloudflare bindings are not listed.",
      ],
      sortLines(lines),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const packageApis = async () => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-packages-"));
  try {
    const report = join(scratch, "packages.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/packages.ts"), root, report],
      "The package API reading",
    );
    const read: { apps: ReadonlyArray<string>; sdk: ReadonlyArray<string>; entries: number } =
      JSON.parse(readFileSync(report, "utf8"));
    const bound =
      "Anonymous object types expand one member per line under {n}; named and shared shapes are written once and referred to.";
    return [
      textFile(
        "packages/apps.txt",
        [
          `Public API of the \`apps\` npm package: ${read.entries} entries of its export map and what each exports.`,
          "Read with the TypeScript 5 checker from the entry files the export map names. Each line is `ENTRY  EXPORT  fact`.",
          bound,
        ],
        sortLines(read.apps),
      ),
      textFile(
        "packages/sdk.txt",
        [
          "Public API of @executor-js/sdk's root entry, including every method of its Promise surface, the Executor type.",
          "Read with the TypeScript 5 checker.",
          bound,
        ],
        sortLines(read.sdk),
      ),
    ];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const [
  local,
  selfHost,
  mcp,
  cli,
  web,
  desktop,
  mainProcess,
  packages,
  cloudSchema,
  cloudRead,
  cloudConfigFile,
  stored,
] = await Promise.all([
  bootHost("node", "local.ts", "local"),
  bootHost("bun", "self-host.ts", "self-host"),
  mcpFiles(),
  cliFiles(),
  webFiles(root),
  desktopPreloads(),
  desktopMainProcess(),
  packageApis(),
  cloudDatabase(),
  cloudRoutes(),
  cloudConfig(),
  readStoredRecords(root, run),
]).finally(() => {
  rmSync(generated, { recursive: true, force: true });
  registries.close();
});

const sites = siteSurface(root);
const httpKeys = (report: HostReport) => report.http.routes.map(routeKey);
const cloudHttpKeys = [
  ...Object.values(cloudRead.hosts).flatMap((routes) => routes.map(routeKey)),
  ...cloudDeclaredRoutes().map(routeKey),
];
const joined = joinFeatureMap(
  {
    "web local": web.routes.local,
    "web cloud": web.routes.cloud,
    "web self-host": web.routes["self-host"],
    "web docs": sites.routes.docs,
    "web marketing": sites.routes.marketing,
    "http local": httpKeys(local),
    "http cloud": cloudHttpKeys,
    "http self-host": httpKeys(selfHost),
    cli: cli.commands,
    mcp: mcp.tools,
    ipc: mainProcess.channels,
  },
  claimedEntrypoints(featureMap),
  unclaimedEntrypoints,
);

const files: Array<SurfaceFile> = [
  ...hostHttpFiles("local", "local server", local),
  ...hostHttpFiles("self-host", "self-hosted server", selfHost),
  ...cloudHttpFiles(cloudDeclaredRoutes(), cloudRead),
  configFile("local", local.config),
  configFile("self-host", selfHost.config),
  cloudConfigFile,
  databaseFile("local", local.databases),
  databaseFile("self-host", selfHost.databases),
  databaseFile(
    "cloud",
    [cloudSchema],
    [
      "Cloud runs on Postgres behind Hyperdrive; here its own migration steps (cloudMigrations and the hosted",
      "auth and SDK schemas) ran on PGlite, without the advisory-lock transaction migrateHostedDatabase adds.",
    ],
  ),
  ...mcp.files,
  ...cli.files,
  ...web.files,
  ...sites.files,
  desktop,
  mainProcess.file,
  joined.file,
  ...packages,
  storedFile(stored, [
    { label: "local", databases: local.databases },
    { label: "self-host", databases: selfHost.databases },
    { label: "cloud", databases: [cloudSchema] },
  ]),
  { path: "features.md", contents: renderFeatureMap(featureMap) },
  { path: "journeys.md", contents: renderCoverage(featureMap, journeys, blocked) },
  {
    path: "README.md",
    contents: readFileSync(new URL("./surface-readme.md", import.meta.url), "utf8"),
  },
].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const machinePaths = [root, tmpdir(), process.env.HOME].filter(
  (path): path is string => path !== undefined && path.length > 1,
);
for (const file of files)
  for (const path of machinePaths)
    if (file.contents.includes(path))
      throw new Error(`surface/${file.path} contains the machine path ${path}; snapshots must not`);

const seconds = ((performance.now() - started) / 1000).toFixed(1);
const reportJoin = () => {
  if (joined.problems.length === 0) return;
  console.error(
    `The feature map and the snapshots disagree in ${joined.problems.length} places:\n  ${joined.problems.join("\n  ")}`,
  );
  process.exitCode = 1;
};
if (check) {
  const stale = compareSurface(root, files);
  if (stale.length > 0) {
    console.error(
      `These surface snapshots differ from what the code serves:\n  ${stale.join("\n  ")}`,
    );
    console.error("Run `bun run surface` to regenerate them, then review and commit the diff.");
    process.exitCode = 1;
  }
  reportJoin();
  if (process.exitCode === 1) process.exit(1);
  console.log(`All ${files.length} surface snapshots are current (${seconds} s).`);
} else {
  writeSurface(root, files);
  console.log(`Wrote ${files.length} surface snapshots to surface/ (${seconds} s).`);
  reportJoin();
}
