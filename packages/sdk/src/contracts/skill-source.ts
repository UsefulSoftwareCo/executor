import { Schema } from "effect";
import { SkillDefinitionInvalid } from "apps/contracts";

/** The SDK and app framework share the same portable skill contract. */
export {
  skillFormatLimits,
  AppSkillName,
  AppSkillMetadata,
  AppSkillSource,
  SkillDefinitionInvalid,
} from "apps/contracts";

/** Why an app cannot read one of its packaged skill files. `fault` is what people read. */
export const SkillFileProblem = Schema.Struct({
  file: SkillDefinitionInvalid.fields.file,
  reason: Schema.Union([SkillDefinitionInvalid.fields.reason, Schema.Literal("text-values")]),
  fault: Schema.String,
});
export type SkillFileProblem = typeof SkillFileProblem.Type;

export const skillFileProblemText = ({ file, fault }: Pick<SkillFileProblem, "file" | "fault">) =>
  `“${file}”: ${fault}.`;
