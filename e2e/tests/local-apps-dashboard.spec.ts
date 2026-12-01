import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Browser } from "../support/browser.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});

const exampleFiles = readAppDirectory("packages/apps-next/example");

layer(TestLive, { excludeTestServices: true })("Local dashboard for new-format apps", (it) => {
  it.effect(scenarios.localAppsDashboard.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser;
        const fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(reply.status).toBe(200);
            const { app } = yield* body(Deployed, reply);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const example = yield* exampleFiles;
        const notes = yield* deploy("Notes board", example);
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const payments = yield* deploy("Payments", [
          manifest,
          {
            path: "index.ts",
            content: yield* fs.readFileString("packages/apps-next/testing/needs-setup/index.ts"),
          },
        ]);
        const appOrigin = `http://${notes.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`;

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );

        yield* browser.use("Open the app list", (page) => page.goto("/apps"));
        yield* browser.use("The new-format app has a card", (page) =>
          page.getByRole("link", { name: "Open Notes board", exact: true }).waitFor(),
        );
        yield* browser.use("The app waiting for setup says so on its card", (page) =>
          page
            .getByRole("link", { name: "Open Payments, needs setup", exact: true })
            .getByText("Needs setup")
            .waitFor(),
        );
        yield* browser.checkpoint("apps list with a new-format app and one waiting for setup");

        yield* browser.use("Open the new-format app's source", (page) =>
          page.goto(`/apps/${notes.id}?view=source`),
        );
        yield* browser
          .use("Its page link points at its own address", (page) =>
            page
              .getByRole("link", { name: "Open app" })
              .waitFor()
              .then(() => page.getByRole("link", { name: "Open app" }).getAttribute("href")),
          )
          .pipe(Effect.tap((href) => Effect.sync(() => expect(href).toBe(appOrigin))));
        const notDeployed = yield* browser.use("It is not shown as not deployed", (page) =>
          page.getByText("Not deployed").count(),
        );
        expect(notDeployed).toBe(0);
        yield* browser.checkpoint("a new-format app's source, deployed, with its page link");

        yield* browser.use("Open the new-format app's overview", (page) =>
          page.goto(`/apps/${notes.id}`),
        );
        yield* browser.use("Its overview lists its tools", (page) =>
          page.getByRole("main").getByText("add_note").first().waitFor(),
        );
        expect(
          yield* browser.use("The overview shows no failure", (page) =>
            page.getByRole("alert").count(),
          ),
        ).toBe(0);
        yield* browser.use("Its overview points at Runs, not workflows", (page) =>
          page
            .getByRole("region", { name: "App runs preview" })
            .getByRole("heading", { name: "Runs", exact: true })
            .waitFor(),
        );
        expect(
          yield* browser.use("The overview does not say the app has no workflows", (page) =>
            page.getByText("This app has no workflows.").count(),
          ),
        ).toBe(0);
        yield* browser.checkpoint("a new-format app's overview");

        yield* browser.use("Open its tools", (page) => page.goto(`/apps/${notes.id}?view=tools`));
        yield* browser.use("Its first tool is shown", (page) =>
          page.getByRole("button", { name: "Run tool", exact: true }).waitFor(),
        );
        yield* browser.checkpoint("a new-format app's tools");
        for (const tool of ["Add note", "List notes", "Start reminder", "Whoami"])
          yield* browser.use(`The tool list has ${tool}`, (page) =>
            page.getByRole("main").getByText(tool, { exact: true }).first().waitFor(),
          );
        yield* browser.use("Open whoami", (page) =>
          page.goto(`/apps/${notes.id}?view=tools&tool=whoami`),
        );
        yield* browser.use("Run it from the dashboard", (page) =>
          page.getByRole("button", { name: "Run tool", exact: true }).click(),
        );
        yield* browser.use("The dashboard asks for approval, as whoami is not read-only", (page) =>
          page.getByRole("heading", { name: "Review tool request", exact: true }).waitFor(),
        );
        yield* browser.use("Approve it, and its result is shown", (page) =>
          page
            .getByRole("button", { name: "Approve", exact: true })
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Tool result" })
                .getByText("local")
                .first()
                .waitFor(),
            ),
        );
        yield* browser.checkpoint("a new-format app's tool run from the dashboard");

        yield* browser.use("Open its skills", (page) => page.goto(`/apps/${notes.id}?view=skills`));
        yield* browser.use("Its skill is listed", (page) =>
          page.getByRole("main").getByText("notes", { exact: true }).first().waitFor(),
        );
        yield* browser.checkpoint("a new-format app's skills");

        yield* browser.use("Open start_reminder", (page) =>
          page.goto(`/apps/${notes.id}?view=tools&tool=start_reminder`),
        );
        yield* browser.use("Give it JSON input", (page) =>
          page
            .getByRole("tablist", { name: "Input format" })
            .getByRole("tab", { name: "JSON" })
            .click()
            .then(() =>
              page.getByRole("textbox", { name: "Input" }).fill('{"id":"r1","seconds":1}'),
            ),
        );
        yield* browser.use("Start the reminder from the dashboard", (page) =>
          page.getByRole("button", { name: "Run tool", exact: true }).click(),
        );
        yield* browser.use("Approve starting the reminder, and its result is shown", (page) =>
          page
            .getByRole("button", { name: "Approve", exact: true })
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Tool result" })
                .getByText("executionId")
                .first()
                .waitFor(),
            ),
        );

        yield* browser.use("Open its runs", (page) => page.goto(`/apps/${notes.id}?view=runs`));
        yield* browser.use("The reminder's run is listed and finishes", (page) => {
          const finished = page.getByRole("button", { name: /^View Reminder run: Complete$/u });
          const attempt = (left: number): Promise<void> =>
            finished
              .waitFor({ timeout: 3_000 })
              .catch((error: unknown) =>
                left === 0 ? Promise.reject(error) : page.reload().then(() => attempt(left - 1)),
              );
          return attempt(15);
        });
        yield* browser.use("Open the run's steps", (page) =>
          page
            .getByRole("button", { name: /^View Reminder run/u })
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Run details" })
                .getByText("started", { exact: true })
                .waitFor(),
            ),
        );
        yield* browser.checkpoint("a new-format app's runs");

        yield* browser.use("Back on the overview, the Runs card lists the reminder", (page) =>
          page
            .goto(`/apps/${notes.id}`)
            .then(() =>
              page
                .getByRole("region", { name: "App runs preview" })
                .getByText("Reminder", { exact: true })
                .waitFor(),
            ),
        );
        yield* browser.use("Its View all opens Runs", (page) =>
          page
            .getByRole("region", { name: "App runs preview" })
            .getByRole("link", { name: /View all/u })
            .click()
            .then(() => page.getByRole("region", { name: "App runs" }).waitFor()),
        );
        yield* browser.checkpoint("a new-format app's overview with its runs");

        yield* browser.use("Open its calls", (page) => page.goto(`/apps/${notes.id}?view=calls`));
        yield* browser.use("The tool calls are listed", (page) =>
          page
            .getByRole("button", { name: /^View start_reminder: Succeeded$/u })
            .first()
            .waitFor(),
        );
        yield* browser.use("Open the call's trace", (page) =>
          page
            .getByRole("button", { name: /^View start_reminder: Succeeded$/u })
            .first()
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Call trace" })
                .getByRole("listitem")
                .first()
                .waitFor(),
            ),
        );
        yield* browser.checkpoint("a new-format app's calls and a trace");

        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: notes.id, files: example },
          headers,
        );
        expect(redeployed.status).toBe(200);
        yield* browser.use("Open its versions", (page) =>
          page.goto(`/apps/${notes.id}?view=versions`),
        );
        yield* browser.use("Both versions are listed, the newest active", (page) =>
          page
            .getByRole("navigation", { name: "Version history" })
            .getByRole("button", { name: /Version 2\s*Active/u })
            .waitFor()
            .then(() =>
              page
                .getByRole("navigation", { name: "Version history" })
                .getByRole("button", { name: /Version 1/u })
                .waitFor(),
            ),
        );
        yield* browser.use("The active version's files are shown", (page) =>
          page.getByRole("main").getByText("index.ts").first().waitFor(),
        );
        yield* browser.checkpoint("a new-format app's versions");
        yield* browser.use("Open the previous version", (page) =>
          page
            .getByRole("navigation", { name: "Version history" })
            .getByRole("button", { name: /Version 1/u })
            .click()
            .then(() => page.getByRole("heading", { name: "Previous version" }).waitFor()),
        );
        yield* browser.use("Its files are shown", (page) =>
          page.getByRole("main").getByText("notes-http.ts").first().waitFor(),
        );
        yield* browser.checkpoint("a new-format app's previous version");

        yield* browser.use("Open its settings", (page) =>
          page.goto(`/apps/${notes.id}?view=settings`),
        );
        yield* browser.use("Copying is refused with a reason", (page) =>
          page
            .getByText("Copying an app built with apps 2 or later is not supported yet.")
            .waitFor(),
        );
        expect(
          yield* browser.use("There is no copy action", (page) =>
            page.getByRole("button", { name: /copy/iu }).count(),
          ),
        ).toBe(0);
        yield* browser.checkpoint("a new-format app's settings, copying refused");

        yield* browser.use("Its settings are listed", (page) =>
          page
            .getByRole("region", { name: "Settings the app declares" })
            .getByLabel("Greeting", { exact: true })
            .waitFor(),
        );
        yield* browser.use("Set the greeting", (page) =>
          page
            .getByRole("region", { name: "Settings the app declares" })
            .getByLabel("Greeting", { exact: true })
            .fill("hi there")
            .then(() =>
              page
                .getByRole("region", { name: "Settings the app declares" })
                .getByRole("button", { name: "Save" })
                .first()
                .click(),
            ),
        );
        expect(
          yield* browser.use("The greeting is saved", (page) =>
            page
              .reload()
              .then(() =>
                page
                  .getByRole("region", { name: "Settings the app declares" })
                  .getByLabel("Greeting", { exact: true })
                  .inputValue(),
              ),
          ),
        ).toBe("hi there");
        yield* browser.checkpoint("a new-format app's settings");

        yield* browser.use("Open its accounts", (page) =>
          page.goto(`/apps/${notes.id}?view=accounts`),
        );
        for (const name of ["github", "slack", "openai"])
          yield* browser.use(`Its ${name} account is listed`, (page) =>
            page.getByRole("region", { name: `Account ${name}` }).waitFor(),
          );
        yield* browser.checkpoint("a new-format app's accounts");
        yield* browser.use("Connecting a Slack account opens its connection", (page) =>
          page
            .getByRole("region", { name: "Account slack" })
            .getByRole("button", { name: "Connect an account" })
            .click()
            .then(() => page.waitForURL(/\/connections\//u)),
        );
        yield* browser.checkpoint("connecting a new-format app's account");

        yield* browser.use("Open the app waiting for setup", (page) =>
          page.goto(`/apps/${payments.id}?view=source`),
        );
        yield* browser.use("It says what it is waiting for", (page) =>
          page
            .getByRole("alert")
            .filter({ hasText: "This app is waiting for setup" })
            .getByText("STRIPE_SECRET")
            .first()
            .waitFor(),
        );
        yield* browser.checkpoint("an app waiting for setup");
        yield* browser.use("Its overview says its tools wait for setup", (page) =>
          page
            .goto(`/apps/${payments.id}`)
            .then(() =>
              page
                .getByText("Its tools are listed once the settings it waits for are set.")
                .waitFor(),
            ),
        );
        expect(
          yield* browser.use("Without the raw start error", (page) =>
            page.getByText("Tools could not be loaded").count(),
          ),
        ).toBe(0);
      }),
    ),
  );
});
