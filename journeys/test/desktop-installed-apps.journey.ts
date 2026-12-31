import { expect } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { badLink } from "../src/journeys/desktop-installed-apps.ts";

const notAnInstallLink = "executor://install?from=somewhere-else";

journey(badLink, ({ desktop }) =>
  Effect.gen(function* () {
    yield* desktop.start({ links: [notAnInstallLink] });
    const atStart = yield* desktop.windowTitled(/^(?!Welcome to Executor$)/u);
    yield* atStart.act("see what Executor says about the link", (page) =>
      page.getByRole("dialog").waitFor(),
    );
    yield* desktop.checkpoint("refused-at-start", atStart);
    yield* atStart.act("choose OK", (page) => page.getByRole("button", { name: "OK" }).click());
    yield* atStart.closed;
    const running = yield* desktop.opens(
      "hand the link to the running app",
      desktop.openLink(notAnInstallLink),
    );
    yield* running.act("see what Executor says about the link again", (page) =>
      page.getByRole("dialog").waitFor(),
    );
    const tree = yield* desktop.checkpoint("refused-running", running);
    expect(tree).toContain("It is not a link to install an app from an Executor dashboard.");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    expect(yield* fs.exists(path.join(desktop.profileDirectory, "installed-apps.json"))).toBe(
      false,
    );
  }),
);
