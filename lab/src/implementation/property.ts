import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Arbitrary, Cause, Effect, Exit, Formatter, Predicate, Schema, type Scope } from "effect";
import { expect } from "vitest";
import { resultsDirectory } from "../contracts/run.ts";

export class Violation extends Schema.TaggedError<Violation>()("Violation", {
  message: Schema.String,
}) {}

export class KnownDefectHit extends Schema.TaggedError<KnownDefectHit>()("KnownDefectHit", {
  defect: Schema.String,
}) {}

export interface PropertyContext<S> {
  readonly setup: S;
  readonly trace: (step: unknown) => void;
  readonly count: (label: string) => void;
  readonly reached: (label: string) => void;
  readonly known: (defect: string) => Effect.Effect<never, KnownDefectHit>;
}

export interface PropertyOptions<V, S> {
  readonly runs?: number;
  readonly seed?: number;
  readonly maxShrinks?: number;
  readonly setup?: Effect.Effect<S, unknown, Scope.Scope>;
  readonly regressions?: Readonly<Record<string, V>>;
  readonly known?: Readonly<Record<string, V>>;
  readonly mustReach?: ReadonlyArray<string>;
}

export interface PropertyTarget {
  readonly id: string;
  readonly file: string;
  readonly knownDefects: ReadonlyArray<string>;
}

export interface Finding {
  readonly test: string;
  readonly file: string;
  readonly mode: PropertyMode["mode"];
  readonly seed: number | string;
  readonly runs: number;
  readonly shrinks: number;
  readonly violation: string;
  readonly signature: string;
  readonly replay: string;
  readonly input: unknown;
  readonly original: unknown;
  readonly trace: ReadonlyArray<unknown>;
}

export type PropertyMode =
  | { readonly mode: "gate" }
  | { readonly mode: "explore"; readonly seed: number; readonly scale: number }
  | { readonly mode: "replay"; readonly tokens: Readonly<Record<string, string>> };

const natural = (name: string, value: string | undefined, fallback: number) => {
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value))
    throw new Error(`${name} must be a non-negative integer, got ${value}.`);
  return Number(value);
};

const Tokens = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

export const propertyMode = (): PropertyMode => {
  const mode = process.env.LAB_PROPERTY_MODE;
  if (mode === undefined || mode === "gate") return { mode: "gate" };
  if (mode === "explore")
    return {
      mode: "explore",
      seed: natural("LAB_EXPLORE_SEED", process.env.LAB_EXPLORE_SEED, 1),
      scale: natural("LAB_EXPLORE_SCALE", process.env.LAB_EXPLORE_SCALE, 10),
    };
  if (mode === "replay")
    return {
      mode: "replay",
      tokens: Schema.decodeUnknownSync(Tokens)(process.env.LAB_REPLAY ?? "{}"),
    };
  throw new Error(`LAB_PROPERTY_MODE must be gate, explore or replay, got ${mode}.`);
};

export const seedOf = (text: string) => {
  let value = 0x811c9dc5;
  for (const char of text) value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 0x01000193);
  return value >>> 0;
};

const slug = (text: string) => text.replace(/[^A-Za-z0-9.-]+/gu, "-").slice(0, 80);

const show = (value: unknown) => Formatter.format(value, { space: 2 });

type Outcome =
  | { readonly _tag: "Passed" }
  | { readonly _tag: "Known"; readonly defect: string }
  | { readonly _tag: "Falsified"; readonly message: string };

const isAssertion = (defect: unknown) =>
  Predicate.isError(defect) && defect.name === "AssertionError";

const outcomeOf = (exit: Exit.Exit<unknown, unknown>): Effect.Effect<Outcome> => {
  if (Exit.isSuccess(exit)) return Effect.succeed({ _tag: "Passed" });
  for (const reason of exit.cause.reasons) {
    if (Cause.isFailReason(reason)) {
      if (reason.error instanceof KnownDefectHit)
        return Effect.succeed({ _tag: "Known", defect: reason.error.defect });
      if (reason.error instanceof Violation)
        return Effect.succeed({ _tag: "Falsified", message: reason.error.message });
    }
    if (Cause.isDieReason(reason) && isAssertion(reason.defect))
      return Effect.succeed({
        _tag: "Falsified",
        message: Predicate.isError(reason.defect) ? reason.defect.message : show(reason.defect),
      });
  }
  return Effect.die(Cause.squash(exit.cause));
};

const violationOf = (outcome: Exclude<Outcome, { readonly _tag: "Passed" }>) =>
  outcome._tag === "Falsified"
    ? outcome.message
    : `answered as known defect ${outcome.defect}, which the test does not list`;

const fail = (report: string): Effect.Effect<never> =>
  Effect.sync(() => expect.unreachable(report));

const writeFinding = (finding: Finding) => {
  const directory = join(resultsDirectory, "properties");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${slug(finding.test)}-${finding.mode}-${finding.seed}.json`);
  writeFileSync(file, `${JSON.stringify(finding, null, 2)}\n`);
  return file;
};

export const runProperty = <V, S>(
  target: PropertyTarget,
  arbitrary: Arbitrary.Arbitrary<V>,
  check: (values: V, context: PropertyContext<S>) => Effect.Effect<unknown, unknown, Scope.Scope>,
  options: PropertyOptions<V, S>,
  setup: S,
) =>
  Effect.gen(function* () {
    const mode = propertyMode();
    const ledger = options.known ?? {};
    const listed = Object.keys(ledger).toSorted();
    const declared = [...target.knownDefects].toSorted();
    if (JSON.stringify(listed) !== JSON.stringify(declared))
      return yield* fail(
        `${target.id}: the known defects in the test (${listed.join(", ") || "none"}) differ from those its declaration lists (${declared.join(", ") || "none"}). Every known defect is declared with its sentence and smallest case, and has that case in the test.`,
      );
    const tally: Record<string, number> = {};
    const reachedLabels = new Set<string>();
    const known = (defect: string) => Effect.fail(new KnownDefectHit({ defect }));
    const quiet: PropertyContext<S> = {
      setup,
      trace: () => {},
      count: () => {},
      reached: () => {},
      known,
    };
    const counting: PropertyContext<S> = {
      ...quiet,
      count: (label) => {
        tally[label] = (tally[label] ?? 0) + 1;
      },
      reached: (label) => {
        reachedLabels.add(label);
      },
    };
    const evaluate = (values: V, context: PropertyContext<S>) =>
      Effect.scoped(check(values, context)).pipe(Effect.exit, Effect.flatMap(outcomeOf));
    const traced = (values: V) =>
      Effect.gen(function* () {
        const steps: Array<unknown> = [];
        const outcome = yield* evaluate(values, { ...quiet, trace: (step) => steps.push(step) });
        return { steps, outcome };
      });
    for (const [defect, input] of Object.entries(ledger)) {
      const { steps, outcome } = yield* traced(input);
      if (outcome._tag === "Known" && outcome.defect === defect) continue;
      return yield* fail(
        outcome._tag === "Passed"
          ? `${target.id}: known defect ${defect} looks fixed. Its smallest case no longer answers as recorded:\n${show(input)}\nRemove the entry from the test and its declaration, and keep the case as a regression.`
          : `${target.id}: known defect ${defect}'s smallest case now fails differently (${outcome._tag === "Known" ? `as known defect ${outcome.defect}` : outcome.message}):\n${show(input)}\nTrace: ${show(steps)}`,
      );
    }
    for (const [name, input] of Object.entries(options.regressions ?? {})) {
      const { steps, outcome } = yield* traced(input);
      if (outcome._tag === "Passed") continue;
      const violation =
        outcome._tag === "Known" ? `known defect ${outcome.defect}` : outcome.message;
      const file = writeFinding({
        test: target.id,
        file: target.file,
        mode: mode.mode,
        seed: `regression ${name}`,
        runs: 1,
        shrinks: 0,
        violation,
        signature: violation.split("\n")[0] ?? "",
        replay: "",
        input,
        original: input,
        trace: steps,
      });
      return yield* fail(
        `${target.id}: regression ${name} fails again: ${violation}\nFinding: ${file}`,
      );
    }
    const seed =
      mode.mode === "explore"
        ? seedOf(`${mode.seed}:${target.id}`)
        : (options.seed ?? seedOf(target.id));
    const baseRuns = options.runs ?? 100;
    const runs = mode.mode === "explore" ? baseRuns * mode.scale : baseRuns;
    const replay = mode.mode === "replay" ? mode.tokens[target.id] : undefined;
    let failure: string | undefined;
    const result = yield* Arbitrary.checkEffect(
      arbitrary,
      (values) =>
        evaluate(values, failure === undefined ? counting : quiet).pipe(
          Effect.map((outcome) => {
            if (outcome._tag === "Passed") return true;
            if (outcome._tag === "Known" && ledger[outcome.defect] !== undefined) {
              if (failure === undefined) counting.count(`known: ${outcome.defect}`);
              return true;
            }
            failure = violationOf(outcome);
            return false;
          }),
        ),
      {
        seed,
        runs,
        maxShrinks: options.maxShrinks ?? 100,
        ...(replay === undefined ? {} : { replay }),
      },
    );
    if (result._tag === "Passed") {
      const missed = (options.mustReach ?? []).filter((label) => !reachedLabels.has(label));
      if (missed.length > 0)
        return yield* fail(
          `${target.id}: the generated inputs never reached ${missed.length} of the ${options.mustReach?.length ?? 0} things the test says it verifies: ${missed.join(", ")}. Raise its runs or widen its generator; a test does not name what it never reached.`,
        );
      if (mode.mode === "gate" && Object.keys(tally).length > 0)
        expect(tally).toMatchSnapshot("what the generated inputs reached");
      return;
    }
    if (result._tag === "Falsified") {
      const { steps, outcome } = yield* traced(result.shrunkInput);
      const violation =
        outcome._tag === "Passed"
          ? `${failure}\nIt passed when run again on its own.`
          : violationOf(outcome);
      const file = writeFinding({
        test: target.id,
        file: target.file,
        mode: mode.mode,
        seed,
        runs: result.runs,
        shrinks: result.shrinks,
        violation,
        signature: violation.split("\n")[0] ?? "",
        replay: result.replay,
        input: result.shrunkInput,
        original: result.initialInput,
        trace: steps,
      });
      return yield* fail(
        [
          `${target.id}: ${violation}`,
          `Smallest input: ${show(result.shrunkInput)}`,
          `Seed ${seed}, ${result.runs} run(s), ${result.shrinks} shrink(s). Finding: ${file}`,
          `Replay: bun run explore --replay ${file}`,
        ].join("\n"),
      );
    }
    return yield* fail(`${target.id}: ${Arbitrary.formatCheckFailure(result) ?? result._tag}`);
  });
