import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Schema } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedVisitor } from "../../src/implementation/harness.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

const Organization = Schema.NonEmptyString.pipe(Schema.brand("OrganizationId"));
const App = Schema.NonEmptyString.pipe(Schema.brand("app"));
const Tool = Schema.NonEmptyString.pipe(Schema.brand("ToolName"));

const appApi = (person: HostedVisitor, app: string) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    return {
      api: yield* person.host.api(HostedApi),
      params: {
        organization: yield* Schema.decodeUnknownEffect(Organization)(person.organization.id),
        app: yield* Schema.decodeUnknownEffect(App)(app),
      },
    };
  }).pipe(Effect.orDie);

export const accountLink = (person: HostedVisitor, app: string, requirement: string) =>
  Effect.gen(function* () {
    const { api, params } = yield* appApi(person, app);
    const made = yield* api.appAccounts.userConnect({
      params: { ...params, requirement },
      payload: {},
    });
    return made.url;
  }).pipe(Effect.orDie);

export const linkedAccounts = (person: HostedVisitor, app: string) =>
  Effect.gen(function* () {
    const { api, params } = yield* appApi(person, app);
    return yield* api.appAccounts.userList({ params });
  }).pipe(Effect.orDie);

export const callTool = (
  person: HostedVisitor,
  app: string,
  tool: string,
  input: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const { api, params } = yield* appApi(person, app);
    return yield* api.tools.call({
      params,
      payload: { tool: yield* Schema.decodeUnknownEffect(Tool)(tool), input },
    });
  });

export const becomeAtService = (web: Web, person: HostedVisitor) =>
  web.act("become another Executor user while at the service", async (page) => {
    await page.context().clearCookies({ domain: new URL(person.url).hostname });
    await page
      .context()
      .addCookies(person.cookies.map((cookie) => ({ ...cookie, url: person.url })));
  });
