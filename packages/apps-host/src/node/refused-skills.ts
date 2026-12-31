import type { AppDescription } from "../../../apps-next/src/contract.ts";
import { leftOutMessages } from "./packaged-skills.ts";

const longestAddress = 200;
const longestReason = 300;

const oneLine = (text: string, longest: number) => text.slice(0, longest).replace(/\s+/gu, " ");

export const refusedSkillMessages = (mcp: AppDescription["mcp"]): ReadonlyArray<string> =>
  leftOutMessages(
    (mcp === null || mcp === "unknown" ? [] : (mcp.refusedSkills ?? [])).map(({ uri, reason }) => ({
      file: oneLine(uri, longestAddress),
      fault: oneLine(reason, longestReason).replace(/[.\s]+$/u, ""),
    })),
  );
