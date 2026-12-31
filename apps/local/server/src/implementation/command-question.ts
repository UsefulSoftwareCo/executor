import type { LocalCommand, LocalCommandArgument } from "@executor-js/sdk/core";
import type { CommandQuestion } from "../contracts/local-commands.ts";

const code = (character: string) =>
  `‹U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}›`;
const plain = /^[\x21-\x7e]$/u;
const latin = /^[\p{Script=Latin}]$/u;
const hidden = /^[\p{C}\p{Z}\p{M}]$/u;

export const visibleText = (text: string) => {
  if (text === "") return "‹empty›";
  const characters = [
    ...text.replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu,
      "\uFFFD",
    ),
  ];
  return characters
    .map((character, index) => {
      if (character === " ") {
        const alone =
          index > 0 &&
          index < characters.length - 1 &&
          characters[index - 1] !== " " &&
          characters[index + 1] !== " ";
        return alone ? " " : "‹space›";
      }
      if (plain.test(character) || (latin.test(character) && !hidden.test(character)))
        return character;
      return hidden.test(character) ? code(character) : `${character}${code(character)}`;
    })
    .join("");
};

const argumentText = (argument: LocalCommandArgument) =>
  typeof argument === "string"
    ? visibleText(argument)
    : argument
        .map((piece) =>
          typeof piece === "string" ? visibleText(piece) : `‹secret ${piece.secret}›`,
        )
        .join("");

const rows = (command: LocalCommand): ReadonlyArray<readonly [string, string]> => [
  ["Program", visibleText(command.command)],
  ...command.args.map(
    (argument, index) => [`Argument ${index + 1}`, argumentText(argument)] as const,
  ),
  ["Folder", command.cwd === undefined ? "‹your home folder›" : visibleText(command.cwd)],
  ...Object.entries(command.env)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(
      ([name, value]) =>
        [`Variable ${name}`, typeof value === "string" ? visibleText(value) : "‹secret›"] as const,
    ),
];

export interface QuestionRow {
  readonly label: string;
  readonly now?: string;
  readonly before?: string;
}

export const questionRows = ({ command, before }: CommandQuestion): ReadonlyArray<QuestionRow> => {
  const now = rows(command);
  if (before === undefined) return now.map(([label, text]) => ({ label, now: text }));
  const earlier = new Map(rows(before));
  const current = new Map(now);
  return [
    ...now.map(([label, text]) => {
      const was = earlier.get(label);
      return was === text
        ? { label, now: text }
        : { label, now: text, before: was ?? "‹not there›" };
    }),
    ...[...earlier]
      .filter(([label]) => !current.has(label))
      .map(([label, text]) => ({ label, before: text, now: "‹removed›" })),
  ];
};

export const questionTitle = (question: CommandQuestion) =>
  question.before === undefined
    ? `Let the app "${visibleText(question.app)}" run a command on this computer?`
    : `The app "${visibleText(question.app)}" wants to run a changed command on this computer`;

export const questionNotes = (question: CommandQuestion): ReadonlyArray<string> => [
  "It runs as you, with access to your files and programs. Your answer covers exactly this command, not what the program may download or do later.",
  ...(question.before === undefined
    ? []
    : ["Lines marked CHANGED differ from the command you answered before."]),
  ...(question.secretChanged
    ? ["You answered this command before. Now one of its secrets has another value."]
    : []),
  ...(question.refused ? ["You refused this command earlier."] : []),
];
