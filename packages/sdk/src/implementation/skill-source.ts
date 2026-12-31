import { folderSkillsEffect } from "apps/skills/effect";
import { Effect, Option, Result, Schema } from "effect";
import {
  AppSkillMetadata,
  AppSkillName,
  type SkillDefinitionInvalid,
  type SkillFileProblem,
  skillFileProblemText,
  skillFormatLimits,
} from "../contracts/skill-source.ts";
import { isTextFile, type SourceFile, type SourceTextFile } from "../contracts/source.ts";

export const prepareAppSkills = (files: ReadonlyArray<SourceFile>) =>
  folderSkillsEffect({ files: files.filter(isTextFile) });

const folderOf = (file: SourceFile) => /^skills\/([^/]+)\/./u.exec(file.path)?.[1];

const Manifest = Schema.fromJsonString(
  Schema.Struct({ dependencies: Schema.Struct({ apps: Schema.String }) }),
);
const firstWithOtherValues = 153;
const readsOnlyTextValues = (files: ReadonlyArray<SourceTextFile>) =>
  Option.match(
    Schema.decodeUnknownOption(Manifest)(
      files.find((file) => file.path === "package.json")?.content,
    ),
    {
      onNone: () => false,
      onSome: ({ dependencies }) => {
        const beta = /^0\.0\.1-beta\.(\d+)$/u.exec(dependencies.apps)?.[1];
        return beta !== undefined && Number(beta) < firstWithOtherValues;
      },
    },
  );

const headerOf = (document: string) =>
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/u.exec(document)?.[1] ?? "";
const checkedCharacters = { header: 8_192, app: 65_536 } as const;

const valuesOf = (header: string) =>
  Effect.promise(() => import("yaml")).pipe(
    Effect.flatMap(({ default: { parseDocument } }) =>
      Effect.try((): unknown => parseDocument(header).toJS()),
    ),
    Effect.orElseSucceed(() => undefined),
  );

const invalidName = "is not 1 to 64 lowercase letters and digits separated by single hyphens";

const noHeader = "it has no header between --- lines";
const Header = Schema.Record(Schema.String, Schema.Unknown);
const textFault = (value: unknown, field: "name" | "description") =>
  value === undefined || value === null || (Schema.is(Schema.String)(value) && value.trim() === "")
    ? `it has no ${field}`
    : Schema.is(Schema.String)(value)
      ? undefined
      : `its ${field} is not text. Write it as one text in quotes`;

const headerFault = (values: unknown) => {
  const { name, description } = Schema.is(Header)(values) ? values : {};
  const missing = textFault(name, "name");
  if (missing !== undefined) return missing;
  if (!Schema.is(AppSkillName)(name)) return `its name ${invalidName}`;
  const undescribed = textFault(description, "description");
  if (undescribed !== undefined) return undescribed;
  const length = [...String(description)].length;
  return length > skillFormatLimits.descriptionCharacters
    ? `its description has ${length} characters, and at most ${skillFormatLimits.descriptionCharacters} are allowed`
    : "a value in its header besides the name and description is not allowed there";
};

const faultOf = (reason: SkillDefinitionInvalid["reason"], header: string) => {
  switch (reason) {
    case "frontmatter":
      return Effect.succeed(
        header === ""
          ? noHeader
          : "its header could not be read as YAML, for example because a text with a colon has no quotes",
      );
    case "metadata":
      return header.trim() === ""
        ? Effect.succeed(noHeader)
        : Effect.map(valuesOf(header), headerFault);
    case "missing-document":
      return Effect.succeed("it is missing");
    case "directory":
      return Effect.succeed(`the name of its skill folder ${invalidName}`);
    case "name-mismatch":
      return Effect.succeed("its name differs from the name of its folder");
    case "files":
      return Effect.succeed("a file in its folder has a path or content that is not allowed");
  }
};

export const checkSkills = (source: ReadonlyArray<SourceFile>) =>
  Effect.gen(function* () {
    const files = source.filter(isTextFile);
    const folders = new Map<string, Array<SourceTextFile>>();
    for (const file of files) {
      const folder = folderOf(file);
      if (folder === undefined) continue;
      const known = folders.get(folder);
      if (known === undefined) folders.set(folder, [file]);
      else known.push(file);
    }
    const onlyText = readsOnlyTextValues(files);
    const unreadable: Array<{ readonly folder: string; readonly problem: SkillFileProblem }> = [];
    const unchecked: Array<string> = [];
    let left: number = checkedCharacters.app;
    for (const [folder, files] of folders) {
      const file = `skills/${folder}/SKILL.md`;
      const header = headerOf(files.find(({ path }) => path === file)?.content ?? "");
      if (header.length > Math.min(checkedCharacters.header, left)) {
        unchecked.push(file);
        continue;
      }
      left -= header.length;
      yield* Effect.yieldNow;
      const read = yield* Effect.result(prepareAppSkills(files));
      if (Result.isFailure(read)) {
        const { file, reason } = read.failure;
        unreadable.push({
          folder,
          problem: { file, reason, fault: yield* faultOf(reason, header) },
        });
        continue;
      }
      const values = onlyText ? yield* valuesOf(header) : undefined;
      if (values !== undefined && !Schema.is(AppSkillMetadata)(values))
        unreadable.push({
          folder,
          problem: {
            file,
            reason: "text-values",
            fault:
              "its “metadata” or “allowed-tools” has a value that is not text, which the app’s version of “apps” cannot read. Write it as one text in quotes, or use “apps” 0.0.1-beta.153 or later",
          },
        });
    }
    return { unreadable, unchecked };
  });

const count = (value: number) => value.toLocaleString("en-US");
const uncheckedWarning = (files: ReadonlyArray<string>) => ({
  code: "SkillsNotChecked",
  message: `Executor did not check ${files
    .slice(0, 3)
    .map((file) => `“${file}”`)
    .join(
      ", ",
    )}${files.length > 3 ? ` and ${count(files.length - 3)} more` : ""}. It checks a skill header of up to ${count(checkedCharacters.header)} characters, and up to ${count(checkedCharacters.app)} for all of an app’s skills together. The app has these skills, but if it cannot read one of them, none of its skills load.`,
});

const reasonsShown = 20;
const namesShown = 50;
const leftOutMessages = (problems: ReadonlyArray<SkillFileProblem>) => {
  const more = problems.slice(reasonsShown);
  const names = more.slice(0, namesShown).map(({ file }) => `“${file}”`);
  return [
    ...problems
      .slice(0, reasonsShown)
      .map(
        (problem) =>
          `${skillFileProblemText(problem)} The app was deployed without this skill, and nothing else in it is affected. Fix the file and deploy again.`,
      ),
    ...(more.length === 0
      ? []
      : [
          `The app was also deployed without ${more.length} more ${more.length === 1 ? "skill" : "skills"}: ${names.join(", ")}${more.length > names.length ? ` and ${more.length - names.length} more` : ""}. Fix the files named above and deploy again to see what is wrong here.`,
        ]),
  ];
};

export const leaveOutSkills = (files: ReadonlyArray<SourceFile>) =>
  Effect.map(checkSkills(files), ({ unreadable, unchecked }) => {
    const folders = new Set<string | undefined>(unreadable.map(({ folder }) => folder));
    return {
      unpacked: files.filter((file) => folders.has(folderOf(file))).map((file) => file.path),
      warnings: [
        ...leftOutMessages(unreadable.map(({ problem }) => problem)).map((message) => ({
          code: "SkillLeftOut",
          message,
        })),
        ...(unchecked.length === 0 ? [] : [uncheckedWarning(unchecked)]),
      ],
    };
  });
