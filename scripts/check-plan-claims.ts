import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type Target =
  | { readonly status: "scheduled" }
  | { readonly status: "not-applicable" | "not-run"; readonly reason: string };
type Plan = Readonly<
  Record<string, { readonly targets: Readonly<Record<"local" | "self-host" | "cloud", Target>> }>
>;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const planUrl = pathToFileURL(join(root, "e2e", "test-plan.ts")).href;
const specs = new Set(readdirSync(join(root, "e2e", "tests")));

const environments: ReadonlyArray<Readonly<Record<string, string>>> = [
  {},
  { EXECUTOR_APPS_PLATFORM: "true" },
  {
    EXECUTOR_APPS_PLATFORM: "true",
    EXECUTOR_APPS_VENDOR_ASSETS_HIDDEN_FOR_TEST: "true",
    EXECUTOR_APPS_STORE_GRACE_FOR_TEST_MS: "10000",
    EXECUTOR_APPS_STORE_LISTING_FOR_TEST: "true",
    EXECUTOR_APPS_DEPLOYS_PER_HOUR_FOR_TEST: "1000",
  },
  { EXECUTOR_APPS_PLATFORM: "true", EXECUTOR_APPS_DEPLOYS_PER_HOUR_FOR_TEST: "1" },
  { EXECUTOR_APPS_PLATFORM: "true", EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS: "15000" },
  { EXECUTOR_APPS_PLATFORM: "true", EXECUTOR_APPS_ABORT_CALL_FOR_TEST: "before-begin" },
  { EXECUTOR_APPS_PLATFORM: "true", EXECUTOR_APPS_ABORT_CALL_FOR_TEST: "after-begin" },
];

const plans: Array<Plan> = [];
for (const [index, environment] of environments.entries()) {
  const saved = new Map(Object.keys(environment).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(environment)) process.env[name] = value;
  const loaded = (await import(`${planUrl}?environment=${index}`)) as { readonly scenarios: Plan };
  plans.push(loaded.scenarios);
  for (const [name, value] of saved)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

const base = plans[0];
if (base === undefined) throw new Error("the plan did not load");
const keys = Object.keys(base);
const platforms = ["local", "self-host", "cloud"] as const;

const runsSomewhere = (key: string, platform: (typeof platforms)[number]) =>
  plans.some((plan) => plan[key]?.targets[platform].status === "scheduled");

const named = (reason: string) => {
  const found = new Set<string>();
  for (const token of reason.match(/\b[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*\*?/gu) ?? []) {
    if (token.endsWith("*") || keys.includes(token)) found.add(token);
  }
  for (const match of reason.matchAll(
    /\b(?:scenarios?|twins?)(?: of [^:]+)?:\s*([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\*?)/gu,
  ))
    if (match[1] !== undefined) found.add(match[1]);
  return [...found];
};

const mentioned = (reason: string) =>
  platforms.filter((platform) =>
    platform === "local"
      ? /\bon local\b|\blocal Executor\b/iu.test(reason)
      : platform === "self-host"
        ? /\bon self-host\b/iu.test(reason)
        : /\bon (?:Executor )?Cloud\b/iu.test(reason),
  );

const problems: Array<string> = [];
for (const key of keys) {
  for (const platform of platforms) {
    const reasons = new Set<string>();
    for (const plan of plans) {
      const target = plan[key]?.targets[platform];
      if (target !== undefined && target.status !== "scheduled") reasons.add(target.reason);
    }
    for (const reason of reasons) {
      for (const name of named(reason)) {
        if (name.endsWith("*")) {
          const prefix = name.slice(0, -1);
          const matching = keys.filter((other) => other.startsWith(prefix));
          if (!matching.some((other) => runsSomewhere(other, platform)))
            problems.push(
              `${key} → ${platform}: "${name}" names no scenario that runs on ${platform}`,
            );
        } else if (!keys.includes(name)) {
          problems.push(`${key} → ${platform}: "${name}" is not a scenario in the plan`);
        } else if (
          name !== key &&
          !runsSomewhere(name, platform) &&
          !mentioned(reason).some((other) => runsSomewhere(name, other))
        ) {
          problems.push(`${key} → ${platform}: "${name}" does not run on ${platform}`);
        }
      }
      for (const file of reason.match(/[\w.-]+\.spec\.ts/gu) ?? [])
        if (!specs.has(file))
          problems.push(`${key} → ${platform}: "${file}" is not a file in e2e/tests`);
    }
  }
}

if (problems.length > 0) {
  console.error(
    `The test plan claims coverage it does not have. A reason that names a scenario must name one that exists and runs on that platform, and a spec file it names must exist:\n${problems.map((problem) => `  ${problem}`).join("\n")}`,
  );
  process.exit(1);
}
console.log(`Every scenario and spec file the plan's reasons name exists and runs where they say.`);
