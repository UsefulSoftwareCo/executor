import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { create, onlyOnce } from "../src/journeys/first-run-setup.ts";

journey(create, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* web.act("open the new server", (page) => page.goto(hosted.url));
    yield* web.act("see setup", (page) =>
      page.getByRole("heading", { level: 1, name: "Set up Executor" }).waitFor(),
    );
    yield* web.checkpoint("form");
    yield* web.act("fill in the administrator and organization", async (page) => {
      await page.getByRole("textbox", { name: "Organization name" }).fill("Acme");
      await page.getByRole("textbox", { name: "Your name" }).fill("Ada Lovelace");
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.email);
      await page.getByRole("textbox", { name: "Password" }).fill(Redacted.value(hosted.password));
      await page.getByRole("button", { name: "Create administrator account" }).click();
    });
    yield* web.act("see the organization", (page) =>
      page.getByRole("heading", { level: 1, name: "Connect your assistant" }).waitFor(),
    );
    const created = yield* web.checkpoint("created");
    expect(created).toContain('button "Account: Ada Lovelace"');
  }),
);

journey(onlyOnce, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* web.act("open the server", (page) => page.goto(hosted.url));
    yield* web.act("see the sign-in page", (page) =>
      page.getByRole("button", { name: "Sign in" }).waitFor(),
    );
    const tree = yield* web.checkpoint("sign-in");
    expect(tree).not.toContain("Create administrator account");
  }),
);
