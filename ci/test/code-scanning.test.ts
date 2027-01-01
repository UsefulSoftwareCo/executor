import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Config, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";
import declarations from "./code-scanning.verifies.ts";

const scripts = fileURLToPath(new URL("../src/implementation/code-scanning/", import.meta.url));
const PullRequest = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99_999 }));
const scanning = "repos/owner/name/code-scanning";
const typescript = "/language:javascript-typescript";
const go = "/language:go";

const gitHubStandIn = `#!/usr/bin/env bash
filter=.
for ((i = 1; i <= $#; i++)); do [ "\${!i}" = --jq ] && { next=$((i + 1)); filter=\${!next}; }; done
case "$*" in
  *"/alerts?"*"ref=refs/heads/main"*) answer=main ;;
  *"/alerts?"*"ref=refs/pull/$NUMBER/merge"*) answer=here; touch "$GITHUB/read" ;;
  *"/sarifs/upload"*)
    asked=$(($(cat "$GITHUB/asked" 2>/dev/null || echo 0) + 1)); echo "$asked" > "$GITHUB/asked"
    answer=status-$asked; [ -e "$GITHUB/$answer" ] || answer=status-last ;;
  *"/analyses?sarif_id=upload"*) answer=filed ;;
  *"/analyses?"*"ref=refs/pull/$NUMBER/merge"*)
    answer=scans; [ -e "$GITHUB/read" ] && [ -e "$GITHUB/scans-after" ] && answer=scans-after ;;
  *"/commits/$BEFORE/check-runs?"*) answer=before ;;
  *) echo "unexpected request: $*" >&2; exit 9 ;;
esac
[ -e "$GITHUB/$answer" ] || { echo "HTTP 403" >&2; exit 1; }
if [ "$filter" = . ]; then
  cat "$GITHUB/$answer"
  case "$*" in *--paginate*) [ ! -e "$GITHUB/$answer-page-2" ] || cat "$GITHUB/$answer-page-2" ;; esac
else jq -r "$filter" "$GITHUB/$answer"; fi
`;

const run = (options: {
  readonly script: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
  readonly before?: string;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "code-scanning-" });
      const at = (name: string) => path.join(root, name);
      for (const directory of ["bin", "github", "change"]) yield* fs.makeDirectory(at(directory));
      yield* fs.writeFileString(at("bin/gh"), gitHubStandIn, { mode: 0o755 });
      yield* fs.writeFileString(at("bin/sleep"), "#!/usr/bin/env bash\n", { mode: 0o755 });
      for (const [name, answer] of Object.entries(options.answers))
        yield* fs.writeFileString(at(`github/${name}`), answer);
      const child = yield* processes.spawn(
        ChildProcess.make(
          "bash",
          ["-c", `set -e\n${options.before ?? ""}\nexec bash "$1"`, "-", scripts + options.script],
          {
            cwd: at("change"),
            env: {
              PATH: `${at("bin")}:${yield* Config.String("PATH")}`,
              HOME: root,
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_CONFIG_NOSYSTEM: "1",
              GITHUB: at("github"),
              GITHUB_OUTPUT: at("output"),
              GITHUB_STEP_SUMMARY: at("summary"),
              RUNNER_TEMP: root,
              SCANNING: scanning,
              ...options.env,
            },
            extendEnv: false,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const output = (yield* fs.exists(at("output"))) ? yield* fs.readFileString(at("output")) : "";
      return { code: Number(code), log: `${stdout}\n${stderr}`, output };
    }),
  ).pipe(Effect.provide(NodeServices.layer));

interface Problem {
  readonly number?: number;
  readonly level?: string | null;
  readonly severity?: string;
  readonly category?: string | null;
  readonly file?: string;
}

const list = (...problems: ReadonlyArray<Problem>) =>
  JSON.stringify(
    problems.map(({ number = 9, level = "high", severity = "warning", category, file }) => ({
      number,
      rule: { id: "js/sample", severity, security_severity_level: level },
      html_url: `https://example.com/${number}`,
      most_recent_instance: {
        category: category === undefined ? typescript : category,
        location: { path: file ?? "a.ts", start_line: 6 },
      },
    })),
  );

const scan = (upload: string, ref: string, category = typescript) => ({
  sarif_id: upload,
  ref,
  category,
});

const status = (...each: ReadonlyArray<string>) =>
  Object.fromEntries(
    each.map((state, index) => [
      index === each.length - 1 ? "status-last" : `status-${index + 1}`,
      JSON.stringify({ processing_status: state }),
    ]),
  );

type Answers = Readonly<Record<string, string | undefined>>;

const judge = (number: number, answers: Answers, upload = "upload") => {
  const ref = `refs/pull/${number}/merge`;
  const all: Answers = {
    ...status("complete"),
    filed: JSON.stringify([scan("upload", ref)]),
    scans: JSON.stringify([scan("upload", ref), scan("older", ref)]),
    here: "[]",
    main: "[]",
    ...answers,
  };
  return run({
    script: "new-problems.sh",
    answers: Object.fromEntries(
      Object.entries(all).flatMap(([name, answer]) =>
        answer === undefined ? [] : [[name, answer] as const],
      ),
    ),
    env: { NUMBER: String(number), CATEGORY: typescript, UPLOAD: upload },
  });
};

const each = <A, E, R>(
  cases: Readonly<Record<string, Effect.Effect<A, E, R>>>,
  verify: (name: string, result: A) => void,
) =>
  Effect.forEach(
    Object.entries(cases),
    ([name, effect]) => effect.pipe(Effect.map((result) => verify(name, result))),
    { concurrency: 4, discard: true },
  );

const every = 'languages=["javascript-typescript","actions","c-cpp","go","rust"]\n';
const typescriptOnly = 'languages=["javascript-typescript"]\n';

const repositoryWithChange = (edit: string) => `
git init --quiet --initial-branch=change
git config user.name sample; git config user.email sample@example.com
git config uploadpack.allowAnySHA1InWant true; git remote add origin "$PWD"
echo 1 | tee a.ts package.json go.mod lib.rs > /dev/null
git add --all; git commit --quiet --message before
if [ "$BEFORE" = previous ]; then export BEFORE=$(git rev-parse HEAD); fi
${edit}
git add --all; git commit --quiet --message change
`;
const write = (file: string) => `mkdir -p "$(dirname '${file}')"; echo 2 > '${file}'`;

const choose = (
  number: number,
  edit: string,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly before?: string;
  } = {},
) =>
  run({
    script: "languages.sh",
    before: repositoryWithChange(edit),
    answers: options.before === undefined ? {} : { before: options.before },
    env: {
      EVENT: "pull_request",
      ACTION: "opened",
      BASE_REF: "main",
      BEFORE: "",
      NUMBER: String(number),
      COMMITS: "repos/owner/name/commits",
      ...options.env,
    },
  });

const push = { EVENT: "push", ACTION: "", BASE_REF: "", NUMBER: "" };

tests(declarations, {
  "a-new-serious-problem-is-red": property(
    { number: PullRequest },
    ({ number }) =>
      Effect.gen(function* () {
        yield* each(
          {
            "a high one": judge(number, { here: list({}) }),
            "a critical one": judge(number, { here: list({ level: "critical" }) }),
            "an error without a security level": judge(number, {
              here: list({ level: null, severity: "error" }),
            }),
            "one beside one that main has": judge(number, {
              here: list({ number: 8 }, {}),
              main: list({ number: 8 }),
            }),
            "one on the second page": judge(number, {
              here: list({ number: 8, level: "medium" }),
              "here-page-2": list({}),
            }),
            "one without a language": judge(number, { here: list({ category: null }) }),
            "one in a file whose name breaks the line": judge(number, {
              here: list({ file: "a\n::warning::b%0A" }),
            }),
          },
          (name, { code, log }) => {
            expect(code, name).toBe(1);
            expect(log, name).toContain("::error title=New CodeQL problem::");
            expect(log, name).toContain("https://example.com/9");
            expect(log.match(/^::/gmu), name).toHaveLength(1);
          },
        );
        yield* each(
          {
            "nothing open": judge(number, {}),
            "a medium one": judge(number, { here: list({ level: "medium" }) }),
            "one on the second page of main's too": judge(number, {
              here: list({}),
              main: list({ number: 8 }),
              "main-page-2": list({}),
            }),
            "a high one that main has": judge(number, { here: list({}), main: list({}) }),
            "one of another language": judge(number, { here: list({ category: go }) }),
          },
          (name, { code, log }) => expect({ code, log }, name).toMatchObject({ code: 0 }),
        );
      }),
    { runs: 2 },
  ),
  "an-unconfirmed-scan-is-red": property(
    { number: PullRequest },
    ({ number }) =>
      Effect.gen(function* () {
        const ref = `refs/pull/${number}/merge`;
        const scans = (...all: ReadonlyArray<ReturnType<typeof scan>>) => JSON.stringify(all);
        yield* each(
          {
            "never processed": judge(number, status("pending")),
            "processing failed": judge(number, status("failed")),
            "status unreadable": judge(number, { "status-last": undefined }),
            "no upload named": judge(number, {}, ""),
            "not filed": judge(number, { filed: "[]" }),
            "filed under another language": judge(number, {
              filed: scans(scan("upload", ref, go)),
            }),
            "filed under another pull request": judge(number, {
              filed: scans(scan("upload", `refs/pull/${number}1/merge`)),
            }),
            "a newer scan": judge(number, {
              scans: scans(scan("newer", ref), scan("upload", ref)),
            }),
            "replaced while the problems are read": judge(number, {
              "scans-after": scans(scan("newer", ref), scan("upload", ref)),
            }),
            "scans unreadable": judge(number, { scans: undefined }),
            "its problems unreadable": judge(number, { here: undefined }),
            "main's problems unreadable": judge(number, { main: undefined }),
            "an empty answer": judge(number, { here: "" }),
            "an error in place of a list": judge(number, { here: '{"message":"no"}' }),
          },
          (name, { code, log }) => {
            expect(code, name).not.toBe(0);
            expect(log, name).not.toContain("No new problem");
          },
        );
        yield* each(
          {
            "processed after a while": judge(number, status("pending", "pending", "complete")),
            "a newer scan of another language": judge(number, {
              scans: scans(scan("newer", ref, go), scan("upload", ref)),
            }),
          },
          (name, { code, log }) => expect({ code, log }, name).toMatchObject({ code: 0 }),
        );
      }),
    { runs: 2 },
  ),
  "only-an-unread-change-leaves-languages-out": property(
    { number: PullRequest },
    ({ number }) =>
      Effect.gen(function* () {
        const read = [
          "lib.inc",
          "lib.H",
          "main.go",
          "start.S",
          "Makefile",
          "build.sh",
          "build",
          "go.work",
          "Cargo.lock",
          "CMakeLists.txt",
          "vendor/modules.txt",
          "rust-project.json",
          ".rust-project.json",
          "action.yml",
          ".github/x.json",
          ".cargo/config.toml",
          "x.ts/lib.rs",
          "bun.lock/lib.rs",
          "deep/er/main.go",
        ];
        yield* each(
          {
            ...Object.fromEntries(read.map((file) => [file, choose(number, write(file))])),
            "a file beside TypeScript": choose(number, `${write("a.ts")}\n${write("main.go")}`),
            "a deleted go.mod": choose(number, "rm go.mod"),
            "a Rust file renamed to text": choose(number, "git mv lib.rs lib.txt"),
            "a pull request into another branch": choose(number, write("a.ts"), {
              env: { BASE_REF: "other" },
            }),
            "the weekly run": choose(number, write("a.ts"), {
              env: { ...push, EVENT: "schedule" },
            }),
            "a push after an unknown commit": choose(number, write("a.ts"), {
              env: { ...push, BEFORE: "0".repeat(40) },
            }),
          },
          (name, { code, output }) =>
            expect({ code, output }, name).toEqual({ code: 0, output: every }),
        );
        yield* each(
          {
            TypeScript: choose(number, write("a.ts")),
            "a text snapshot and package.json": choose(
              number,
              `${write("test/x.txt")}\n${write("package.json")}`,
            ),
            "a push of TypeScript": choose(number, write("a.ts"), {
              env: { ...push, BEFORE: "previous" },
            }),
          },
          (name, { code, output }) =>
            expect({ code, output }, name).toEqual({ code: 0, output: typescriptOnly }),
        );
      }),
    { runs: 1 },
  ),
  "a-language-scanned-before-is-scanned-again": property(
    { number: PullRequest },
    ({ number }) =>
      Effect.gen(function* () {
        const checks = (
          ...all: ReadonlyArray<readonly [name: string, conclusion: string | null]>
        ) => ({
          total_count: all.length,
          check_runs: all.map(([name, conclusion]) => ({ name, conclusion })),
        });
        const chosen = ["Languages to scan", "success"] as const;
        const scanned = ["Analyze (javascript-typescript)", "success"] as const;
        const other = ["CodeQL", "neutral"] as const;
        const typescriptAlone = checks(other, scanned, chosen);
        const after = (before: unknown, edit = write("a.ts")) =>
          choose(number, edit, {
            env: { ACTION: "synchronize", BEFORE: "0".repeat(40) },
            ...(before === undefined
              ? {}
              : { before: typeof before === "string" ? before : JSON.stringify(before) }),
          });
        yield* each(
          {
            "Go was scanned": after(checks(chosen, scanned, ["Analyze (go)", "success"])),
            "Go's scan was cancelled": after(
              checks(chosen, scanned, ["Analyze (go)", "cancelled"]),
            ),
            "cancelled before it chose": after(checks(["Languages to scan", "cancelled"])),
            "cancelled before it scanned": after(checks(chosen)),
            "cancelled before its scans had names": after(
              checks(chosen, ["Analyze (${{ matrix.language }})", "cancelled"]),
            ),
            "one of two choices cancelled": after(
              checks(chosen, scanned, ["Languages to scan", "cancelled"]),
            ),
            "never scanned, as with a conflict": after(checks()),
            "decided by the workflow before this rule": after(
              checks(["What to scan", "success"], scanned),
            ),
            "scanned by GitHub's own setup": after(checks(scanned, other)),
            "more checks than one page holds": after({ ...typescriptAlone, total_count: 101 }),
            "checks unreadable": after(undefined),
            "an empty answer": after(""),
            "an empty object": after({}),
            "an error in place of checks": after({ message: "no" }),
            "a reopened pull request": choose(number, write("a.ts"), {
              env: { ACTION: "reopened" },
            }),
            "a Go change after TypeScript alone": after(typescriptAlone, write("main.go")),
          },
          (name, { code, output }) =>
            expect({ code, output }, name).toEqual({ code: 0, output: every }),
        );
        yield* each(
          {
            "a new pull request": choose(number, write("a.ts")),
            "TypeScript alone was scanned": after(typescriptAlone),
            "TypeScript's scan was cancelled": after(
              checks(chosen, ["Analyze (javascript-typescript)", "cancelled"]),
            ),
          },
          (name, { code, output }) =>
            expect({ code, output }, name).toEqual({ code: 0, output: typescriptOnly }),
        );
      }),
    { runs: 2 },
  ),
});
