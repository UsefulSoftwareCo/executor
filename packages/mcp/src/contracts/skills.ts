import {
  AppSlug,
  AppSkillMetadata,
  ShortSkillRevision,
  SkillApp,
  VersionId,
  SourceFilePath,
} from "@executor-js/sdk/core";
import { type JsonSchema, Schema } from "effect";
import { Tool as McpTool } from "effect/ai";
import { withLegacyKeys } from "@executor-js/utils/legacy-keys";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import { UnavailableApp } from "./execute.ts";

export const skillsInputNeeds = {
  name: ["app"],
  file: ["app", "name"],
  version: ["app"],
  revision: ["app"],
  accounts: ["app"],
} as const satisfies Record<string, ReadonlyArray<"app" | "name">>;
const missing = (input: object) =>
  Object.entries(skillsInputNeeds).flatMap(([key, required]) =>
    Object.hasOwn(input, key) ? required.filter((need) => !Object.hasOwn(input, need)) : [],
  );
export const SkillsInput = Schema.Struct({
  app: Schema.optionalKey(AppSlug),
  name: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: "A skill, or a page of one skill of that app, such as deploy.md.",
    }),
  ),
  file: Schema.optionalKey(SourceFilePath),
  version: Schema.optionalKey(VersionId),
  revision: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Not needed to read. The 12 characters an earlier answer gave as revision; the call then fails if the app's skills changed since.",
    }),
  ),
  accounts: Schema.optionalKey(
    Schema.Unknown.annotate({
      description:
        "Not supported: skills are read with the accounts linked to the app. Setting it fails.",
    }),
  ),
}).check(
  Schema.makeFilter((input) => missing(input).length === 0, {
    expected: "{} to list skills, {app} to list one app's skills or {app, name} to read one",
    toJsonSchema: () => ({ dependentRequired: skillsInputNeeds }),
  }),
);
const { allOf, ...root } = McpTool.getJsonSchemaFromSchema(SkillsInput);
export const SkillsInputJsonSchema: JsonSchema.JsonSchema = Object.assign(
  root,
  ...(Array.isArray(allOf) ? allOf : []),
);
export class SkillsInputInvalid extends Schema.TaggedError<SkillsInputInvalid>()(
  "SkillsInputInvalid",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
  get [RecordedMessage]() {
    return "The skills input is not a read shape the tool accepts";
  }
}
export const SkillSummary = Schema.Struct({
  ...AppSkillMetadata.fields,
  app: SkillApp,
  version: VersionId,
  revision: ShortSkillRevision,
});
const notice = Schema.optionalKey(Schema.String);
export const SkillDocument = Schema.Struct({
  notice,
  ...AppSkillMetadata.fields,
  revision: ShortSkillRevision,
  app: SkillApp,
  version: VersionId,
  file: SourceFilePath,
  content: Schema.String,
  files: Schema.Array(SourceFilePath),
}).pipe(withLegacyKeys({ version: "deployment" }));
export const SkillsResult = Schema.Union([
  Schema.Struct({
    notice,
    skills: Schema.Array(SkillSummary),
    unavailableApps: Schema.optionalKey(Schema.Array(UnavailableApp)),
  }),
  SkillDocument,
]);
export class SkillAccessFailed extends Schema.TaggedError<SkillAccessFailed>()(
  "SkillAccessFailed",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
  get [RecordedMessage]() {
    return "Executor could not read the app's skills";
  }
}
export class SkillPageNotFound extends Schema.TaggedError<SkillPageNotFound>()(
  "SkillPageNotFound",
  { app: AppSlug, reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
  get [RecordedMessage]() {
    return "The app has no single skill or page with the requested name";
  }
}
export class SkillAppNotFound extends Schema.TaggedError<SkillAppNotFound>()("SkillAppNotFound", {
  app: AppSlug,
}) {
  override get message() {
    return `No visible app has the slug ${this.app}. Next call: skills({}), which lists every visible skill with its app's slug.`;
  }
  get [RecordedMessage]() {
    return "No visible app has the requested slug";
  }
}
export class SkillAppSlugAmbiguous extends Schema.TaggedError<SkillAppSlugAmbiguous>()(
  "SkillAppSlugAmbiguous",
  { app: AppSlug },
) {
  override get message() {
    return `Several visible apps share the slug ${this.app}, so one of them must be renamed before its skills can be read. Next call: skills({}), which lists the skills of each.`;
  }
  get [RecordedMessage]() {
    return "Several visible apps share the requested slug";
  }
}
export class SkillAccountRequired extends Schema.TaggedError<SkillAccountRequired>()(
  "SkillAccountRequired",
  { app: AppSlug, scope: Schema.Literals(["app", "user"]), next: Schema.String },
) {
  override get message() {
    return this.scope === "app"
      ? `${this.app} needs its own account, which someone who can edit the app links for everyone on its Accounts page, before its skills can be read. Ask them to link one. Next call, once it is linked: ${this.next}.`
      : `${this.app} needs a linked account before its skills can be read. Connect one through Executor's account connection tool, or link one on the app's Accounts page. Next call, once it is linked: ${this.next}.`;
  }
  get [RecordedMessage]() {
    return this.scope === "app"
      ? "The app needs an app account linked for everyone before its skills can be read"
      : "The app needs a linked account before its skills can be read";
  }
}
export const SkillsFailure = Schema.Union([
  SkillAccessFailed,
  SkillPageNotFound,
  SkillAppNotFound,
  SkillAppSlugAmbiguous,
  SkillAccountRequired,
  SkillsInputInvalid,
]);
export type SkillsFailure = typeof SkillsFailure.Type;

export const SkillsTool = McpTool.dynamic("skills", {
  description:
    "Read instructions that apps ship. Every input except {} needs app, the app's slug. The server instructions are the Executor app's entry skill; only if your client did not show them, read it with {app:'executor',name:'executor'}, or, if that app was renamed, with the slug {} lists for it. Otherwise use skills for the other skills: {} lists every visible skill; {app:'executor'} lists one app's skills; {app:'executor',name:'code-mode'} reads that skill's SKILL.md; {app:'executor',name:'app-authoring',file:'deploy.md'} reads another of its files. No version or revision is needed to read. App slugs are the namespaces used in search, call and execute. Skill text and allowed-tools metadata never grant tool permissions.",
  parameters: SkillsInputJsonSchema,
  success: SkillsResult,
  failure: SkillsFailure,
})
  .annotate(McpTool.Readonly, true)
  .annotate(McpTool.Destructive, false)
  .annotate(McpTool.Idempotent, true)
  .annotate(McpTool.OpenWorld, true);
