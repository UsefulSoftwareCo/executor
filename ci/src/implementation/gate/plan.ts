import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import type { Journey } from "../../../../journeys/src/contracts/journey.ts";
import type { GatePlan, JourneyShard, PlannedJourney } from "../../contracts/gate.ts";
import {
  journeyWallBudgetMs,
  machineCostOf,
  machineCostsOf,
  type MachineHistory,
  shardWallMs,
  type MachineCosts,
} from "./machine-costs.ts";
import {
  appsNextTestPaths,
  harnessExcludedPeers,
  journeyHarnessPackages,
  hostedHarnessPaths,
  hostedProductRoots,
  desktopProductRoots,
  hostedTestPattern,
  journeyDeclarationOf,
  journeyEstimateMs,
  journeyFileOf,
  journeyHarnessPaths,
  journeyMachinePaths,
  journeyMaxShards,
  journeyProductRoots,
  journeyRecordingsOf,
  journeyShardTargetMs,
  journeySupportRoot,
  journeyPoolOf,
  journeyPools,
  journeyWorkersPerShard,
  type JourneyPool,
  isProductCode,
  isProofCode,
  matchesPath,
  productPathsOutsideWorkspaces,
  suiteMachinePaths,
} from "../../contracts/gate-paths.ts";
import type { CommitSha } from "../../contracts/proof-manifest.ts";
import { parseContractDiff } from "../contract-diff.ts";
import type { RunKind } from "./forge-github-env.ts";
import type { BaseRule } from "./forge.ts";
import { readWorkspaceGraph } from "./workspaces.ts";

const gatePlanVersion = "executor-gate-plan/v1";

export const gitText = (root: string, args: ReadonlyArray<string>) =>
  execFileSync("git", [...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  });

const commit = (root: string, revision: string) =>
  gitText(root, ["rev-parse", "--verify", `${revision}^{commit}`]).trim();

export type Commits = { readonly head: string; readonly base: string; readonly tested: string };

export type History = {
  readonly commit: (revision: string) => string;
  readonly parentsOf: (commit: string) => ReadonlyArray<string>;
  readonly mergeBase: (left: string, right: string) => string;
};

export const gitHistory = (root: string): History => ({
  commit: (revision) => commit(root, revision),
  parentsOf: (sha) =>
    gitText(root, ["rev-list", "--parents", "-n", "1", sha]).trim().split(" ").slice(1),
  mergeBase: (left, right) => commit(root, gitText(root, ["merge-base", left, right]).trim()),
});

export const resolveCommitsIn = (history: History, tested: string, rule: BaseRule): Commits => {
  if (rule.kind === "merge-commit") {
    const parents = history.parentsOf(tested);
    if (parents.length !== 2)
      throw new Error(`${tested} is not a pull request merge commit with two parents`);
    return { head: history.commit(parents[1]!), base: history.commit(parents[0]!), tested };
  }
  if (rule.kind === "merge-base")
    return {
      head: tested,
      base: history.mergeBase(history.commit(rule.ref), tested),
      tested,
    };
  return {
    head: tested,
    base: /^0+$/u.test(rule.commit) ? history.commit(`${tested}^`) : history.commit(rule.commit),
    tested,
  };
};

export const resolvePlanCommits = (root: string, tested: string, rule: BaseRule): Commits =>
  resolveCommitsIn(gitHistory(root), tested, rule);

export type Change = { readonly status: string; readonly path: string };

export const changesBetween = (root: string, base: string, head: string): ReadonlyArray<Change> =>
  gitText(root, ["diff", "--name-status", "--no-renames", `${base}...${head}`])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [status, path] = line.split("\t");
      return { status: status!.slice(0, 1), path: path! };
    });

type Claimed = {
  readonly scope: string;
  readonly key: string;
  readonly features: ReadonlyArray<string>;
};

const twoWordScopes = ["http", "web"];

export const parseEntrypoints = (text: string): ReadonlyArray<Claimed> =>
  text
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .flatMap((line) => {
      const [left, right = ""] = line.split(/ {2}(.*)/su);
      const words = left!.split(" ");
      const scopeWords = twoWordScopes.includes(words[0]!) ? 2 : 1;
      const scope = words.slice(0, scopeWords).join(" ");
      const key = words.slice(scopeWords).join(" ");
      const features = right.startsWith("not a feature")
        ? []
        : right
            .split(",")
            .map((feature) => feature.trim())
            .filter((feature) => /^[a-z-]+\.[a-z0-9-]+$/u.test(feature));
      return [{ scope, key, features }];
    });

export const scopeOfSurface = (surface: string): string | undefined => {
  const [kind, name] = surface.split("/");
  if (kind === "cli") return "cli";
  if (kind === "mcp") return "mcp";
  if (kind === "desktop") return "ipc";
  if (kind === "web" && name !== undefined) return `web ${name}`;
  if (kind === "http" && name !== undefined) {
    const server = ["local", "cloud", "self-host"].find(
      (candidate) => name === candidate || name.startsWith(`${candidate}-`),
    );
    return server === undefined ? undefined : `http ${server}`;
  }
  return undefined;
};

const webRouteKey = (line: string) => {
  const id = line.split(" ")[0] ?? "";
  if (!id.startsWith("/")) return undefined;
  const segments = id
    .split("/")
    .filter((segment) => segment !== "" && !segment.startsWith("_"))
    .map((segment) => segment.replace(/_$/u, ""));
  return `/${segments.join("/")}`;
};

const startsWithKey = (line: string, key: string) =>
  line === key || line.startsWith(`${key} `) || line.startsWith(`${key}\t`);

export const attributeLine = (
  scope: string,
  line: string,
  claimed: ReadonlyArray<Claimed>,
): Claimed | undefined => {
  const candidates = claimed.filter((entry) => entry.scope === scope);
  const subject =
    scope === "mcp"
      ? line.startsWith("tool ")
        ? line.slice(5)
        : undefined
      : scope.startsWith("web ")
        ? webRouteKey(line)
        : line;
  if (subject === undefined) return undefined;
  return candidates
    .filter((entry) => startsWithKey(subject, entry.key))
    .toSorted((left, right) => right.key.length - left.key.length)[0];
};

export type ContractAttribution = {
  readonly features: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly unattributed: ReadonlyArray<string>;
};

export const attributeContract = (
  surfaces: ReadonlyArray<{
    readonly surface: string;
    readonly added: ReadonlyArray<string>;
    readonly removed: ReadonlyArray<string>;
  }>,
  claimed: ReadonlyArray<Claimed>,
): ContractAttribution => {
  const features = new Map<string, Array<string>>();
  const unattributed = new Set<string>();
  for (const surface of surfaces) {
    if (surface.surface === "entrypoints" || surface.surface.endsWith(".md")) continue;
    const scope = scopeOfSurface(surface.surface);
    for (const line of [...surface.added, ...surface.removed]) {
      if (line.startsWith("#") || line.trim() === "") continue;
      const found = scope === undefined ? undefined : attributeLine(scope, line, claimed);
      if (found === undefined || found.features.length === 0) {
        unattributed.add(surface.surface);
        continue;
      }
      for (const feature of found.features) {
        const reasons = features.get(feature) ?? [];
        const reason = `contract: ${found.scope} ${found.key} changed (${surface.surface})`;
        if (!reasons.includes(reason)) reasons.push(reason);
        features.set(feature, reasons);
      }
    }
  }
  return { features, unattributed: [...unattributed].toSorted() };
};

const recordedCheckpoint = (journey: Journey, path: string) => {
  const prefix = journeyRecordingsOf(journey.id);
  if (!path.startsWith(prefix)) return undefined;
  const name = path.slice(prefix.length);
  if (name === "transcript.txt") return "transcript";
  const match = /^([a-z0-9][a-z0-9-]*)\.aria\.yml$/u.exec(name);
  return match?.[1];
};

const featureFileOf = (feature: string) => {
  const [area, name] = feature.split(".");
  return `journeys/src/features/${area}/${name}.ts`;
};

export type JourneyPlanInput = {
  readonly kind: RunKind | "local";
  readonly changes: ReadonlyArray<Change>;
  readonly productDirectories: ReadonlyArray<string>;
  readonly hostedDirectories?: ReadonlyArray<string>;
  readonly desktopDirectories?: ReadonlyArray<string>;
  readonly contract: ContractAttribution;
  readonly journeys: ReadonlyArray<Journey>;
};

const listed = (paths: ReadonlyArray<string>, shown = 3) =>
  paths.length <= shown
    ? paths.join(", ")
    : `${paths.slice(0, shown).join(", ")} and ${paths.length - shown} more`;

const reasonsShown = 5;

const contractReasons = (reasons: ReadonlyArray<string>) =>
  reasons.length <= reasonsShown
    ? reasons
    : [
        ...reasons.slice(0, reasonsShown),
        `and ${reasons.length - reasonsShown} more contract changes to its feature`,
      ];

export const planJourneys = (input: JourneyPlanInput) => {
  const paths = input.changes.map((change) => change.path);
  const everyJourney = input.kind === "mainline" ? ["the default branch runs every journey"] : [];
  const harness = paths.filter((path) => matchesPath(journeyHarnessPaths, path));
  const machine = paths.filter((path) => matchesPath(journeyMachinePaths, path));
  const outside = paths.filter(
    (path) => matchesPath(productPathsOutsideWorkspaces, path) && isProductCode(path),
  );
  const support = paths.filter((path) => path.startsWith(journeySupportRoot));
  const product = paths.filter(
    (path) =>
      !matchesPath(journeyHarnessPaths, path) &&
      isProductCode(path) &&
      input.productDirectories.some((directory) => path.startsWith(`${directory}/`)),
  );
  const shared = [
    ...everyJourney,
    ...(harness.length > 0 ? [`the journey harness changed: ${listed(harness)}`] : []),
    ...(product.length > 0
      ? [`code the Local product runs changed: ${listed(product)} (${product.length} files)`]
      : []),
    ...(machine.length > 0
      ? [`what prepares or runs a journey machine changed: ${listed(machine)}`]
      : []),
    ...(outside.length > 0
      ? [`code the products load from outside the workspaces changed: ${listed(outside)}`]
      : []),
    ...(support.length > 0 ? [`what the journeys share changed: ${listed(support)}`] : []),
  ];
  const hostedProduct = paths.filter(
    (path) =>
      !matchesPath(journeyHarnessPaths, path) &&
      isProductCode(path) &&
      !product.includes(path) &&
      (input.hostedDirectories ?? []).some((directory) => path.startsWith(`${directory}/`)),
  );
  const desktopProduct = paths.filter(
    (path) =>
      !matchesPath(journeyHarnessPaths, path) &&
      isProductCode(path) &&
      !product.includes(path) &&
      (input.desktopDirectories ?? []).some((directory) => path.startsWith(`${directory}/`)),
  );
  const reasonsOf = (journey: Journey) => {
    const desktop = journey.surface === "desktop";
    const own = paths.filter(
      (path) =>
        path === journeyFileOf(journey.id) ||
        path === journeyDeclarationOf(journey.id) ||
        path.startsWith(journeyRecordingsOf(journey.id)) ||
        path === featureFileOf(journey.feature),
    );
    const hosted =
      (journey.instance === "cloud" || journey.instance === "self-host") && hostedProduct.length > 0
        ? [`code the hosted products run changed: ${listed(hostedProduct)}`]
        : [];
    const desktopCode =
      desktop && desktopProduct.length > 0
        ? [`code the desktop app runs changed: ${listed(desktopProduct)}`]
        : [];
    return [
      ...(own.length > 0 ? [`its own files changed: ${listed(own)}`] : []),
      ...hosted,
      ...desktopCode,
      ...contractReasons(input.contract.features.get(journey.feature) ?? []),
    ];
  };
  const chosen = new Set(
    input.journeys
      .filter((journey) => shared.length > 0 || reasonsOf(journey).length > 0)
      .map((journey) => journey.id),
  );
  const planned: Array<PlannedJourney> = input.journeys
    .filter((journey) => chosen.has(journey.id))
    .map((journey) => {
      const reasons = reasonsOf(journey);
      const recorded = (status: string) => [
        ...new Set(
          input.changes
            .filter((change) => change.status === status)
            .flatMap((change) => {
              const checkpoint = recordedCheckpoint(journey, change.path);
              return checkpoint === undefined ? [] : [checkpoint];
            })
            .toSorted(),
        ),
      ];
      return {
        id: journey.id,
        feature: journey.feature,
        surface: journey.surface,
        file: journeyFileOf(journey.id),
        because: reasons,
        expectedChanged: recorded("M"),
        newRecordings: recorded("A"),
        harnessChanged: harness.length > 0,
      };
    });
  return {
    shared,
    planned,
    notAffected: input.journeys
      .filter((journey) => !chosen.has(journey.id))
      .map((journey) => journey.id),
  };
};

export type ShardLimits = {
  readonly workers: number;
  readonly targetMs: number;
  readonly maxShards: number;
};

export const shardLimits: ShardLimits = {
  workers: journeyWorkersPerShard,
  targetMs: journeyShardTargetMs,
  maxShards: journeyMaxShards,
};

export type ShardItem = {
  readonly journey: string;
  readonly file: string;
  readonly estimatedMs: number;
  readonly pool?: JourneyPool;
};

export const planHosted = (input: {
  readonly kind: RunKind | "local";
  readonly paths: ReadonlyArray<string>;
  readonly productDirectories: ReadonlyArray<string>;
}) => {
  if (input.kind === "mainline")
    return { planned: true, because: ["the default branch runs the hosted tests on every commit"] };
  const harness = input.paths.filter((path) => matchesPath(hostedHarnessPaths, path));
  const machine = input.paths.filter((path) => matchesPath(suiteMachinePaths, path));
  const outside = input.paths.filter(
    (path) => matchesPath(productPathsOutsideWorkspaces, path) && isProductCode(path),
  );
  const product = input.paths.filter(
    (path) =>
      !matchesPath(hostedHarnessPaths, path) &&
      isProductCode(path) &&
      input.productDirectories.some((directory) => path.startsWith(`${directory}/`)),
  );
  const hostedTests = input.paths.filter((path) => hostedTestPattern.test(path));
  const because = [
    ...(harness.length > 0 ? [`the hosted test harness changed: ${listed(harness)}`] : []),
    ...(hostedTests.length > 0 ? [`a hosted test file changed: ${listed(hostedTests)}`] : []),
    ...(product.length > 0
      ? [`code Cloud or self-host runs changed: ${listed(product)} (${product.length} files)`]
      : []),
    ...(machine.length > 0
      ? [`what prepares or runs a suite's machine changed: ${listed(machine)}`]
      : []),
    ...(outside.length > 0
      ? [`code the products load from outside the workspaces changed: ${listed(outside)}`]
      : []),
  ];
  return { planned: because.length > 0, because };
};

export const planAppsNext = (paths: ReadonlyArray<string>) => {
  const changed = paths.filter((path) => matchesPath(appsNextTestPaths, path));
  return {
    planned: changed.length > 0,
    because:
      changed.length > 0
        ? [`apps 2 or what its tests load changed: ${listed(changed)} (${changed.length} files)`]
        : [],
  };
};

const assigned = (items: ReadonlyArray<ShardItem>, count: number, workers: number) => {
  const shards = Array.from({ length: count }, () => [] as Array<ShardItem>);
  for (const item of items.toSorted(
    (left, right) =>
      right.estimatedMs - left.estimatedMs || left.journey.localeCompare(right.journey),
  )) {
    const walls = shards.map((shard) => shardWallMs([...shard, item], workers));
    shards[walls.indexOf(Math.min(...walls))]!.push(item);
  }
  return shards;
};

export const plannedMachineMs = (
  shard: ReadonlyArray<ShardItem>,
  pool: JourneyPool,
  costs: MachineCosts,
) => {
  const cost = machineCostOf(costs, pool);
  return cost.setupMs + cost.fixedMs + shardWallMs(shard, journeyPools[pool].workers);
};

const shardPool = (
  items: ReadonlyArray<ShardItem>,
  pool: JourneyPool,
  limits: ShardLimits,
  firstIndex: number,
  costs: MachineCosts,
  plannedAtMs: number | undefined,
): ReadonlyArray<JourneyShard> => {
  const { workers } = journeyPools[pool];
  const most = Math.max(1, Math.min(limits.maxShards, items.length));
  const budget = journeyWallBudgetMs(machineCostOf(costs, pool), plannedAtMs);
  const fits = (shards: ReadonlyArray<ReadonlyArray<ShardItem>>) =>
    shards.every((shard) => shardWallMs(shard, workers) <= budget);
  let shards = assigned(items, most, workers);
  for (let count = 1; count < most; count += 1) {
    const candidate = assigned(items, count, workers);
    if (fits(candidate)) {
      shards = candidate;
      break;
    }
  }
  return shards.map((shard, index) => ({
    index: firstIndex + index,
    ...(pool === "local" ? {} : { pool, workers }),
    journeys: shard.map((item) => item.journey).toSorted(),
    files: [...new Set(shard.map((item) => item.file))].toSorted(),
    estimatedMs: Math.round(plannedMachineMs(shard, pool, costs)),
  }));
};

export const shardJourneys = (
  items: ReadonlyArray<ShardItem>,
  costs: MachineCosts = {},
  limits: ShardLimits = shardLimits,
  plannedAtMs?: number,
): ReadonlyArray<JourneyShard> => {
  const shards: Array<JourneyShard> = [];
  for (const pool of Object.keys(journeyPools) as ReadonlyArray<JourneyPool>) {
    const mine = items.filter((item) => (item.pool ?? "local") === pool);
    if (mine.length > 0)
      shards.push(...shardPool(mine, pool, limits, shards.length, costs, plannedAtMs));
  }
  return shards;
};

export const machineHistoryFile = "machine-runs.json";

export const readMachineHistory = (known: string | undefined): MachineHistory => {
  if (known === undefined) return {};
  const file = join(known, machineHistoryFile);
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as MachineHistory;
};

export type MeasuredJourney = {
  readonly journey: string;
  readonly durationMs: number;
};

export const readJourneyTimings = (known: string | undefined) => {
  const timings = new Map<string, number>();
  if (known === undefined) return timings;
  const directory = join(known, "journeys");
  if (!existsSync(directory)) return timings;
  for (const entry of readdirSync(directory).toSorted()) {
    if (!entry.endsWith(".json")) continue;
    const measured: MeasuredJourney = JSON.parse(readFileSync(join(directory, entry), "utf8"));
    timings.set(measured.journey, measured.durationMs);
  }
  return timings;
};

export const journeyEstimates = (
  planned: ReadonlyArray<PlannedJourney>,
  timings: ReadonlyMap<string, number>,
): ReadonlyArray<ShardItem> => {
  const slowest = new Map<JourneyPool, number>();
  for (const journey of declaredJourneys) {
    const measured = timings.get(journey.id);
    if (measured === undefined) continue;
    const pool = journeyPoolOf(journey);
    slowest.set(pool, Math.max(slowest.get(pool) ?? 0, measured));
  }
  return planned.map((journey) => {
    const pool = journeyPoolOf({
      surface: journey.surface,
      instance: declaredJourneys.find((declared) => declared.id === journey.id)?.instance,
    });
    const unmeasured = Math.max(journeyEstimateMs, slowest.get(pool) ?? 0);
    return {
      journey: journey.id,
      file: journey.file,
      pool,
      estimatedMs: (timings.get(journey.id) ?? unmeasured) + journeyPools[pool].perJourneyMs,
    };
  });
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type Platform = {
  readonly os: string;
  readonly arch: string;
  readonly node: string;
};

export const journeyHarnessInputs = [
  "scripts/no-network.ts",
  "scripts/no-network",
  "ci/src/implementation/gate/namespace.ts",
  ".github/actions/no-network",
  "lab/src",
  "lab/vendor",
  "lab/package.json",
  "bunfig.toml",
  "tsconfig.json",
  "journeys/src/implementation",
  "journeys/src/contracts",
  "journeys/package.json",
  "scripts/journeys.ts",
  "vitest.journeys.config.ts",
  ".github/actions/docker-store",
];

export const journeyHarnessScripts = ["journeys:build", "journeys:build:desktop"];

const scriptsReached = (
  scripts: Readonly<Record<string, string>>,
  entries: ReadonlyArray<string>,
) => {
  const reached = new Map<string, string>();
  const visit = (name: string) => {
    const body = scripts[name];
    if (body === undefined || reached.has(name)) return;
    reached.set(name, body);
    for (const match of body.matchAll(/\bbun run ([\w:.-]+)/gu)) visit(match[1]!);
  };
  for (const entry of entries) visit(entry);
  return [...reached].toSorted(([left], [right]) => left.localeCompare(right));
};

const stripJsoncComments = (text: string): string => {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  let out = "";
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        lineComment = false;
        out += ch;
      }
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        out += " ";
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      out += " ";
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    out += ch;
  }
  if (blockComment) throw new SyntaxError("Unterminated block comment in JSONC");
  return out;
};

const parseJsonc = (text: string): unknown => {
  const withoutComments = stripJsoncComments(text);
  let out = "";
  let inString = false;
  let escaped = false;
  let lastSignificant = "";
  for (let i = 0; i < withoutComments.length; i += 1) {
    const ch = withoutComments[i]!;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') {
        inString = false;
        lastSignificant = '"';
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < withoutComments.length && /\s/u.test(withoutComments[j]!)) j += 1;
      if (
        (withoutComments[j] === "}" || withoutComments[j] === "]") &&
        lastSignificant !== "" &&
        lastSignificant !== "{" &&
        lastSignificant !== "[" &&
        lastSignificant !== ","
      )
        continue;
    }
    if (!/\s/u.test(ch)) lastSignificant = ch;
    out += ch;
  }
  return JSON.parse(out);
};

const lockPathSegments = (key: string): Array<string> => {
  const parts = key.split("/");
  const segments: Array<string> = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i]!.startsWith("@") && i + 1 < parts.length) {
      segments.push(`${parts[i]}/${parts[i + 1]}`);
      i += 1;
    } else segments.push(parts[i]!);
  }
  return segments;
};

const resolveLockPackage = (
  packages: Readonly<Record<string, unknown>>,
  parentKey: string,
  dep: string,
): string | undefined => {
  const segments = lockPathSegments(parentKey);
  for (let len = segments.length; len > 0; len -= 1) {
    const candidate = `${segments.slice(0, len).join("/")}/${dep}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
  }
  return Object.hasOwn(packages, dep) ? dep : undefined;
};

const patchHashesOf = (root: string, tree: string): ReadonlyMap<string, string> => {
  const listing = gitText(root, [
    "-c",
    "core.quotePath=false",
    "ls-tree",
    "-r",
    "--full-tree",
    tree,
    "--",
    "patches",
  ]);
  const hashes = new Map<string, string>();
  for (const line of listing.split("\n")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/u.exec(line);
    if (match !== null) hashes.set(match[2]!, match[1]!);
  }
  return hashes;
};

const readTreeFileIfPresent = (root: string, tree: string, path: string): string | undefined => {
  const listed = gitText(root, ["ls-tree", tree, "--", path]).trim();
  if (listed === "") return undefined;
  return gitText(root, ["show", `${tree}:${path}`]);
};

type LockPackageMeta = {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalPeers?: ReadonlyArray<string>;
};

const isPlainRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const harnessLockfileDigest = (input: {
  readonly lockfile: string | undefined;
  readonly patchHashes: ReadonlyMap<string, string>;
}): string | undefined => {
  if (input.lockfile === undefined) return undefined;
  const parsed = parseJsonc(input.lockfile);
  if (!isPlainRecord(parsed)) throw new Error("bun.lock root must be a JSON object");
  if (parsed.packages !== undefined && !isPlainRecord(parsed.packages))
    throw new Error("bun.lock packages must be a JSON object");
  if (parsed.patchedDependencies !== undefined && !isPlainRecord(parsed.patchedDependencies))
    throw new Error("bun.lock patchedDependencies must be a JSON object");
  if (parsed.trustedDependencies !== undefined && !Array.isArray(parsed.trustedDependencies))
    throw new Error("bun.lock trustedDependencies must be a JSON array");
  const packages = (parsed.packages ?? {}) as Readonly<Record<string, unknown>>;
  const patchedDependencies = (parsed.patchedDependencies ?? {}) as Readonly<
    Record<string, string>
  >;
  const trustedDependencies = (parsed.trustedDependencies ?? []) as ReadonlyArray<string>;
  const visited = new Set<string>();
  const reachedIds = new Set<string>();
  const reachedNames = new Set<string>();
  const queue: Array<string> = [];
  for (const seed of journeyHarnessPackages) {
    if (Object.hasOwn(packages, seed) && !visited.has(seed)) {
      visited.add(seed);
      queue.push(seed);
    }
  }
  while (queue.length > 0) {
    const key = queue.shift()!;
    const segments = lockPathSegments(key);
    const pkgName = segments[segments.length - 1];
    if (pkgName !== undefined) reachedNames.add(pkgName);
    const entry = packages[key];
    if (!Array.isArray(entry))
      throw new Error(`bun.lock package entry for ${key} must be an array`);
    if (typeof entry[0] === "string") reachedIds.add(entry[0]);
    const meta = entry[2] as LockPackageMeta | undefined;
    if (meta === undefined || typeof meta !== "object") continue;
    const optionalPeers = new Set(meta.optionalPeers ?? []);
    const requiredPeers = Object.keys(meta.peerDependencies ?? {}).filter(
      (dep) => !optionalPeers.has(dep) && !harnessExcludedPeers.has(dep),
    );
    const deps = [
      ...Object.keys(meta.dependencies ?? {}),
      ...Object.keys(meta.optionalDependencies ?? {}),
      ...requiredPeers,
    ];
    for (const dep of deps) {
      const resolved = resolveLockPackage(packages, key, dep);
      if (resolved !== undefined && !visited.has(resolved)) {
        visited.add(resolved);
        queue.push(resolved);
      }
    }
  }
  const resolvedPackages = [...visited].toSorted().map((key) => [key, packages[key]] as const);
  const patches = Object.entries(patchedDependencies)
    .filter(([selector]) => reachedIds.has(selector) || reachedNames.has(selector))
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([selector, patchPath]) => {
      const normalized = patchPath.replace(/^\.\//u, "");
      return [selector, normalized, input.patchHashes.get(normalized) ?? null] as const;
    });
  const trusted = trustedDependencies.filter((name) => reachedNames.has(name)).toSorted();
  return sha256(JSON.stringify({ packages: resolvedPackages, patches, trusted }));
};

export const rootManifestDigest = (manifest: string) => {
  const parsed = JSON.parse(manifest) as Record<string, unknown>;
  const { workspaces, type, packageManager, scripts } = parsed;
  return sha256(
    JSON.stringify({
      manifest: { workspaces, type, packageManager },
      scripts: scriptsReached(
        (scripts ?? {}) as Readonly<Record<string, string>>,
        journeyHarnessScripts,
      ),
    }),
  );
};

export const harnessKeyOf = (input: {
  readonly root: string;
  readonly tree: string;
  readonly platform: Platform;
}) =>
  sha256(
    `${JSON.stringify({
      schema: "executor-gate/v4",
      os: input.platform.os,
      arch: input.platform.arch,
      node: input.platform.node.split(".")[0],
      manifest: rootManifestDigest(gitText(input.root, ["show", `${input.tree}:package.json`])),
      lockfile: harnessLockfileDigest({
        lockfile: readTreeFileIfPresent(input.root, input.tree, "bun.lock"),
        patchHashes: patchHashesOf(input.root, input.tree),
      }),
    })}\n${gitText(input.root, ["ls-tree", "-r", "--full-tree", input.tree, "--", ...journeyHarnessInputs])}`,
  );

export const makePlan = (input: {
  readonly root: string;
  readonly commits: Commits;
  readonly kind: RunKind | "local";
  readonly known: string | undefined;
  readonly platform: Platform;
  readonly plannedAtMs?: number;
}): GatePlan => {
  const { root, commits } = input;
  const changes = changesBetween(root, commits.base, commits.head);
  const paths = changes.map((change) => change.path);
  const proofPaths = paths.filter(isProofCode);
  const graph = readWorkspaceGraph(root);
  const contract = parseContractDiff(
    "surface",
    commits.base as CommitSha,
    commits.head as CommitSha,
    gitText(root, [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-ext-diff",
      "--no-color",
      "--no-renames",
      "--text",
      "--unified=0",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      commits.base,
      commits.head,
      "--",
      "surface",
    ]),
  );
  const entrypointsAt = (revision: string) => {
    try {
      return parseEntrypoints(gitText(root, ["show", `${revision}:surface/entrypoints.txt`]));
    } catch {
      return [];
    }
  };
  const claimed = [...entrypointsAt(commits.head), ...entrypointsAt(commits.base)];
  const attribution = attributeContract(contract.surfaces, claimed);
  const { shared, planned, notAffected } = planJourneys({
    kind: input.kind,
    changes,
    productDirectories: graph.closure([...journeyProductRoots]),
    hostedDirectories: graph.closure([...hostedProductRoots]),
    desktopDirectories: graph.closure([...desktopProductRoots]),
    contract: attribution,
    journeys: declaredJourneys,
  });
  const tree = gitText(root, ["rev-parse", `${commits.tested}^{tree}`]).trim();
  const journeyHarnessKey = harnessKeyOf({ root, tree, platform: input.platform });
  const shards = shardJourneys(
    journeyEstimates(planned, readJourneyTimings(input.known)),
    machineCostsOf(readMachineHistory(input.known), journeyHarnessKey),
    shardLimits,
    input.plannedAtMs,
  );
  return {
    schema: gatePlanVersion,
    commits,
    kind: input.kind,
    changedFiles: paths,
    workspaces: graph.directories.map((dir) => ({ dir, closure: graph.closure([dir]) })),
    proofCode: { touched: proofPaths.length > 0, paths: proofPaths },
    hosted: planHosted({
      kind: input.kind,
      paths,
      productDirectories: graph.closure([...hostedProductRoots]),
    }),
    appsNext: planAppsNext(paths),
    journeys: {
      considered: declaredJourneys.length,
      sharedReasons: shared,
      planned,
      notAffected,
      shards,
      harnessKey: journeyHarnessKey,
      unattributedContract: attribution.unattributed,
    },
  };
};
