import { readFileSync } from "node:fs";
import { basename } from "node:path";

const usage = `bun run ci scoreboard-file --kind <kind> --file <record> [--name <name>] [--store <origin>]

File this run's own record with the scoreboard's store: one record from a JSON file, or one per line
from a JSON lines file. Run it as a pipeline's last step, from a GitHub Actions job allowed
id-token: write. It names each record after this run and attempt, and the store refuses a record
that does not describe this run, or that this workflow and ref may not file. Loads with no
installed package.
`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(usage);
  process.exit(0);
}

const flag = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const fail = (message: string): never => {
  process.stderr.write(`scoreboard-file: ${message}\n`);
  process.exit(1);
};

const environment = (name: string) =>
  process.env[name] ?? fail(`${name} is not set; run this in a GitHub Actions job`);

const kind = flag("kind") ?? fail("--kind is required");
const file = flag("file") ?? fail("--file is required");
const name = flag("name") ?? kind;
const store = flag("store") ?? "https://proof.executor.engineering";
if (!/^[a-z0-9-]{1,40}$/u.test(name))
  fail(`--name ${name} must be lowercase letters, digits and dashes`);

const run = environment("GITHUB_RUN_ID");
const attempt = environment("GITHUB_RUN_ATTEMPT");
const ref = environment("GITHUB_REF");
const runUrl = `${environment("GITHUB_SERVER_URL")}/${environment("GITHUB_REPOSITORY")}/actions/runs/${run}/attempts/${attempt}`;

const text = readFileSync(file, "utf8");
const lines = file.endsWith(".jsonl")
  ? text.split("\n").filter((line) => line.trim() !== "")
  : [text];
if (lines.length === 0) {
  process.stdout.write(`scoreboard-file: ${file} holds no records; nothing to file.\n`);
  process.exit(0);
}

const requestUrl = new URL(environment("ACTIONS_ID_TOKEN_REQUEST_URL"));
requestUrl.searchParams.set("audience", store);
const tokenResponse = await fetch(requestUrl, {
  headers: { authorization: `Bearer ${environment("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}` },
});
if (!tokenResponse.ok)
  fail(`GitHub refused an OIDC token (${tokenResponse.status}); the job needs id-token: write`);
const answered: unknown = await tokenResponse.json();
const token =
  typeof answered === "object" && answered !== null && "value" in answered
    ? answered.value
    : undefined;
if (typeof token !== "string") fail("GitHub's OIDC answer held no token");

let refused = 0;
for (const [index, line] of lines.entries()) {
  const id = `run-${run}-${attempt}-${name}${lines.length === 1 ? "" : `-${index + 1}`}`;
  let body: unknown;
  try {
    body = JSON.parse(line);
  } catch {
    fail(`${file}${lines.length === 1 ? "" : ` line ${index + 1}`} is not JSON`);
  }
  const record = {
    schema: "executor-scoreboard-source/v1",
    kind,
    id,
    origin: { file: `${basename(file)} from ${runUrl}`, imported: "no" },
    ref,
    addedAt: new Date().toISOString(),
    body,
  };
  const response = await fetch(`${store}/api/scoreboard/sources/${kind}/${id}.json`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(record),
  });
  const answer = await response.text();
  if (response.status === 201) process.stdout.write(`scoreboard-file: filed ${kind}/${id}\n`);
  else if (response.status === 409)
    process.stdout.write(`scoreboard-file: ${kind}/${id} was already filed\n`);
  else {
    refused++;
    process.stderr.write(
      `scoreboard-file: the store refused ${kind}/${id} (${response.status}): ${answer}\n`,
    );
  }
}
if (refused > 0) process.exit(1);
