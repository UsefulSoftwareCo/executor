import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedVisitor as HostedPerson } from "../../src/implementation/harness.ts";
import { openSignedIn } from "./hosted.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openOrganizationSettings = (web: Web, person: HostedPerson, tab?: string) =>
  openSignedIn(
    web,
    person,
    `/org/${person.organization?.slug ?? ""}/settings${tab === undefined ? "" : `?tab=${tab}`}`,
  );

export const openGroups = (web: Web, person: HostedPerson) =>
  openSignedIn(web, person, `/org/${person.organization?.slug ?? ""}/groups`);
