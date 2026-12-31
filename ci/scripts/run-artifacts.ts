import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  artifactsToDownload,
  missingArtifactsFile,
  stillToFetch,
  transientStatus,
  type RunArtifact,
} from "../src/implementation/gate/run-artifacts.ts";

const { values } = parseArgs({
  options: {
    pattern: { type: "string", multiple: true },
    exclude: { type: "string", multiple: true },
    out: { type: "string" },
    single: { type: "boolean", default: false },
  },
});
const fail = (message: string): never => {
  process.stderr.write(`run-artifacts: ${message}\n`);
  process.exit(1);
};
const required = (name: string) =>
  process.env[name] ?? fail(`${name} is not set; run this in a GitHub Actions job`);
const out = values.out ?? fail("--out is required");
const patterns = values.pattern ?? fail("--pattern is required");
const api = required("GITHUB_API_URL");
const repository = required("GITHUB_REPOSITORY");
const run = required("GITHUB_RUN_ID");
const token = required("GITHUB_TOKEN");
const headers = {
  accept: "application/vnd.github+json",
  authorization: `Bearer ${token}`,
  "user-agent": "executor-gate",
};
const attempts = 4;

const answerOrProblem = async (
  url: string,
  what: string,
): Promise<{ readonly response: Response } | { readonly problem: string }> => {
  for (let attempt = 1; ; attempt += 1) {
    let networkError: string | undefined;
    const response = await fetch(url, { headers }).catch((error: unknown) => {
      networkError = String(error);
      return undefined;
    });
    if (response !== undefined && response.ok) return { response };
    if (response !== undefined && !transientStatus(response.status))
      return { problem: `${what}: GitHub answered ${response.status}: ${await response.text()}` };
    if (attempt >= attempts)
      return {
        problem:
          response === undefined
            ? `${what}: the network failed ${attempts} times; the last: ${networkError}`
            : `${what}: GitHub answered ${response.status} ${attempts} times`,
      };
    process.stdout.write(
      `run-artifacts: ${what}: GitHub answered ${response?.status ?? "with a network error"}, which is transient; asking again (${attempt} of ${attempts})\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
};

const answer = async (url: string, what: string) => {
  const got = await answerOrProblem(url, what);
  return "response" in got ? got.response : fail(got.problem);
};

const listed: Array<RunArtifact> = [];
for (let page = 1; ; page += 1) {
  const body = (await (
    await answer(
      `${api}/repos/${repository}/actions/runs/${run}/artifacts?per_page=100&page=${page}`,
      "listing this run's artifacts",
    )
  ).json()) as { readonly total_count: number; readonly artifacts: ReadonlyArray<RunArtifact> };
  listed.push(...body.artifacts);
  if (listed.length >= body.total_count || body.artifacts.length === 0) break;
}
const chosen = artifactsToDownload(listed, { patterns, excluded: values.exclude ?? [] });
if (values.single && chosen.length !== 1)
  fail(
    `${patterns.join(", ")} names ${chosen.length} artifacts in this run (${chosen.map((artifact) => artifact.name).join(", ") || "none"}); one was expected`,
  );
const scratch = mkdtempSync(join(tmpdir(), "run-artifacts-"));
const failed: Array<{ readonly name: string; readonly problem: string }> = [];
const downloadedMarker = ".downloaded";
const one = async (artifact: RunArtifact) => {
  const what = `downloading ${artifact.name} (id ${artifact.id}, made ${artifact.created_at})`;
  const target = values.single ? out : join(out, artifact.name);
  const marker = join(target, downloadedMarker);
  const got = await answerOrProblem(
    `${api}/repos/${repository}/actions/artifacts/${artifact.id}/zip`,
    what,
  );
  if ("problem" in got) {
    failed.push({ name: artifact.name, problem: got.problem });
    return;
  }
  const zip = join(scratch, `${artifact.id}.zip`);
  writeFileSync(zip, Buffer.from(await got.response.arrayBuffer()));
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  try {
    execFileSync("unzip", ["-q", "-o", zip, "-d", target], { stdio: "inherit" });
    writeFileSync(marker, String(artifact.id));
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    failed.push({
      name: artifact.name,
      problem: `${artifact.name}: unzip failed: ${String(error)}`,
    });
  }
  rmSync(zip, { force: true });
};
const markerOf = (name: string) => {
  const marker = join(values.single ? out : join(out, name), downloadedMarker);
  return existsSync(marker) ? readFileSync(marker, "utf8") : undefined;
};
const queue = [...stillToFetch(chosen, markerOf)];
const skipped = chosen.length - queue.length;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (queue.length > 0) await one(queue.shift()!);
  }),
);
rmSync(scratch, { recursive: true, force: true });
process.stdout.write(
  `run-artifacts: ${chosen.length} artifact(s) matching ${patterns.join(", ")}${values.exclude === undefined ? "" : ` and not ${values.exclude.join(", ")}`}, the newest of each name, into ${out}: ${chosen.map((artifact) => `${artifact.name} (${artifact.created_at})`).join(", ")}\n`,
);
const missingFile = join(out, missingArtifactsFile);
if (failed.length > 0) {
  mkdirSync(out, { recursive: true });
  writeFileSync(missingFile, `${failed.map((entry) => entry.name).join("\n")}\n`);
  fail(
    `${failed.length} of ${chosen.length} artifact(s) could not be downloaded, each after its own retries; the rest are in ${out}${skipped > 0 ? ` (${skipped} were already there from an earlier pass)` : ""}, and their names are in ${missingFile}: ${failed.map((entry) => entry.problem).join("; ")}`,
  );
}
rmSync(missingFile, { force: true });
