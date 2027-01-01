import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { Base64 } from "effect/encoding";
import {
  credentialFetch,
  credentialKey,
  sealAccounts,
} from "../src/implementation/credential-handles.ts";
import {
  type MatchPart,
  matchParts,
  maxMatchSteps,
} from "../src/implementation/placement-match.ts";
import declarations from "./credential-templates.verifies.ts";

const longAfterNow = 4_102_444_800_000;

const accountId = Schema.decodeUnknownSync(Schema.String.pipe(Schema.brand("acc")));

const Text = Schema.String.check(Schema.isMaxLength(12), Schema.isPattern(/^[!-~]*$/u));

const template = [
  "Key ",
  { field: "region" },
  "/",
  { field: "user" },
  ":",
  { base64: [{ field: "user" }, ":", { field: "secret" }] },
];

const written = (region: string, user: string, secret: string) =>
  `Key ${region}/${user}:${Base64.encode(`${user}:${secret}`)}`;

const Part = Schema.Literals(["field", "handle", "base64", "a", ":", "=", "é"]);
const Piece = Schema.Literals(["", "a", ":", "é=", "YQ==", "exsec_a1_", "exsec2_0_", "exsec_"]);

const isKind = Schema.is(Schema.Literals(["field", "handle", "base64"]));

const lengths = (part: MatchPart, text: string): ReadonlyArray<number> => {
  if (typeof part === "object") return text.startsWith(part.text) ? [part.text.length] : [];
  if (part === "field") return Array.from({ length: text.length + 1 }, (_, length) => length);
  if (part === "handle") return (/^exsec2?_[0-9a-f]+_/u.exec(text) ?? []).map((all) => all.length);
  const run = /^[A-Za-z0-9+/]*/u.exec(text)?.[0].length ?? 0;
  const padded = /^[A-Za-z0-9+/]*={0,2}/u.exec(text)?.[0].length ?? 0;
  return Array.from({ length: padded + 1 }, (_, less) => padded - less).filter(
    (length) => length <= run || text.slice(run, length) === "=".repeat(length - run),
  );
};

const firstDivision = (
  parts: ReadonlyArray<MatchPart>,
  text: string,
): ReadonlyArray<string> | undefined => {
  const [part, ...others] = parts;
  if (part === undefined) return text === "" ? [] : undefined;
  for (const length of lengths(part, text)) {
    const rest = firstDivision(others, text.slice(length));
    if (rest !== undefined)
      return typeof part === "object" ? rest : [text.slice(0, length), ...rest];
  }
  return undefined;
};

tests(declarations, {
  "filled-request": property(
    { region: Text, user: Text, secret: Text, place: Schema.Literals(["header", "query"]) },
    ({ region, user, secret, place }) =>
      Effect.gen(function* () {
        const key = yield* credentialKey("test key");
        const clock = yield* makeControlledClock(longAfterNow);
        const sealed = yield* sealAccounts(
          {
            app: {
              service: {
                id: accountId("acc_1"),
                provider: {
                  name: "Service",
                  hosts: ["service.example"],
                  auth: {
                    key: {
                      type: "secrets",
                      label: "Key",
                      fields: {},
                      plain: ["region", "user"],
                      request: [{ in: place, name: "x-key", value: template }],
                    },
                  },
                },
                method: "key",
                fields: { region, user, secret },
              },
            },
          },
          { app: "app_1", key: Effect.succeed(key) },
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        const account = sealed.app["service"];
        const handle =
          account !== undefined && "fields" in account ? String(account.fields["secret"]) : "";
        expect(handle).not.toBe(secret);
        const send = (value: string) =>
          Effect.promise(async () => {
            const sent: Array<string | null> = [];
            const url = new URL("https://service.example/items");
            if (place === "query") url.searchParams.set("x-key", value);
            const response = await credentialFetch(
              new Request(url, place === "header" ? { headers: { "x-key": value } } : {}),
              {
                app: "app_1",
                key,
                egress: {
                  refusePrivateAddresses: false,
                  selfOrigin: undefined,
                  privateOrigins: [],
                },
                send: async (request) => {
                  sent.push(
                    place === "header"
                      ? request.headers.get("x-key")
                      : new URL(request.url).searchParams.get("x-key"),
                  );
                  return new Response("ok");
                },
              },
            );
            return { sent, ok: response.ok };
          });
        expect(yield* send(written(region, user, handle))).toEqual({
          sent: [written(region, user, secret)],
          ok: true,
        });
        for (const other of [`${written(region, user, handle)}!`, handle, `Key ${handle}`])
          expect(yield* send(other)).toEqual({ sent: [], ok: false });
      }),
  ),
  "template-parts": property(
    {
      template: Schema.Array(Schema.Struct({ part: Part, piece: Piece })).check(
        Schema.isMaxLength(4),
      ),
      first: Piece,
      last: Piece,
    },
    ({ template, first, last }) =>
      Effect.sync(() => {
        const parts: ReadonlyArray<MatchPart> = [
          "field",
          { text: ":" },
          "field",
          ...template.map(({ part }) => (isKind(part) ? part : { text: part })),
        ];
        const text = [
          `${first}:${last}:`,
          ...template.map(({ part, piece }) =>
            part === "handle" ? "exsec_a1_" : isKind(part) ? piece : part,
          ),
        ].join("");
        const steps = { left: maxMatchSteps };
        expect(matchParts(parts, text, steps)).toEqual(firstDivision(parts, text));
        expect(maxMatchSteps - steps.left).toBeLessThanOrEqual(
          (2 * parts.length + 1) * (text.length + 1),
        );
        expect(matchParts(parts, `${text}exsec_`, { left: maxMatchSteps })).toEqual(
          firstDivision(parts, `${text}exsec_`),
        );
        expect(matchParts(parts, text, { left: 0 })).toBeUndefined();
      }),
  ),
});
