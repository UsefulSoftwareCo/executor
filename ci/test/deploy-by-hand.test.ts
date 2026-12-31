import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import {
  Clock,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Path,
  PlatformError,
  Result,
  Schema,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { identityFrom } from "@executor-js/hosted-cloud/release";
import { identityBindings, workerRelease } from "@executor-js/hosted-cloud/worker-release";
import type { DeployedWorker, DeployRecord } from "../src/contracts/deploy.ts";
import { deploy } from "../src/implementation/deploy.ts";
import { objectsWatch, probe } from "../src/implementation/probe.ts";
import { git } from "../src/implementation/proof-git.ts";
import { deployments, identitySettings, planWorkers } from "../src/implementation/worker-plan.ts";
import declarations from "./deploy-by-hand.verifies.ts";

const stage = "example";
const indexKey = "records/index.json";
const identity = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

const record = (commit: string): DeployRecord => ({
  format: 2,
  stage,
  commit,
  tree: commit,
  outcome: "serving",
  landedAt: null,
  startedAt: "2027-01-01T00:00:00.000Z",
  servingAt: null,
  finishedAt: "2027-01-01T00:00:00.000Z",
  bundles: null,
  phases: [],
  site: { hash: "" },
  workers: {},
  alchemy: null,
  probe: null,
  objects: null,
  failure: null,
  rollbackOf: null,
  supersededBy: null,
  runUrl: null,
});

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: "deploy-by-hand-" });
  const origin = path.join(parent, "origin");
  const checkout = path.join(parent, "job");
  yield* fs.makeDirectory(origin);
  yield* git(origin, ["init", "--quiet", "--initial-branch=main"], identity);
  const commit = Effect.gen(function* () {
    yield* git(origin, ["commit", "--quiet", "--allow-empty", "--message=change"], identity);
    return (yield* git(origin, ["rev-parse", "HEAD"])).trim();
  });
  const older = yield* commit;
  const newest = yield* commit;
  yield* git(parent, ["clone", "--quiet", `file://${origin}`, checkout], identity);
  return { checkout, older, newest };
});

const cloud = (checkout: string, live: string, event: string | undefined) => {
  const asked = Array.of<string>();
  const lookedFor = Array.of<string>();
  const http = HttpClient.make((request, url) => {
    const answer = (body: unknown, status = 200) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status })),
      );
    if (request.method !== "GET") {
      asked.push(`${request.method} ${url.pathname}`);
      return answer({});
    }
    if (url.pathname.endsWith("/actions/artifacts")) {
      lookedFor.push("the build of a push");
      return answer({ artifacts: [] });
    }
    const key = decodeURIComponent(/\/objects\/(.+)$/u.exec(url.pathname)?.[1] ?? "");
    if (key === indexKey)
      return answer([
        { key: live, commit: live, outcome: "serving", startedAt: record(live).startedAt },
      ]);
    return key === live ? answer(record(live)) : answer({}, 404);
  });
  const processes = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, (real) =>
      ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("A deploy pipes no commands");
        if (command.command !== "git")
          return Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
              description: `${command.command} ${command.args[0]} would run now`,
            }),
          );
        return real.spawn(
          ChildProcess.make(command.command, command.args, {
            ...command.options,
            cwd: checkout,
            env: { ...command.options.env, ...identity },
          }),
        );
      }),
    ),
  );
  const services = Layer.mergeAll(
    processes,
    Layer.succeed(HttpClient.HttpClient, http),
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        CLOUDFLARE_ACCOUNT_ID: "unused",
        CLOUDFLARE_API_TOKEN: "unused",
        GITHUB_REPOSITORY: "example/example",
        GITHUB_TOKEN: "unused",
        GITHUB_RUN_ID: "7",
        GITHUB_RUN_ATTEMPT: "1",
        ...(event === undefined ? {} : { GITHUB_EVENT_NAME: event }),
      }),
    ),
  );
  const run = deploy({
    stage,
    branch: "main",
    bundles: null,
    artifactRun: true,
    githubOutage: false,
    landedAt: null,
    recordFile: null,
  }).pipe(
    Effect.result,
    Effect.map((result) => {
      if (Result.isSuccess(result))
        return result.success === null ? "goes on as the tip's program" : result.success.outcome;
      const { _tag, message } = result.failure;
      return message.includes("bun install would run now") ? "builds" : `${_tag}: ${message}`;
    }),
    Effect.provide(services),
  );
  return { asked, lookedFor, run };
};

const commits = { old: "a".repeat(40), before: "b".repeat(40), now: "c".repeat(40) };
const ids = ["Api", "AppData", "AppCompiler", "Edge"];

const manifest = (site: string, changed: ReadonlyArray<string>) => ({
  workers: Object.fromEntries(
    ids.map((id) => [id, { hash: changed.includes(id) ? "new" : "same" }]),
  ),
  site: { hash: site },
  apps: { digest: "framework" },
});

const bound = (id: string, settings: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const bindings = yield* identityBindings(id);
    const environment = { ...bindings, EXECUTOR_VERSION: { id: "version" } };
    return { report: yield* identityFrom(environment), release: yield* workerRelease(id) };
  }).pipe(
    Effect.provideService(AlchemyContext, { dotAlchemy: ".alchemy", dev: false, adopt: false }),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(settings)),
  );

const reporting = (reports: () => Readonly<Record<string, object>>) =>
  Layer.mergeAll(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(
            request,
            Response.json({ workers: reports(), objects: reports() }),
          ),
        ),
      ),
    ),
    ConfigProvider.layer(ConfigProvider.fromUnknown({ BETTER_AUTH_URL: "https://app.example" })),
  );

tests(declarations, {
  "deploys-again": property(
    {
      event: Schema.Literals(["workflow_dispatch", "push", "none"]),
      live: Schema.Literals(["the same commit", "an older commit"]),
    },
    ({ event, live }, { reached }) =>
      repository.pipe(
        Effect.flatMap(({ checkout, older, newest }) =>
          Effect.gen(function* () {
            reached(`${event}, ${live}`);
            const { asked, lookedFor, run } = cloud(
              checkout,
              live === "the same commit" ? newest : older,
              event === "none" ? undefined : event,
            );
            const byHand = event === "workflow_dispatch";
            const deploys = byHand || live === "an older commit";
            expect(yield* run).toBe(deploys ? "builds" : "serving");
            expect(lookedFor).toEqual(deploys && !byHand ? ["the build of a push"] : []);
            expect(asked.filter((request) => !request.startsWith("PUT "))).toEqual([]);
          }),
        ),
        Effect.scoped,
        Effect.provide(NodeServices.layer),
      ),
    {
      runs: 18,
      mustReach: [
        "workflow_dispatch, the same commit",
        "workflow_dispatch, an older commit",
        "push, the same commit",
        "push, an older commit",
        "none, the same commit",
      ],
    },
  ),
  "names-the-start": property(
    {
      start: Schema.NullOr(Schema.Literals(["8.1", "8.2"])),
      earlier: Schema.Literals(["a push", "a start by hand"]),
      live: Schema.Literals(["now", "before"]),
      changed: Schema.UniqueArray(Schema.Literals(ids)),
      site: Schema.Literals(["same site", "new site"]),
    },
    ({ start, earlier, live, changed, site }, { reached }) =>
      Effect.gen(function* () {
        reached(`${start === null ? "a push" : "by hand"} after ${earlier}`);
        const first = planWorkers({
          manifest: manifest("same site", []),
          commit: commits.old,
          start: null,
          previous: {},
        });
        const previous: Record<string, DeployedWorker> = planWorkers({
          manifest: manifest("same site", ["Edge"]),
          commit: commits[live],
          start: earlier === "a push" ? null : "7.1",
          previous: first,
        });
        const workers = planWorkers({
          manifest: manifest(site, changed),
          commit: commits.now,
          start,
          previous,
        });
        const expected = deployments(workers);
        for (const id of ids) {
          const settings = identitySettings({ commit: commits.now, workers });
          const { report, release } = yield* bound(id, settings);
          expect(report).toEqual({ version: "version", ...expected[id] });
          expect(release).toBe(expected[id]?.release);
          const before = deployments(previous)[id];
          if (start !== null) expect(expected[id]).toEqual({ release: commits.now, start });
          else if (workers[id]?.hash === previous[id]?.hash) expect(expected[id]).toEqual(before);
          else expect(expected[id]).toEqual({ release: commits.now });
        }
      }),
    {
      runs: 60,
      mustReach: [
        "a push after a push",
        "a push after a start by hand",
        "by hand after a push",
        "by hand after a start by hand",
      ],
    },
  ),
  "waits-for-the-start": property(
    { before: Schema.NullOr(Schema.Literals(["7.1", "8.1"])) },
    ({ before }, { reached }) =>
      Effect.gen(function* () {
        reached(before === null ? "a push was live" : "a start by hand was live");
        const live = { release: commits.now, version: "one" };
        const old = before === null ? live : { ...live, start: before };
        const next = { ...live, version: "two", start: "8.2" };
        const expected = { Api: { release: commits.now, start: "8.2" } };
        const answers = [old, old, next];
        const reports = () => ({ Api: answers.length > 1 ? (answers.shift() ?? next) : next });
        const seen = yield* probe(stage, expected, {
          timeoutSeconds: 30,
          since: yield* Clock.currentTimeMillis,
        }).pipe(Effect.provide(reporting(reports)));
        expect(seen.result.observed).toEqual({ Api: next });
        const objects = { AppDataSupervisor: expected.Api };
        for (const [reported, adopted] of [
          [old, false],
          [next, true],
        ] as const) {
          const watch = yield* objectsWatch(stage, objects, 0).pipe(
            Effect.provide(reporting(() => ({ AppDataSupervisor: reported }))),
          );
          expect(
            yield* watch.poll.pipe(
              Effect.provide(reporting(() => ({ AppDataSupervisor: reported }))),
            ),
          ).toBe(adopted);
        }
      }).pipe(TestClock.withLive),
    { runs: 6, mustReach: ["a push was live", "a start by hand was live"] },
  ),
});
