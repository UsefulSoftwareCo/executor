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
        const nobodyChose = flag === undefined && saved === undefined && setup.asked === "";
        if (now === "2")
          expect(first.notice !== "").toBe(setup.executor1 !== "none" && nobodyChose);
        const next = yield* launch(stable, directory, ["--version"], environment);
        expect(next.stdout).toBe(answered(lasting, ["--version"]));
      }),
    { runs: 60, setup: launchers },
  ),
  "detected-executor-2-asks-until-chosen": property(
    {
      executor1: Schema.Literals(["data.db", "server-connections.json"]),
      executor2: Schema.Literals(["runtime", "data"]),
      saved: Schema.Literals(["none", "damaged"]),
      chosenDirectory: Schema.Literals(["none", "absolute", "relative"]),
      choice: Schema.Literals(["1", "2"]),
      starts: Schema.Literals([2, 3]),
      npx: Schema.Boolean,
    },
    (setup, { setup: { home, launch } }) =>
      Effect.gen(function* () {
        const directory = home();
        const chosenDirectory = setup.chosenDirectory !== "none";
        const { data, environment } = prepare(directory, {
          ...setup,
          chosenDirectory,
          executor2: chosenDirectory ? "data" : setup.executor2,
          otherHome: false,
        });
        const command = setup.npx ? "npx executor@latest" : "executor";
        const start = (args: ReadonlyArray<string>, asked: Record<string, string> = {}) =>
          launch(
            stable,
            directory,
            args,
            {
              ...environment,
              ...(setup.chosenDirectory === "relative" ? { EXECUTOR_DATA_DIR: "chosen" } : {}),
              EXECUTOR_AGENT_NOTICE: "from another start",
              ...asked,
            },
            setup.npx ? "_npx/bin.mjs" : "bin.mjs",
          );
        const choiceSaved = () => files(data)["executor-major"];
        const before = choiceSaved();
        const unchosen = Effect.gen(function* () {
          const started = yield* start(agentArguments);
          expect(started.stdout, started.stderr).toBe(answered("2", agentArguments));
          const sameFolder = chosenDirectory
            ? ` (keep EXECUTOR_DATA_DIR set to ${data} for either command)`
            : "";
          const [toExecutor1, toExecutor2] = [
            `run: ${command} --v1;`,
            `run: ${command} --v2${sameFolder}`,
          ];
          expect(started.stderr).toContain(`to use that instead, ${toExecutor1}`);
          expect(started.stderr).toContain(
            `to keep Executor 2 and hide this line, ${toExecutor2}\n`,
          );
          expect(started.notice).toMatch(/^Executor 2 is running/u);
          expect(started.notice).toContain("The Executor 1 setup and its data are unchanged");
          expect(started.notice).toContain(`to go back to Executor 1, ${toExecutor1}`);
          expect(started.notice).toContain(
            `to keep Executor 2 and end this message, ${toExecutor2}.`,
          );
          expect(started.notice).toContain("never run either command yourself");
          expect(choiceSaved()).toBe(before);
        });
        yield* Effect.forEach(Array.from({ length: setup.starts }), () => unchosen, {
          discard: true,
        });
        const once = yield* start(agentArguments, { EXECUTOR_MAJOR: "2" });
        expect(once.stdout, once.stderr).toBe(answered("2", agentArguments));
        expect(once.stderr).not.toContain("hide this line");
        expect(once.notice).toBe("");
        expect(choiceSaved()).toBe(before);
        yield* start([`--v${setup.choice}`, "--version"]);
        expect(choiceSaved()).toBe(`${setup.choice}\n`);
        const after = yield* start(agentArguments);
        expect(after.stdout, after.stderr).toBe(answered(setup.choice, agentArguments));
        expect(after.stderr).not.toContain("hide this line");
        if (setup.choice === "2") expect(after.notice).toBe("");
      }),
    { runs: 12, setup: launchers },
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
        expect(ran.notice).toBe("");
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
