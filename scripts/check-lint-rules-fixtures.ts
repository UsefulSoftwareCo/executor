export interface Fixture {
  readonly name: string;
  readonly rule: string;
  readonly source: string;
  readonly reports: number;
}

const lines = (...text: ReadonlyArray<string>) => text.map((line) => `${line}\n`).join("");

export const fixtures: ReadonlyArray<Fixture> = [
  {
    name: "a file URL's pathname read where it is made",
    rule: "executor/no-file-url-pathname",
    source: lines('export const dir = new URL(".", import.meta.url).pathname;'),
    reports: 1,
  },
  {
    name: "a file URL bound to a const, its pathname read later",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'const here = new URL(".", import.meta.url);',
      "export const dir = here.pathname;",
    ),
    reports: 1,
  },
  {
    name: "a file URL passed through two consts inside a function",
    rule: "executor/no-file-url-pathname",
    source: lines(
      "export const dir = () => {",
      '  const here = new URL("../", import.meta.url);',
      "  const again = here;",
      "  return again.pathname;",
      "};",
    ),
    reports: 1,
  },
  {
    name: "a const URL of a web address",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'const site = new URL("https://example.com/a");',
      "export const path = site.pathname;",
    ),
    reports: 0,
  },
  {
    name: "a let bound to a file URL, which may be reassigned",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'let here = new URL(".", import.meta.url);',
      'here = new URL("https://example.com/");',
      "export const path = here.pathname;",
    ),
    reports: 0,
  },
];
