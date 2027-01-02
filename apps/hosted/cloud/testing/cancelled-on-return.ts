import { OrganizationId } from "@executor-js/hosted-server";
import { Effect, Exit } from "effect";
import { reportCancelledOnReturn } from "../src/implementation/billing-cancelled-again.ts";
import { endPlans } from "../src/implementation/ending-plans.ts";
import { reportsDuring } from "./sent-reports.ts";

export interface Cancellation {
  readonly plans: 0 | 1 | 2;
  readonly failsAt: 0 | 1 | 2;
  readonly after: "removed" | "returned" | "unread";
}

export const cancelling = ({ plans, failsAt, after }: Cancellation) =>
  Effect.gen(function* () {
    let checks = 0;
    let requests = 0;
    const removed = Effect.suspend(() => {
      checks += 1;
      if (checks === 1 || after === "removed") return Effect.succeed(true);
      return after === "returned" ? Effect.succeed(false) : Effect.fail("unavailable");
    });
    const ended: Array<boolean> = [];
    const sent = yield* reportsDuring(
      endPlans({
        free: "free",
        list: Effect.succeed(
          ["scheduled", "active"]
            .slice(2 - plans)
            .map((status) => ({ id: `sub_${status}`, planId: "team", status })),
        ),
        onlyIf: removed,
        end: () =>
          Effect.suspend(() => {
            requests += 1;
            return requests === failsAt ? Effect.fail("503") : Effect.void;
          }),
        tried: reportCancelledOnReturn(
          { organization: OrganizationId.make("org_back"), customerId: "cus_back" },
          removed,
        ),
      }).pipe(
        Effect.exit,
        Effect.map((exit) => void ended.push(Exit.isSuccess(exit))),
      ),
    );
    return {
      reports: sent.flatMap(({ exception }) => exception.values.map(({ value }) => value)),
      ended,
    };
  });
