import { expect } from "@effect/vitest";
import { seedStandIn, type StandIn } from "@executor-js/lab";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { cancel, finish, invalid } from "../src/journeys/hosted-webhook-setup.ts";
import { openAppTab } from "./support/hosted.ts";
import {
  addHookAtService,
  agentCreatesPushes,
  cancelSetup,
  connectSignals,
  createSignals,
  enterInvalidDetails,
  finishSetup,
  openSetup,
  readSetup,
  removeHookAtService,
  seeSubscription,
} from "./support/signals.ts";

type Web = Parameters<typeof openAppTab>[0] & Parameters<typeof openSetup>[0];
type Signals = { readonly id: string; readonly name: string };

const webhooksTab = (web: Web, hosted: HostedPerson, app: Signals) =>
  Effect.gen(function* () {
    yield* openAppTab(web, hosted, app, "Webhooks");
    yield* seeSubscription(web);
  });

const signalsSetup = ({
  hosted,
  provider,
  web,
}: {
  readonly hosted: HostedPerson;
  readonly provider: StandIn;
  readonly web: Web;
}) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { repos: [{ owner: "admin", name: "notes", auto_init: true }] });
    const created = yield* createSignals(hosted);
    const app = { id: created.id, name: "Signals" };
    yield* openAppTab(web, hosted, app, "Accounts");
    yield* connectSignals(web, "Signals token");
    yield* agentCreatesPushes(hosted, created);
    yield* webhooksTab(web, hosted, app);
    yield* openSetup(web);
    return { app };
  });

for (const declaration of [finish.selfHost, finish.cloud])
  journey(declaration, (context) =>
    Effect.gen(function* () {
      const { hosted, provider, web } = context;
      const { app } = yield* signalsSetup(context);
      yield* addHookAtService(provider, yield* readSetup(web));
      yield* finishSetup(web);
      const ready = yield* web.checkpoint("ready");
      expect(ready).toContain("You can return to your agent.");
      yield* webhooksTab(web, hosted, app);
      const active = yield* web.checkpoint("active");
      expect(active).toContain("active");
      yield* removeHookAtService(provider);
      yield* webhooksTab(web, hosted, app);
      const unchanged = yield* web.checkpoint("unchanged");
      expect(unchanged).toContain("active");
    }),
  );

for (const declaration of [cancel.selfHost, cancel.cloud])
  journey(declaration, (context) =>
    Effect.gen(function* () {
      const { hosted, web } = context;
      const { app } = yield* signalsSetup(context);
      yield* cancelSetup(web);
      yield* webhooksTab(web, hosted, app);
      const cancelled = yield* web.checkpoint("cancelled");
      expect(cancelled).not.toContain("active");
    }),
  );

for (const declaration of [invalid.selfHost, invalid.cloud])
  journey(declaration, (context) =>
    Effect.gen(function* () {
      const { web } = context;
      yield* signalsSetup(context);
      yield* enterInvalidDetails(web);
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("Enter valid JSON.");
      expect(refused).toMatch(/button "Finish setup" \[disabled\]/u);
    }),
  );
