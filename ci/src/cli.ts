import { spawn } from "node:child_process";
import { join } from "node:path";

type Tool = {
  readonly summary: string;
  readonly runtime?: "bun";
  readonly directory?: string;
};

export const tools = {
  gate: { summary: "Run the pull request gate's groups, journeys, admission and verdict." },
  "gate-plan": {
    summary: "Plan what the gate runs for a change. Needs no installed package.",
  },
  install: {
    summary:
      "bun install --frozen-lockfile, trying again only on network errors. Needs no package.",
  },
  proof: { summary: "Build, publish and summarise a pull request's proof." },
  cloud: {
    summary: "Build, plan, deploy, probe, roll back and record Executor Cloud.",
    runtime: "bun",
    directory: "apps/hosted/cloud",
  },
  release: { summary: "Release Executor: decide, finish, publish and record." },
  products: { summary: "Build Executor's release products, reusing stored ones." },
  verify: { summary: "Verify a release on each platform and collect its proof." },
  preview: { summary: "Private previews of this checkout on the tailnet." },
  review: { summary: "Render a review page for a change from its evidence." },
  scoreboard: { summary: "The CI scoreboard: requirements against recorded runs." },
  verdict: {
    summary: "Wait for the gate's verdict on a commit and print what failed, cheaply on GitHub.",
  },
  "scoreboard-file": {
    summary: "File this run's own record with the scoreboard's store. Needs no installed package.",
  },
  "scoreboard-import": {
    summary: "One-off: import runs measured before the scoreboard existed.",
  },
} as const satisfies Readonly<Record<string, Tool>>;

export type ToolName = keyof typeof tools;

const root = join(import.meta.dirname, "..", "..");

const isTool = (name: string): name is ToolName => Object.hasOwn(tools, name);

const help = () => {
  const width = Math.max(...Object.keys(tools).map((name) => name.length));
  return [
    "bun run ci <command> [arguments]",
    "",
    "The CI, release and preview tools of executor-next. Each command's own flags:",
    "bun run ci <command> --help. Checks run with bun run check, tests with bun run test.",
    "",
    ...Object.entries(tools).map(([name, tool]) => `  ${name.padEnd(width)}  ${tool.summary}`),
    "",
  ].join("\n");
};

const [name, ...rest] = process.argv.slice(2);
if (name === undefined || name === "--help" || name === "-h" || name === "help") {
  process.stdout.write(help());
  process.exit(0);
}
if (!isTool(name)) {
  process.stderr.write(`bun run ci: no command ${JSON.stringify(name)}.\n\n${help()}`);
  process.exit(2);
}
const tool: Tool = tools[name];
const child = spawn(
  tool.runtime === "bun" ? "bun" : process.execPath,
  [join(root, "ci", "src", "commands", `${name}.ts`), ...rest],
  { cwd: join(root, tool.directory ?? ""), stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  if (signal !== null) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
