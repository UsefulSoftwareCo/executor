import type { SkillRequest } from "./deployment-skills.ts";

const listMs = 2_500;
const readMs = 600;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const slowRemote = (
  answers: (request: SkillRequest) => Promise<Response> = (request) => request.answer(),
) => {
  const reads: Array<string> = [];
  let underWay = 0;
  let most = 0;
  return {
    reads,
    most: () => most,
    onSkillRequest: async (request: SkillRequest) => {
      if (request.method === "skills/list") {
        const answer = await answers(request);
        await pause(listMs);
        return answer;
      }
      reads.push(request.uri ?? "");
      underWay += 1;
      most = Math.max(most, underWay);
      const answer = await answers(request);
      await pause(readMs);
      underWay -= 1;
      return answer;
    },
  };
};
