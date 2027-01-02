import {
  cancelBillingAgain,
  HostedExecutor,
  OrganizationAppData,
  OrganizationEmails,
  OrganizationIcons,
  OrganizationId,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  removeOrganizationDurably,
  SessionAuthentication,
  type OrganizationRemovalRecord,
  type OrganizationRemovalStepRunner,
} from "@executor-js/hosted-server";
import { Effect, Exit } from "effect";
import type { OrganizationErase } from "../src/contracts/organization-erase.ts";
import { organizationAppData } from "../src/implementation/organization-app-data.ts";

const gone = OrganizationId.make("org_gone");

const beforeAppData = [
  "cancel-billing",
  "unregister-webhooks",
  "clear-history",
  "purge-owner-store",
  "delete-auth-records",
  "resweep-owner-store",
  "release-icon",
  "purge-packages",
  "finish",
];

// external: a run that wakes starts over, and every step it has already finished answers with its stored result.
export const woken = ({
  mode,
  removal,
  began,
}: {
  readonly mode: OrganizationErase;
  readonly removal: OrganizationRemovalRecord["status"] | "unread" | "missing";
  readonly began: "before-app-data" | "on-this-version";
}) =>
  Effect.gen(function* () {
    const stored = new Map<string, unknown>(beforeAppData.map((name) => [name, null]));
    if (began === "on-this-version") stored.set("start-emails", null).set("remember-apps", false);
    const ran: Array<string> = [];
    const touched = new Set<string>();
    let cancelled = false;
    const step: OrganizationRemovalStepRunner = <A>(
      name: Parameters<OrganizationRemovalStepRunner>[0],
      _retries: Parameters<OrganizationRemovalStepRunner>[1],
      work: Effect.Effect<A, unknown>,
    ) =>
      Effect.suspend(() => {
        if (stored.has(name)) return Effect.succeed(stored.get(name) as A);
        ran.push(name);
        return work;
      }).pipe(
        Effect.mapError(() => new OrganizationRemovalFailed({ organization: gone, step: name })),
      );
    const touch = (what: string) =>
      Effect.suspend(() => {
        touched.add(what);
        return Effect.fail("not reachable");
      });
    const removals = {
      read: (organization: OrganizationId) =>
        removal === "unread"
          ? Effect.fail("unread")
          : Effect.succeed(
              removal === "missing"
                ? null
                : { organization, instance: "run", status: removal, logo: null },
            ),
      clearHistory: () => touch("records"),
      deleteRecord: () => touch("records"),
      recordLogo: () => touch("records"),
      finish: () => touch("records"),
    } as unknown as OrganizationRemovals["Service"];
    const appData = organizationAppData({
      mode,
      database: touch("database"),
      removals,
      executor: touch("executor"),
      stores: {
        held: {
          list: () => Effect.succeed([]),
          read: () => Effect.succeed(null),
          write: () => Effect.sync(() => void touched.add("held")),
        },
      } as never,
    });
    const exit = yield* removeOrganizationDurably(gone, step).pipe(
      Effect.andThen(
        cancelBillingAgain(gone, {
          wait: Effect.void,
          step,
          cancel: Effect.sync(() => {
            cancelled = true;
          }),
        }),
      ),
      Effect.provideService(OrganizationAppData, appData),
      Effect.provideService(OrganizationEmails, { start: () => Effect.void }),
      Effect.provideService(
        HostedExecutor,
        Effect.succeed({ owners: { remove: () => touch("owner") } } as never),
      ),
      Effect.provideService(OrganizationIcons, {} as OrganizationIcons["Service"]),
      Effect.provideService(OrganizationRemovals, removals),
      Effect.provideService(SessionAuthentication, {
        removeOrganization: () => Effect.succeed({ logo: null }),
      } as unknown as SessionAuthentication["Service"]),
      Effect.exit,
    );
    return { ran, touched: [...touched], cancelled, ended: Exit.isSuccess(exit) };
  });
