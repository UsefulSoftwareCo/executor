export const privateText = "private-text-an-app-put-in-its-error";

const answer = (body: string) => `export default { async fetch() { ${body} } };`;

export const dataCases = {
  healthy: {
    release: "this",
    code: answer(`return Response.json({ ok: true, value: [] });`),
  },
  "throws-in-a-call": {
    release: "this",
    code: answer(`throw new TypeError("${privateText}");`),
  },
  "throws-while-loading": {
    release: "this",
    code: `throw new Error("${privateText}");\n${answer("")}`,
  },
  "names-a-platform-failure": {
    release: "this",
    code: answer(`throw new Error("Network connection lost. ${privateText}");`),
  },
  "answers-too-much": {
    release: "this",
    code: answer(
      `return Response.json({ ok: true, value: "${privateText}".padEnd(33 * 1024 * 1024, "x") });`,
    ),
  },
  "older-supervisor": { release: "older", code: answer("") },
  "later-supervisor": { release: "later", code: answer("") },
} as const;
export type DataCase = keyof typeof dataCases;

export interface RecordedSpan {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
  readonly events: string;
  readonly ended: string;
}
export interface DataOutcome {
  readonly app: DataCase;
  readonly answered: boolean;
  readonly caller: string;
  readonly olderRunnerReads: string;
  readonly runner: ReadonlyArray<RecordedSpan>;
  readonly supervisor: ReadonlyArray<RecordedSpan>;
}
export interface DataReport {
  readonly outcomes: ReadonlyArray<DataOutcome>;
  readonly logged: ReadonlyArray<string>;
}
export const reportMark = "data failures: ";
