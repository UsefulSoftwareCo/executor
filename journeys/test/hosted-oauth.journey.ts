import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { oauthSignIn } from "../src/journeys/hosted-stand-ins.ts";
import type { StandIn } from "@executor-js/lab";
import { openSignedIn } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { callVault, deployVault } from "./support/hosted-vault.ts";
import { nameAccount, openClientForm, registerClient } from "./support/oauth.ts";

type Web = Parameters<typeof openClientForm>[0] & Parameters<typeof openSignedIn>[0];

const connectAt = (web: Web, person: HostedPerson, provider: StandIn, app: string) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, person, `${appPath(person, app)}?view=accounts`);
    yield* openClientForm(web);
    const registered = yield* registerClient(web, provider);
    yield* web.act("sign in at the service", async (page) => {
      await page.getByRole("dialog").getByRole("button", { name: "Connect Vault" }).click();
      await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
    });
    return registered;
  });

for (const declaration of [oauthSignIn.selfHost, oauthSignIn.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const { redirect } = yield* connectAt(web, hosted, provider, app.id);
      expect(redirect).toBe(`${hosted.url}/api/oauth/callback`);
      const asked = yield* web.read("approve there as admin", async (page) => {
        await page.getByRole("button", { name: /admin@localhost/u }).click();
        const naming = page.getByRole("dialog", { name: "Name this account" });
        await naming.or(page.getByRole("alert")).first().waitFor();
        return naming.isVisible();
      });
      if (asked) yield* nameAccount(web, "Vault as admin");
      const connected = yield* web.checkpoint("connected");
      expect(connected).toContain("Vault as admin");
      if (hosted.npmRegistry === undefined) {
        const whoami = yield* callVault(hosted, app.id, "whoami").pipe(Effect.orDie);
        expect(JSON.stringify(whoami)).toContain('"login":"admin"');
        return;
      }
      const unlisted = yield* deployVault(hosted, provider, {
        name: "Mirror",
        tokenBase: hosted.npmRegistry,
      });
      yield* openSignedIn(web, hosted, `${appPath(hosted, unlisted.id)}?view=accounts`);
      const refused = yield* web.read(
        "connect an account for an app whose token URL this instance does not allow",
        async (page) => {
          await page.getByRole("button", { name: "Connect new account" }).click();
          const dialog = page.getByRole("dialog", { name: "Connect Vault" });
          await dialog.getByRole("alert").or(dialog.getByLabel("Client ID")).first().waitFor();
          return dialog.innerText();
        },
      );
      expect(refused).toContain("OAuth address blocked");
      expect(refused).not.toContain("Client ID");
    }),
  );
