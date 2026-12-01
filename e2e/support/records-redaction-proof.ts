import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Evidence } from "./evidence.ts";
import { redactionApp } from "./redaction-app.ts";
import { selfHostAppsHostSetup } from "./self-host-apps.ts";

const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      trace: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      error: Schema.optional(Schema.NullOr(Schema.Unknown)),
    }),
  ),
});
const RunDetail = Schema.Struct({ status: Schema.String, generation: Schema.Number });
const Runs = Schema.Struct({
  runs: Schema.Array(Schema.Struct({ run: Schema.String, status: Schema.String })),
});

export const hostedRedaction = Effect.gen(function* () {
  const { api, actors, prefix, deploy, agent, setAudience, linkKey, setSetting } =
    yield* selfHostAppsHostSetup;
  const setup = { api, actors, prefix, deploy, agent, setAudience, linkKey, setSetting };
  const evidence = yield* Evidence;
  const app = yield* deploy(actors.owner, `Leaky ${randomUUID().slice(0, 8)}`, [
    {
      path: "package.json",
      content: JSON.stringify({
        name: "leaky",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      }),
    },
    { path: "index.ts", content: redactionApp },
  ]);
  yield* setAudience(app.id, { kind: "everyone" });
  const token = `leaky-key-${randomUUID()}`;
  yield* linkKey(actors.member, app.id, "work", token);
  const secret = `zq${randomUUID()
    .replace(/[^0-9]/gu, "")
    .slice(0, 5)}`;
  yield* setSetting(actors.owner, app.id, "LEAK_SECRET", secret);
  const member = yield* agent(actors.member, "member");
  yield* member.raw("The tool spills its key", "call", {
    calls: { path: `tools[${JSON.stringify(app.slug)}].spill`, input: {} },
  });
  yield* member.raw("The tool answers a declared failure", "call", {
    calls: { path: `tools[${JSON.stringify(app.slug)}].refuse`, input: {} },
  });
  yield* member.raw("The tool answers a declared failure too large to check", "call", {
    calls: { path: `tools[${JSON.stringify(app.slug)}].overflow`, input: {} },
  });

  const records = (path: string) =>
    Effect.map(
      api.request(actors.owner, "GET", `${prefix}/apps/${app.id}${path}`),
      (response) => response.body,
    );
  const settled = yield* Effect.gen(function* () {
    const calls = yield* records("/records/calls?kind=tool");
    const call = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
      (row) => row.name === "spill",
    );
    const runs = yield* Schema.decodeUnknownEffect(Runs)(yield* records("/runs?name=Leak"));
    const run = runs.runs[0];
    const refusal = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
      (row) => row.name === "refuse",
    );
    const overflow = (yield* Schema.decodeUnknownEffect(Calls)(calls)).calls.find(
      (row) => row.name === "overflow",
    );
    if (
      call?.trace == null ||
      refusal === undefined ||
      overflow === undefined ||
      run === undefined ||
      run.status !== "failed"
    )
      return yield* Effect.fail(new Error("the calls or the run are not recorded yet"));
    return { calls, trace: call.trace, run: run.run, overflow };
  }).pipe(Effect.retry(Schedule.spaced("1 second")), Effect.timeout("90 seconds"));
  const trace = yield* records(`/records/traces/${settled.trace}`);
  const run = yield* records(`/runs/${encodeURIComponent(settled.run)}`);
  const rerun = yield* api.request(
    actors.owner,
    "POST",
    `${prefix}/apps/${app.id}/runs/${encodeURIComponent(settled.run)}/rerun`,
  );
  expect(rerun.status, JSON.stringify(rerun.body)).toBe(200);
  const again = yield* records(`/runs/${encodeURIComponent(settled.run)}`).pipe(
    Effect.flatMap((found) =>
      Schema.decodeUnknownEffect(RunDetail)(found).pipe(
        Effect.flatMap((detail) =>
          detail.status === "failed" && detail.generation === 2
            ? Effect.succeed(found)
            : Effect.fail(new Error(`the rerun is ${detail.status}`)),
        ),
      ),
    ),
    Effect.retry(Schedule.spaced("1 second")),
    Effect.timeout("90 seconds"),
  );
  const read = {
    calls: JSON.stringify(settled.calls),
    trace: JSON.stringify(trace),
    run: JSON.stringify(run),
    rerun: JSON.stringify(again),
  };
  yield* evidence.json("records.json", read);
  for (const [name, text] of Object.entries(read)) {
    expect(text.includes(token), `the ${name} records never hold the key`).toBe(false);
    expect(text.includes(secret), `the ${name} records never hold the secret`).toBe(false);
  }
  expect(read.calls, "the call's error").toContain("upstream echoed <redacted> and <redacted>");
  expect(read.trace, "the log line").toContain("the token is <redacted>");
  expect(read.trace, "the setting's log line").toContain("the secret is <redacted>");
  expect(read.trace, "the span attribute").toMatch(/leak\.token\\?":\\?"<redacted>/u);
  expect(read.run, "the run's payload").toMatch(/"?token\\?":\\?"<redacted>/u);
  expect(read.run, "the run's error").toContain("the run saw <redacted> (46 characters)");
  expect(read.run, "the run's error tag, from its Error.name").toContain("Leaked <redacted>");
  expect(secret.length, "the secret is seven characters").toBe(7);
  expect(`${read.calls}${read.trace}`, "the tool defect's _tag, on its call or its span").toContain(
    "Echoed <redacted>",
  );
  expect(
    read.calls,
    "a declared failure raised in a forked fiber is a tool error, redacted",
  ).toContain("refused with <redacted> and <redacted>");
  expect(
    { outcome: settled.overflow.outcome, error: settled.overflow.error },
    "a declared failure over 1 MiB is a tool error that keeps no text",
  ).toEqual({
    outcome: "tool_error",
    error: {
      tag: "Error",
      message:
        "Not kept: the answer was too large or too late to check for credentials the app was handed.",
    },
  });
  expect(read.rerun, "the rerun got the stored key itself, not the record's <redacted>").toContain(
    "the run saw <redacted> (46 characters)",
  );
  return { ...setup, app, token, secret, trace: settled.trace, run: settled.run };
});
