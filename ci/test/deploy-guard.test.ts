import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import {
  Clock,
  ConfigProvider,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  type Scope,
} from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientResponse,
  type HttpClientRequest,
} from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { DeployRecord, type DeployRequest } from "../src/contracts/deploy.ts";
import { hashDirectory } from "../src/implementation/bundles.ts";
import { deploy, deployGoingOn } from "../src/implementation/deploy.ts";
import { descends } from "../src/implementation/github.ts";
import { git } from "../src/implementation/proof-git.ts";
import { rollback } from "../src/implementation/rollback.ts";
import declarations from "./deploy-guard.verifies.ts";

const stage = "example";
const unknown = "1".repeat(40);
const indexKey = "records/index.json";
const identity = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  // external: the gate sets this to 1, and Git then reads no file contents from the test's own origin.
  GIT_NO_LAZY_FETCH: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

const Comparison = Schema.Literals(["ahead", "behind", "identical", "diverged"]);
const reasons = {
  "limit used up":
    "returned 403: GitHub's request limit is used up until 2027-01-01T02:28:00.000Z)",
  "limit without an end": "returned 403: GitHub's request limit is used up)",
  "too many at once": "returned 403: GitHub's request limit is used up)",
  "told to wait":
    "returned 429: GitHub's request limit is used up, and it asks to wait 60 seconds)",
  "told to wait a moment":
    "returned 429: GitHub's request limit is used up, and it asks to wait 5 seconds)",
  "told to wait past the next try":
    "returned 429: GitHub's request limit is used up, and it asks to wait 10 seconds)",
  "limit used up, told to wait a moment":
    "returned 403: GitHub's request limit is used up until 2027-01-01T02:28:00.000Z)",
  "no end to the answer": "returned 403)",
  forbidden: "returned 403)",
  silent: "the comparison took longer than 30 seconds)",
  dropped: "failed)",
  "404": "returned 404)",
  "502": "returned 502)",
  unreadable: "returned an unexpected body)",
};
const Failure = Schema.Literals([
  "limit used up",
  "limit without an end",
  "too many at once",
  "told to wait",
  "told to wait a moment",
  "told to wait past the next try",
  "limit used up, told to wait a moment",
  "no end to the answer",
  "forbidden",
  "silent",
  "dropped",
  "404",
  "502",
  "unreadable",
]);
const askedToStayAway: ReadonlySet<string> = new Set([
  "limit used up",
  "limit without an end",
  "too many at once",
  "told to wait",
  "told to wait past the next try",
  "limit used up, told to wait a moment",
]);
type GithubAnswer = typeof Comparison.Type | typeof Failure.Type;

const waiting = () => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = () => done();
  });
  return { promise, resolve };
};

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: "deploy-guard-" });
  const origin = path.join(parent, "origin");
  yield* fs.makeDirectory(origin);
  yield* git(origin, ["init", "--quiet", "--initial-branch=main"], identity);
  yield* git(origin, ["config", "uploadpack.allowFilter", "true"]);
  yield* git(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  const commit = (files: Readonly<Record<string, string>> = {}) =>
    Effect.gen(function* () {
      for (const [name, text] of Object.entries(files))
        yield* fs.writeFileString(path.join(origin, name), text);
      yield* git(origin, ["add", "--all"]);
      yield* git(origin, ["commit", "--quiet", "--allow-empty", "--message=change"], identity);
      return (yield* git(origin, ["rev-parse", "HEAD"])).trim();
    });
  const clone = (at: string, ...options: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const checkout = path.join(yield* fs.makeTempDirectoryScoped({ directory: parent }), "job");
      yield* git(
        parent,
        ["clone", "--quiet", "--no-checkout", ...options, `file://${origin}`, checkout],
        identity,
      );
      yield* git(checkout, ["checkout", "--quiet", "--detach", at], identity);
      return checkout;
    });
  return { parent, origin, commit, clone };
});

const inRepository = <A, E>(
  body: (
    repo: Effect.Success<typeof repository>,
  ) => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
) => repository.pipe(Effect.flatMap(body), Effect.scoped, Effect.provide(NodeServices.layer));

const record = (commit: string, minute: number): DeployRecord => ({
  format: 2,
  stage,
  commit,
  tree: commit,
  outcome: "serving",
  landedAt: null,
  startedAt: `2027-01-01T00:0${minute}:00.000Z`,
  servingAt: null,
  finishedAt: `2027-01-01T00:0${minute}:00.000Z`,
  bundles: null,
  phases: [],
  site: { hash: "" },
  workers: { Example: { hash: "", release: commit, script: stage, version: commit } },
  alchemy: null,
  probe: null,
  objects: null,
  failure: null,
  rollbackOf: null,
  supersededBy: null,
  runUrl: null,
});

type GitFault =
  | "missing"
  | "failing"
  | "branch unreadable"
  | "branch silent"
  | "tip never arrives"
  | "branch read late"
  | "tip fetched late"
  | "tip not fetched";

const cloud = (
  checkout: string,
  options: {
    readonly live?: ReadonlyArray<string>;
    readonly github?: GithubAnswer;
    readonly githubFailures?: number;
    readonly git?: GitFault;
    readonly waits?: boolean;
    readonly pushed?: string;
    readonly programs?: boolean;
  } = {},
) => {
  const live = options.live ?? [];
  const stored = new Map(
    live.map((commit, minute) => [commit, JSON.stringify(record(commit, minute))]),
  );
  stored.set(
    indexKey,
    JSON.stringify(
      live.map((commit, minute) => ({
        key: commit,
        commit,
        outcome: "serving",
        startedAt: record(commit, minute).startedAt,
      })),
    ),
  );
  const world = {
    github: options.github,
    active: live.at(-1) ?? "",
    compared: Array.of<string>(),
    written: Array.of<DeployRecord>(),
    ran: Array.of<string>(),
    waits: 0,
    unanswered: waiting(),
  };
  const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
    request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
  const http = HttpClient.make((request, url) => {
    const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            typeof body === "string" || body instanceof ReadableStream
              ? body
              : JSON.stringify(body),
            { status, headers },
          ),
        ),
      );
    const comparison = /\/compare\/(.+)$/u.exec(url.pathname)?.[1];
    if (url.hostname === "github.invalid" && comparison !== undefined) {
      world.compared.push(comparison);
      if (world.compared.length > (options.githubFailures ?? Infinity))
        return answer({ status: "ahead" });
      if (world.github === "404" || world.github === "502") return answer("", Number(world.github));
      if (world.github === "forbidden") return answer({ message: "Not accessible" }, 403);
      if (world.github === "limit used up")
        return answer({ message: "API rate limit exceeded for installation ID 1." }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Date.parse("2027-01-01T02:28:00Z") / 1000),
        });
      if (world.github === "too many at once")
        return answer({ message: "You have exceeded a secondary rate limit." }, 403, {
          "x-ratelimit-remaining": "4000",
        });
      if (world.github === "limit without an end")
        return answer("", 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "9999999999999",
        });
      if (world.github === "told to wait") return answer("", 429, { "retry-after": "60" });
      if (world.github === "told to wait a moment") return answer("", 429, { "retry-after": "5" });
      if (world.github === "told to wait past the next try")
        return answer("", 429, { "retry-after": "10" });
      if (world.github === "limit used up, told to wait a moment")
        return answer("", 403, {
          "retry-after": "5",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Date.parse("2027-01-01T02:28:00Z") / 1000),
        });
      if (world.github === "no end to the answer") {
        world.unanswered.resolve();
        return answer(new ReadableStream(), 403);
      }
      if (world.github === "silent") {
        world.unanswered.resolve();
        return Effect.never;
      }
      if (world.github === "unreadable") return answer("not JSON");
      if (world.github !== undefined && world.github !== "dropped")
        return answer({ status: world.github });
    }
    if (url.hostname === "github.invalid")
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "reset" }),
        }),
      );
    if (url.hostname === "example.invalid")
      return answer({ workers: { Example: { release: world.active, version: world.active } } });
    const key = decodeURIComponent(/\/objects\/(.+)$/u.exec(url.pathname)?.[1] ?? "");
    if (key !== "" && request.method === "GET")
      return answer(stored.get(key) ?? "", stored.has(key) ? 200 : 404);
    if (key !== "" && request.method === "PUT") {
      stored.set(key, bodyOf(request));
      if (key !== indexKey)
        world.written.push(
          Schema.decodeUnknownSync(Schema.fromJsonString(DeployRecord))(bodyOf(request)),
        );
      return answer("");
    }
    if (request.method === "POST")
      world.active = /"version_id":"([a-f0-9]{40})"/u.exec(bodyOf(request))?.[1] ?? "";
    const versions = [{ version_id: world.active, percentage: 100 }];
    return answer({ result: { deployments: [{ id: "", created_on: "", versions }] } });
  });
  const processes = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, (real) =>
      ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("A deploy pipes no commands");
        const start = (program: string, args: ReadonlyArray<string>) =>
          real.spawn(
            ChildProcess.make(program, args, {
              ...command.options,
              cwd: checkout,
              env: { ...command.options.env, ...identity },
            }),
          );
        const args = command.args.map(String);
        if (command.command !== "git") {
          world.ran.push(
            options.programs === true
              ? [command.command, ...args].join(" ")
              : (command.command.split("/").at(-1) ?? ""),
          );
          if (options.programs === true)
            return command.command === "node" ? start("node", args) : start("true", []);
          world.active = unknown;
          return start("false", []);
        }
        if (options.git === "missing") return start("git-is-not-installed", args);
        if (options.git === "failing") return start("false", []);
        if (
          (options.git === "branch silent" && args[0] === "ls-remote") ||
          (options.git === "tip never arrives" && args[0] === "fetch")
        )
          return start("sleep", ["600"]);
        if (options.git === "branch unreadable" && args[0] === "ls-remote")
          return start("git", ["ls-remote", "/nowhere"]);
        if (options.git === "branch read late" && args[0] === "ls-remote" && world.waits < 2)
          return start("git", ["ls-remote", "origin", "refs/tags/before"]);
        if (
          args[0] === "fetch" &&
          (options.git === "tip not fetched" ||
            (options.git === "tip fetched late" && world.waits < 2))
        )
          return start("git", ["fetch", "/nowhere"]);
        return start("git", args);
      }),
    ),
  );
  const services = Layer.mergeAll(
    processes,
    Layer.succeed(HttpClient.HttpClient, http),
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        GITHUB_TOKEN: "unused",
        GITHUB_REPOSITORY: "example/example",
        GITHUB_API_URL: "https://github.invalid",
        GITHUB_REF: options.pushed === undefined ? "refs/heads/other" : "refs/heads/main",
        GITHUB_SHA: options.pushed ?? "",
        CLOUDFLARE_ACCOUNT_ID: "unused",
        CLOUDFLARE_API_TOKEN: "unused",
        BETTER_AUTH_URL: "https://example.invalid",
      }),
    ),
  );
  const withoutWaiting = Effect.updateService(Clock.Clock, (clock): Clock.Clock => ({
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => {
      if (options.waits !== true) return clock.sleep(duration);
      const fault = { 60: "branch silent", 120: "tip never arrives" }[Duration.toSeconds(duration)];
      if (fault !== undefined) return options.git === fault ? Effect.void : clock.sleep(duration);
      const limit = { 30: "silent", 10: "no end to the answer" }[Duration.toSeconds(duration)];
      if (limit !== undefined && world.github !== limit) return clock.sleep(duration);
      if (limit !== undefined)
        return Effect.promise(() => world.unanswered.promise).pipe(
          Effect.andThen(
            Effect.sync(() => {
              world.unanswered = waiting();
            }),
          ),
        );
      return Effect.sync(() => {
        world.waits += 1;
      });
    },
  }));
  const bundles = `${checkout}/no-bundles`;
  const step = (request: DeployRequest, tip?: string) =>
    deployGoingOn(request, (next, at) => Effect.succeed({ next, at })).pipe(
      Effect.provide(
        ConfigProvider.layerAdd(
          ConfigProvider.fromUnknown(tip === undefined ? {} : { EXECUTOR_DEPLOY_TIP: tip }),
          { asPrimary: true },
        ),
      ),
    );
  const deployInThisProgram = (request: DeployRequest) =>
    Effect.gen(function* () {
      const first = yield* step(request);
      if (!("next" in first)) return first;
      const second = yield* step(first.next, first.at);
      if (!("next" in second)) return second;
      return yield* Effect.die("The branch moved on twice");
    });
  const run = (request: Partial<DeployRequest> = {}) =>
    deployInThisProgram({
      stage,
      branch: "main",
      bundles,
      artifactRun: true,
      githubOutage: false,
      landedAt: null,
      recordFile: null,
      ...request,
    }).pipe(
      Effect.result,
      Effect.map((result) => {
        if (Result.isSuccess(result)) return result.success.outcome;
        const { _tag, message } = result.failure;
        if (_tag !== "DeployRefused" && message.includes(bundles)) return "went on";
        return `${_tag}: ${message}`;
      }),
      withoutWaiting,
      Effect.provide(services),
    );
  const head = Effect.map(git(checkout, ["rev-parse", "HEAD"]), (text) => text.trim());
  const nothingChanged = () => {
    expect(world.written).toEqual([]);
    expect(world.ran).toEqual([]);
    expect(world.active).toBe(live.at(-1) ?? "");
  };
  return { world, services, run, head, nothingChanged };
};

const refusedBackwards = (live: string, commit: string, unread = "") =>
  `DeployRefused: ${stage} serves ${live}, which ${commit} does not contain, so nothing was deployed: a deploy never moves a stage backwards. To serve an older version, use \`bun run ci cloud rollback --stage ${stage}\`. If ${live} was never merged or its branch was rewritten, first roll back to a version that ${commit} contains, with \`--to <commit>\`, then run this deploy again; a stage that never served one needs a new name.${unread}`;

tests(declarations, {
  "full-history-answers": property(
    {
      parents: Schema.Array(
        Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))).check(
          Schema.isMaxLength(2),
        ),
      ).check(Schema.isBetweenLength(4, 4)),
      contents: Schema.Boolean,
    },
    ({ parents, contents }, { reached }) =>
      inRepository(({ parent, origin, commit, clone }) =>
        Effect.gen(function* () {
          const commits = [yield* commit()];
          const contained = [new Set([0])];
          for (const picked of parents) {
            const at = commits.length;
            const from = [...new Set(picked.filter((index) => index < at))];
            const made = yield* git(
              origin,
              [
                "commit-tree",
                "HEAD^{tree}",
                `-m${at}`,
                ...from.flatMap((index) => ["-p", commits[index]!]),
              ],
              identity,
            );
            commits.push(made.trim());
            contained.push(new Set([at, ...from.flatMap((index) => [...contained[index]!])]));
            yield* git(origin, ["update-ref", `refs/heads/commit-${at}`, made.trim()]);
          }
          const checkout = yield* clone(commits[0]!, ...(contents ? [] : ["--filter=blob:none"]));
          yield* git(checkout, ["remote", "set-url", "origin", `${parent}/gone`]);
          reached(contents ? "a full clone" : "a clone without file contents");
          const { services, world } = cloud(checkout);
          for (const [older, from] of commits.entries())
            for (const [newer, to] of commits.entries()) {
              const forward = contained[newer]!.has(older);
              reached(forward ? "forward" : contained[older]!.has(newer) ? "backward" : "diverged");
              expect(yield* descends(from, to).pipe(Effect.provide(services))).toBe(forward);
            }
          expect(world.compared).toEqual([]);
        }),
      ),
    {
      runs: 8,
      mustReach: [
        "a full clone",
        "a clone without file contents",
        "forward",
        "backward",
        "diverged",
      ],
    },
  ),
  "unsure-asks-github": property(
    {
      problem: Schema.Literals([
        "older unknown",
        "newer unknown",
        "shallow",
        "commit lost",
        "Git missing",
        "Git failing",
      ]),
      contents: Schema.Boolean,
      github: Comparison,
    },
    ({ problem, contents, github }, { reached }) =>
      inRepository(({ origin, commit, clone }) =>
        Effect.gen(function* () {
          reached(problem);
          reached(github);
          const first = yield* commit();
          const lost = yield* commit();
          const last = yield* commit();
          const older = problem === "older unknown" ? unknown : first;
          const newer = problem === "newer unknown" ? unknown : last;
          const filter = contents ? [] : ["--filter=blob:none"];
          const checkout =
            problem === "commit lost"
              ? origin
              : yield* clone(last, ...filter, ...(problem === "shallow" ? ["--depth=1"] : []));
          if (problem === "shallow")
            yield* git(checkout, ["fetch", "--quiet", "--depth=1", "origin", first]);
          if (problem === "commit lost") {
            const fs = yield* FileSystem.FileSystem;
            yield* fs.remove(`${origin}/.git/objects/${lost.slice(0, 2)}/${lost.slice(2)}`);
          }
          const { services, world } = cloud(checkout, {
            github,
            ...(problem === "Git missing" ? { git: "missing" } : {}),
            ...(problem === "Git failing" ? { git: "failing" } : {}),
          });
          expect(yield* descends(older, newer).pipe(Effect.provide(services))).toBe(
            github === "ahead" || github === "identical",
          );
          expect(world.compared).toEqual([`${older}...${newer}`]);
        }),
      ),
    {
      runs: 24,
      mustReach: [
        "older unknown",
        "newer unknown",
        "shallow",
        "commit lost",
        "Git missing",
        "Git failing",
        ...Comparison.literals,
      ],
    },
  ),
  "refuses-when-nobody-can-tell": property(
    {
      about: Schema.Literals(["the live commit", "the branch's tip"]),
      github: Failure,
      wayOn: Schema.Literals(["the third try", "GitHub answers", "a rollback"]),
    },
    ({ about, github, wayOn }, { reached }) =>
      inRepository(({ commit, clone }) =>
        Effect.gen(function* () {
          const once = askedToStayAway.has(github);
          const answers = wayOn === "the third try" && !once;
          reached(about);
          reached(once ? "asked once" : "asked three times");
          reached(answers || wayOn !== "the third try" ? wayOn : "GitHub answers");
          const older = yield* commit();
          const live = about === "the live commit" ? unknown : older;
          const own = yield* commit();
          const checkout = yield* clone(own);
          const tip = about === "the live commit" ? own : yield* commit();
          const { world, services, run, head, nothingChanged } = cloud(checkout, {
            live: [older, live],
            github,
            waits: true,
            ...(answers ? { githubFailures: 2 } : {}),
          });
          const said = yield* run();
          const asked = about === "the live commit" ? `${live}...${own}` : `${own}...${tip}`;
          expect(world.compared).toEqual(once ? [asked] : [asked, asked, asked]);
          expect(world.waits).toBe(once ? 0 : 2);
          if (answers) {
            expect(said).toBe("went on");
            expect(yield* head).toBe(tip);
            return;
          }
          expect(said).toContain(
            about === "the live commit"
              ? `DeployRefused: Could not tell whether ${own} contains ${live}: `
              : `DeployRefused: Could not tell whether ${tip} contains ${own}: `,
          );
          expect(said).toContain(`and GitHub did not say${once ? "" : " in 3 tries"} (`);
          expect(said).toContain(reasons[github]);
          expect(said).toContain("Nothing was deployed");
          expect(said).toContain("Run this deploy again.");
          nothingChanged();
          if (about === "the live commit" && wayOn === "a rollback") {
            expect(said).toContain(`\`bun run ci cloud rollback --stage ${stage} --to <commit>\``);
            yield* rollback({ stage, to: older }).pipe(Effect.provide(services));
          } else world.github = "ahead";
          expect(yield* run()).toBe("went on");
          expect(yield* head).toBe(tip);
        }),
      ),
    {
      runs: 24,
      regressions: Object.fromEntries(
        Failure.literals.map((github, n) => [
          github,
          {
            about: n % 2 === 0 ? ("the live commit" as const) : ("the branch's tip" as const),
            github,
            wayOn: n % 4 < 2 ? ("GitHub answers" as const) : ("a rollback" as const),
          },
        ]),
      ),
      mustReach: [
        "the live commit",
        "the branch's tip",
        "asked once",
        "asked three times",
        "the third try",
        "GitHub answers",
        "a rollback",
      ],
    },
  ),
  "never-backwards": property(
    {
      live: Schema.Literals(["older", "newer", "diverged"]),
      branch: Schema.Literals(["at its tip", "moved on", "unreadable"]),
      contents: Schema.Boolean,
      artifactRun: Schema.Boolean,
    },
    ({ live, branch, contents, artifactRun }, { reached }) =>
      inRepository(({ origin, commit, clone }) =>
        Effect.gen(function* () {
          const older = yield* commit();
          yield* git(origin, ["checkout", "--quiet", "-b", "side"]);
          const diverged = yield* commit({ side: "" });
          yield* git(origin, ["checkout", "--quiet", "main"]);
          const own = yield* commit({ main: "" });
          const newer = live === "newer" ? yield* commit() : own;
          const tip = branch === "moved on" ? yield* commit() : newer;
          const serving = { older, newer, diverged }[live];
          const checkout = yield* clone(own, ...(contents ? [] : ["--filter=blob:none"]));
          const { world, services, run, head, nothingChanged } = cloud(checkout, {
            live: [older, serving],
            ...(branch === "unreadable"
              ? { git: contents ? "branch unreadable" : "branch silent", waits: true }
              : {}),
            ...(artifactRun ? { pushed: own } : {}),
          });
          reached(`${live}, ${branch}`);
          if (branch === "unreadable")
            reached(contents ? "refused at once" : "silent for a minute");
          const said = yield* run({ artifactRun });
          expect(world.active).toBe(serving);
          expect(world.ran).toEqual([]);
          if (branch !== "unreadable" && tip !== own) {
            const judged = artifactRun ? tip : own;
            expect(yield* head).toBe(judged);
            expect(world.written).toMatchObject([{ commit: own, outcome: "superseded" }]);
            if (!artifactRun) expect(said).toBe("superseded");
            else if (tip === serving) expect(said).toBe("serving");
            else
              expect(said).toBe(live === "diverged" ? refusedBackwards(serving, tip) : "went on");
          } else if (branch === "unreadable" && !artifactRun) {
            reached("unreadable, not started by a push");
            expect(said).toBe(
              `DeployRefused: main could not be read, so nobody can tell whether it holds ${own}. Nothing was deployed. Run this deploy again.`,
            );
            expect(world.waits).toBe(2);
            nothingChanged();
            return;
          } else {
            expect(yield* head).toBe(own);
            expect(said).toBe(
              live === "older"
                ? "went on"
                : refusedBackwards(
                    serving,
                    own,
                    branch === "unreadable"
                      ? " main could not be read just now; to deploy its newest commit, run this deploy again."
                      : "",
                  ),
            );
            nothingChanged();
          }
          if (live === "diverged") {
            yield* rollback({ stage, to: older }).pipe(Effect.provide(services));
            expect(yield* run({ artifactRun: true })).toBe("went on");
          }
        }),
      ),
    {
      runs: 24,
      mustReach: [
        "older, at its tip",
        "older, moved on",
        "older, unreadable",
        "newer, at its tip",
        "newer, moved on",
        "newer, unreadable",
        "diverged, at its tip",
        "diverged, moved on",
        "diverged, unreadable",
        "unreadable, not started by a push",
        "refused at once",
        "silent for a minute",
      ],
    },
  ),
  "gives-way-to-its-branch": property(
    {
      artifactRun: Schema.Boolean,
      known: Schema.Boolean,
      fetched: Schema.Literals(["at once", "late", "never"]),
    },
    ({ artifactRun, known, fetched }, { reached }) =>
      inRepository(({ commit, clone }) =>
        Effect.gen(function* () {
          const live = yield* commit();
          const own = yield* commit();
          const early = known ? undefined : yield* clone(own, "--filter=blob:none");
          const tip = yield* commit();
          const checkout = early ?? (yield* clone(own, "--filter=blob:none"));
          const { world, run, head, nothingChanged } = cloud(checkout, {
            live: [live],
            waits: true,
            ...(fetched === "late" ? { git: "tip fetched late" } : {}),
            ...(fetched === "never"
              ? { git: known ? "tip not fetched" : "tip never arrives" }
              : {}),
          });
          reached(artifactRun ? `in the workflow, tip fetched ${fetched}` : "by hand");
          const said = yield* run({ artifactRun });
          expect(world.compared).toEqual([]);
          if (artifactRun && fetched === "never") {
            reached(known ? "refused at once" : "silent for two minutes");
            expect(said).toContain(
              `DeployRefused: main moved past ${own} to ${tip}, which could not be fetched`,
            );
            expect(said).toContain("run this one again, or start the workflow on main.");
            expect(yield* head).toBe(own);
            nothingChanged();
            return;
          }
          expect(said).toBe(artifactRun ? "went on" : "superseded");
          expect(yield* head).toBe(artifactRun ? tip : own);
          expect(world.written).toMatchObject([
            { commit: own, outcome: "superseded", supersededBy: tip },
          ]);
          expect(world.ran).toEqual([]);
        }),
      ),
    {
      runs: 24,
      mustReach: [
        "in the workflow, tip fetched at once",
        "in the workflow, tip fetched late",
        "in the workflow, tip fetched never",
        "refused at once",
        "silent for two minutes",
        "by hand",
      ],
    },
  ),
  "goes-on-as-the-tips-own-program": property(
    { ends: Schema.Literals(["well", "badly"]) },
    ({ ends }, { reached }) =>
      inRepository(({ origin, commit, clone }) =>
        Effect.gen(function* () {
          reached(ends);
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(`${origin}/ci/src`, { recursive: true });
          const program = (own: string) => ({
            "package.json": '{ "type": "module" }',
            "ci/src/own.ts": `export const ${own} = "${own}";`,
            "ci/src/cli.ts": `import { writeFileSync } from "node:fs";
import { ${own} } from "./own.ts";
const tip = process.env.EXECUTOR_DEPLOY_TIP;
writeFileSync("ran.json", JSON.stringify({ own: ${own}, tip }));
process.exitCode = ${ends === "well" ? 0 : 3};
`,
          });
          const live = yield* commit(program("live"));
          const own = yield* commit(program("before"));
          const tip = yield* commit(program("after"));
          const checkout = yield* clone(own, "--filter=blob:none");
          const { world, services, head } = cloud(checkout, { live: [live], programs: true });
          const result = yield* deploy({
            stage,
            branch: "main",
            bundles: "no-bundles",
            artifactRun: true,
            githubOutage: false,
            landedAt: "2027-01-01T00:00:00.000Z",
            recordFile: "record.json",
          }).pipe(Effect.result, Effect.provide(services));
          expect(result).toMatchObject(
            ends === "well"
              ? { _tag: "Success", success: null }
              : {
                  _tag: "Failure",
                  failure: {
                    _tag: "DeployFailed",
                    message: expect.stringContaining("exited with status 3"),
                  },
                },
          );
          expect(yield* head).toBe(tip);
          expect(world.ran).toEqual([
            "bun install --frozen-lockfile --filter @executor-js/ci --ignore-scripts",
            `node ci/src/cli.ts cloud deploy --stage ${stage} --branch main --from-artifacts --bundles no-bundles --record-file record.json`,
          ]);
          expect(JSON.parse(yield* fs.readFileString(`${checkout}/ran.json`))).toEqual({
            own: "after",
            tip,
          });
          expect(world.written).toMatchObject([
            { commit: own, outcome: "superseded", supersededBy: tip },
          ]);
        }),
      ),
    { runs: 4, mustReach: ["well", "badly"] },
  ),
  "only-from-its-branch": property(
    {
      branch: Schema.Literals(["behind it", "beside it", "read late"]),
      artifactRun: Schema.Boolean,
    },
    ({ branch, artifactRun }, { reached }) =>
      inRepository(({ origin, commit, clone }) =>
        Effect.gen(function* () {
          reached(branch);
          const live = yield* commit();
          if (branch === "read late") {
            yield* git(origin, ["tag", "before"]);
            const pushed = yield* commit();
            const { world, run, head } = cloud(yield* clone(pushed), {
              live: [live],
              git: "branch read late",
              waits: true,
            });
            expect(yield* run({ artifactRun })).toBe("went on");
            expect(yield* head).toBe(pushed);
            expect(world.waits).toBe(2);
            return;
          }
          yield* git(origin, ["checkout", "--quiet", "-b", "side"]);
          const own = yield* commit();
          yield* git(origin, ["checkout", "--quiet", "main"]);
          const tip = branch === "beside it" ? yield* commit({ main: "" }) : live;
          const checkout = yield* clone(own, "--filter=blob:none");
          const { world, run, head, nothingChanged } = cloud(checkout, {
            live: [live],
            waits: true,
          });
          expect(yield* run({ artifactRun })).toBe(
            `DeployRefused: ${own} is not on main, whose tip is ${tip}, so nothing was deployed. Merge it first, or name the branch that holds it with \`--branch\`. If it was pushed only just now, run this deploy again.`,
          );
          expect(yield* head).toBe(own);
          nothingChanged();
          expect(world.waits).toBe(2);
          expect(yield* run({ artifactRun, branch: "side" })).toBe("went on");
          expect(yield* run({ artifactRun, branch: "gone" })).toBe(
            "DeployRefused: origin has no branch gone, so nothing was deployed. Check the name given with `--branch`.",
          );
        }),
      ),
    { runs: 9, mustReach: ["behind it", "beside it", "read late"] },
  ),
  "rollback-still-works": property(
    {
      how: Schema.Literals(["to the previous", "to a named commit", "after a failed deploy"]),
      next: Schema.Literals([
        "the same commit",
        "the revert's own job",
        "the bad commit's old job",
      ]),
    },
    ({ how, next }, { reached }) =>
      inRepository(({ parent, commit, clone }) =>
        Effect.gen(function* () {
          reached(how);
          reached(next);
          const fs = yield* FileSystem.FileSystem;
          const [first, second, third] = [yield* commit(), yield* commit(), yield* commit()];
          const checkout = yield* clone(third, "--filter=blob:none");
          const failing = how === "after a failed deploy";
          const target = how === "to a named commit" ? first : second;
          const { world, services, run, head } = cloud(checkout, {
            live: failing ? [first, second] : [first, second, third],
          });
          if (failing) {
            const bundles = `${parent}/bundles`;
            yield* fs.makeDirectory(`${bundles}/site`, { recursive: true });
            yield* fs.makeDirectory(`${bundles}/generated`);
            const hash = "0".repeat(64);
            const manifest = {
              format: 4,
              tree: (yield* git(checkout, ["rev-parse", "HEAD^{tree}"])).trim(),
              stage,
              site: { hash: yield* hashDirectory(`${bundles}/site`), settings: {} },
              workers: {
                Example: {
                  main: "main.js",
                  hash,
                  bytes: 0,
                  compatibility: { date: "x", flags: [] },
                },
              },
              apps: { version: "0.0.0", digest: hash },
              builtWith: {},
              builtAt: "2027-01-01T00:00:00.000Z",
              seconds: {},
            };
            yield* fs.writeFileString(`${bundles}/manifest.json`, JSON.stringify(manifest));
            const said = yield* run({ bundles });
            expect(said).toContain(`${stage} serves ${second} again (1 Workers re-activated).`);
            expect(world.ran).toEqual(["alchemy"]);
          } else {
            const rolledBack = yield* rollback({
              stage,
              to: how === "to a named commit" ? first : null,
            }).pipe(Effect.result, Effect.provide(services));
            expect(rolledBack).toMatchObject({ _tag: "Success" });
          }
          expect(world.active).toBe(target);
          expect(world.written.at(-1)).toMatchObject({
            commit: target,
            outcome: "rolled-back",
            rollbackOf: third,
          });
          const tip = next === "the same commit" ? third : yield* commit({ reverted: "" });
          if (next === "the revert's own job") {
            yield* git(checkout, ["fetch", "--quiet", "origin"], identity);
            yield* git(checkout, ["checkout", "--quiet", "--detach", tip], identity);
          }
          expect(yield* run()).toBe("went on");
          expect(yield* head).toBe(tip);
          expect(world.compared).toEqual([]);
        }),
      ),
    {
      runs: 12,
      mustReach: [
        "to the previous",
        "to a named commit",
        "after a failed deploy",
        "the same commit",
        "the revert's own job",
        "the bad commit's old job",
      ],
    },
  ),
});
