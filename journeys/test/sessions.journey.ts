import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { signOut } from "../src/journeys/sessions.ts";
import { personToken, sessionUser, signInInBrowser, tokenStatus } from "./support/people.ts";

for (const declaration of [signOut.selfHost, signOut.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const security = `/account/security?organization=${hosted.organization?.slug ?? ""}`;
      yield* signInInBrowser(web, hosted, 1, security);
      yield* web.act("see the active sessions", (page) =>
        page.getByRole("list", { name: "Active sessions" }).waitFor(),
      );
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain("This browser");
      expect(listed).toContain("API client");
      yield* web.act("sign the other client out", async (page) => {
        const button = page.getByRole("button", { name: "Sign out API client" });
        await button.click();
        await button.waitFor({ state: "detached" });
      });
      const after = yield* web.checkpoint("signed-out");
      expect(after).not.toContain("API client");
      expect(yield* sessionUser(hosted)).toBe("null");
      expect(yield* tokenStatus(hosted, personToken(hosted))).toBe(200);
    }),
  );
