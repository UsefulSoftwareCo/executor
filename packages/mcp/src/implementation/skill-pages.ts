import type { AppSlug, SkillListing, SkillPage, VersionId } from "@executor-js/sdk/core";
import { truncateWholeCharacters } from "./truncate.ts";

export interface SkillsCall {
  readonly app?: AppSlug | undefined;
  readonly name?: string | undefined;
  readonly file?: string | undefined;
  readonly version?: VersionId | undefined;
  readonly revision?: string | undefined;
}

const longestCall = 800;
const mostCalls = 8;

export const skillsCall = ({ app, name, file, version, revision }: SkillsCall): string => {
  const page = name === undefined ? {} : { name, file };
  const call = `skills(${JSON.stringify({ app, ...page, version, revision })})`;
  return call.length <= longestCall ? call : `skills(${JSON.stringify({ app })})`;
};
export const quoted = (value: string) => JSON.stringify(truncateWholeCharacters(value, 100));

const lastPart = (path: string) =>
  (path.split("/").findLast((part) => part !== "" && part !== "SKILL.md") ?? "")
    .toLowerCase()
    .replace(/\.md$/u, "")
    .replace(/[\s_]+/gu, "-");

type Skills = SkillListing["skills"];

const listedPages = (skills: Skills, asked: string): ReadonlyArray<SkillPage> => {
  const at = (path: string) =>
    skills.flatMap(({ name, paths }) =>
      paths
        .filter((file) => file === path || `${name}/${file}` === path)
        .map((file) => ({ name, file })),
    );
  const exact = at(asked);
  return exact.length > 0 || asked.endsWith(".md") ? exact : at(`${asked}.md`);
};

const similarPages = (skills: Skills, asked: string): ReadonlyArray<SkillPage> => {
  const wanted = lastPart(asked);
  if (wanted === "") return [];
  const similar = skills.flatMap(({ name, paths }) =>
    paths
      .filter((path) => lastPart(path === "SKILL.md" ? name : path) === wanted)
      .map((file) => ({ name, file })),
  );
  const isSkill = ({ file }: SkillPage) => file === "SKILL.md";
  return [...similar.filter(isSkill), ...similar.filter((page) => !isSkill(page))];
};

const pageCalls = ({ app, version }: SkillsCall, pages: ReadonlyArray<SkillPage>): string => {
  const calls = pages
    .slice(0, mostCalls)
    .map(({ name, file }) =>
      skillsCall({ app, name, version, ...(file === "SKILL.md" ? {} : { file }) }),
    );
  return pages.length > mostCalls
    ? `${calls.join(" or ")}; ${skillsCall({ app })} lists the app's other skills`
    : calls.join(" or ");
};

type ChosenPage =
  | { readonly page: SkillPage; readonly notice?: string }
  | { readonly refusal: string };

export const choosePage = (
  { skills, incomplete }: SkillListing,
  call: SkillsCall & { readonly app: AppSlug },
): ChosenPage => {
  const { app, name, version } = call;
  if (name === undefined) {
    const asked = call.file ?? "";
    const pages = listedPages(skills, asked);
    return {
      refusal: `file needs name, the skill that lists it. Next call: ${
        pages.length === 0
          ? `${skillsCall({ app, version })}, which lists the app's skills`
          : pageCalls(call, pages)
      }.`,
    };
  }
  const file = call.file === "SKILL.md" ? undefined : call.file;
  const named = skills.find((skill) => skill.name === name);
  if (named !== undefined && named.paths.includes(file ?? "SKILL.md"))
    return { page: { name: named.name, file: file ?? "SKILL.md" } };

  const candidates = (asked: string) => {
    const listed = listedPages(skills, asked);
    return listed.length > 0 ? listed : similarPages(skills, asked);
  };
  const refuse = (sentence: string, pages: ReadonlyArray<SkillPage>, otherwise: string) => ({
    refusal: `${sentence} Next call: ${pages.length === 0 ? otherwise : pageCalls(call, pages)}.`,
  });
  const missing = (sentence: string, pages: ReadonlyArray<SkillPage>, otherwise: string) =>
    incomplete === undefined
      ? refuse(`${sentence}.`, pages, otherwise)
      : refuse(
          `${sentence}, but the list of its skills is incomplete, so the page may still exist: ${incomplete.reason.replace(/\.$/u, "")}. Retryable (unchanged call): ${incomplete.retryable ? "yes" : "no"}.`,
          pages,
          incomplete.retryable ? `${skillsCall(call)}, the same call again` : otherwise,
        );
  const list = `${skillsCall({ app, version })}, which lists the app's skills`;

  if (file !== undefined && named !== undefined) {
    const pages = candidates(file);
    const own = pages.filter((page) => page.name === name);
    return missing(
      `Executor found no file ${quoted(file)} in the skill ${quoted(named.name)} of the app ${app}`,
      own.length > 0 ? own : pages,
      `${skillsCall({ app, name, version })}, which gives its files`,
    );
  }
  const underName = listedPages(skills, name);
  const pages =
    file === undefined
      ? underName
      : listedPages(skills, file).filter((page) =>
          underName.some((other) => other.name === page.name && other.file === page.file),
        );
  if (file !== undefined && pages.length === 0) {
    const listed = candidates(file);
    return missing(
      `Executor found no skill named ${quoted(name)} in the app ${app}`,
      listed.length > 0 ? listed : candidates(name),
      list,
    );
  }
  const [page] = pages;
  if (page === undefined)
    return missing(
      `Executor found no skill or page named ${quoted(name)} in the app ${app}`,
      similarPages(skills, name),
      list,
    );
  return pages.length === 1
    ? {
        page,
        ...(incomplete === undefined
          ? {}
          : {
              notice: `Executor could not list all skills of the app ${app}, so another skill may have a page named ${quoted(name)} too.`,
            }),
      }
    : refuse(
        `The app ${app} has ${pages.length} pages named ${quoted(name)}.${
          incomplete === undefined
            ? ""
            : " The list of its skills is incomplete, so there may be more."
        }`,
        pages,
        list,
      );
};
