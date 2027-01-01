import { VersionBuildFailed, appsMajorOfSource, isNewFormatMajor } from "@executor-js/sdk/core";
import type { SourceFiles } from "@executor-js/sdk";
import { Duration, Option, Schema } from "effect";
import apps from "../../../apps/package.json" with { type: "json" };
import appsNext from "../../../apps-next/package.json" with { type: "json" };
import {
  appRemovedMessage,
  isUnansweredDescribe,
  isUnfinishedBuild,
  unfinishedLoad,
} from "../contracts/deploy-texts.ts";
import { appLoadLimit } from "../contracts/limits.ts";
import { appRemovingMessage, formatTakenMessage } from "./control-plane.ts";

const newFormatNames = [
  "Session",
  "Accounts",
  "Settings",
  "Access",
  "Webhooks",
  "Http",
  "Ask",
  "Changes",
  "McpServer",
  "Mcp",
  "RemoteMcp",
  "Parts",
] as const;

const todaysName = "defineApp";

const mostSourceCharacters = 1_000_000;

type Import = { readonly from: string; readonly names: ReadonlyArray<string> };

const between = (text: string, open: string, close: string) => {
  const start = text.indexOf(open);
  const end = start === -1 ? -1 : text.indexOf(close, start + 1);
  return end === -1 ? undefined : text.slice(start + 1, end);
};
const words = (text: string) => text.split(/\s/u).filter((word) => word !== "");
const listed = (statement: string) =>
  (between(statement, "{", "}") ?? "").split(",").map((entry) => {
    const name = words(entry);
    return name[0] === "type" ? name.slice(1) : name;
  });

const isImportClause = (text: string) => /^[\w$\s{},*]*$/u.test(text);

const endsStatement = (rest: string) => {
  const attributes = rest.trim();
  const end = (
    attributes.startsWith("with") ? attributes.slice(attributes.indexOf("}") + 1) : attributes
  ).trim();
  const after = end.startsWith(";") ? end.slice(1).trim() : end;
  return after === "" || after.startsWith("//");
};

const isPlainImport = (statement: string) => {
  const start = statement.search(/["';]/u);
  if (start === -1) return isImportClause(statement);
  if (!isImportClause(statement.slice(0, start))) return false;
  const quote = statement.charAt(start);
  const end = quote === ";" ? start - 1 : statement.indexOf(quote, start + 1);
  return end !== -1 && endsStatement(statement.slice(end + 1));
};

const importOf = (statement: string): Import | undefined => {
  const start = statement.search(/["']/u);
  if (start === -1 || !statement.slice(0, start).trimEnd().endsWith("from")) return undefined;
  const end = statement.indexOf(statement.charAt(start), start + 1);
  return end === -1
    ? undefined
    : {
        from: statement.slice(start + 1, end),
        names: listed(statement.slice(0, start)).flatMap((name) => name[0] ?? []),
      };
};

const exportsOf = (statement: string): ReadonlyArray<string> => {
  const brace = statement.indexOf("{");
  if (brace !== -1 && statement.slice(6, brace).trim() === "")
    return listed(statement).flatMap((name) => name.at(-1) ?? []);
  const [, keyword, name] = words(statement);
  if (keyword === "default") return ["default"];
  return keyword === "const" && name !== undefined ? [name.split(/[:=]/u)[0] ?? ""] : [];
};

const begins = (line: string, keyword: "import" | "export") =>
  line.startsWith(keyword) && (line.length === 6 || " \t{*".includes(line.charAt(6)));

const opensText = (line: string) =>
  line.split("`").length % 2 === 0 ||
  line.endsWith("\\") ||
  line.lastIndexOf("/*") > line.lastIndexOf("*/");

const moduleStatements = (content: string) => {
  const imports: Array<Import> = [];
  const exports: Array<string> = [];
  let unclearImports = false;
  let unclearExports = false;
  let atTop = true;
  let textOpened = false;
  let inBlockComment = false;
  let open:
    | {
        readonly kind: "import" | "export";
        readonly braced: boolean;
        readonly lines: Array<string>;
      }
    | undefined;
  for (const full of content.split("\n")) {
    const line = full.trim();
    if (inBlockComment || (open === undefined && line.startsWith("/*"))) {
      const end = line.indexOf("*/", inBlockComment ? 0 : 2);
      inBlockComment = end === -1;
      const rest = end === -1 ? "" : line.slice(end + 2).trim();
      if (rest !== "") {
        atTop = false;
        textOpened = true;
        unclearImports ||= begins(rest, "import");
        unclearExports ||= begins(rest, "export");
      }
      continue;
    }
    if (line === "" && open === undefined) continue;
    const kind = begins(line, "import") ? "import" : begins(line, "export") ? "export" : undefined;
    if (kind !== undefined) {
      if (open?.kind === "import" && !isImportClause(open.lines.join(" "))) unclearImports = true;
      if (kind === "import" && !atTop) unclearImports = true;
      if (kind === "export" && textOpened) unclearExports = true;
      open = { kind, braced: line.includes("{"), lines: [] };
    }
    if (open?.kind !== "import" && !line.startsWith("//")) atTop = false;
    if (open?.kind !== "import" && opensText(line)) textOpened = true;
    if (open === undefined) continue;
    open.lines.push(line);
    const ended =
      open.kind === "import"
        ? line.includes('"') || line.includes("'") || line.includes(";")
        : line.includes("}") || (line !== "export" && !open.braced);
    if (!ended) continue;
    const statement = open.lines.join(" ");
    if (open.kind === "export") {
      if (/\/[/*]/u.test(between(statement, "{", "}") ?? "")) unclearExports = true;
      for (const name of exportsOf(statement)) exports.push(name);
    } else {
      if (!isPlainImport(statement)) unclearImports = true;
      const found = importOf(statement);
      if (found !== undefined) imports.push(found);
    }
    open = undefined;
  }
  return { imports, exports, unclearImports, unclearExports };
};

const Manifest = Schema.fromJsonString(
  Schema.Struct({ dependencies: Schema.Struct({ apps: Schema.String }) }),
);

const declaredApps = (files: SourceFiles) => {
  const manifest = files.find((file) => file.path === "package.json");
  if (manifest === undefined || !("content" in manifest)) return undefined;
  return Option.getOrUndefined(
    Option.map(
      Schema.decodeUnknownOption(Manifest)(manifest.content),
      ({ dependencies }) => dependencies.apps,
    ),
  );
};

const isEffectApp = ({ imports, exports, unclearExports }: ReturnType<typeof moduleStatements>) =>
  !unclearExports &&
  imports.some(({ from }) => from === "effect" || from.startsWith("effect/")) &&
  exports.includes("app") &&
  !exports.includes("default");

const writtenFor = (files: SourceFiles) => {
  const code = files.flatMap((file) =>
    "content" in file && /\.[cm]?tsx?$/u.test(file.path) && !file.path.startsWith("ui/")
      ? [file]
      : [],
  );
  if (code.reduce((sum, { content }) => sum + content.length, 0) > mostSourceCharacters)
    return undefined;
  const read = code.map(({ path, content }) => ({ path, ...moduleStatements(content) }));
  if (read.some(({ unclearImports }) => unclearImports)) return undefined;
  const names = new Set(
    read.flatMap(({ imports }) =>
      imports.flatMap(({ from, names }) => (from === "apps" ? names : [])),
    ),
  );
  const index = read.find(({ path }) => path === "index.ts");
  const used = newFormatNames.filter((name) => names.has(name));
  if (names.has(todaysName))
    return used.length > 0
      ? undefined
      : { newFormat: false, sign: `imports ${todaysName} from "apps"` };
  if (used.length > 0) return { newFormat: true, sign: `imports ${used.join(", ")} from "apps"` };
  return index !== undefined && isEffectApp(index)
    ? {
        newFormat: true,
        sign: "imports effect in index.ts and exports app, with no default export",
      }
    : undefined;
};

const formatMismatch = (files: SourceFiles): string | undefined => {
  const written = writtenFor(files);
  if (written === undefined || written.newFormat === isNewFormatMajor(appsMajorOfSource(files)))
    return undefined;
  const declared = declaredApps(files);
  const declares =
    declared === undefined
      ? "package.json declares no apps version"
      : `package.json declares apps ${declared}`;
  return written.newFormat
    ? `${declares}, but the code is written for apps 2: it ${written.sign}. In package.json dependencies, set "apps": "${appsNext.version}" and "effect": "${appsNext.devDependencies.effect}", then deploy again.`
    : `${declares}, but the code is written for the releases before apps 2: it ${written.sign}. In package.json dependencies, set "apps": "${apps.version}", then deploy again.`;
};

const loadLimit = Duration.format(Duration.millis(appLoadLimit.ms));

const loadMayHaveRun = (reason: string) =>
  isUnansweredDescribe(reason) ||
  reason === unfinishedLoad(loadLimit, false) ||
  reason === unfinishedLoad(loadLimit, true) ||
  reason === formatTakenMessage;

const mayHaveRun = (files: SourceFiles, { stage, reason, recovery }: VersionBuildFailed) =>
  stage !== undefined &&
  (stage === "migrate" ||
    isUnfinishedBuild(reason) ||
    (stage === "declaration" && loadMayHaveRun(reason)) ||
    (recovery === undefined && !isNewFormatMajor(appsMajorOfSource(files))));

const beingRemoved = ({ reason }: VersionBuildFailed) =>
  reason === appRemovingMessage || reason === appRemovedMessage;

const explained = (files: SourceFiles, error: VersionBuildFailed) => {
  if (mayHaveRun(files, error) || beingRemoved(error)) return error;
  const mismatch = formatMismatch(files);
  if (mismatch === undefined) return error;
  const asksForAppsVersion =
    declaredApps(files) === undefined && error.message.includes('Add "apps":');
  const reported = asksForAppsVersion ? "" : ` The build reported: ${error.message}`;
  return new VersionBuildFailed({
    ...error,
    reason: mismatch,
    message: `App build failed: ${mismatch}${reported}`,
  });
};

export const withFormatMismatch = (files: SourceFiles, error: VersionBuildFailed) =>
  Option.getOrElse(Option.liftThrowable(explained)(files, error), () => error);
