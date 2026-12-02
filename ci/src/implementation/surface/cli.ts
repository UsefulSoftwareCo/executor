import { Option } from "effect";
import { CommandSpec } from "effect/cli";
import type { SurfaceFile } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { oneLine, sortLines } from "./schema-lines.ts";

const typeText = (type: CommandSpec.Type, typeName: string) =>
  type._tag === "Choice" ? type.values.map((value) => JSON.stringify(value)).join(" | ") : typeName;

const fallbackText = (fallback: CommandSpec.Fallback) =>
  fallback._tag === "Default" ? `default ${JSON.stringify(fallback.value)}` : fallback._tag;

const parameterFacts = (entry: CommandSpec.Flag | CommandSpec.Argument): ReadonlyArray<string> => [
  `${typeText(entry.type, entry.typeName)}${entry.metavar === undefined ? "" : ` as ${entry.metavar}`}`,
  entry.required ? "required" : "optional",
  ...(entry.variadic === undefined
    ? []
    : [`repeatable ${entry.variadic.min ?? 0}..${entry.variadic.max ?? "any"}`]),
  ...entry.fallbacks.map(fallbackText),
];

const commandLines = (spec: CommandSpec.Spec) => {
  const key = spec.path.join(" ");
  const lines = [`${key}  command`];
  if (spec.alias !== undefined) lines.push(`${key}  alias ${spec.alias}`);
  if (spec.unlisted) lines.push(`${key}  unlisted`);
  if (spec.description !== undefined)
    lines.push(`${key}  description: ${oneLine(spec.description)}`);
  if (spec.shortDescription !== undefined)
    lines.push(`${key}  short description: ${oneLine(spec.shortDescription)}`);
  spec.examples.forEach((example, index) =>
    lines.push(
      `${key}  example ${index + 1}: ${oneLine(example.command)}${example.description === undefined ? "" : ` — ${oneLine(example.description)}`}`,
    ),
  );
  const root = spec.path.length === 1;
  for (const flag of spec.flags) {
    if (flag.scope._tag === "Global" && !root) continue;
    const name = `${key}  flag --${flag.name}`;
    lines.push(`${name}: ${parameterFacts(flag).join(", ")}`);
    for (const alias of flag.aliases)
      lines.push(`${name}  alias ${alias.length === 1 ? "-" : "--"}${alias}`);
    if (flag.description !== undefined)
      lines.push(`${name}  description: ${oneLine(flag.description)}`);
    if (flag.hidden) lines.push(`${name}  hidden`);
    if (flag.negation !== undefined) lines.push(`${name}  negation --${flag.negation}`);
    if (flag.optionalValue !== undefined)
      lines.push(`${name}  value optional, defaults to ${JSON.stringify(flag.optionalValue)}`);
    if (flag.scope._tag === "Inherited")
      lines.push(`${name}  inherited from ${flag.scope.declaredBy.join(" ")}`);
    if (flag.scope._tag === "Global") lines.push(`${name}  global ${flag.scope.kind}`);
  }
  spec.arguments.forEach((argument, index) => {
    const name = `${key}  argument ${index + 1} <${argument.name}>`;
    lines.push(`${name}: ${parameterFacts(argument).join(", ")}`);
    if (argument.description !== undefined)
      lines.push(`${name}  description: ${oneLine(argument.description)}`);
  });
  for (const subcommand of spec.subcommands)
    if (subcommand.group !== undefined)
      lines.push(`${key}  subcommand ${subcommand.name} in group ${subcommand.group}`);
  return lines;
};

export const cliFiles = async (): Promise<{
  files: Array<SurfaceFile>;
  commands: ReadonlyArray<string>;
}> => {
  const { cli } = await import("../../../../apps/local/server/src/implementation/cli.ts");
  const specs: Array<CommandSpec.Spec> = [];
  const commands: Array<string> = [];
  const visit = (path: ReadonlyArray<string>) => {
    commands.push(path.join(" "));
    const spec = CommandSpec.resolve(cli, path);
    if (Option.isNone(spec))
      throw new Error(`The CLI lists the subcommand "${path.join(" ")}" but cannot resolve it`);
    specs.push(spec.value);
    for (const subcommand of spec.value.subcommands) visit([...path, subcommand.name]);
  };
  visit([cli.name]);
  const declared = 1 + specs.reduce((count, spec) => count + spec.subcommands.length, 0);
  if (declared !== specs.length)
    throw new Error(`The CLI declares ${declared} commands but ${specs.length} were described`);
  return {
    commands,
    files: [
      textFile(
        "cli/executor.txt",
        [
          `The \`executor\` command tree: ${specs.length} commands, resolved with Effect's CommandSpec from the tree bin.ts runs.`,
          "Global flags are listed once, on the root command. Descriptions are the help text each command prints.",
        ],
        sortLines(specs.flatMap(commandLines)),
      ),
    ],
  };
};
