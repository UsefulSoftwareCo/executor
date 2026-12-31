import { Effect } from "effect";
import { OrganizationId } from "../src/contracts/organization.ts";
import { OrganizationRemovals } from "../src/contracts/organization-removal.ts";
import { cancelBillingAgain } from "../src/implementation/organization-removal.ts";

const organization = OrganizationId.make("org_gone");

export const billingAfterWaiting = (after: "removed" | "restored" | "unread") =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    let waited = false;
    const exit = yield* Effect.exit(
      cancelBillingAgain(organization, {
        wait: Effect.sync(() => {
          waited = true;
          events.push("waited");
        }),
        step: (name, _retries, work) =>
          Effect.suspend(() => {
            events.push(name);
            return work;
          }).pipe(Effect.orDie),
        cancel: Effect.sync(() => void events.push("cancelled")),
      }).pipe(
        Effect.provideService(OrganizationRemovals, {
          read: () =>
            Effect.suspend(() =>
              !waited
                ? Effect.die("The removal was read before the wait ended")
                : after === "unread"
                  ? Effect.fail("unread")
                  : Effect.succeed(after === "removed" ? { organization } : null),
            ),
        } as unknown as OrganizationRemovals["Service"]),
      ),
    );
    return { events, ended: exit._tag };
  });
