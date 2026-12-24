import { Effect } from "effect";
import type { McpBackend } from "../contracts/backend.ts";
import {
  defaultMcpRuntimeLimits,
  executeInputChoice,
  ExecutionRejected,
  type ExecuteInput,
  type SkillScript,
} from "../contracts/execute.ts";
import { executeProgram, type Program } from "./execute.ts";
import { skills } from "./skills.ts";

const rejected = (message: string) => Effect.fail(new ExecutionRejected({ message }));

const readScript = <E extends Error>(backend: McpBackend<E>, script: SkillScript) =>
  Effect.gen(function* () {
    const { app, skill, file, revision } = script;
    const read = yield* skills({ app, name: skill, file, revision }, backend).pipe(
      Effect.mapError(({ message }) => new ExecutionRejected({ message })),
    );
    if (!("content" in read)) return yield* Effect.die("A named skill file read as a listing");
    const { maxCodeChars } = defaultMcpRuntimeLimits;
    if (read.content.length > maxCodeChars)
      return yield* rejected(`${file} is longer than the ${maxCodeChars} characters execute runs.`);
    return read.content;
  });

export const requestedProgram = <E extends Error>(
  backend: McpBackend<E>,
  { code, script, input }: ExecuteInput,
): Effect.Effect<Program, ExecutionRejected> => {
  if (script === undefined)
    return code === undefined || input !== undefined
      ? rejected(executeInputChoice)
      : Effect.succeed(executeProgram(code));
  if (code !== undefined) return rejected(executeInputChoice);
  const sameLineBinding = `const input = JSON.parse(${JSON.stringify(JSON.stringify(input ?? {}))}); `;
  return Effect.map(readScript(backend, script), (source) =>
    executeProgram(sameLineBinding + source),
  );
};
