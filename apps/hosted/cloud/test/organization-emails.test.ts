import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { emailRun } from "../testing/organization-emails.ts";
import declarations from "./organization-emails.verifies.ts";

const brief = (sent: ReadonlyArray<{ readonly to: string; readonly subject: string }>) =>
  sent.map(({ to, subject }) => `${to}: ${subject.replace(/ on .*$/u, " on <date>")}`);

const deleted = [
  "ann@example.com: Gone & Co was deleted",
  "bob@example.com: Gone & Co was deleted",
];
const reminder = (who: string) => `${who}@example.com: Gone & Co will be erased on <date>`;

tests(declarations, {
  "owners-are-told-at-once-and-reminded": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* emailRun({ status: "held" });
        expect(brief(run.sent)).toEqual([...deleted, reminder("ann"), reminder("bob")]);
        expect(run.waitedDays).toEqual([11]);
        expect(run.reports).toEqual([]);
        for (const { text } of run.sent)
          expect(text).toContain("https://app.executor.example/account/profile");
        const fewer = yield* emailRun({ status: "held", whileWaiting: "owner-left" });
        expect(brief(fewer.sent)).toEqual([...deleted, reminder("ann")]);
        const left = yield* emailRun({ status: "held", leavesWhileSending: "usr_bob" });
        expect(brief(left.sent)).toEqual([deleted[0], reminder("ann")]);
      }),
    { runs: 1 },
  ),
  "a-restore-ends-the-emails": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const whileWaiting of ["restored", "erased"] as const) {
          const run = yield* emailRun({ status: "held", whileWaiting });
          expect(brief(run.sent)).toEqual(deleted);
          expect(run.reports).toEqual([]);
        }
      }),
    { runs: 1 },
  ),
  "owners-are-told-once-it-is-erased": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* emailRun({ status: "erasing", whileWaiting: "erased" });
        expect(run.waitedDays).toHaveLength(1);
        expect(run.sent).toEqual(
          ["ann@example.com", "bob@example.com"].map((to) => ({
            to,
            subject: "Gone & Co has been erased",
            text: "Gone & Co was erased on January 15, 2027 and can't be restored. Copies in backups and caches can remain for a while longer.",
          })),
        );
        const withoutHold = yield* emailRun({ status: "running" });
        expect(withoutHold).toMatchObject({ sent: [], waitedDays: [], reports: [] });
      }),
    { runs: 1 },
  ),
  "one-refused-email-stops-no-other": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* emailRun({ status: "held", refusing: "ann@example.com" });
        expect(brief(run.sent)).toEqual([deleted[1], reminder("bob")]);
        expect(run.reports).toEqual([
          "An email about deleted organization org_gone was not sent: deleted-1",
          "An email about deleted organization org_gone was not sent: erased-soon-1",
        ]);
        for (const unreadable of ["read-deleted", "read-waiting", "read-erased-soon"]) {
          const late = yield* emailRun({ status: "held", unreadable });
          expect(brief(late.sent)).toEqual([...deleted, reminder("ann"), reminder("bob")]);
          expect(late.waitedDays.toSorted((a, b) => a - b)).toEqual([0.04, 11]);
          expect(late.reports).toHaveLength(1);
        }
      }),
    { runs: 1 },
  ),
  "the-run-keeps-no-name-or-address": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const status of ["held", "erasing"] as const) {
          const run = yield* emailRun({
            status,
            ...(status === "held" ? {} : { whileWaiting: "erased" }),
          });
          expect(run.sent.length).toBeGreaterThan(0);
          expect(run.history).toContain("usr_ann");
          expect(run.history).not.toMatch(/Gone|Ann|@/u);
        }
        const crashed = yield* emailRun({
          status: "held",
          refusing: "ann@example.com",
          refusal: "crash",
        });
        expect(brief(crashed.sent)).toEqual([deleted[1], reminder("bob")]);
        expect(crashed.history).toContain("was not sent: deleted-1");
        expect(crashed.history).not.toContain("@");
        expect(crashed.steps.filter((name) => name.startsWith("report-"))).toEqual([
          "report-deleted-1",
          "report-erased-soon-1",
        ]);
      }),
    { runs: 1 },
  ),
});
