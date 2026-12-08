import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import type { Journey } from "../../../../journeys/src/contracts/journey.ts";
import type {
  AdmissionFilePlan,
  AdmissionKind,
  AdmissionUnit,
  AdmissionUnitResult,
  GatePlan,
  JourneyShard,
  JourneySide,
  PlannedJourney,
} from "../../contracts/gate.ts";
import {
  journeyWallBudgetMs,
  machineCostOf,
  machineCostsOf,
  type MachineHistory,
  shardWallMs,
  type MachineCosts,
} from "./machine-costs.ts";
import { measuredNeeds, unitMemoryPlan, type JourneyKind } from "../../contracts/memory-plan.ts";
import {
  admissionMatrix,
  journeyAdmissionMatrix,
  parallelismOf,
  type AdmissionCell,
} from "../../contracts/admission.ts";
import {
  admissionDefaultFileMs,
  admissionTestFileSetupMs,
  admissionMachineCpus,
  admissionMachineMemoryMb,
  admissionMemoryReserveMb,
  admissionRunsPerFile,
  admissionUnitBudgetMs,
  admissionBudgetVariable,
  awaitableKinds,
  backlogUnitBudgetMs,
  cloudRunsAtOnce,
  hostedJourneyPrepareMs,
  productStartRuns,
  unmeasuredStartMs,
  admissionFileSeparator,
  harnessCheckRuns,
  harnessExcludedPeers,
  harnessPackages,
  admissionUnitsLater,
  admissionUnitsNow,
  hostedHarnessPaths,
  hostedProductRoots,
  hostedSessionEstimateMs,
  hostedTestPattern,
  baseOverlaysFor,
  journeyBaseOverlays,
  journeyDeclarationOf,
  journeyEstimateMs,
  journeyFileOf,
  journeyHarnessPaths,
  journeyMaxShards,
  journeyProductRoots,
  journeyRecordingsOf,
  journeyShardTargetMs,
  journeyPoolOf,
  journeyPools,
  journeyWorkersPerShard,
  type JourneyPool,
  isProductCode,
  isProofCode,
  matchesPath,
  isSuiteTestFile,
} from "../../contracts/gate-paths.ts";
import type { CommitSha } from "../../contracts/proof-manifest.ts";
import { parseContractDiff } from "../contract-diff.ts";
import type { RunKind } from "./forge-github-env.ts";
import type { BaseRule } from "./forge.ts";
import { readWorkspaceGraph } from "./workspaces.ts";
import { journeySlices, journeysNamedBy, UnreadableJourneySource } from "./journey-slices.ts";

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
  const everyJourney =
    input.kind === "mainline" || input.kind === "scheduled"
      ? ["the default branch runs every journey: its record is every later change's before"]
      : [];
  const harness = paths.filter((path) => matchesPath(journeyHarnessPaths, path));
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
  ];
  const hostedProduct = paths.filter(
    (path) =>
      !matchesPath(journeyHarnessPaths, path) &&
      isProductCode(path) &&
      !product.includes(path) &&
      (input.hostedDirectories ?? []).some((directory) => path.startsWith(`${directory}/`)),
  );
  const reasonsOf = (journey: Journey) => {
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
    return [
      ...(own.length > 0 ? [`its own files changed: ${listed(own)}`] : []),
      ...hosted,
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
  readonly beforeMs?: number;
  readonly pool?: JourneyPool;
};

export const planHosted = (input: {
  readonly kind: RunKind | "local";
  readonly paths: ReadonlyArray<string>;
  readonly productDirectories: ReadonlyArray<string>;
}) => {
  if (input.kind === "mainline" || input.kind === "scheduled")
    return { planned: true, because: ["the default branch runs the hosted tests on every commit"] };
  const harness = input.paths.filter((path) => matchesPath(hostedHarnessPaths, path));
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
  ];
  return { planned: because.length > 0, because };
};

const onSide = (item: ShardItem, side: JourneySide) => ({
  file: item.file,
  estimatedMs: side === "before" ? (item.beforeMs ?? item.estimatedMs) : item.estimatedMs,
});

const assigned = (items: ReadonlyArray<ShardItem>, count: number, workers: number) => {
  const shards = Array.from({ length: count }, () => [] as Array<ShardItem>);
  const slower = (item: ShardItem) => Math.max(item.estimatedMs, item.beforeMs ?? 0);
  for (const item of items.toSorted(
    (left, right) => slower(right) - slower(left) || left.journey.localeCompare(right.journey),
  )) {
    const walls = shards.map((shard) =>
      shardWallMs(
        [...shard, item].map((member) => ({ file: member.file, estimatedMs: slower(member) })),
        workers,
      ),
    );
    shards[walls.indexOf(Math.min(...walls))]!.push(item);
  }
  return shards;
};

export const plannedMachineMs = (
  shard: ReadonlyArray<ShardItem>,
  pool: JourneyPool,
  side: JourneySide,
  costs: MachineCosts,
) => {
  const cost = machineCostOf(costs, pool, side);
  return (
    cost.setupMs +
    cost.fixedMs +
    shardWallMs(
      shard.map((item) => onSide(item, side)),
      journeyPools[pool].workers,
    )
  );
};

const shardPool = (
  items: ReadonlyArray<ShardItem>,
  pool: JourneyPool,
  limits: ShardLimits,
  firstIndex: number,
  costs: MachineCosts,
  sides: ReadonlyArray<JourneySide>,
  plannedAtMs: number | undefined,
): ReadonlyArray<JourneyShard> => {
  const { workers } = journeyPools[pool];
  const most = Math.max(1, Math.min(limits.maxShards, items.length));
  const fits = (shards: ReadonlyArray<ReadonlyArray<ShardItem>>) =>
    sides.every((side) => {
      const budget = journeyWallBudgetMs(machineCostOf(costs, pool, side), plannedAtMs);
      return shards.every(
        (shard) =>
          shardWallMs(
            shard.map((item) => onSide(item, side)),
            workers,
          ) <= budget,
      );
    });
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
    estimatedMs: Math.round(
      Math.max(...sides.map((side) => plannedMachineMs(shard, pool, side, costs))),
    ),
  }));
};

export const shardJourneys = (
  items: ReadonlyArray<ShardItem>,
  costs: MachineCosts = {},
  sides: ReadonlyArray<JourneySide> = ["after", "before"],
  limits: ShardLimits = shardLimits,
  plannedAtMs?: number,
): ReadonlyArray<JourneyShard> => {
  const shards: Array<JourneyShard> = [];
  for (const pool of Object.keys(journeyPools) as ReadonlyArray<JourneyPool>) {
    const mine = items.filter((item) => (item.pool ?? "local") === pool);
    if (mine.length > 0)
      shards.push(...shardPool(mine, pool, limits, shards.length, costs, sides, plannedAtMs));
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
  readonly beforeMs?: number;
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

export const readBaseJourneyTimings = (known: string | undefined) => {
  const timings = new Map<string, number>();
  if (known === undefined) return timings;
  const directory = join(known, "journeys");
  if (!existsSync(directory)) return timings;
  for (const entry of readdirSync(directory).toSorted()) {
    if (!entry.endsWith(".json")) continue;
    const measured: MeasuredJourney = JSON.parse(readFileSync(join(directory, entry), "utf8"));
    if (measured.beforeMs !== undefined) timings.set(measured.journey, measured.beforeMs);
  }
  return timings;
};

export const journeyEstimates = (
  planned: ReadonlyArray<PlannedJourney>,
  timings: ReadonlyMap<string, number>,
  baseTimings: ReadonlyMap<string, number> = new Map(),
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
    const headMs = timings.get(journey.id) ?? unmeasured;
    const baseMs = baseTimings.get(journey.id);
    return {
      journey: journey.id,
      file: journey.file,
      pool,
      estimatedMs: headMs + journeyPools[pool].perJourneyMs,
      ...(baseMs === undefined ? {} : { beforeMs: baseMs + journeyPools[pool].perJourneyMs }),
    };
  });
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type AdmissionPlatform = {
  readonly os: string;
  readonly arch: string;
  readonly node: string;
};

const namespaceInputs = [
  "scripts/no-network.ts",
  "scripts/no-network",
  "scripts/starve.ts",
  "scripts/starvation.ts",
  "ci/src/implementation/gate/namespace.ts",
  ".github/actions/no-network",
];

const runnerInputs = [
  ...namespaceInputs,
  "lab/src",
  "lab/vendor",
  "lab/package.json",
  "bunfig.toml",
  "tsconfig.json",
];

export const admissionInputs: Readonly<Record<AdmissionKind, ReadonlyArray<string>>> = {
  tests: [...runnerInputs, "vitest.config.ts", "scripts/test.ts", "scripts/test-admission.ts"],
  hosted: [
    ...runnerInputs,
    "scripts/images.ts",
    "vitest.config.ts",
    "vitest.hosted.config.ts",
    "scripts/test.ts",
    "scripts/test-admission.ts",
    "ci/scripts/hosted-session.ts",
    "ci/scripts/hosted-admission.ts",
    ".github/actions/docker-store",
  ],
  journeys: [
    ...runnerInputs,
    "journeys/src/implementation",
    "journeys/src/contracts",
    "journeys/package.json",
    "scripts/journeys.ts",
    "vitest.journeys.config.ts",
    "ci/scripts/journey-admission.ts",
    "ci/src/contracts/admission.ts",
    ".github/actions/docker-store",
  ],
};

export const admissionScripts: Readonly<Record<AdmissionKind, ReadonlyArray<string>>> = {
  tests: ["apps:build"],
  hosted: ["apps:build"],
  journeys: ["journeys:build"],
};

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
  readonly kind: AdmissionKind;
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
  for (const seed of harnessPackages[input.kind]) {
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

export const rootManifestDigest = (manifest: string, kind: AdmissionKind) => {
  const parsed = JSON.parse(manifest) as Record<string, unknown>;
  const { workspaces, type, packageManager, scripts } = parsed;
  return sha256(
    JSON.stringify({
      manifest: { workspaces, type, packageManager },
      scripts: scriptsReached(
        (scripts ?? {}) as Readonly<Record<string, string>>,
        admissionScripts[kind],
      ),
    }),
  );
};

export const harnessKeyOf = (input: {
  readonly root: string;
  readonly tree: string;
  readonly platform: AdmissionPlatform;
  readonly kind: AdmissionKind;
}) =>
  sha256(
    `${JSON.stringify({
      schema: "executor-gate/v3",
      admission: input.kind,
      os: input.platform.os,
      arch: input.platform.arch,
      node: input.platform.node.split(".")[0],
      manifest: rootManifestDigest(
        gitText(input.root, ["show", `${input.tree}:package.json`]),
        input.kind,
      ),
      lockfile: harnessLockfileDigest({
        lockfile: readTreeFileIfPresent(input.root, input.tree, "bun.lock"),
        kind: input.kind,
        patchHashes: patchHashesOf(input.root, input.tree),
      }),
    })}\n${gitText(input.root, ["ls-tree", "-r", "--full-tree", input.tree, "--", ...admissionInputs[input.kind]])}`,
  );

export const fileKeyOf = (input: {
  readonly root: string;
  readonly tree: string;
  readonly files: ReadonlyArray<string>;
}) =>
  sha256(
    `${JSON.stringify({ files: input.files })}\n${gitText(input.root, ["ls-tree", "-r", "--full-tree", input.tree, "--", ...input.files])}`,
  );

export const admissionKeyOf = (input: {
  readonly root: string;
  readonly tree: string;
  readonly platform: AdmissionPlatform;
  readonly kind: AdmissionKind;
  readonly files: ReadonlyArray<string>;
}) => sha256(`${fileKeyOf(input)}\n${harnessKeyOf(input)}`);

export const harnessCheckPrefix = "harness:";
export const harnessCheckLabel = (kind: AdmissionKind) => `${harnessCheckPrefix}${kind}`;

export type UnitShape = Pick<AdmissionUnit, "kind" | "file" | "journeys" | "budgetMs">;

const hostedProductsOf = (unit: UnitShape) =>
  unit.kind === "journeys" ? productsOfUnit(unit) : [];

export const isAwaitable = (unit: UnitShape) =>
  awaitableKinds.has(unit.kind) && hostedProductsOf(unit).length === 0;

export const unitBudgetOf = (unit: UnitShape) =>
  unit.budgetMs ??
  (hostedProductsOf(unit).length > 0 ? backlogUnitBudgetMs : admissionUnitBudgetMs[unit.kind]);

const longerBudget = (budgetMs: number, runMs: number) =>
  runMs > budgetMs && budgetMs < backlogUnitBudgetMs ? { budgetMs: backlogUnitBudgetMs } : {};

const cpuParallelism = (unit: UnitShape, cell: AdmissionCell, cpus: number) =>
  hostedProductsOf(unit).includes("cloud")
    ? Math.min(cloudRunsAtOnce, parallelismOf(unit.kind, cell, cpus))
    : parallelismOf(unit.kind, cell, cpus);

const journeysOfUnit = (unit: UnitShape) => {
  if (unit.journeys !== undefined)
    return unit.journeys.flatMap((member) => {
      const declared = declaredJourneys.find((journey) => journey.id === member.journey);
      return declared === undefined ? [] : [declared];
    });
  const files = new Set(unit.file.split(admissionFileSeparator));
  return declaredJourneys.filter((journey) => files.has(journeyFileOf(journey.id)));
};

export const unitMemoryOf = (
  unit: UnitShape,
  cell: AdmissionCell,
  cpus: number,
  memoryMb: number = admissionMachineMemoryMb,
) => {
  const cpuParallel = cpuParallelism(unit, cell, cpus);
  if (unit.kind !== "journeys") return undefined;
  const journeys = journeysOfUnit(unit);
  const kinds = [
    ...new Set(
      journeys.map((journey): JourneyKind =>
        journey.instance === "cloud" || journey.instance === "self-host"
          ? journey.instance
          : "local",
      ),
    ),
  ];
  const plan = unitMemoryPlan(measuredNeeds, {
    run: {
      workers: cell.workers,
      journeys: Math.max(1, journeys.length),
      kinds: kinds.length === 0 ? ["local"] : kinds,
    },
    parallel: cpuParallel,
    availableMb: memoryMb - admissionMemoryReserveMb,
  });
  return {
    shareMb: plan.shareMb,
    cpuParallel,
    runsAtOnce: plan.fits ? cpuParallel : plan.mostParallel,
    machineMb: memoryMb,
  };
};

export const unitParallelism = (
  unit: UnitShape,
  cell: AdmissionCell,
  cpus: number,
  memoryMb: number = admissionMachineMemoryMb,
) => {
  const memory = unitMemoryOf(unit, cell, cpus, memoryMb);
  return memory === undefined ? cpuParallelism(unit, cell, cpus) : Math.max(1, memory.runsAtOnce);
};

const unitSessionMs = (unit: UnitShape) =>
  unit.kind === "hosted"
    ? hostedSessionEstimateMs
    : hostedProductsOf(unit).length > 0
      ? hostedJourneyPrepareMs
      : 0;

export type ProductStarts = ReadonlyMap<string, ReadonlyArray<number>>;

export const productStartKey = (products: ReadonlyArray<string>, cell: number) =>
  `${[...products].toSorted().join("+")} ${cell}`;

export const startMsOf = (unit: UnitShape, cell: number, starts: ProductStarts) => {
  const products = hostedProductsOf(unit);
  if (products.length === 0) return 0;
  const measured = starts.get(productStartKey(products, cell));
  return measured !== undefined && measured.length > 0
    ? Math.max(...measured)
    : products.reduce(
        (sum, product) => sum + unmeasuredStartMs[product as keyof typeof unmeasuredStartMs],
        0,
      );
};

export const startsOneAtATime = (unit: UnitShape, cell: AdmissionCell) =>
  cell.load === "cpu-starved" && hostedProductsOf(unit).includes("cloud");

export const unitWallMs = (input: {
  readonly runs: number;
  readonly parallel: number;
  readonly runMs: number;
  readonly startMs: number;
  readonly oneAtATime: boolean;
}) => {
  const waves = Math.ceil(input.runs / input.parallel) * input.runMs;
  if (!input.oneAtATime) return waves;
  const behind =
    input.parallel > 1 && input.runs > 1
      ? input.startMs * (input.parallel - 1) + Math.floor(input.runs / input.parallel) * input.runMs
      : 0;
  return Math.max(waves, behind, input.runs * input.startMs + (input.runMs - input.startMs));
};

export const runsThatFit = (input: {
  readonly most: number;
  readonly parallel: number;
  readonly runMs: number;
  readonly startMs: number;
  readonly oneAtATime: boolean;
  readonly budgetMs: number;
}) => {
  let runs = 1;
  while (runs < input.most && unitWallMs({ ...input, runs: runs + 1 }) <= input.budgetMs) runs += 1;
  return runs;
};

export const recordProductStarts = (
  starts: ProductStarts,
  measured: ReadonlyArray<readonly [string, number]>,
): ProductStarts => {
  const next = new Map(starts);
  for (const [key, ms] of measured)
    next.set(key, [...(next.get(key) ?? []), ms].slice(-productStartRuns));
  return next;
};

export const productStartsFile = "product-starts.json";

export const readProductStarts = (known: string | undefined): ProductStarts => {
  if (known === undefined) return new Map();
  const file = join(known, productStartsFile);
  if (!existsSync(file)) return new Map();
  return new Map(
    JSON.parse(readFileSync(file, "utf8")) as ReadonlyArray<[string, ReadonlyArray<number>]>,
  );
};

export const productsOfUnit = (unit: UnitShape) => {
  if (unit.kind === "hosted") return ["cloud", "self-host"];
  if (unit.kind !== "journeys") return [];
  const files = new Set(unit.file.split(admissionFileSeparator));
  const only =
    unit.journeys === undefined
      ? undefined
      : new Set(unit.journeys.map((member) => member.journey));
  return [
    ...new Set(
      declaredJourneys
        .filter((journey) =>
          only === undefined ? files.has(journeyFileOf(journey.id)) : only.has(journey.id),
        )
        .flatMap((journey) =>
          journey.instance === "cloud" || journey.instance === "self-host"
            ? [journey.instance]
            : [],
        ),
    ),
  ].toSorted();
};

export const harnessCheckKeyOf = (input: {
  readonly kind: AdmissionKind;
  readonly base: string;
  readonly head: string;
}) => sha256(`harness-check\n${input.kind}\n${input.base}\n${input.head}`);

export const tooBigCosts = (input: {
  readonly kind: AdmissionKind;
  readonly cell: number;
  readonly files: ReadonlyArray<string>;
  readonly journeys?: ReadonlyArray<string>;
  readonly ranMs: number;
}): ReadonlyArray<readonly [string, number]> => {
  if (input.kind === "journeys" && input.journeys !== undefined && input.journeys.length > 0) {
    const shareMs =
      Math.floor(Math.max(0, input.ranMs - journeyRunBaseMs) / input.journeys.length) + 1;
    return input.journeys.map((journey) => [journeyCostKey(journey, input.cell), shareMs] as const);
  }
  const matrix =
    input.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
  const cell = matrix[input.cell % matrix.length]!;
  const fixedMs = runCostMs(input.kind, cell, { totalMs: 0, longestMs: 0 });
  const shareMs = Math.ceil(fixedMs + Math.max(0, input.ranMs - fixedMs) / input.files.length);
  return input.files.map((file) => [runCostKey(input.kind, file, input.cell), shareMs] as const);
};

export const harnessFileRecordKey = (input: {
  readonly checkKey: string;
  readonly file: string;
  readonly cell: number;
  readonly unitCacheKey: string;
}) =>
  `${admissionCachePrefix}hf-${sha256(`harness file\n${input.checkKey}\n${input.file}`).slice(0, 40)}-c${input.cell}-u${sha256(input.unitCacheKey).slice(0, 12)}`;

const harnessFileRecordPattern = /^gate-adm-v2-hf-([0-9a-f]{40})-c(\d+)-u/u;

export const isHarnessFileUnit = (cacheKey: string) =>
  /^gate-adm-v2-(tests|hosted)h-/u.test(cacheKey);

const harnessFileCredits = (finished: FinishedUnits, checkKey: string) => {
  const credits = new Map<string, { passed: number; failed: boolean }>();
  for (const [cacheKey, record] of finished) {
    const match = harnessFileRecordPattern.exec(cacheKey);
    if (match === null) continue;
    const at = `${match[1]}-c${match[2]}`;
    const before = credits.get(at) ?? { passed: 0, failed: false };
    credits.set(at, {
      passed: before.passed + (record.outcome === "passed" ? record.runs : 0),
      failed: before.failed || record.outcome === "failed",
    });
  }
  return (file: string, cell: number) =>
    credits.get(`${sha256(`harness file\n${checkKey}\n${file}`).slice(0, 40)}-c${cell}`) ?? {
      passed: 0,
      failed: false,
    };
};

export type HarnessAssignment = {
  readonly total: number;
  readonly cells: number;
  readonly runsIn: (member: string, cell: number) => number;
};

const harnessSpotOf = (kind: AdmissionKind, member: string) =>
  sha256(`harness spot\n${kind}\n${member}`);

export const harnessAssignment = (
  kind: AdmissionKind,
  members: ReadonlyArray<string>,
): HarnessAssignment => {
  const cells = (
    kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus)
  ).length;
  const spotted = [...new Set(members)]
    .map((member) => ({ member, spot: harnessSpotOf(kind, member) }))
    .toSorted((left, right) =>
      left.spot === right.spot
        ? left.member < right.member
          ? -1
          : 1
        : left.spot < right.spot
          ? -1
          : 1,
    );
  const total = spotted.length === 0 ? 0 : Math.max(harnessCheckRuns[kind], spotted.length);
  const runs = new Map<string, ReadonlyArray<number>>();
  for (const [rank, { member, spot }] of spotted.entries()) {
    const count = Math.floor(total / spotted.length) + (rank < total % spotted.length ? 1 : 0);
    const start = Number.parseInt(spot.slice(0, 12), 16) % cells;
    runs.set(
      member,
      Array.from(
        { length: cells },
        (_, cell) =>
          Math.floor(count / cells) + ((cell - start + cells) % cells < count % cells ? 1 : 0),
      ),
    );
  }
  return { total, cells, runsIn: (member, cell) => runs.get(member)?.[cell] ?? 0 };
};

export const fileHarnessPlan = (input: {
  readonly kind: AdmissionKind;
  readonly key: string;
  readonly files: ReadonlyArray<string>;
  readonly finished: FinishedUnits;
  readonly units: ReadonlyArray<AdmissionUnit>;
}): AdmissionFilePlan => {
  const credit = harnessFileCredits(input.finished, input.key);
  const assigned = harnessAssignment(input.kind, input.files);
  const cells = Array.from({ length: assigned.cells }, (_, cell) => cell).flatMap((cell) =>
    input.files.flatMap((file) => {
      const required = assigned.runsIn(file, cell);
      return required === 0 ? [] : [{ file, cell, required, ...credit(file, cell) }];
    }),
  );
  const failed = cells.filter((entry) => entry.failed);
  const unfinishable = input.units.flatMap((unit) => {
    const record = input.finished.get(unit.cacheKey);
    return record?.outcome === "unfinishable" &&
      record.runningMs >= unitBudgetOf(unit) &&
      !unit.file.includes(admissionFileSeparator)
      ? [{ cell: unit.cell, runningMs: record.runningMs, member: unit.file }]
      : [];
  });
  const done = cells.filter((entry) => !entry.failed && entry.passed >= entry.required).length;
  return {
    kind: input.kind,
    file: harnessCheckLabel(input.kind),
    key: input.key,
    units: cells.length,
    done,
    passes: {
      earned: cells.reduce((sum, entry) => sum + Math.min(entry.required, entry.passed), 0),
      required: assigned.total,
    },
    owed: cells.flatMap((entry) =>
      entry.failed || entry.passed >= entry.required
        ? []
        : [{ cell: entry.cell, passes: entry.required - entry.passed, member: entry.file }],
    ),
    failed: failed.map((entry) => `${entry.file} cell ${entry.cell}`),
    unfinishable,
    state:
      failed.length > 0
        ? "failed"
        : unfinishable.length > 0
          ? "unfinishable"
          : done === cells.length
            ? "reused"
            : "pending",
  };
};

export const harnessCheckUnits = (input: {
  readonly kind: AdmissionKind;
  readonly key: string;
  readonly files: ReadonlyArray<{ readonly file: string; readonly shape: FileShape }>;
  readonly measured?: MeasuredRunCosts;
  readonly finished?: FinishedUnits;
}): ReadonlyArray<AdmissionUnit> => {
  const matrix =
    input.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
  if (input.files.length === 0) return [];
  const files = input.files.toSorted((left, right) =>
    left.file < right.file ? -1 : left.file > right.file ? 1 : 0,
  );
  const assigned = harnessAssignment(
    input.kind,
    files.map((entry) => entry.file),
  );
  const credit = harnessFileCredits(input.finished ?? new Map(), input.key);
  const budget = admissionUnitBudgetMs[input.kind];
  const sessionMs = input.kind === "hosted" ? hostedSessionEstimateMs : 0;
  return matrix.flatMap((cell, index) => {
    const parallel = parallelismOf(input.kind, cell, admissionMachineCpus);
    const owedOf = (entry: (typeof input.files)[number]) =>
      assigned.runsIn(entry.file, index) - credit(entry.file, index).passed;
    const wavesOf = (batch: ReadonlyArray<(typeof input.files)[number]>) =>
      Math.ceil(owedOf(batch[0]!) / parallel);
    const fixedMs = runCostMs(input.kind, cell, { totalMs: 0, longestMs: 0 });
    const aloneMs = (entry: (typeof input.files)[number]) =>
      input.measured?.get(runCostKey(input.kind, entry.file, index)) ??
      runCostMs(input.kind, cell, entry.shape);
    const costOf = (batch: ReadonlyArray<(typeof input.files)[number]>) =>
      fixedMs + batch.reduce((sum, entry) => sum + Math.max(0, aloneMs(entry) - fixedMs), 0);
    const batches: Array<Array<(typeof input.files)[number]>> = [];
    const open = files
      .filter((entry) => !credit(entry.file, index).failed && owedOf(entry) > 0)
      .toSorted((left, right) => owedOf(right) - owedOf(left));
    for (const entry of open) {
      const last = batches.at(-1);
      if (
        last !== undefined &&
        owedOf(last[0]!) === owedOf(entry) &&
        wavesOf(last) * costOf(last) <= budget &&
        wavesOf(last) * costOf([...last, entry]) <= budget
      )
        last.push(entry);
      else batches.push([entry]);
    }
    let part = 0;
    return batches.flatMap((batch) => {
      const costMs = costOf(batch);
      const longer = longerBudget(budget, wavesOf(batch) * costMs);
      const unitBudget = longer.budgetMs ?? budget;
      const remaining = owedOf(batch[0]!);
      const perUnit = Math.min(remaining, Math.max(1, Math.floor(unitBudget / costMs)) * parallel);
      const members = batch.map((entry) => entry.file);
      const credited = batch.map((entry) => credit(entry.file, index).passed);
      const slices = Math.ceil(remaining / perUnit);
      return Array.from({ length: slices }, (_, slice) => {
        const runs = Math.min(perUnit, remaining - slice * perUnit);
        const sliceKey = sha256(
          JSON.stringify({
            check: input.key,
            cell: index,
            files: members,
            credited,
            remaining,
            slice,
            slices,
            from: slice * perUnit,
            runs,
          }),
        );
        const unit = {
          kind: input.kind,
          file: members.join(admissionFileSeparator),
          key: input.key,
          cell: index,
          part,
          runs,
          estimatedMs: sessionMs + Math.ceil(runs / parallel) * costMs,
          ...longer,
          cacheKey: `${admissionCachePrefix}${input.kind}h-${sliceKey.slice(0, 40)}-c${index}-p${slice}`,
        };
        part += 1;
        return unit;
      });
    });
  });
};

export const admissionCachePrefix = "gate-adm-v2-";

export const admissionCacheKey = (kind: AdmissionKind, key: string, cell: number, part: number) =>
  `${admissionCachePrefix}${kind}-${key.slice(0, 40)}-c${cell}-p${part}`;

export type FinishedUnit =
  | { readonly outcome: "passed" | "failed"; readonly runs: number }
  | { readonly outcome: "unfinishable"; readonly runningMs: number };
export type FinishedUnits = ReadonlyMap<string, FinishedUnit>;

export const finishedUnitCount = (
  unit: Pick<AdmissionUnitResult, "outcome" | "runs" | "runningMs">,
) => (unit.outcome === "unfinishable" ? `t${unit.runningMs ?? 0}` : `r${unit.runs}`);

export const finishedUnitKey = (
  cacheKey: string,
  unit: Pick<AdmissionUnitResult, "outcome" | "runs" | "runningMs">,
  commit?: string,
) =>
  `${cacheKey}--${unit.outcome}--${finishedUnitCount(unit)}${
    unit.outcome === "failed" && commit !== undefined && commit !== "" ? `--${commit}` : ""
  }`;

const outcomeRank = { passed: 0, unfinishable: 1, failed: 2 } as const;

export const parseFinishedUnitKey = (
  cacheKey: string,
):
  | {
      readonly cacheKey: string;
      readonly outcome: FinishedUnit["outcome"];
      readonly count: number;
      readonly commit: string | undefined;
    }
  | undefined => {
  const match = /^(.+)--(passed|failed|unfinishable)--([rt])(\d+)(?:--([0-9a-zA-Z_.-]+))?$/u.exec(
    cacheKey,
  );
  if (match === null) return undefined;
  return {
    cacheKey: match[1]!,
    outcome: match[2] as FinishedUnit["outcome"],
    count: Number(match[4]),
    commit: match[5],
  };
};

export const finishedUnitsOf = (
  cacheKeys: ReadonlyArray<string>,
  commit?: string,
): FinishedUnits => {
  const finished = new Map<string, FinishedUnit>();
  const scopedCommit = commit !== undefined && commit !== "" ? commit : undefined;
  for (const entry of cacheKeys) {
    const parsed = parseFinishedUnitKey(entry);
    if (parsed === undefined) continue;
    if (parsed.outcome === "failed" && scopedCommit !== undefined && parsed.commit !== scopedCommit)
      continue;
    const record: FinishedUnit =
      parsed.outcome === "unfinishable"
        ? { outcome: parsed.outcome, runningMs: parsed.count }
        : { outcome: parsed.outcome, runs: parsed.count };
    const existing = finished.get(parsed.cacheKey);
    if (existing === undefined || outcomeRank[parsed.outcome] > outcomeRank[existing.outcome])
      finished.set(parsed.cacheKey, record);
  }
  return finished;
};

export const finishedUnitsFile = "admission-finished.json";

export const admissionSampleVariable = "GATE_ADMISSION_SAMPLE";

export const admissionSampleOf = (value: string | undefined) => {
  if (value === undefined || value.trim() === "") return false;
  if (value.trim() === "one of each") return true;
  throw new Error(
    `${admissionSampleVariable} is either unset or "one of each"; it is ${JSON.stringify(value)}.`,
  );
};

export const sampleClassOf = (unit: AdmissionUnit, harness: boolean) => {
  if (harness) return `harness ${unit.kind}`;
  if (unit.kind !== "journeys") return unit.kind;
  const products = productsOfUnit(unit);
  return products.length === 0 ? "journeys local" : `journeys ${products.join("+")}`;
};

export const sampleLoadOf = (unit: AdmissionUnit) => {
  const matrix =
    unit.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
  return matrix[unit.cell % matrix.length]!.load;
};

export const admissionBudgetOf = (
  value: string | undefined,
  variable: string = admissionBudgetVariable,
  fallback: number = admissionUnitsNow + admissionUnitsLater,
): GatePlan["admissionBudget"] => {
  if (value === undefined || value.trim() === "") return { units: fallback, variable, set: false };
  const units = Number(value.trim());
  if (!Number.isInteger(units) || units < 0)
    throw new Error(
      `${variable} must be a whole number of admission units, 0 or more; it is ${JSON.stringify(value)}.`,
    );
  return { units, variable, set: true };
};

export const readFinishedUnits = (known: string | undefined, commit?: string): FinishedUnits => {
  if (known === undefined) return new Map();
  const file = join(known, finishedUnitsFile);
  if (!existsSync(file)) return new Map();
  return finishedUnitsOf(JSON.parse(readFileSync(file, "utf8")) as ReadonlyArray<string>, commit);
};

export type FileShape = { readonly totalMs: number; readonly longestMs: number };

export const runCostMs = (kind: AdmissionKind, cell: AdmissionCell, shape: FileShape) => {
  if (kind !== "journeys")
    return cell.load === "cpu-starved"
      ? 46_000 + 6 * shape.totalMs
      : Math.round(1.4 * (8_000 + shape.totalMs));
  const run = 10_000 + Math.max(shape.totalMs / cell.workers, shape.longestMs);
  return Math.round(cell.load === "cpu-starved" ? 3 * run : run);
};

export type MeasuredRunCosts = ReadonlyMap<string, number>;

export const runCostKey = (kind: AdmissionKind, file: string, cell: number) =>
  `${kind} ${file} ${cell}`;

export const readRunCosts = (known: string | undefined): MeasuredRunCosts => {
  const costs = new Map<string, number>();
  if (known === undefined) return costs;
  const file = join(known, "admission-costs.json");
  if (!existsSync(file)) return costs;
  const entries: ReadonlyArray<readonly [string, number]> = JSON.parse(readFileSync(file, "utf8"));
  for (const [key, ms] of entries) costs.set(key, ms);
  return costs;
};

export const fileCellCredit = (finished: FinishedUnits, kind: AdmissionKind, key: string) => {
  const credits = new Map<
    number,
    { passed: number; failed: boolean; unfinishableMs: number | undefined }
  >();
  const prefix = `${admissionCachePrefix}${kind}-${key.slice(0, 40)}-c`;
  for (const [cacheKey, record] of finished) {
    if (!cacheKey.startsWith(prefix)) continue;
    const match = /^(\d+)-/u.exec(cacheKey.slice(prefix.length));
    if (match === null) continue;
    const cell = Number(match[1]);
    const before = credits.get(cell) ?? { passed: 0, failed: false, unfinishableMs: undefined };
    credits.set(cell, {
      passed: before.passed + (record.outcome === "passed" ? record.runs : 0),
      failed: before.failed || record.outcome === "failed",
      unfinishableMs:
        record.outcome === "unfinishable"
          ? Math.max(before.unfinishableMs ?? 0, record.runningMs)
          : before.unfinishableMs,
    });
  }
  return (cell: number) =>
    credits.get(cell) ?? { passed: 0, failed: false, unfinishableMs: undefined };
};

export const fileRunsPerCell = (kind: AdmissionKind) =>
  Math.ceil(
    admissionRunsPerFile[kind] /
      (kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus)).length,
  );

export const fileAdmissionPlan = (input: {
  readonly kind: AdmissionKind;
  readonly file: string;
  readonly key: string;
  readonly finished: FinishedUnits;
  readonly units: ReadonlyArray<AdmissionUnit>;
}): AdmissionFilePlan => {
  const matrix =
    input.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
  const perCell = fileRunsPerCell(input.kind);
  const credit = fileCellCredit(input.finished, input.kind, input.key);
  const cells = matrix.map((_, cell) => ({ cell, ...credit(cell) }));
  const failed = cells.filter((entry) => entry.failed);
  const unfinishable = cells.flatMap((entry) =>
    !entry.failed &&
    entry.passed < perCell &&
    entry.unfinishableMs !== undefined &&
    !input.units.some((unit) => unit.cell === entry.cell)
      ? [{ cell: entry.cell, runningMs: entry.unfinishableMs }]
      : [],
  );
  const owed = cells.flatMap((entry) =>
    entry.failed || entry.passed >= perCell
      ? []
      : [{ cell: entry.cell, passes: perCell - entry.passed }],
  );
  const done = cells.filter((entry) => !entry.failed && entry.passed >= perCell).length;
  return {
    kind: input.kind,
    file: input.file,
    key: input.key,
    units: cells.length,
    done,
    passes: {
      earned: cells.reduce((sum, entry) => sum + Math.min(perCell, entry.passed), 0),
      required: perCell * cells.length,
    },
    owed,
    failed: failed.map((entry) => `cell ${entry.cell}`),
    unfinishable,
    state:
      failed.length > 0
        ? "failed"
        : unfinishable.length > 0
          ? "unfinishable"
          : done === cells.length
            ? "reused"
            : "pending",
  };
};

export const unitsOfFile = (
  kind: AdmissionKind,
  file: string,
  key: string,
  shape: FileShape,
  measured: MeasuredRunCosts = new Map(),
  starts: ProductStarts = new Map(),
  finished: FinishedUnits = new Map(),
): ReadonlyArray<AdmissionUnit> => {
  const matrix =
    kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
  const perCell = fileRunsPerCell(kind);
  const credit = fileCellCredit(finished, kind, key);
  return matrix.flatMap((cell, index) => {
    const earned = credit(index);
    if (earned.failed) return [];
    const owed = perCell - earned.passed;
    if (owed <= 0) return [];
    const unitShape = { kind, file };
    const runMs =
      measured.get(runCostKey(kind, file, index)) ??
      runCostMs(kind, cell, shape) + startMsOf(unitShape, index, starts);
    const parallel = unitParallelism(unitShape, cell, admissionMachineCpus);
    const sessionMs = unitSessionMs(unitShape);
    const longer = longerBudget(unitBudgetOf(unitShape), runMs);
    const waves = Math.max(1, Math.floor(unitBudgetOf({ ...unitShape, ...longer }) / runMs));
    if ((earned.unfinishableMs ?? 0) >= unitBudgetOf({ ...unitShape, ...longer })) return [];
    const perUnit = Math.min(owed, waves * parallel);
    const parts = Math.ceil(owed / perUnit);
    return Array.from({ length: parts }, (_, part) => {
      const runs = Math.min(perUnit, owed - part * perUnit);
      return {
        kind,
        file,
        key,
        cell: index,
        part,
        runs,
        estimatedMs: sessionMs + Math.ceil(runs / parallel) * runMs,
        ...longer,
        cacheKey: `${admissionCacheKey(kind, key, index, part)}${earned.passed === 0 ? "" : `-e${earned.passed}`}`,
      };
    });
  });
};

const remainderOf = (unit: AdmissionUnit, finished: FinishedUnits) => {
  let remaining = unit.runs;
  let cacheKey = unit.cacheKey;
  for (let continuation = 1; ; continuation += 1) {
    const record = finished.get(cacheKey);
    if (record === undefined) break;
    if (record.outcome === "failed") return { failed: true as const };
    if (record.outcome === "unfinishable") {
      if (record.runningMs < unitBudgetOf(unit)) break;
      return { failed: false as const, unit: undefined, unfinishableMs: record.runningMs };
    }
    remaining -= record.runs;
    if (remaining <= 0) return { failed: false as const, unit: undefined };
    cacheKey = `${unit.cacheKey}-k${continuation}`;
  }
  return {
    failed: false as const,
    unit:
      remaining === unit.runs
        ? unit
        : {
            ...unit,
            runs: remaining,
            cacheKey,
            estimatedMs: Math.ceil((unit.estimatedMs * remaining) / unit.runs),
          },
  };
};

export const journeyFiles: ReadonlyArray<string> = [
  ...new Set(declaredJourneys.map((journey) => journeyFileOf(journey.id))),
].toSorted();

const journeyHarnessCovers = (path: string) =>
  admissionInputs.journeys.some((input) => path === input || path.startsWith(`${input}/`));

const requireModule = createRequire(import.meta.url);

const journeysNamedAt = (root: string) =>
  journeysNamedBy(declaredJourneys, (module) => {
    try {
      return requireModule(join(root, module));
    } catch {
      return undefined;
    }
  });

export const journeySliceKeys = (input: {
  readonly root: string;
  readonly tree: string;
  readonly files: ReadonlyArray<string>;
  readonly side: "head" | "base";
  readonly journeysNamed?: ReturnType<typeof journeysNamedBy>;
}): ReadonlyMap<string, string> => {
  const paths = new Set(
    gitText(input.root, ["ls-tree", "-r", "--name-only", "--full-tree", input.tree])
      .split("\n")
      .filter((path) => path !== ""),
  );
  const texts = new Map<string, string>();
  const read = (path: string) => {
    if (!paths.has(path)) return undefined;
    const known = texts.get(path);
    if (known !== undefined) return known;
    const text = gitText(input.root, ["show", `${input.tree}:${path}`]);
    texts.set(path, text);
    return text;
  };
  const journeysNamed = input.journeysNamed ?? journeysNamedAt(input.root);
  const keys = new Map<string, string>();
  for (const file of input.files) {
    if (!paths.has(file)) continue;
    let slices: ReturnType<typeof journeySlices>;
    try {
      slices = journeySlices({
        file,
        read,
        covered: journeyHarnessCovers,
        journeysNamed,
        declarationsFrom: input.side === "base" ? "a later tree" : "this tree",
      });
    } catch (error) {
      if (input.side === "base" && error instanceof UnreadableJourneySource) continue;
      throw error;
    }
    for (const [journey, sources] of slices)
      keys.set(
        journey,
        sha256(
          JSON.stringify({
            schema: "executor-gate/journey-v2",
            journey,
            sources,
          }),
        ),
      );
  }
  return keys;
};

export type JourneySubject = {
  readonly journey: string;
  readonly file: string;
  readonly key: string;
};

export const journeyRunsPerCell = Math.ceil(
  admissionRunsPerFile.journeys / journeyAdmissionMatrix.length,
);

export const starvedJourneyFactor = 10;
const journeyRunBaseMs = 10_000;

export const journeyRecordKey = (input: {
  readonly journeyKey: string;
  readonly cell: number;
  readonly unitKey: string;
  readonly part: number;
  readonly members: number;
}) =>
  `${admissionCachePrefix}jy-${input.journeyKey.slice(0, 40)}-c${input.cell}-${input.members === 1 ? "s" : "b"}${input.unitKey.slice(0, 12)}p${input.part}`;

const journeyRecordPattern = /^gate-adm-v2-jy-([0-9a-f]{40})-c(\d+)-([sb])/u;

type JourneyCellRecord = {
  readonly passed: number;
  readonly failed: boolean;
  readonly unfinishableAloneMs: number | undefined;
  readonly unfinishableInBatch: boolean;
};

const journeyRecordsOf = (finished: FinishedUnits) => {
  const records = new Map<string, JourneyCellRecord>();
  for (const [cacheKey, record] of finished) {
    const match = journeyRecordPattern.exec(cacheKey);
    if (match === null) continue;
    const at = `${match[1]}-c${match[2]}`;
    const before = records.get(at) ?? {
      passed: 0,
      failed: false,
      unfinishableAloneMs: undefined,
      unfinishableInBatch: false,
    };
    records.set(at, {
      passed: before.passed + (record.outcome === "passed" ? record.runs : 0),
      failed: before.failed || record.outcome === "failed",
      unfinishableAloneMs:
        record.outcome === "unfinishable" && match[3] === "s"
          ? Math.max(before.unfinishableAloneMs ?? 0, record.runningMs)
          : before.unfinishableAloneMs,
      unfinishableInBatch:
        before.unfinishableInBatch || (record.outcome === "unfinishable" && match[3] === "b"),
    });
  }
  return records;
};

const unmeasuredJourneyMs = (timings: ReadonlyMap<string, number>) => {
  const slowest = new Map<JourneyPool, number>();
  for (const journey of declaredJourneys) {
    const measured = timings.get(journey.id);
    if (measured === undefined) continue;
    const pool = journeyPoolOf(journey);
    slowest.set(pool, Math.max(slowest.get(pool) ?? 0, measured));
  }
  return (journey: Journey) =>
    timings.get(journey.id) ?? slowest.get(journeyPoolOf(journey)) ?? journeyEstimateMs;
};

export const journeyCostKey = (journey: string, cell: number) =>
  runCostKey("journeys", journey, cell);

export const journeyBudgetOf = (
  shape: Pick<UnitShape, "file" | "journeys">,
  cell: number,
): number => {
  const matrixCell = journeyAdmissionMatrix[cell % journeyAdmissionMatrix.length]!;
  return unitBudgetOf({
    kind: "journeys",
    file: shape.file,
    ...(shape.journeys === undefined ? {} : { journeys: shape.journeys }),
    ...(matrixCell.load === "cpu-starved" ? { budgetMs: backlogUnitBudgetMs } : {}),
  });
};

export const journeyBatchLimit = 16;

export const admissionMatrixOf = (units: ReadonlyArray<AdmissionUnit>) =>
  JSON.stringify(
    units.map((unit) => ({
      kind: unit.kind,
      file: unit.file,
      key: unit.key,
      cell: unit.cell,
      part: unit.part,
      runs: unit.runs,
      cacheKey: unit.cacheKey,
      ...(unit.budgetMs === undefined ? {} : { budget: Math.round(unit.budgetMs / 1000) }),
      products: productsOfUnit(unit).join(" "),
      members: (unit.journeys ?? [])
        .map((member) => (member.key === "" ? member.journey : `${member.journey}=${member.key}`))
        .join(","),
    })),
  );

export type JourneyBatchItem = {
  readonly journey: string;
  readonly file: string;
  readonly key: string;
  readonly runs: number;
  readonly alone: boolean;
};

export const journeyBatchUnits = (input: {
  readonly items: ReadonlyArray<JourneyBatchItem>;
  readonly cell: number;
  readonly costs: MeasuredRunCosts;
  readonly timings: ReadonlyMap<string, number>;
  readonly starts?: ProductStarts;
  readonly unitKeyOf: (members: ReadonlyArray<JourneyBatchItem>, runs: number) => string;
}): ReadonlyArray<AdmissionUnit> => {
  const cell = journeyAdmissionMatrix[input.cell]!;
  const journeyOf = new Map(declaredJourneys.map((journey) => [journey.id, journey]));
  const estimate = unmeasuredJourneyMs(input.timings);
  const journeyMs = (id: string) =>
    input.costs.get(journeyCostKey(id, input.cell)) ??
    Math.round(
      estimate(journeyOf.get(id)!) * (cell.load === "cpu-starved" ? starvedJourneyFactor : 1),
    );
  const shapeOf = (members: ReadonlyArray<JourneyBatchItem>): UnitShape => ({
    kind: "journeys",
    file: [...new Set(members.map((member) => member.file))]
      .toSorted()
      .join(admissionFileSeparator),
    journeys: members.map((member) => ({ journey: member.journey, key: member.key })),
    ...(cell.load === "cpu-starved" ? { budgetMs: backlogUnitBudgetMs } : {}),
  });
  const runMsOf = (members: ReadonlyArray<JourneyBatchItem>) =>
    journeyRunBaseMs +
    members.reduce((sum, member) => sum + journeyMs(member.journey), 0) +
    startMsOf(shapeOf(members), input.cell, input.starts ?? new Map());
  const groups = new Map<string, Array<JourneyBatchItem>>();
  for (const item of input.items.toSorted((left, right) =>
    left.journey.localeCompare(right.journey),
  )) {
    const group = `${journeyPoolOf(journeyOf.get(item.journey)!)} ${String(item.runs).padStart(6, "0")}`;
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  const batches: Array<ReadonlyArray<JourneyBatchItem>> = [];
  const shrunk = new Map<ReadonlyArray<JourneyBatchItem>, string>();
  for (const items of [...groups.keys()].toSorted().map((group) => groups.get(group)!)) {
    let current: Array<JourneyBatchItem> = [];
    for (const item of items) {
      if (item.alone) {
        batches.push([item]);
        continue;
      }
      const next = [...current, item];
      if (
        current.length > 0 &&
        (current.length >= journeyBatchLimit ||
          runMsOf(next) > unitBudgetOf(shapeOf(next)) ||
          unitMemoryOf(shapeOf(next), cell, admissionMachineCpus)!.runsAtOnce === 0)
      ) {
        if (
          current.length < journeyBatchLimit &&
          runMsOf(next) <= unitBudgetOf(shapeOf(next)) &&
          unitMemoryOf(shapeOf(next), cell, admissionMachineCpus)!.runsAtOnce === 0
        )
          shrunk.set(
            current,
            `kept to ${current.length} journeys in cell ${input.cell} (${cell.workers} workers ${cell.load}): with ${next.length} one run would need ${Math.round(unitMemoryOf(shapeOf(next), cell, admissionMachineCpus)!.shareMb / 1024)} GB, more than the ${Math.round((admissionMachineMemoryMb - admissionMemoryReserveMb) / 1024)} GB an admission machine has after its reserve`,
          );
        batches.push(current);
        current = [item];
      } else current = next;
    }
    if (current.length > 0) batches.push(current);
  }
  return batches.flatMap((members) => {
    const shape = shapeOf(members);
    const runs = members[0]!.runs;
    const runMs = runMsOf(members);
    const parallel = unitParallelism(shape, cell, admissionMachineCpus);
    const timing = {
      parallel,
      runMs,
      startMs: startMsOf(shape, input.cell, input.starts ?? new Map()),
      oneAtATime: startsOneAtATime(shape, cell),
    };
    const perUnit = runsThatFit({ ...timing, most: runs, budgetMs: unitBudgetOf(shape) });
    const batchKey = input.unitKeyOf(members, runs);
    const parts = Math.ceil(runs / perUnit);
    return Array.from({ length: parts }, (_, part) => {
      const partRuns = Math.min(perUnit, runs - part * perUnit);
      const unitKey = sha256(
        JSON.stringify({ batch: batchKey, part, parts, from: part * perUnit, runs: partRuns }),
      );
      return {
        ...shape,
        key: unitKey,
        cell: input.cell,
        part,
        runs: partRuns,
        estimatedMs: unitSessionMs(shape) + unitWallMs({ ...timing, runs: partRuns }),
        runsAtOnce: parallel,
        ...(shrunk.has(members) ? { memoryNote: shrunk.get(members)! } : {}),
        cacheKey: admissionCacheKey("journeys", unitKey, input.cell, part),
        journeys: shape.journeys!,
      };
    });
  });
};

export const journeyAdmission = (input: {
  readonly subjects: ReadonlyArray<JourneySubject>;
  readonly finished: FinishedUnits;
  readonly costs: MeasuredRunCosts;
  readonly timings: ReadonlyMap<string, number>;
  readonly starts?: ProductStarts;
  readonly runsPerCell?: number;
  readonly requiredIn?: (subject: JourneySubject, cell: number) => number;
}) => {
  const records = journeyRecordsOf(input.finished);
  const requiredIn = input.requiredIn ?? (() => input.runsPerCell ?? journeyRunsPerCell);
  const states = input.subjects.map((subject) => {
    const cells = journeyAdmissionMatrix.flatMap((_, cell) => {
      const required = requiredIn(subject, cell);
      if (required === 0) return [];
      const budget = journeyBudgetOf(
        { file: subject.file, journeys: [{ journey: subject.journey, key: subject.key }] },
        cell,
      );
      const record = records.get(`${subject.key.slice(0, 40)}-c${cell}`);
      return [
        {
          cell,
          required,
          remaining: Math.max(0, required - (record?.passed ?? 0)),
          failed: record?.failed ?? false,
          unfinishableMs:
            record?.unfinishableAloneMs !== undefined && record.unfinishableAloneMs >= budget
              ? record.unfinishableAloneMs
              : undefined,
          alone:
            (record?.unfinishableInBatch ?? false) || record?.unfinishableAloneMs !== undefined,
        },
      ];
    });
    const failed = cells.filter((cell) => cell.failed).map((cell) => `cell ${cell.cell}`);
    const unfinishable = cells.flatMap((cell) =>
      !cell.failed && cell.unfinishableMs !== undefined
        ? [{ cell: cell.cell, runningMs: cell.unfinishableMs }]
        : [],
    );
    const open = cells.filter(
      (cell) => !cell.failed && cell.unfinishableMs === undefined && cell.remaining > 0,
    );
    const state: AdmissionFilePlan["state"] =
      failed.length > 0
        ? "failed"
        : unfinishable.length > 0
          ? "unfinishable"
          : open.length === 0
            ? "reused"
            : "pending";
    return { subject, cells, failed, unfinishable, open, state };
  });
  const units = journeyAdmissionMatrix.flatMap((_, cell) =>
    journeyBatchUnits({
      items: states
        .filter((state) => state.state === "pending")
        .flatMap((state) =>
          state.open
            .filter((open) => open.cell === cell)
            .map((open) => ({
              journey: state.subject.journey,
              file: state.subject.file,
              key: state.subject.key,
              runs: open.remaining,
              alone: open.alone,
            })),
        ),
      cell,
      costs: input.costs,
      timings: input.timings,
      ...(input.starts === undefined ? {} : { starts: input.starts }),
      unitKeyOf: (members, runs) =>
        sha256(
          JSON.stringify({
            cell,
            runs,
            members: members
              .map(
                (member) =>
                  `${member.key} ${records.get(`${member.key.slice(0, 40)}-c${cell}`)?.passed ?? 0}`,
              )
              .toSorted(),
          }),
        ),
    }),
  );
  const plans: ReadonlyArray<AdmissionFilePlan> = states.map((state) => {
    const done = state.cells.filter(
      (cell) => !cell.failed && cell.unfinishableMs === undefined && cell.remaining === 0,
    ).length;
    const mine = units.filter((unit) =>
      unit.journeys?.some((member) => member.key === state.subject.key),
    ).length;
    return {
      kind: "journeys",
      file: state.subject.file,
      journey: state.subject.journey,
      key: state.subject.key,
      units: done + (state.state === "pending" ? mine : 0),
      done,
      passes: {
        earned: state.cells.reduce((sum, cell) => sum + (cell.required - cell.remaining), 0),
        required: state.cells.reduce((sum, cell) => sum + cell.required, 0),
      },
      failed: state.failed,
      unfinishable: state.unfinishable,
      state: state.state,
    };
  });
  return {
    plans,
    cells: states.flatMap((state) =>
      state.cells.map((cell) => ({
        journey: state.subject.journey,
        cell: cell.cell,
        remaining: cell.remaining,
        settled: cell.failed || cell.unfinishableMs !== undefined,
      })),
    ),
    groups:
      units.length === 0
        ? []
        : [
            {
              kind: "journeys" as const,
              file: "journeys admitted by journey",
              key: sha256("journeys admitted by journey"),
              units,
            },
          ],
  };
};

export const harnessMemberKey = (checkKey: string, journey: string) =>
  sha256(`harness member\n${checkKey}\n${journey}`);

export const journeyHarnessCheck = (input: {
  readonly key: string;
  readonly finished: FinishedUnits;
  readonly costs: MeasuredRunCosts;
  readonly timings: ReadonlyMap<string, number>;
  readonly starts?: ProductStarts;
}) => {
  const assigned = harnessAssignment(
    "journeys",
    declaredJourneys.map((journey) => journey.id),
  );
  const admitted = journeyAdmission({
    subjects: declaredJourneys.map((journey) => ({
      journey: journey.id,
      file: journeyFileOf(journey.id),
      key: harnessMemberKey(input.key, journey.id),
    })),
    finished: input.finished,
    costs: input.costs,
    timings: input.timings,
    ...(input.starts === undefined ? {} : { starts: input.starts }),
    requiredIn: (subject, cell) => assigned.runsIn(subject.journey, cell),
  });
  const plans = admitted.plans;
  const plan: AdmissionFilePlan = {
    kind: "journeys",
    file: harnessCheckLabel("journeys"),
    key: input.key,
    units: admitted.cells.length,
    done: admitted.cells.filter((cell) => !cell.settled && cell.remaining === 0).length,
    passes: {
      earned: plans.reduce((sum, entry) => sum + (entry.passes?.earned ?? 0), 0),
      required: plans.reduce((sum, entry) => sum + (entry.passes?.required ?? 0), 0),
    },
    owed: admitted.cells.flatMap((cell) =>
      cell.settled || cell.remaining === 0
        ? []
        : [{ cell: cell.cell, passes: cell.remaining, member: cell.journey }],
    ),
    failed: plans.flatMap((entry) => entry.failed.map((cell) => `${entry.journey} ${cell}`)),
    unfinishable: plans.flatMap((entry) =>
      entry.unfinishable.map((cell) => ({ ...cell, member: entry.journey! })),
    ),
    state: plans.some((entry) => entry.state === "failed")
      ? "failed"
      : plans.some((entry) => entry.state === "unfinishable")
        ? "unfinishable"
        : plans.every((entry) => entry.state === "reused")
          ? "reused"
          : "pending",
  };
  return { units: admitted.groups.flatMap((group) => group.units), plan };
};

export const scheduleAdmission = (
  files: ReadonlyArray<{
    readonly kind: AdmissionKind;
    readonly file: string;
    readonly key: string;
    readonly units: ReadonlyArray<AdmissionUnit>;
  }>,
  finished: FinishedUnits,
  budget: number = admissionUnitsNow + admissionUnitsLater,
  awaited = true,
  sample = false,
) => {
  const remainders = files.map((entry) =>
    entry.units.map((unit) => ({ unit, left: remainderOf(unit, finished) })),
  );
  const plans: Array<AdmissionFilePlan> = files.map((entry, index) => {
    const mine = remainders[index]!;
    const failed = mine
      .filter((entry) => entry.left.failed)
      .map((entry) => `cell ${entry.unit.cell} part ${entry.unit.part}`);
    const unfinishable = mine.flatMap((entry) =>
      !entry.left.failed &&
      "unfinishableMs" in entry.left &&
      entry.left.unfinishableMs !== undefined
        ? [{ cell: entry.unit.cell, runningMs: entry.left.unfinishableMs }]
        : [],
    );
    const done = mine.filter(
      (entry) =>
        !entry.left.failed && entry.left.unit === undefined && !("unfinishableMs" in entry.left),
    ).length;
    const earned = mine.reduce(
      (sum, entry) =>
        sum +
        (entry.left.failed || "unfinishableMs" in entry.left
          ? 0
          : entry.unit.runs - (entry.left.unit?.runs ?? 0)),
      0,
    );
    return {
      kind: entry.kind,
      file: entry.file,
      key: entry.key,
      units: entry.units.length,
      done,
      passes: {
        earned,
        required: entry.units.reduce((sum, unit) => sum + unit.runs, 0),
      },
      failed,
      unfinishable,
      state:
        failed.length > 0
          ? "failed"
          : unfinishable.length > 0
            ? "unfinishable"
            : done === entry.units.length
              ? "reused"
              : "pending",
    };
  });
  const pending = remainders
    .filter(
      (_, index) =>
        plans[index]!.state === "pending" ||
        (plans[index]!.state === "unfinishable" &&
          files[index]!.file.startsWith(harnessCheckPrefix)),
    )
    .map((mine) =>
      mine.flatMap((entry) =>
        !entry.left.failed && entry.left.unit !== undefined ? [entry.left.unit] : [],
      ),
    )
    .toSorted((left, right) => left.length - right.length)
    .flat();
  const awaitable = (unit: AdmissionUnit) =>
    isAwaitable(unit) && unit.budgetMs === undefined && unit.estimatedMs <= unitBudgetOf(unit);
  const harnessKeys = new Set(
    files
      .filter((entry) => entry.file.startsWith(harnessCheckPrefix))
      .flatMap((entry) => entry.units.map((unit) => unit.cacheKey)),
  );
  const ofHarnessCheck = (unit: AdmissionUnit) =>
    harnessKeys.has(unit.cacheKey.replace(/-k\d+$/u, ""));
  if (sample) {
    const chosen = new Map<string, AdmissionUnit>();
    for (const unit of pending) {
      const slot = `${sampleClassOf(unit, ofHarnessCheck(unit))} ${sampleLoadOf(unit)}`;
      if (!chosen.has(slot)) chosen.set(slot, unit);
    }
    const plannedMemoryOf = (unit: AdmissionUnit) => {
      const memory = unitMemoryOf(
        unit,
        journeyAdmissionMatrix[unit.cell % journeyAdmissionMatrix.length]!,
        admissionMachineCpus,
      );
      return memory === undefined ? 0 : memory.shareMb * Math.max(1, memory.runsAtOnce);
    };
    const heaviest = pending
      .filter((unit) => unit.kind === "journeys")
      .toSorted((left, right) => plannedMemoryOf(right) - plannedMemoryOf(left))[0];
    if (heaviest !== undefined) chosen.set("journeys most memory at once", heaviest);
    const picked = [...new Set(chosen.values())];
    const now = awaited ? picked.filter(awaitable).slice(0, admissionUnitsNow) : [];
    const later = picked.filter((unit) => !now.includes(unit)).slice(0, admissionUnitsLater);
    return {
      plans,
      units: { now, later, deferred: pending.length - now.length - later.length },
    };
  }
  const fits = pending.filter(awaitable);
  const nowCount = awaited ? Math.min(admissionUnitsNow, Math.max(0, budget)) : 0;
  const now = fits.slice(0, nowCount);
  const rest = pending.filter((unit) => !now.includes(unit));
  const laterCount = Math.min(
    admissionUnitsLater,
    Math.max(0, awaited ? budget - now.length : budget),
  );
  const budgeted = rest.slice(0, laterCount);
  const harness = rest
    .slice(laterCount)
    .filter(ofHarnessCheck)
    .slice(0, Math.max(0, admissionUnitsLater - budgeted.length));
  const later = [...budgeted, ...harness];
  return {
    plans,
    units: {
      now,
      later,
      deferred: rest.length - later.length,
    },
  };
};

export const testTimesFile = "test-times.json";

export const readTestFileTimes = (known: string | undefined) => {
  if (known === undefined) return new Map<string, number>();
  const file = join(known, testTimesFile);
  if (!existsSync(file)) return new Map<string, number>();
  return new Map<string, number>(
    JSON.parse(readFileSync(file, "utf8")) as ReadonlyArray<[string, number]>,
  );
};

const isAncestor = (root: string, ancestor: string, descendant: string) => {
  try {
    gitText(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
};

export const runScopeOf = (kind: RunKind | "local") =>
  kind === "mainline"
    ? {
        admission: false,
        sides: ["after"] as ReadonlyArray<JourneySide>,
      }
    : { admission: true, sides: ["after", "before"] as ReadonlyArray<JourneySide> };

export const journeyStepsOf = (journeys: {
  readonly shards: ReadonlyArray<{ readonly index: number }>;
  readonly sides: ReadonlyArray<JourneySide>;
}) =>
  journeys.shards.flatMap((shard) => journeys.sides.map((side) => ({ side, shard: shard.index })));

export const makePlan = (input: {
  readonly root: string;
  readonly commits: Commits;
  readonly kind: RunKind | "local";
  readonly known: string | undefined;
  readonly finished: FinishedUnits;
  readonly platform: AdmissionPlatform;
  readonly budget: GatePlan["admissionBudget"];
  readonly plannedAtMs?: number;
}): GatePlan => {
  const { root, commits } = input;
  const scope = runScopeOf(input.kind);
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
    contract: attribution,
    journeys: declaredJourneys,
  });
  const tree = gitText(root, ["rev-parse", `${commits.tested}^{tree}`]).trim();
  const journeyHarnessKey = harnessKeyOf({
    root,
    tree,
    platform: input.platform,
    kind: "journeys",
  });
  const shards = shardJourneys(
    journeyEstimates(planned, readJourneyTimings(input.known), readBaseJourneyTimings(input.known)),
    machineCostsOf(readMachineHistory(input.known), journeyHarnessKey),
    scope.sides,
    shardLimits,
    input.plannedAtMs,
  );
  const added = changes.filter((change) => change.status === "A" || change.status === "M");
  const changedTests = added
    .map((change) => change.path)
    .filter((path) => isSuiteTestFile(path))
    .toSorted();
  const changedHosted = changedTests.filter((path) => hostedTestPattern.test(path));
  const testTimes = readTestFileTimes(input.known);
  const runCosts = readRunCosts(input.known);
  const starts = readProductStarts(input.known);
  const journeyTimes = readJourneyTimings(input.known);
  const shapeOf = (kind: "tests" | "hosted", file: string): FileShape => {
    const totalMs =
      (testTimes.get(file) ?? admissionDefaultFileMs[kind]) +
      (kind === "tests" ? admissionTestFileSetupMs : 0);
    return { totalMs, longestMs: totalMs };
  };
  const baseTree = gitText(root, ["rev-parse", `${commits.base}^{tree}`]).trim();
  const headPaths = gitText(root, ["ls-tree", "-r", "--name-only", tree])
    .split("\n")
    .filter((path) => path !== "");
  const filesOfKind = (kind: "tests" | "hosted") =>
    headPaths.filter(
      (path) => isSuiteTestFile(path) && (kind === "hosted") === hostedTestPattern.test(path),
    );
  const reearning = input.kind === "scheduled";
  const selected: ReadonlyArray<{ readonly kind: "tests" | "hosted"; readonly file: string }> =
    !scope.admission
      ? []
      : reearning
        ? (["tests", "hosted"] as const).flatMap((kind) =>
            filesOfKind(kind).map((file) => ({ kind, file })),
          )
        : [
            ...changedTests
              .filter((file) => !changedHosted.includes(file))
              .map((file) => ({ kind: "tests" as const, file })),
            ...changedHosted.map((file) => ({ kind: "hosted" as const, file })),
          ];
  const admissionFiles = selected.map((entry) => {
    const key = admissionKeyOf({
      root,
      tree,
      platform: input.platform,
      kind: entry.kind,
      files: [entry.file],
    });
    const units = unitsOfFile(
      entry.kind,
      entry.file,
      key,
      shapeOf(entry.kind, entry.file),
      runCosts,
      new Map(),
      input.finished,
    );
    return {
      ...entry,
      key,
      units,
      plan: fileAdmissionPlan({
        kind: entry.kind,
        file: entry.file,
        key,
        finished: input.finished,
        units,
      }),
    };
  });
  const headSlices = journeySliceKeys({ root, tree, files: journeyFiles, side: "head" });
  const baseSlices = reearning
    ? undefined
    : journeySliceKeys({ root, tree: baseTree, files: journeyFiles, side: "base" });
  const subjects: ReadonlyArray<JourneySubject> = declaredJourneys.flatMap((journey) => {
    if (!scope.admission) return [];
    const file = journeyFileOf(journey.id);
    const slice = headSlices.get(journey.id);
    if (slice === undefined) return [];
    if (baseSlices !== undefined && baseSlices.get(journey.id) === slice) return [];
    return [{ journey: journey.id, file, key: sha256(`${slice}\n${journeyHarnessKey}`) }];
  });
  const byJourney = journeyAdmission({
    subjects,
    finished: input.finished,
    costs: runCosts,
    timings: journeyTimes,
    starts,
  });
  const harnessJourneyPlans: Array<AdmissionFilePlan> = [];
  const harnessFilePlans: Array<AdmissionFilePlan> = [];
  const harnessChecks = (
    reearning || !scope.admission ? [] : (["tests", "hosted", "journeys"] as const)
  ).flatMap(
    (
      kind,
    ): ReadonlyArray<{
      readonly kind: AdmissionKind;
      readonly file: string;
      readonly key: string;
      readonly units: ReadonlyArray<AdmissionUnit>;
    }> => {
      const before = harnessKeyOf({ root, tree: baseTree, platform: input.platform, kind });
      const after = harnessKeyOf({ root, tree, platform: input.platform, kind });
      if (before === after) return [];
      const key = harnessCheckKeyOf({ kind, base: before, head: after });
      if (kind === "journeys") {
        const check = journeyHarnessCheck({
          key,
          finished: input.finished,
          costs: runCosts,
          timings: journeyTimes,
          starts,
        });
        harnessJourneyPlans.push(check.plan);
        return check.units.length === 0
          ? []
          : [{ kind, file: harnessCheckLabel(kind), key, units: check.units }];
      }
      const files = filesOfKind(kind);
      const units = harnessCheckUnits({
        kind,
        key,
        files: files.map((file) => ({ file, shape: shapeOf(kind, file) })),
        measured: runCosts,
        finished: input.finished,
      });
      harnessFilePlans.push(fileHarnessPlan({ kind, key, files, finished: input.finished, units }));
      return units.length === 0 ? [] : [{ kind, file: harnessCheckLabel(kind), key, units }];
    },
  );
  const scheduled = scheduleAdmission(
    [...harnessChecks, ...admissionFiles, ...byJourney.groups],
    input.finished,
    input.budget.units,
    !reearning,
    input.budget.sample === true,
  );
  const grouped = new Set([
    ...byJourney.groups.map((group) => group.key),
    ...harnessJourneyPlans.map((plan) => plan.key),
    ...harnessFilePlans.map((plan) => plan.key),
    ...admissionFiles.map((entry) => entry.key),
  ]);
  const admissionPlans = [
    ...harnessJourneyPlans,
    ...harnessFilePlans,
    ...admissionFiles.map((entry) => entry.plan),
    ...scheduled.plans.filter((plan) => !grouped.has(plan.key)),
    ...byJourney.plans,
  ];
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
    journeys: {
      considered: declaredJourneys.length,
      sharedReasons: shared,
      planned,
      notAffected,
      shards,
      sides: scope.sides,
      harnessKey: journeyHarnessKey,
      unattributedContract: attribution.unattributed,
      overlays: baseOverlaysFor({
        overlays: journeyBaseOverlays,
        journeysPlanned: planned.length > 0,
        baseHas: (commit) => isAncestor(root, commit, commits.base),
      }),
    },
    admission: admissionPlans,
    admissionUnits: scheduled.units,
    admissionBudget: input.budget,
  };
};
