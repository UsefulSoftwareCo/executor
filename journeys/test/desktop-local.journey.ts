import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { rotateKey } from "../src/journeys/desktop-local.ts";
import { seeAppsNotRecovery, startLocally } from "./support/desktop.ts";

journey(rotateKey, ({ desktop, cli, service }) =>
  Effect.gen(function* () {
    const window = yield* startLocally(desktop);
    const before = yield* service.apiKey;
    yield* desktop.menu.choose(["File", "Rotate local API key…"]);
    const confirm = yield* desktop.dialog;
    yield* desktop.checkpoint("confirm", confirm);
    const rotated = yield* window.navigates(
      "rotate and restart",
      confirm.answer("Rotate and restart").pipe(Effect.andThen(desktop.dialog)),
    );
    yield* desktop.checkpoint("rotated", rotated);
    yield* rotated.answer("OK");
    yield* window.act("see the Apps page from the restarted server", seeAppsNotRecovery);
    const after = yield* service.apiKey;
    expect(Redacted.value(after) === Redacted.value(before)).toBe(false);
    const now = yield* service.registration;
    const old = yield* cli.run(["apps", "list"], {
      environment: { EXECUTOR_HOST: now.url, EXECUTOR_API_KEY: Redacted.value(before) },
    });
    expect(old.exitCode).not.toBe(0);
    const current = yield* cli.run(["apps", "list"]);
    expect(current.exitCode).toBe(0);
  }),
);
