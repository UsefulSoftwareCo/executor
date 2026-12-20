import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { approve, decline, waitingList } from "../src/journeys/scheduled-run-approvals.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";
import { listNotesWhenIdle, runHeartbeatForReview } from "./support/schedules.ts";

journey(approve, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* runHeartbeatForReview(web);
    yield* web.act("approve", (page) => page.getByRole("button", { name: "Approve" }).click());
    yield* web.act("see the response saved", (page) =>
      page.getByRole("heading", { level: 1, name: "Response saved" }).waitFor(),
    );
    const saved = yield* web.checkpoint("saved");
    expect(saved).toContain("Approved runs continue in the background.");
    yield* web.act("go back to approvals", (page) =>
      page.getByRole("link", { name: "Back to approvals" }).click(),
    );
    yield* web.act("see nothing waiting", (page) =>
      page.getByRole("heading", { level: 2, name: "No approvals waiting" }).waitFor(),
    );
    yield* web.checkpoint("left-list");
    yield* listNotesWhenIdle(web);
    const completed = yield* web.checkpoint("completed");
    expect(completed).toContain("Heartbeat");
  }),
);

journey(decline, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* runHeartbeatForReview(web);
    const review = yield* web.read("note the review link", async (page) => page.url());
    yield* web.act("decline", (page) => page.getByRole("button", { name: "Decline" }).click());
    yield* web.act("see the response saved", (page) =>
      page.getByRole("heading", { level: 1, name: "Response saved" }).waitFor(),
    );
    yield* web.checkpoint("saved");
    yield* web.act("open the same request again", (page) => page.goto(review));
    yield* web.act("see it is no longer available", (page) =>
      page.getByRole("heading", { level: 1, name: "Request no longer available" }).waitFor(),
    );
    const answered = yield* web.checkpoint("answered");
    expect(answered).not.toContain('button "Approve"');
    yield* listNotesWhenIdle(web);
    const unchanged = yield* web.checkpoint("unchanged");
    expect(unchanged).not.toContain("Heartbeat");
  }),
);

journey(waitingList, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Approvals", async (page) => {
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Approvals/ })
        .click();
      await page.getByRole("heading", { level: 2, name: "No approvals waiting" }).waitFor();
    });
    yield* web.checkpoint("nothing-waiting");
    yield* web.act("go back to Apps", async (page) => {
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Apps/ })
        .click();
      await page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor();
    });
    yield* openAppTab(web, local, "Notebook", "Schedules");
    yield* web.act("run heartbeat now with browser approvals, and open Approvals", async (page) => {
      await page.getByRole("combobox", { name: "Approvals for heartbeat" }).click();
      await page.getByRole("option", { name: "Browser approvals" }).click();
      await page.getByRole("button", { name: "Enable" }).click();
      await page.getByRole("button", { name: "Run now" }).click();
      await page.getByText("Run active").waitFor();
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Approvals/ })
        .click();
      await page.getByRole("link", { name: "Review" }).waitFor();
    });
    const waiting = yield* web.checkpoint("waiting");
    expect(waiting).toContain('link "Review"');
  }),
);
