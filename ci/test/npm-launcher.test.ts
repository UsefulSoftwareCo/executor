import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { beta, files, launchers, prepare, stable, v1 } from "../testing/npm-launcher.ts";
import declarations from "./npm-launcher.verifies.ts";

const agentArguments = ["mcp", "--scope", "/a folder", "--elicitation-mode", "browser"];
const answered = (major: string, args: ReadonlyArray<string>) =>
  [`major ${major}`, ...args, ""].join("\n");

const Setup = {
  executor1: Schema.Literals(["none", "data.db", "server-connections.json"]),
  executor2: Schema.Literals(["none", "failed download", "runtime", "data"]),
  saved: Schema.Literals(["none", "1", "2", "damaged"]),
  asked: Schema.Literals(["", "1", "2"]),
  flag: Schema.Literals(["none", "--v1", "--v2"]),
  chosenDirectory: Schema.Boolean,
  otherHome: Schema.Boolean,
  entry: Schema.Literals(["bin.mjs", "bin/executor"]),
};

const kept = "an Executor 1 setup";
const only = {
  executor1: "data.db",
  executor2: "none",
  saved: "none",
  chosenDirectory: false,
  otherHome: false,
} as const;

tests(declarations, {
  "stable-follows-setup-and-choice": property(
    Setup,
    (setup, { setup: { home, launch } }) =>
      Effect.gen(function* () {
        const directory = home();
        const { data, environment } = prepare(directory, setup);
        const flag = setup.flag === "none" ? undefined : setup.flag.slice(3);
        const saved = setup.saved === "1" || setup.saved === "2" ? setup.saved : undefined;
        const usedExecutor2 =
          setup.executor2 === "data" || (setup.executor2 === "runtime" && !setup.chosenDirectory);
        const detected = setup.executor1 !== "none" && !usedExecutor2 ? "1" : "2";
        const lasting = flag ?? saved ?? detected;
        const now = flag ?? (setup.asked === "" ? lasting : setup.asked);
        const asked: Record<string, string> =
          setup.asked === "" ? {} : { EXECUTOR_MAJOR: setup.asked };
        const args = [...(setup.flag === "none" ? [] : [setup.flag]), ...agentArguments];
        const first = yield* launch(
          stable,
          directory,
          args,
          { ...environment, ...asked },
          setup.entry,
        );
        expect(first.code, first.stderr).toBe(0);
        expect(first.stdout).toBe(answered(now, agentArguments));
        expect(first.stderr.includes(`Using Executor ${v1}, because`)).toBe(now === "1");
        expect(first.stderr.includes("To move to Executor 2, run: executor --v2")).toBe(
          now === "1" && (flag === "1" || setup.asked === ""),
        );
        if (setup.executor1 !== "none") expect(files(data)[setup.executor1]).toBe(kept);
        const next = yield* launch(stable, directory, ["--version"], environment);
        expect(next.stdout).toBe(answered(lasting, ["--version"]));
      }),
    { runs: 60, setup: launchers },
  ),
  "beta-ignores-executor-1": property(
    {
      executor1: Setup.executor1,
      executor2: Setup.executor2,
      saved: Setup.saved,
      chosenDirectory: Setup.chosenDirectory,
      otherHome: Setup.otherHome,
      entry: Setup.entry,
    },
    (setup, { setup: { home, launch } }) =>
      Effect.gen(function* () {
        const directory = home();
        const { data, environment } = prepare(directory, setup);
        const beside = () =>
          Object.entries(files(data)).filter(([file]) => !file.startsWith("v2/launcher/"));
        const before = beside();
        const ran = yield* launch(
          beta,
          directory,
          ["--v1", ...agentArguments],
          environment,
          setup.entry,
        );
        expect(ran.stdout).toBe(answered("2", ["--v1", ...agentArguments]));
        expect(ran.stderr).not.toContain("Executor 1");
        expect(beside()).toEqual(before);
      }),
    { runs: 20, setup: launchers },
  ),
  "starts-together": property(
    { starts: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })) },
    ({ starts }, { setup: { home, launch } }) =>
      Effect.gen(function* () {
        const directory = home();
        const { data } = prepare(directory, only);
        const ran = yield* Effect.all(
          Array.from({ length: starts }, () => launch(stable, directory, agentArguments)),
          { concurrency: "unbounded" },
        );
        for (const { stdout, stderr } of ran)
          expect(stdout, stderr).toBe(answered("1", agentArguments));
        expect(Object.keys(files(data)).toSorted()).toEqual([
          "data.db",
          "executor-major",
          `v1/launcher/${v1}/bin/executor`,
        ]);
      }),
    { runs: 6, setup: launchers },
  ),
  "unavailable-changes-nothing": property(
    { registry: Schema.Literals(["missing", "other"]) },
    ({ registry }, { setup: { home, launch, origin } }) =>
      Effect.gen(function* () {
        const directory = home();
        const { data } = prepare(directory, only);
        const failed = yield* launch(stable, directory, agentArguments, {
          EXECUTOR_NPM_REGISTRY: `${origin}/${registry}`,
        });
        expect(failed.code).toBe(1);
        expect(failed.stdout).toBe("");
        expect(failed.stderr).toContain(
          registry === "missing" ? "could not download its runtime" : "does not match the SHA-512",
        );
        expect(files(data)).toEqual({ "data.db": kept, "executor-major": "1\n" });
        const again = yield* launch(stable, directory, agentArguments);
        expect(again.stdout, again.stderr).toBe(answered("1", agentArguments));
      }),
    { runs: 6, setup: launchers },
  ),
});
