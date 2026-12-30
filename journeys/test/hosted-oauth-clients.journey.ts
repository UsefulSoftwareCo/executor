import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { edit, register, whoCanUse } from "../src/journeys/hosted-oauth-clients.ts";
import { chooseAccess, openAppTab, openSignedIn, saveAccess } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { callVault, deployVault } from "./support/hosted-vault.ts";
import { approveAtService, nameAccount } from "./support/oauth.ts";
import {
  editClient,
  listedClients,
  offeredClient,
  openClients,
  openAdvanced,
  openConnect,
  registerClient,
  signInWithOfferedClient,
} from "./support/oauth-clients.ts";

for (const declaration of [register.selfHost, register.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      yield* openClients(web, hosted);
      const client = yield* registerClient(
        web,
        provider,
        "Iv1.vault-team",
        "Everyone in the organization",
      );
      const registered = yield* web.checkpoint("registered");
      expect(registered).not.toContain("No OAuth clients yet.");
      yield* openConnect(web, hosted, app.id);
      yield* openAdvanced(web);
      const offered = yield* web.checkpoint("offered");
      expect(offered).toContain('combobox "OAuth client"');
      expect(yield* offeredClient(web)).toContain(client.id);
    }),
  );

for (const declaration of [whoCanUse.selfHost, whoCanUse.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, hosted, { id: app.id, name: "Vault" }, "Settings");
      yield* chooseAccess(web, "Everyone in the organization");
      yield* saveAccess(web);
      yield* openClients(web, hosted);
      yield* registerClient(web, provider, "Iv1.vault-owner", "Only me");
      yield* openConnect(web, member, app.id);
      yield* openAdvanced(web);
      const refused = yield* web.checkpoint("not-offered");
      expect(refused).not.toContain('combobox "OAuth client"');
      expect(refused).toContain('textbox "Client ID"');
      yield* openClients(web, hosted);
      yield* editClient(web, { audience: "Everyone in the organization" });
      yield* openConnect(web, member, app.id);
      yield* openAdvanced(web);
      const offered = yield* web.checkpoint("offered");
      expect(offered).toContain('combobox "OAuth client"');
    }),
  );

for (const declaration of [edit.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      yield* openClients(web, hosted);
      yield* registerClient(web, provider, "Iv1.vault-team", "Everyone in the organization");
      yield* openConnect(web, hosted, app.id);
      yield* signInWithOfferedClient(web);
      yield* approveAtService(web);
      yield* nameAccount(web, "Vault as admin");
      yield* openClients(web, hosted);
      const replacement = yield* editClient(web, { seed: { provider, id: "Iv1.vault-replaced" } });
      yield* web.checkpoint("edited");
      expect(yield* listedClients(web)).toContain(replacement?.id ?? "no replacement");
      const whoami = yield* callVault(hosted, app.id, "whoami").pipe(Effect.orDie);
      expect(JSON.stringify(whoami)).toContain('"login":"admin"');
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("see the app's accounts", (page) =>
        page.getByText("Vault as admin").first().waitFor(),
      );
      const still = yield* web.checkpoint("still-connected");
      expect(still).toContain("Vault as admin Working");
    }),
  );
