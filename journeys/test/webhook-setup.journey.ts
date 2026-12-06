import { expect } from "@effect/vitest";
import { seedStandIn } from "@executor-js/lab";
import { Effect } from "effect";
import { journey, type JourneyContext } from "../src/implementation/harness.ts";
import type { CliDriver, LocalInstance, StandIn } from "@executor-js/lab";
import { cancel, finish, invalid } from "../src/journeys/webhook-setup.ts";
import { openAppTab } from "./support/dashboard.ts";
import {
  addHookAtService,
  addSignals,
  cancelSetup,
  connectSignals,
  enterInvalidDetails,
  finishSetup,
  openSetup,
  readSetup,
  removeHookAtService,
  seeSubscription,
  signalsConfiguration,
  watching,
} from "./support/signals.ts";

type Web = Parameters<typeof openAppTab>[0] &
  Parameters<typeof openSetup>[0] & {
    readonly signIn: JourneyContext<typeof finish>["web"]["signIn"];
  };

const webhooksTab = (web: Web, local: LocalInstance) =>
  Effect.gen(function* () {
    yield* web.act("open Apps", (page) => page.goto(`${local.origin}/apps`));
    yield* openAppTab(web, local, "Signals", "Webhooks");
    yield* seeSubscription(web);
  });

const signalsSetup = ({
  cli,
  local,
  provider,
  web,
}: {
  readonly cli: CliDriver;
  readonly local: LocalInstance;
  readonly provider: StandIn;
  readonly web: Web;
}) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { repos: [{ owner: "admin", name: "notes", auto_init: true }] });
    yield* addSignals(cli);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Signals", "Accounts");
    yield* connectSignals(web, "Signals token");
    yield* web.act("open Apps", (page) => page.goto(`${local.origin}/apps`));
    yield* openAppTab(web, local, "Signals", "Webhooks");
    yield* web.act("save the webhook configuration", async (page) => {
      const field = page.getByRole("textbox", { name: signalsConfiguration });
      if (!(await field.isVisible())) await page.getByText(signalsConfiguration).first().click();
      await field.fill(watching);
      await page.getByRole("button", { name: "Save webhook configuration" }).click();
      await page
        .getByRole("link", { name: "Complete setup" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor();
    });
    yield* openSetup(web);
  });

journey(finish, (context) =>
  Effect.gen(function* () {
    const { local, provider, web } = context;
    yield* signalsSetup(context);
    yield* addHookAtService(provider, yield* readSetup(web));
    yield* finishSetup(web);
    const ready = yield* web.checkpoint("ready");
    expect(ready).toContain("You can return to your agent.");
    yield* webhooksTab(web, local);
    const active = yield* web.checkpoint("active");
    expect(active).toContain("active");
    yield* removeHookAtService(provider);
    yield* webhooksTab(web, local);
    const unchanged = yield* web.checkpoint("unchanged");
    expect(unchanged).toContain("active");
  }),
);

journey(cancel, (context) =>
  Effect.gen(function* () {
    const { local, web } = context;
    yield* signalsSetup(context);
    yield* cancelSetup(web);
    yield* webhooksTab(web, local);
    const cancelled = yield* web.checkpoint("cancelled");
    expect(cancelled).not.toContain("active");
  }),
);

journey(invalid, (context) =>
  Effect.gen(function* () {
    const { web } = context;
    yield* signalsSetup(context);
    yield* enterInvalidDetails(web);
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Enter valid JSON.");
    expect(refused).toMatch(/button "Finish setup" \[disabled\]/u);
  }),
);
