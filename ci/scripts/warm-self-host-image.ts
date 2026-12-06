import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { buildSelfHostImage } from "../../lab/src/implementation/self-host.ts";

const { values } = parseArgs({
  options: {
    side: { type: "string" },
    plan: { type: "string" },
    log: { type: "string" },
    scratch: { type: "string" },
  },
});
const fail = (message: string): never => {
  process.stderr.write(`warm self-host image: ${message}\n`);
  process.exit(1);
};
if (values.side !== "after" && values.side !== "before")
  fail(
    "Usage: node ci/scripts/warm-self-host-image.ts --side after|before --plan <plan.json> --log <file> --scratch <directory>\n  Builds the self-host image this machine's journeys will build, so their build finds every step already done.",
  );
const log = values.log ?? fail("--log <file> is required");
const root = join(import.meta.dirname, "..", "..");

const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; input?: string },
) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    input: options.input,
    encoding: "utf8",
    maxBuffer: 2 ** 31,
  });
  if (result.status !== 0)
    fail(
      `${command} ${args.join(" ")} exited ${result.status}: ${String(result.stderr).slice(-2000)}`,
    );
  return String(result.stdout);
};

const baseCheckout = () => {
  const plan = JSON.parse(readFileSync(values.plan ?? fail("--plan is required"), "utf8")) as {
    readonly commits: { readonly base: string };
    readonly journeys: { readonly overlays: ReadonlyArray<string> };
  };
  const checkout = join(values.scratch ?? fail("--scratch is required"), "checkout");
  rmSync(checkout, { recursive: true, force: true });
  mkdirSync(checkout, { recursive: true });
  const archive = spawnSync("git", ["-C", root, "archive", "--format=tar", plan.commits.base], {
    maxBuffer: 2 ** 31,
  });
  if (archive.status !== 0) fail(`git archive ${plan.commits.base} failed`);
  const unpacked = spawnSync("tar", ["-x", "-C", checkout], { input: archive.stdout });
  if (unpacked.status !== 0) fail("tar could not unpack the base");
  for (const overlay of plan.journeys.overlays)
    run("git", ["apply", "-p1", "-"], {
      cwd: checkout,
      input: `${run("git", ["-C", root, "format-patch", "-1", "--stdout", overlay], { cwd: root })}\n`,
    });
  return checkout;
};

const checkout = values.side === "after" ? root : baseCheckout();
const built = await Effect.runPromise(
  buildSelfHostImage({
    checkout,
    logFile: log,
    tag: `executor-lab-selfhost:warm-${values.side}`,
  }).pipe(Effect.provide(NodeServices.layer)),
);
process.stdout.write(
  `warm self-host image: ${values.side} side built from ${checkout} in ${built.seconds} s, given ${built.given.length === 0 ? "no stages" : built.given.join(", ")}, packages ${built.packagesGiven ? "from the cache" : "from the registry"}\n`,
);
