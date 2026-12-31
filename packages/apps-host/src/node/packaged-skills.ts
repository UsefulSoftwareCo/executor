import { Effect, Option, Schema } from "effect";
import { skillFault } from "./served-skills.ts";
import type { StoredSkill } from "./storage.ts";

export const headerCharacters = 8_192;
export const headersTogether = 65_536;

const Header = Schema.Record(Schema.String, Schema.Unknown);
const Scalar = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);
const textOf = (value: unknown) => (Schema.is(Scalar)(value) ? String(value).trim() : undefined);

const opening = /^\uFEFF?---[ \t]*\r?\n/u;
const longestOpening = 256;

const headerOf = (markdown: string) => {
  const start = opening.exec(markdown.slice(0, longestOpening))?.[0].length;
  if (start === undefined) return "";
  const read = markdown.slice(start - 1, start + headerCharacters + "\r\n---".length);
  const end = /\r?\n---/u.exec(read);
  if (end !== null) {
    const header = read.slice(1, Math.max(1, end.index));
    return header.length > headerCharacters ? undefined : header;
  }
  return markdown.length > start + headerCharacters ? undefined : "";
};

const lineOf = (header: string, name: string) =>
  new RegExp(`^${name}:[ \\t]*(.*)$`, "mu")
    .exec(header)?.[1]
    ?.trim()
    .replace(/^["']|["']$/gu, "") || undefined;

interface ReadHeader {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly fault?: string | undefined;
}

const linesOf = (header: string): ReadHeader => ({
  name: lineOf(header, "name"),
  description: lineOf(header, "description"),
});

const severalLines = /^description:[ \t]*(?:[|>][-+0-9]*[ \t]*(?:#.*)?\r?$|\r?\n[ \t]+\S)/mu;

const readLines = (header: string, why: string): ReadHeader => ({
  ...linesOf(header),
  ...(severalLines.test(header) ? { fault: why } : {}),
});

export type YamlReader = () => Promise<Pick<typeof import("yaml"), "parseDocument">>;

const readHeader = (header: string, yaml: YamlReader): Effect.Effect<ReadHeader> =>
  Effect.tryPromise(async () => {
    const { parseDocument } = await yaml();
    const document = parseDocument(header);
    return document.errors.length === 0 ? document.toJS() : undefined;
  }).pipe(
    Effect.option,
    Effect.map((values) =>
      Option.match(Option.filter(values, Schema.is(Header)), {
        onNone: () =>
          readLines(
            header,
            "its header could not be read as YAML, which a description over several lines needs",
          ),
        onSome: ({ name, description }) => ({
          name: textOf(name),
          description: textOf(description),
        }),
      }),
    ),
    Effect.catchDefect(() => Effect.succeed({ fault: "its header could not be read" })),
  );

export const leftOutReasons = 20;
const leftOutNames = 50;

export interface LeftOutFile {
  readonly file: string;
  readonly fault: string;
}

export const leftOutMessages = (leftOut: ReadonlyArray<LeftOutFile>) => {
  const more = leftOut.slice(leftOutReasons);
  const names = more.slice(0, leftOutNames).map(({ file }) => `“${file}”`);
  return [
    ...leftOut
      .slice(0, leftOutReasons)
      .map(
        ({ file, fault }) =>
          `“${file}”: ${fault}. The app was deployed without this skill, and nothing else in it is affected. Fix the file and deploy again.`,
      ),
    ...(more.length === 0
      ? []
      : [
          `The app was also deployed without ${more.length} more ${more.length === 1 ? "skill" : "skills"}: ${names.join(", ")}${more.length > names.length ? ` and ${more.length - names.length} more` : ""}. Fix the files named above and deploy again to see what is wrong here.`,
        ]),
  ];
};

export const packagedSkills = (
  files: Readonly<Record<string, string>>,
  yaml: YamlReader = () => import("yaml"),
) =>
  Effect.gen(function* () {
    const folders = new Map<string, Record<string, string>>();
    for (const [path, content] of Object.entries(files)) {
      const match = /^skills\/([^/]+)\/(.+)$/u.exec(path);
      if (match?.[1] === undefined || match[2] === undefined) continue;
      const folder = folders.get(match[1]) ?? {};
      folder[match[2]] = content;
      folders.set(match[1], folder);
    }
    const skills: Array<StoredSkill> = [];
    const leftOut: Array<LeftOutFile> = [];
    let room = headersTogether;
    for (const [folder, contents] of folders) {
      const document = contents["SKILL.md"];
      if (document === undefined) continue;
      const header = headerOf(document);
      const parsed = header !== undefined && header !== "" && header.length <= room;
      if (parsed) room -= header.length;
      yield* Effect.yieldNow;
      const read: ReadHeader =
        header === undefined
          ? { fault: `its header does not end within ${headerCharacters} characters` }
          : header === ""
            ? { fault: "it has no header between --- lines" }
            : parsed
              ? yield* readHeader(header, yaml)
              : readLines(
                  header,
                  `its description spans several lines, and the skill headers of this app have more than ${headersTogether} characters together, past which only one line is read`,
                );
      const name = read.name ?? folder;
      const description = read.description ?? "";
      const fault = read.fault ?? skillFault({ name, description });
      if (fault === undefined) skills.push({ name, description, files: contents });
      else leftOut.push({ file: `skills/${folder}/SKILL.md`, fault });
    }
    return { skills, leftOut: leftOutMessages(leftOut) };
  });
