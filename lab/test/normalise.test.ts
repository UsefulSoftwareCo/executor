import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { makeNormaliser, shownVolatileText } from "../src/implementation/normalise.ts";
import declarations from "./normalise.verifies.ts";

const t0 = Date.UTC(2030, 0, 1);
const byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));
const uuidBytes = Schema.Array(byte).check(Schema.isBetweenLength(16, 16));
const word = Schema.Literals(["apps", "deploy", "executor-local", "port", "4312", "ready", "ok"]);
const prefix = Schema.Literals(["", "app_", "acc_", "con_"]);
const keyCharacter = Schema.Literals([
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_",
]);

const hex = (bytes: ReadonlyArray<number>) =>
  bytes.map((value) => value.toString(16).padStart(2, "0")).join("");
const uuidOf = (bytes: ReadonlyArray<number>) => {
  const text = hex(bytes);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
};
const rawId = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;
const rawTime = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;
const decimalDigit = Schema.Literals(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
const generatedAlphabet = Schema.Literals([
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "0123456789",
]);
const generatedPicks = Schema.Array(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 61 })),
);
const commitDigits = Schema.Array(
  Schema.Literals(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "a", "b", "c", "d", "e", "f"]),
).check(Schema.isBetweenLength(7, 12));

tests(declarations, {
  "hides-ids-and-times": property(
    {
      ids: Schema.Array(uuidBytes).check(Schema.isBetweenLength(1, 4)),
      picks: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))).check(
        Schema.isBetweenLength(1, 6),
      ),
      prefix,
      upper: Schema.Boolean,
      offsets: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: -86_400_000, maximum: 86_400_000 })),
      ).check(Schema.isBetweenLength(1, 4)),
      words: Schema.Array(word).check(Schema.isBetweenLength(0, 6)),
      reference: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 31 })),
      ).check(Schema.isBetweenLength(14, 14)),
      lettersOnly: Schema.Boolean,
    },
    ({ ids, picks, prefix, upper, offsets, words, reference, lettersOnly }) =>
      Effect.sync(() => {
        const normaliser = makeNormaliser({ t0 });
        const alphabet = lettersOnly
          ? "abcdefghjkmnpqrstvwxyz"
          : "0123456789abcdefghjkmnpqrstvwxyz";
        const call = `call_${reference.map((index) => alphabet[index % alphabet.length]).join("")}`;
        expect(makeNormaliser({ t0 }).text(`Reference ${call}.`)).toMatch(
          /^Reference <id:\d+>\.$/u,
        );
        expect(
          makeNormaliser({ t0 }).text(
            "did:web:localhost%3A41147:publishers:7p3pg542tkpwvn4crcqcw7xo at /publishers/7p3pg542tkpwvn4crcqcw7xo/did.json",
          ),
        ).toBe("did:web:<loopback>:publishers:<id:1> at /publishers/<id:1>/did.json");
        const pool = ids.map(uuidOf);
        const chosen = picks.map((pick) => `${prefix}${pool[pick % pool.length] ?? ""}`);
        const shown = picks.map((pick, index) => {
          const uuid = pool[pick % pool.length] ?? "";
          return `${prefix}${upper && index % 2 === 1 ? uuid.toUpperCase() : uuid}`;
        });
        const records = shown.map((id, index) => ({
          id,
          createdAt: new Date(t0 + (offsets[index % offsets.length] ?? 0)).toISOString(),
          updatedAt: t0 + (offsets[index % offsets.length] ?? 0),
        }));
        const result = normaliser.value({ records, note: words.join(" ") }) as {
          readonly records: ReadonlyArray<{ id: string; createdAt: string; updatedAt: string }>;
          readonly note: string;
        };
        const text = JSON.stringify(result.records);
        expect(text).not.toMatch(rawId);
        expect(text).not.toMatch(rawTime);
        const placeholders = new Map<string, string>();
        result.records.forEach((record, index) => {
          const key = (chosen[index] ?? "").toLowerCase();
          expect(record.id).toMatch(/^<id:\d+>$/u);
          expect(placeholders.get(key) ?? record.id).toBe(record.id);
          placeholders.set(key, record.id);
          expect(record.createdAt).toMatch(/^<t:(?:\+0|[+-]\d+(?:ms|s|m|h|d))>$/u);
          expect(record.updatedAt).toBe(record.createdAt);
        });
        const order = [...new Set(chosen.map((id) => id.toLowerCase()))];
        expect(order.map((key) => placeholders.get(key))).toEqual(
          order.map((_, index) => `<id:${index + 1}>`),
        );
        expect(result.note).toBe(words.join(" "));
      }),
  ),
  "hides-shown-times-and-commits": property(
    {
      at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_000_000_000_000 })),
      commits: Schema.Array(commitDigits).check(Schema.isBetweenLength(1, 3)),
      numeric: Schema.Array(decimalDigit).check(Schema.isBetweenLength(7, 12)),
      duration: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
      address: Schema.Array(byte).check(Schema.isBetweenLength(4, 4)),
      start: Schema.Array(keyCharacter).check(Schema.isBetweenLength(1, 8)),
    },
    ({ at, commits, numeric, duration, address, start }) =>
      Effect.sync(() => {
        const journey = makeNormaliser({ t0: undefined });
        const controlled = makeNormaliser({ t0 });
        const moment = new Date(at);
        const shownAs = (options: Intl.DateTimeFormatOptions) =>
          moment.toLocaleString("en-US", { timeZone: "UTC", ...options });
        const times = [
          shownAs({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
          shownAs({ month: "short", day: "numeric", year: "numeric" }),
          shownAs({ month: "short", day: "numeric" }),
          shownAs({}),
        ];
        for (const time of times) {
          expect(journey.text(`Active ${time} · live`)).toBe("Active <time> · live");
          expect(controlled.text(`Active ${time} · live`)).toBe(`Active ${time} · live`);
        }
        const all = [...commits.map((digits) => digits.join("")), numeric.join("")];
        const placeholders = new Map<string, string>();
        for (const commit of all) {
          const quoted = /^\d+$/u.test(commit) ? `"${commit}"` : commit;
          const line = journey.text(`  - code: ${quoted}`);
          expect(line).toMatch(/^ {2}- code: <id:\d+>$/u);
          expect(placeholders.get(commit) ?? line).toBe(line);
          placeholders.set(commit, line);
          expect(controlled.text(`  - code: ${quoted}`)).toBe(`  - code: ${quoted}`);
          const mixed = /\d/u.test(commit) && /[a-f]/u.test(commit);
          expect(journey.text(`at ${commit} now`)).toBe(
            mixed ? `at ${line.slice("  - code: ".length)} now` : `at ${commit} now`,
          );
          expect(controlled.text(`at ${commit} now`)).toBe(`at ${commit} now`);
        }
        expect(new Set(placeholders.values()).size).toBe(new Set(all).size);
        const shownDuration =
          duration < 1000 ? `${duration} ms` : `${(duration / 1000).toFixed(1)} s`;
        expect(journey.text(`Succeeded ${shownDuration} ago`)).toBe("Succeeded <duration> ago");
        expect(controlled.text(`Succeeded ${shownDuration} ago`)).toBe(
          `Succeeded ${shownDuration} ago`,
        );
        expect(journey.text("version 2.5.1 s3 10 msgs")).toBe("version 2.5.1 s3 10 msgs");
        expect(journey.value({ toolCalls: [{ name: "greet", durationMs: duration }] })).toEqual({
          toolCalls: [{ name: "greet", durationMs: "<duration>" }],
        });
        expect(controlled.value({ toolCalls: [{ name: "greet", durationMs: duration }] })).toEqual({
          toolCalls: [{ name: "greet", durationMs: duration }],
        });
        const shownAddress = `${address.join(".")} · Last active`;
        const other = [...address.slice(0, 3), ((address[3] ?? 0) + 1) % 256].join(".");
        expect(journey.text(shownAddress)).toBe("<address:1> · Last active");
        expect(journey.text(`API client ${address.join(".")} · Last active`)).toBe(
          "API client <address:1> · Last active",
        );
        expect(journey.text(`${other} · Last active`)).toBe("<address:2> · Last active");
        expect(controlled.text(shownAddress)).toBe(shownAddress);
        expect(journey.text(`listening on ${address.join(".")}`)).toBe(
          `listening on ${address.join(".")}`,
        );
        expect(journey.text("bound to 127.0.0.1")).toBe("bound to 127.0.0.1");
        expect(journey.text("HeadlessChrome/131.0.0.0 Safari")).toBe(
          "HeadlessChrome/131.0.0.0 Safari",
        );
        expect(journey.text("version 0.0.1-beta.148")).toBe("version 0.0.1-beta.148");
        const shownKey = `  - code: exp_${start.join("")}…`;
        expect(journey.text(shownKey)).toBe("  - code: exp_<key-start>…");
        expect(controlled.text(shownKey)).toBe(shownKey);
        const wholeKey = `  - textbox "New token": exp_${start.join("").padEnd(64, "x")}`;
        expect(journey.text(wholeKey)).toBe('  - textbox "New token": exp_<key>');
        const providerId = `prv_${"0123456789abcdef".repeat(4)}`;
        expect(journey.text(`"provider": "${providerId}"`)).toMatch(/^"provider": "<id:\d+>"$/u);
      }),
  ),
  "hides-generated-ids": property(
    {
      alphabets: Schema.Array(generatedAlphabet).check(Schema.isBetweenLength(2, 2)),
      picks: Schema.Array(generatedPicks.check(Schema.isBetweenLength(32, 32))).check(
        Schema.isBetweenLength(2, 2),
      ),
      shift: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 61 })),
    },
    ({ alphabets, picks, shift }) =>
      Effect.sync(() => {
        const made = picks.map((indexes, which) => {
          const alphabet = alphabets[which] ?? "";
          return indexes.map((index) => alphabet[index % alphabet.length]).join("");
        });
        const first = made[0] ?? "";
        const alphabet = alphabets[1] ?? "";
        const second =
          made[1] === first
            ? first.slice(0, -1) +
              alphabet[(alphabet.indexOf(first.at(-1) ?? "") + 1 + shift) % alphabet.length]
            : (made[1] ?? "");
        const context = (id: string, other: string) =>
          [
            `Next: connect accounts /setup/accounts?grantId=${id}&step=2`,
            `Open http://<loopback>/mcp/approve/${other}?grantId=${id}`,
            `{"grantId":"${id}","client":"${other}"}`,
            `grantId=pat%3A%257B%2522token%2522%253A%2522${id}%2522%257D`,
            `grant_${id} for ${other}.`,
          ].join("\n");
        for (const t of [t0, undefined]) {
          const normaliser = makeNormaliser({ t0: t });
          expect(normaliser.text(context(first, second))).toBe(
            [
              "Next: connect accounts /setup/accounts?grantId=<id:1>&step=2",
              "Open http://<loopback>/mcp/approve/<id:2>?grantId=<id:1>",
              '{"grantId":"<id:1>","client":"<id:2>"}',
              "grantId=pat%3A%257B%2522token%2522%253A%2522<id:1>%2522%257D",
              "<id:3> for <id:2>.",
            ].join("\n"),
          );
        }
        const journey = makeNormaliser({ t0: undefined });
        for (const stable of [
          "hosted-connect-oauth.ended-cloud",
          "abcdefghijklmnopqrstuvwxyzABCDE",
          "abcdefghijklmnopqrstuvwxyzABCDEFG",
          `${first}x`,
          `${first}-v2`,
        ])
          expect(journey.text(`see ${stable} here`)).toBe(`see ${stable} here`);
      }),
  ),
  "hides-shown-relative-times": property(
    {
      seconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 * 365 * 86_400 })),
      unit: Schema.Literals(["minute", "hour", "day", "month", "year"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 })),
    },
    ({ seconds, unit, count }) =>
      Effect.sync(() => {
        const journey = makeNormaliser({ t0: undefined });
        const controlled = makeNormaliser({ t0 });
        const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
        const units = [
          ["year", 365 * 86_400],
          ["month", 30 * 86_400],
          ["day", 86_400],
          ["hour", 3_600],
          ["minute", 60],
        ] as const;
        const found = units.find(([, size]) => seconds >= size);
        const phrases = [
          found === undefined
            ? format.format(0, "second")
            : format.format(-Math.floor(seconds / found[1]), found[0]),
          format.format(-count, unit),
        ];
        const screenshot = (text: string) =>
          shownVolatileText.reduce(
            (shown, [source, token]) => shown.replace(new RegExp(source, "gu"), token),
            text,
          );
        for (const phrase of phrases) {
          expect(journey.text(`          - time: ${phrase}`)).toBe("          - time: <time>");
          expect(controlled.text(`          - time: ${phrase}`)).toBe(
            `          - time: ${phrase}`,
          );
          expect(screenshot(phrase)).toBe("<time>");
        }
        for (const stable of [
          '  - button "Run now"',
          '    - link "Skip for now":',
          "    - text: Last year",
          "  - paragraph: No app uses this account now.",
          "  - text: Every app · Last used",
        ]) {
          expect(journey.text(stable)).toBe(stable);
          expect(screenshot(stable.replace(/^\s*- \w+: ?/u, ""))).not.toBe("<time>");
        }
      }),
  ),
  "hides-bare-clock-times": property(
    {
      at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_000_000_000_000 })),
      seconds: Schema.Boolean,
      lead: Schema.Literals(["Expires at", "Next run", "heartbeat · Expires"]),
    },
    ({ at, seconds, lead }) =>
      Effect.sync(() => {
        const journey = makeNormaliser({ t0: undefined });
        const controlled = makeNormaliser({ t0 });
        const clock = new Date(at).toLocaleTimeString("en-US", {
          timeZone: "UTC",
          hour: "numeric",
          minute: "2-digit",
          ...(seconds ? { second: "2-digit" } : {}),
        });
        expect(journey.text(`${lead} ${clock}.`)).toBe(`${lead} <time>.`);
        expect(journey.text(`  - time: ${clock}`)).toBe("  - time: <time>");
        expect(controlled.text(`${lead} ${clock}.`)).toBe(`${lead} ${clock}.`);
        expect(journey.text(`version 1:30 of 12:45`)).toBe("version 1:30 of 12:45");
      }),
  ),
});
