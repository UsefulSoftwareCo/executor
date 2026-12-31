import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Clock, Effect, Schema, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { patientCommand } from "../src/implementation/forge.ts";
import { hideSignIns, hiding } from "../src/implementation/hidden.ts";
import { patience, patiently } from "../src/implementation/patient.ts";
import declarations from "./hidden.verifies.ts";

const signIn = Schema.String.check(Schema.isPattern(/^ghs_[A-Za-z0-9+/=]{20,36}$/u));
const base64 = (text: string) => Buffer.from(text).toString("base64");

const answering = (text: string) =>
  ChildProcessSpawner.make(() =>
    Effect.sync(() => {
      const answer = Stream.make(new TextEncoder().encode(text));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(1) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: answer,
        all: answer,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

const signedInAs = (name: string, value: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env[name];
      process.env[name] = value;
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
      }),
  );

const partsOf = (text: string) =>
  Array.from({ length: text.length - 11 }, (_, start) => text.slice(start, start + 12));

tests(declarations, {
  "a-shortened-answer-holds-no-part-of-one": property(
    {
      name: Schema.Literals(["GH_TOKEN", "NODE_AUTH_TOKEN", "RELEASE_NOTES_GITHUB_TOKEN"]),
      value: signIn,
      before: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 420 })),
      after: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 420 })),
    },
    ({ name, value, before, after }) =>
      Effect.gen(function* () {
        yield* signedInAs(name, value);
        const ambient = yield* Effect.clockWith(Effect.succeed);
        const answer = `${"-".repeat(before)}${value}${"-".repeat(after)} HTTP 502`;
        const lines: Array<string> = [];
        yield* patiently(
          `reading ${value}`,
          Effect.succeed({ code: 1, stdout: "", stderr: answer }),
          { patience: patience(0), onRetry: (line) => void lines.push(line) },
        ).pipe(Effect.provideService(Clock.Clock, { ...ambient, sleep: () => Effect.void }));
        const failed = yield* patientCommand({
          command: "git",
          args: ["-".repeat(before), value],
          doing: "reading",
          patience: patience(0),
        }).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            answering(answer.replace("HTTP 502", "refused")),
          ),
          Effect.sandbox,
          Effect.flip,
        );
        expect(lines.length).toBe(3);
        const shown = [...lines, Cause.pretty(failed)].join("\n");
        expect(partsOf(value).filter((part) => shown.includes(part))).toEqual([]);
      }).pipe(Effect.scoped),
  ),

  "messages-hold-no-sign-in": property({ first: signIn, second: signIn }, ({ first, second }) =>
    Effect.gen(function* () {
      const secrets = [first, second].flatMap((value) => [
        value,
        encodeURIComponent(value),
        base64(value),
        base64(`x-access-token:${value}`),
      ]);
      const shown = hiding([first, undefined, "", second])(
        secrets.map((secret) => `git fetch https://x-access-token:${secret}@host/a.git`).join("\n"),
      );
      expect(shown).toBe(
        secrets.map(() => "git fetch https://x-access-token:***@host/a.git").join("\n"),
      );
      expect(hiding([undefined, ""])("nothing to hide")).toBe("nothing to hide");
      const address = "https://someone:unknown-to-the-job@host/a.git";
      expect(hideSignIns(`fetch ${address} with ${first}`, [first])).toBe(
        "fetch https://someone:***@host/a.git with ***",
      );
      expect(hideSignIns("https://host/a.git at 12:30")).toBe("https://host/a.git at 12:30");
      const notStarted = yield* patientCommand({
        command: "executor-no-such-program",
        args: ["ls-remote", address],
        doing: "reading",
        patience: patience(0),
      }).pipe(Effect.provide(NodeServices.layer), Effect.sandbox, Effect.flip);
      expect(Cause.pretty(notStarted)).toContain("executor-no-such-program");
      expect(Cause.pretty(notStarted)).not.toContain("unknown-to-the-job");
    }),
  ),
});
