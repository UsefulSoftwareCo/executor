import { availableParallelism } from "node:os";

const override = process.env.TYPECHECK_CONCURRENCY;
if (override !== undefined && !/^[1-9][0-9]*$/.test(override)) {
  console.error(
    `TYPECHECK_CONCURRENCY must be a positive integer, got ${JSON.stringify(override)}.`,
  );
  process.exit(1);
}
export const concurrency =
  override === undefined
    ? Math.min(4, Math.max(2, Math.ceil(availableParallelism() / 4)))
    : Number(override);

const warningsMode = process.env.TYPECHECK_WARNINGS;
if (warningsMode !== undefined && warningsMode !== "all" && warningsMode !== "summary") {
  console.error(
    `TYPECHECK_WARNINGS must be "all" or "summary", got ${JSON.stringify(warningsMode)}.`,
  );
  process.exit(1);
}
const allWarnings = warningsMode === "all" || process.argv.slice(2).includes("--all-warnings");

const diagnosticStart = /^(?:(.+?)\(\d+,\d+\): )?(error|warning) TS(\d+): /;
type Warning = { readonly rule: string; readonly file: string };
const warnings: Array<Warning> = [];

const splitWarnings = (text: string) => {
  const kept: Array<string> = [];
  const found: Array<Warning> = [];
  let errors = 0;
  let current: { readonly file: string; readonly code: string; lines: Array<string> } | undefined;
  const finish = () => {
    if (current === undefined) return;
    const rule = /effect\((\w+)\)\s*$/.exec(current.lines.join("\n"))?.[1];
    found.push({ rule: rule ?? `TS${current.code}`, file: current.file });
    current = undefined;
  };
  for (const line of text.split("\n")) {
    const start = diagnosticStart.exec(line);
    if (start) {
      finish();
      if (start[2] === "warning") {
        current = { file: start[1] ?? "(project options)", code: start[3] ?? "", lines: [line] };
        continue;
      }
      errors++;
    } else if (current && line !== "") {
      current.lines.push(line);
      continue;
    } else {
      finish();
    }
    kept.push(line);
  }
  finish();
  return { kept: kept.join("\n"), warnings: found, errors };
};

export const report = (
  name: string,
  status: string,
  streams: ReadonlyArray<string>,
  code: number,
) => {
  const split = streams.map((raw) => ({ raw, ...splitWarnings(raw) }));
  const hidden = split.flatMap((stream) => stream.warnings);
  const summarize =
    !allWarnings && hidden.length > 0 && (code === 0 || split.some((stream) => stream.errors > 0));
  const counted = summarize ? `, ${hidden.length} warnings counted at the end` : "";
  process.stdout.write(`\n── ${name}: ${status}${counted}\n`);
  if (summarize) warnings.push(...hidden);
  for (const stream of split) process.stdout.write(summarize ? stream.kept : stream.raw);
};

const largestFirst = <T>(items: ReadonlyArray<T>, key: (item: T) => string) => {
  const groups = new Map<string, Array<T>>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups].sort((a, b) => b[1].length - a[1].length);
};

export const printWarnings = () => {
  if (warnings.length === 0) return;
  const rules = largestFirst(warnings, (warning) => warning.rule);
  const width = Math.max(...rules.map(([rule]) => rule.length));
  console.log(
    `\n${warnings.length} warnings by rule, with the files that have the most. ` +
      "`--all-warnings` or TYPECHECK_WARNINGS=all prints each one.",
  );
  for (const [rule, found] of rules) {
    const files = largestFirst(found, (warning) => warning.file);
    const top = files.slice(0, 3).map(([file, inFile]) => `${file} ${inFile.length}`);
    if (files.length > 3) top.push(`${files.length - 3} more files`);
    console.log(`${String(found.length).padStart(6)}  ${rule.padEnd(width)}  ${top.join(", ")}`);
  }
};
