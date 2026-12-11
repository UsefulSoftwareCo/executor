import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { deploy, hidden, noVersion, overview, source } from "../src/journeys/hosted-app.ts";
import { openSignedIn, seeApp } from "./support/hosted.ts";
import { shareApp } from "./support/hosted-notebook.ts";
import { appPath, createGreeter } from "./support/hosted-apps.ts";

for (const declaration of [noVersion.selfHost, noVersion.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* openSignedIn(web, hosted, appPath(hosted, app.id));
      yield* web.act("see the app", (page) =>
        page.getByRole("heading", { level: 1, name: /Greeter/u }).waitFor(),
      );
      const tree = yield* web.checkpoint("no-version");
      expect(tree).toContain("No version yet");
    }),
  );

for (const declaration of [source.selfHost, source.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* app.commit("Bonjour", "Greet in French");
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=source`);
      yield* web.act("choose index.ts", (page) =>
        page
          .getByRole("button", { name: /index\.ts/u })
          .first()
          .click(),
      );
      yield* web.act("see its contents", (page) =>
        page
          .getByText(/Bonjour/u)
          .first()
          .waitFor(),
      );
      yield* web.checkpoint("files");
      yield* web.act("open History", (page) =>
        page
          .getByRole("tab", { name: /History/u })
          .or(page.getByRole("link", { name: /History/u }))
          .first()
          .click(),
      );
      yield* web.act("see the commits", (page) =>
        page.getByText("Greet in French").first().waitFor(),
      );
      const history = yield* web.checkpoint("history");
      expect(history).toContain("Greet in French");
    }),
  );

for (const declaration of [deploy.selfHost, deploy.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=source`);
      yield* web.act("deploy the newest commit", (page) =>
        page
          .getByRole("button", { name: /Deploy latest/u })
          .first()
          .click(),
      );
      yield* web.act("see the deploy finish", (page) =>
        page.getByText("Deployed. New calls use this version.").waitFor(),
      );
      yield* web.checkpoint("deployed");
      yield* app.commit("Bonjour", "Greet in French");
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see the newer commit", (page) =>
        page.getByRole("link", { name: "History: 2 recent commits" }).waitFor(),
      );
      const marked = yield* web.checkpoint("not-deployed");
      expect(marked).toContain("1 newer commit not deployed");
    }),
  );

for (const declaration of [overview.selfHost, overview.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* app.deploy;
      yield* openSignedIn(web, hosted, appPath(hosted, app.id));
      yield* web.act("see its tools preview", (page) =>
        page
          .getByRole("region", { name: "App tools preview" })
          .getByRole("link", { name: /hello/ })
          .waitFor(),
      );
      const shown = yield* web.checkpoint("overview");
      expect(shown).toContain('region "App accounts"');
      expect(shown).toContain('region "App source"');
      yield* web.act("choose View all tools", (page) =>
        page
          .getByRole("region", { name: "App tools preview" })
          .getByRole("link", { name: "View all" })
          .click(),
      );
      yield* web.act("see the Tools tab", (page) =>
        page.getByRole("navigation", { name: "App tools" }).waitFor(),
      );
      yield* web.checkpoint("tools");
      yield* web.act("go back to the overview", (page) => page.goBack());
      yield* web.act("choose View files", (page) =>
        page
          .getByRole("region", { name: "App source" })
          .getByRole("link", { name: "View files" })
          .click(),
      );
      yield* web.act("see the Source tab", (page) =>
        page.getByRole("heading", { name: "Working source" }).waitFor(),
      );
      const files = yield* web.checkpoint("source");
      expect(files).toContain('button "index.ts"');
    }),
  );

for (const declaration of [hidden.selfHost, hidden.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openSignedIn(web, member, appPath(hosted, app.id));
      yield* seeApp(web);
      const seen = yield* web.checkpoint("member");
      expect(seen).toContain('heading "Greeter overview"');
      expect(seen).not.toContain('link "Source"');
      expect(seen).not.toContain('link "Versions"');
    }),
  );
