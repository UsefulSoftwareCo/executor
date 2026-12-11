import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { enablePause, list, needsAccount, notDeployed, runNow } from "../src/journeys/schedules.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

journey(list, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* web.act("see heartbeat", (page) =>
      page.getByRole("heading", { level: 3, name: "heartbeat" }).waitFor(),
    );
    const tree = yield* web.checkpoint("listed");
    expect(tree).toContain("Every 5 minutes");
  }),
);

journey(enablePause, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* web.act("enable heartbeat", (page) =>
      page.getByRole("button", { name: "Enable" }).click(),
    );
    yield* web.act("see it enabled", (page) =>
      page.getByRole("button", { name: "Pause" }).waitFor(),
    );
    yield* web.act("reload", (page) => page.reload());
    yield* web.act("see it still enabled", (page) =>
      page.getByRole("button", { name: "Pause" }).waitFor(),
    );
    yield* web.settled;
    const enabled = yield* web.read("read heartbeat's state", (page) =>
      page
        .getByRole("main")
        .getByText(/^(Enabled|Paused|Run active)$/)
        .textContent(),
    );
    expect(enabled).toBe("Enabled");
    yield* web.act("pause heartbeat", (page) =>
      page.getByRole("button", { name: "Pause" }).click(),
    );
    yield* web.act("see it paused", (page) =>
      page.getByRole("button", { name: "Enable" }).waitFor(),
    );
    yield* web.act("reload", (page) => page.reload());
    yield* web.act("see it still paused", (page) =>
      page.getByRole("button", { name: "Enable" }).waitFor(),
    );
    const paused = yield* web.checkpoint("paused");
    expect(paused).toContain("Paused Your schedule");
  }),
);

journey(needsAccount, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Schedules");
    yield* web.act("see the account request", (page) =>
      page.getByRole("heading", { level: 3, name: "Link an account to load schedules" }).waitFor(),
    );
    const tree = yield* web.checkpoint("link-first");
    expect(tree).not.toContain('button "Enable"');
  }),
);

journey(notDeployed, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Draft", deploy: false, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Draft", "Schedules");
    yield* web.act("see deploy first", (page) =>
      page.getByRole("heading", { level: 2, name: "No version yet" }).waitFor(),
    );
    const tree = yield* web.checkpoint("deploy-first");
    expect(tree).toContain("Deploy this app to load its schedules.");
    expect(tree).not.toContain("heartbeat");
  }),
);

journey(runNow, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* web.act("ask for approvals in the browser", async (page) => {
      await page.getByRole("combobox", { name: "Approvals for heartbeat" }).click();
      await page.getByRole("option", { name: "Browser approvals" }).click();
    });
    yield* web.act("enable heartbeat", (page) =>
      page.getByRole("button", { name: "Enable" }).click(),
    );
    yield* web.act("see it enabled", (page) =>
      page.getByRole("button", { name: "Run now" }).waitFor(),
    );
    const mode = yield* web.checkpoint("browser-approvals");
    expect(mode).toContain('combobox "Approvals for heartbeat": Browser approvals');
    yield* web.act("run it now", (page) => page.getByRole("button", { name: "Run now" }).click());
    yield* web.act("see the run start", (page) =>
      page.getByText("Run active", { exact: true }).waitFor(),
    );
    const running = yield* web.checkpoint("running");
    expect(running).toContain("Run active");
    yield* web.act("open Approvals", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Approvals/ })
        .click(),
    );
    yield* web.act("see the run waiting for review", (page) =>
      page.getByRole("link", { name: "Review" }).waitFor(),
    );
    yield* web.settled;
    const waiting = yield* web.read("read what waits", (page) =>
      page.getByRole("main").textContent(),
    );
    expect(waiting).toContain("heartbeat");
  }),
);
