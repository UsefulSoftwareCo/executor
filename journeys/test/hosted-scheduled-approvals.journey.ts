import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { decline, waitingList } from "../src/journeys/hosted-scheduled-approvals.ts";
import { openAppTab, openSignedIn } from "./support/hosted.ts";
import {
  answerReview,
  listNotes,
  notebook,
  openApprovals,
  openReview,
  runHeartbeatNow,
  seeRunWaiting,
} from "./support/hosted-scheduled.ts";

journey(decline, ({ web, hosted }) =>
  Effect.gen(function* () {
    const app = yield* notebook(hosted);
    yield* openAppTab(web, hosted, app, "Schedules");
    yield* runHeartbeatNow(web);
    yield* openApprovals(web);
    yield* seeRunWaiting(web);
    yield* openReview(web);
    const review = yield* web.read("note the review link", async (page) => page.url());
    yield* answerReview(web, "Decline");
    yield* web.checkpoint("saved");
    yield* web.act("open the same request again", async (page) => {
      await page.goto(review);
      await page
        .getByRole("heading", { level: 1, name: "Request no longer available" })
        .or(page.getByRole("heading", { level: 1, name: "Review tool request" }))
        .first()
        .waitFor();
    });
    const answered = yield* web.checkpoint("answered");
    expect(answered).not.toContain('button "Approve"');
    yield* listNotes(web, hosted, app);
    const unchanged = yield* web.checkpoint("unchanged");
    expect(unchanged).not.toContain("Heartbeat");
  }),
);

journey(waitingList, ({ web, hosted }) =>
  Effect.gen(function* () {
    const app = yield* notebook(hosted);
    yield* openSignedIn(web, hosted);
    yield* openApprovals(web);
    yield* web.act("see that nothing is waiting", (page) =>
      page.getByRole("heading", { level: 2, name: "No approvals waiting" }).waitFor(),
    );
    yield* web.checkpoint("nothing-waiting");
    yield* openAppTab(web, hosted, app, "Schedules");
    yield* runHeartbeatNow(web);
    yield* openApprovals(web);
    yield* seeRunWaiting(web);
    const waiting = yield* web.checkpoint("waiting");
    expect(waiting).toContain('link "Review"');
  }),
);
