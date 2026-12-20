import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Reporter, SerializedError, TestModule, TestSpecification, Vitest } from "vitest/node";
import { resultFile, tripwireDirectory } from "../contracts/run.ts";
import { repositoryRoot } from "../implementation/call-site.ts";

interface TestResult {
  readonly file: string;
  readonly name: string;
  readonly state: string;
  readonly durationMs: number;
  readonly retries: number;
  readonly errors: ReadonlyArray<string>;
}

export default class LabReporter implements Reporter {
  private context: Vitest | undefined;
  private shardModules: ReadonlySet<string> | undefined;

  onInit(context: Vitest) {
    this.context = context;
    rmSync(resolve(repositoryRoot, tripwireDirectory), { recursive: true, force: true });
  }

  async onTestRunStart(specifications: ReadonlyArray<TestSpecification>) {
    const context = this.context;
    if (context?.config.shard === undefined || context.config.shard === null) return;
    const sequencer = new context.config.sequence.sequencer(context);
    const ran = await sequencer.shard([...specifications]);
    this.shardModules = new Set(ran.map((specification) => specification.moduleId));
  }

  onTestRunEnd(all: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<SerializedError>) {
    const shardModules = this.shardModules;
    const modules =
      shardModules === undefined ? all : all.filter((module) => shardModules.has(module.moduleId));
    const tests: Array<TestResult> = modules
      .flatMap((module) =>
        [...module.children.allTests()].map((test) => {
          const result = test.result();
          const diagnostic = test.diagnostic();
          return {
            file: relative(repositoryRoot, module.moduleId),
            name: test.fullName,
            state: result.state,
            durationMs: Math.round(diagnostic?.duration ?? 0),
            retries: diagnostic?.retryCount ?? 0,
            errors: (result.errors ?? []).map((error) => error.message),
          };
        }),
      )
      .toSorted((a, b) =>
        a.file === b.file ? a.name.localeCompare(b.name) : a.file.localeCompare(b.file),
      );
    const modulesFailed = modules
      .filter((module) => module.state() === "failed" && module.errors().length > 0)
      .map((module) => ({
        file: relative(repositoryRoot, module.moduleId),
        errors: module.errors().map((error) => error.message),
      }));
    const tripwireRoot = resolve(repositoryRoot, tripwireDirectory);
    const tripwires = (() => {
      try {
        return readdirSync(tripwireRoot).flatMap(
          (name) => JSON.parse(readFileSync(join(tripwireRoot, name), "utf8")) as Array<unknown>,
        );
      } catch {
        return [];
      }
    })()
      .map((entry) => ({ entry, key: JSON.stringify(entry) }))
      .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ entry }) => entry);
    const breaches = [
      ...tests
        .filter((test) => test.state === "skipped" || test.state === "pending")
        .map(
          (test) =>
            `${test.file} › ${test.name} was skipped. Skipped and todo tests are not allowed.`,
        ),
      ...tests
        .filter((test) => test.retries > 0)
        .map((test) => `${test.file} › ${test.name} was retried. Retries are not allowed.`),
    ];
    const config = this.context?.config;
    const summary = {
      seed: Number(process.env.LAB_SEED),
      t0: config?.provide.labT0,
      timeZone: process.env.TZ,
      locale: process.env.LANG,
      workers: config?.maxWorkers,
      network: process.env.LAB_NETWORK ?? "unknown",
      ...(config?.shard === undefined || config.shard === null
        ? {}
        : { shard: `${config.shard.index}/${config.shard.count}` }),
      passed: tests.filter((test) => test.state === "passed").length,
      failed: tests.filter((test) => test.state === "failed").length + modulesFailed.length,
      breaches,
      unhandledErrors: unhandled.map((error) => error.message),
      tests,
      modulesFailed,
      tripwires,
    };
    mkdirSync(resolve(repositoryRoot, tripwireDirectory, ".."), { recursive: true });
    writeFileSync(resolve(repositoryRoot, resultFile), `${JSON.stringify(summary, null, 2)}\n`);
    const tripwireCount = tripwires.length;
    process.stdout.write(
      `lab: seed ${summary.seed}; results in ${resultFile}${tripwireCount === 0 ? "" : `; ${tripwireCount} tripwire sites reported`}.\n`,
    );
    for (const breach of breaches) process.stdout.write(`lab: ${breach}\n`);
    if (breaches.length > 0) process.exitCode = 1;
  }
}
