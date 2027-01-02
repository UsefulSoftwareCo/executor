import { expect } from "@effect/vitest";
import { checkoutCli, fixedAnswer, property, startFixedServer, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  answeredFor,
  buildReport,
  checkedFirst,
  onTheWire,
  removalFailures,
  unansweredDeclaration,
  reportedFor,
  reportedForUnreadable,
  unansweredDescribe,
  uncertainFailures,
} from "../testing/format-mismatch.ts";
import declarations from "./format-mismatch.verifies.ts";

const older = "0.0.1-beta.1";
const newer = "2.0.0-next.1";
const writtenForNewer = "written for apps 2";
const writtenForOlder = "written for the releases before apps 2";
const once = { runs: 1 };
const mismatched = [
  { index: `import { McpServer } from "apps";\n`, version: older },
  { index: `import { defineApp } from "apps";\n`, version: newer },
];
const answersTo = (failures: typeof uncertainFailures) =>
  mismatched.flatMap(({ index, version }) =>
    failures.map((failed) => ({ failed, answered: answeredFor(failed, index, version) })),
  );
const uncertainAnswers = [
  ...answersTo(uncertainFailures),
  {
    failed: unansweredDeclaration,
    answered: answeredFor(unansweredDeclaration, `import { McpServer } from "apps";\n`, older),
  },
];
const Printed = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    details: Schema.Struct({ reason: Schema.String }),
  }),
});

const repeat = (text: string, length: number) => text.repeat(Math.floor(length / text.length));

const beforeImports = {
  "blank lines": (length: number) => repeat("\n", length),
  "unfinished imports": (length: number) => repeat("import {\n", length),
  "imports without a source": (length: number) => repeat("import a\n", length),
} as const;

const afterImports = {
  "blank lines": beforeImports["blank lines"],
  "names of one unfinished export": (length: number) => `export {${repeat(" app", length)}`,
  "unfinished exports": (length: number) => repeat("export {\n", length),
  "names of one unfinished default export": (length: number) =>
    `export {${repeat(" default", length)}`,
  "names of one export": (length: number) => `export {${repeat("a,", length)}}`,
  "blank lines in an export that opens late": (length: number) =>
    `export ${repeat(" ", length / 2)}{${repeat("\n", length / 2)}`,
} as const;

const quoted = {
  "a template": (text: string) => `const example = \`\n${text}\n\`;\n`,
  "a comment after code": (text: string) => `const a = 1; /*\n${text}\n*/\n`,
  "a comment after a comment": (text: string) => `/* a */ /*\n${text}\n*/\n`,
  "a string on two lines": (text: string) => `const example = "\\\n${text}";\n`,
  "a template after an import": (text: string) =>
    `import a from "a"; const example = \`\n${text}\n\`;\n`,
  "a template after an unfinished import": (text: string) =>
    `import a\nconst example = \`\n${text}\n\`;\n`,
} as const;

const keepsMessages = (answers: typeof uncertainAnswers) =>
  Effect.sync(() => {
    for (const { index, version } of mismatched)
      expect(reportedFor(index, version)).toContain("then deploy again");
    for (const { failed, answered } of answers) expect(answered.message).toBe(failed.message);
  });

const printsReasons = (answers: typeof uncertainAnswers) =>
  Effect.forEach(
    answers,
    ({ failed, answered }) =>
      Effect.gen(function* () {
        const host = yield* startFixedServer(
          {},
          {
            name: "host",
            methods: ["GET", "POST"],
            otherwise: fixedAnswer(422, yield* onTheWire(answered)),
          },
        );
        const cli = yield* checkoutCli({ host: host.url });
        const ended = yield* cli.run(
          ["apps", "deploy", "--app", "app_notes", "--commit", "0".repeat(40)],
          { environment: { EXECUTOR_API_KEY: "a-local-key" } },
        );
        expect(ended.exitCode).toBe(1);
        const { error } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Printed))(
          ended.rawStdout,
        );
        expect(error.message).toBe(failed.message);
        expect(error.details.reason).toBe(failed.reason);
      }),
    { concurrency: 4, discard: true },
  ).pipe(TestClock.withLive);

const hintsBeside = (sentence: string) =>
  Effect.sync(() => {
    const quotes = [
      sentence,
      `index.ts:3:14: ERROR: Expected ";" but found "${sentence}"`,
      `index.ts:3:14: ERROR: Unexpected end of file\n3 | // ${sentence}`,
      `${sentence}\nindex.ts:3:14: ERROR: Unexpected end of file`,
    ].slice(sentence === unansweredDescribe ? 0 : 1);
    for (const { index, version } of mismatched)
      for (const quote of quotes) {
        const answer = reportedFor(index, version, quote);
        expect(answer).toContain("then deploy again");
        expect(answer).toContain(`The build reported: ${quote}`);
      }
  });

const Spelling = Schema.Struct({
  quote: Schema.Literals(['"', "'"]),
  lineEnd: Schema.Literals(["\n", "\r\n"]),
  onSeveralLines: Schema.Boolean,
  typeImport: Schema.Literals(["", "type "]),
  renamed: Schema.Literals(["", " as Renamed"]),
  exported: Schema.Literals(["constant", "list", "default list"]),
  quotedIn: Schema.Literals([
    "a template",
    "a comment after code",
    "a comment after a comment",
    "a string on two lines",
    "a template after an import",
    "a template after an unfinished import",
  ]),
});

tests(declarations, {
  "reads-long-sources": property(
    {
      before: Schema.Literals(["blank lines", "unfinished imports", "imports without a source"]),
      after: Schema.Literals([
        "blank lines",
        "names of one unfinished export",
        "unfinished exports",
        "names of one unfinished default export",
        "names of one export",
        "blank lines in an export that opens late",
      ]),
      length: Schema.Int.check(Schema.isBetween({ minimum: 100_000, maximum: 450_000 })),
      imported: Schema.Literals([
        `import { McpServer } from "apps";`,
        `import { Layer } from "effect";`,
      ]),
    },
    ({ before, after, length, imported }) =>
      Effect.sync(() => {
        const code = `${imported}\n${afterImports[after](length)}\nexport const app = 1;\n`;
        const long = `${beforeImports[before](length)}\n${code}`;
        expect(reportedFor(long, older)).toContain(writtenForNewer);
        expect(reportedFor("\n".repeat(1_000_000) + code, older)).toBe(buildReport);
        expect(reportedForUnreadable()).toBe(buildReport);
      }),
  ),
  "reads-ordinary-imports": property({ spelling: Spelling }, ({ spelling }) =>
    Effect.sync(() => {
      const { quote, lineEnd, onSeveralLines, typeImport, renamed, exported, quotedIn } = spelling;
      const gap = onSeveralLines ? lineEnd : " ";
      const list = (...names: ReadonlyArray<string>) =>
        `{${gap}${names.map((name) => `${name},${gap}`).join("")}}`;
      const imported = (names: ReadonlyArray<string>, from: string) =>
        `import ${list(...names)} from ${quote}${from}${quote};${lineEnd}`;
      const ending = {
        constant: `export const app = 1;${lineEnd}`,
        list: `const live = 1;${lineEnd}export ${list("live as app")};${lineEnd}`,
        "default list": `const app = 1;${lineEnd}export ${list("app as default")};${lineEnd}`,
      }[exported];

      const ofApps2 =
        imported(["type Provider", `${typeImport}Session${renamed}`], "apps") + ending;
      expect(reportedFor(ofApps2, older)).toContain(writtenForNewer);
      expect(reportedFor(ofApps2)).toContain(writtenForNewer);
      expect(reportedFor(ofApps2)).toContain(buildReport);
      const ofDefineApp = imported(["query", `defineApp${renamed}`], "apps") + ending;
      expect(reportedFor(ofDefineApp, newer)).toContain(writtenForOlder);
      const ofEffect = imported([`${typeImport}Layer${renamed}`], "effect") + ending;
      const answer = reportedFor(ofEffect, older);
      if (exported === "default list") expect(answer).toBe(buildReport);
      else expect(answer).toContain(writtenForNewer);
      expect(reportedFor(imported(["Session"], "other") + ending, older)).toBe(buildReport);
      const commented = `import ${list("Session")} /* from ${quote}apps${quote} */ from "other";\n`;
      expect(reportedFor(commented + ending, older)).toBe(buildReport);
      const onlyQuoted = quoted[quotedIn](`import { Session } from 'apps';`);
      expect(reportedFor(onlyQuoted + ending, older)).toBe(buildReport);
      const quotedApp = quoted[quotedIn]("export const app = 1;");
      expect(reportedFor(`import { Layer } from "effect";\n${quotedApp}`, older)).toBe(buildReport);
      const disabled = `/*${lineEnd}${imported(["defineApp"], "apps")}*/${lineEnd}`;
      expect(reportedFor(`${disabled}${ofApps2}// the end${lineEnd}`, older)).toContain(
        writtenForNewer,
      );
    }),
  ),
  "keeps-an-uncertain-answer": property({}, () => keepsMessages(uncertainAnswers), once),
  "keeps-an-uncertain-reason-in-json": property({}, () => printsReasons(uncertainAnswers), once),
  "hints-beside-a-quoted-check-first": property(
    { sentence: Schema.Literals(checkedFirst) },
    ({ sentence }) => hintsBeside(sentence),
  ),
  "hints-beside-a-quoted-time-limit": property({}, () => hintsBeside(unansweredDescribe), once),
  "keeps-the-answer-of-an-app-being-deleted": property(
    {},
    () => keepsMessages(answersTo(removalFailures)),
    once,
  ),
  "keeps-the-reason-of-an-app-being-deleted-in-json": property(
    {},
    () => printsReasons(answersTo(removalFailures)),
    once,
  ),
});
