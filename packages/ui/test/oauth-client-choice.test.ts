import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { HttpUrl, OAuthClientId } from "@executor-js/sdk/contracts";
import { Effect } from "effect";
import { chosenClient, savedElsewhere, type ClientChoice } from "../src/contracts/credentials.ts";
import declarations from "./oauth-client-choice.verifies.ts";

const saved = (id: string): ClientChoice => ({ kind: "registered", id: OAuthClientId.make(id) });
const first = saved("oac_first");
const second = saved("oac_second");
const current: ClientChoice = { kind: "current" };
const automatic: ClientChoice = { kind: "automatic" };
const manual: ClientChoice = { kind: "manual" };

tests(declarations, {
  "several-saved-clients-need-a-choice": property(
    {},
    () =>
      Effect.sync(() => {
        expect(chosenClient([first, second, manual], undefined)).toBeUndefined();
        expect(chosenClient([first, second, automatic, manual], undefined)).toBeUndefined();
        expect(chosenClient([first, manual], undefined)).toEqual(first);
        expect(chosenClient([first, automatic, manual], undefined)).toEqual(first);
        expect(chosenClient([automatic, manual], undefined)).toEqual(automatic);
        expect(chosenClient([manual], undefined)).toEqual(manual);
        expect(chosenClient([], undefined)).toBeUndefined();
        expect(chosenClient([current, first, second, manual], undefined)).toEqual(current);
        expect(chosenClient([current, manual], undefined)).toEqual(current);
      }),
    { runs: 1 },
  ),
  "an-unused-saved-client-is-explained": property(
    {},
    () =>
      Effect.sync(() => {
        const setup = {
          mode: "client-required",
          grant: "authorization_code",
          scopes: [],
          resource: { value: null, source: "none" },
          issuer: HttpUrl.make("https://auth.service.test/token"),
          clients: [],
        } as const;
        const namedIssuer = HttpUrl.make("https://auth.service.test");
        const unused = { ...setup, namedIssuer, savedForNamedIssuer: true } as const;
        expect(savedElsewhere(unused, "Service", [manual])).toBe(
          "Your saved client for auth.service.test can’t be used here, because that service doesn’t confirm the sign-in address Service uses. Enter the client’s details once more.",
        );
        for (const usable of [first, automatic, current])
          expect(savedElsewhere(unused, "Service", [usable, manual])).toBeUndefined();
        expect(savedElsewhere({ ...setup, namedIssuer }, "Service", [manual])).toBeUndefined();
        expect(savedElsewhere(setup, "Service", [manual])).toBeUndefined();
        expect(savedElsewhere("unresolved", "Service", [manual])).toBeUndefined();
      }),
    { runs: 1 },
  ),
  "a-removed-choice-is-asked-again": property(
    {},
    () =>
      Effect.sync(() => {
        expect(chosenClient([first, second, manual], second)).toEqual(second);
        expect(chosenClient([first, second, manual], manual)).toEqual(manual);
        expect(chosenClient([first, manual], second)).toBeUndefined();
        expect(chosenClient([first, automatic, manual], second)).toBeUndefined();
        expect(chosenClient([automatic, manual], second)).toBeUndefined();
        expect(chosenClient([manual], second)).toEqual(manual);
        expect(chosenClient([current, first, manual], second)).toBeUndefined();
        expect(chosenClient([current, manual], second)).toBeUndefined();
        expect(chosenClient([current, first, manual], current)).toEqual(current);
      }),
    { runs: 1 },
  ),
});
