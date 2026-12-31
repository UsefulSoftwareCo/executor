import { Option } from "effect";
import { Flag } from "effect/cli";

export const executor1Flags = {
  elicitationMode: Flag.Literals("elicitation-mode", ["browser", "model"]).pipe(
    Flag.withDescription(
      "Ask for approvals at least this strictly: in your browser, or through your agent. Entries from Executor 1 carry this flag. It never loosens the sign-in's own setting, and the command stops when the sign-in cannot be made this strict",
    ),
    Flag.optional,
  ),
  mode: Flag.Literals("mode", ["codemode", "passthrough"]).pipe(Flag.withHidden, Flag.optional),
  scope: Flag.String("scope").pipe(Flag.withHidden, Flag.optional),
  noArtifacts: Flag.Boolean("no-artifacts").pipe(Flag.withHidden, Flag.optional),
  searchTools: Flag.Boolean("search-tools").pipe(Flag.withHidden, Flag.optional),
};

export interface Executor1Flags {
  readonly elicitationMode: Option.Option<"browser" | "model">;
  readonly mode: Option.Option<"codemode" | "passthrough">;
  readonly scope: Option.Option<string>;
  readonly noArtifacts: Option.Option<boolean>;
  readonly searchTools: Option.Option<boolean>;
}

const namesWithoutEffect = (flags: Executor1Flags) => [
  ...(Option.isSome(flags.scope) ? ["--scope"] : []),
  ...(Option.isSome(flags.noArtifacts) ? ["--no-artifacts"] : []),
  ...(Option.isSome(flags.searchTools) ? ["--search-tools"] : []),
];

export interface ApprovalFloor {
  readonly flags: string;
  readonly mode: "browser" | "model";
}

export const executor1Default = "model";

export const approvalFloor = (flags: Executor1Flags): ApprovalFloor | undefined => {
  const given = [
    ...Option.toArray(Option.map(flags.elicitationMode, (mode) => `--elicitation-mode ${mode}`)),
    ...Option.toArray(Option.map(flags.mode, (mode) => `--mode ${mode}`)),
    ...namesWithoutEffect(flags),
  ];
  return given.length === 0
    ? undefined
    : {
        flags: given.join(", "),
        mode: Option.getOrElse(flags.elicitationMode, () => executor1Default),
      };
};

export const scopeUnused = (folder: string) =>
  `Executor 2 does not use the Executor 1 setup of the folder ${folder}, which --scope names`;

export const withoutEffect = (flags: Executor1Flags) => {
  const names = namesWithoutEffect(flags);
  if (names.length === 0) return undefined;
  const listed = `${names.join(", ")} ${names.length === 1 ? "has" : "have"} no effect in Executor 2.`;
  return Option.isSome(flags.scope) ? `${listed} ${scopeUnused(flags.scope.value)}.` : listed;
};
