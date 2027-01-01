import { Effect } from "effect";
import { StorageError } from "@executor-js/sdk/core";
import { capabilityRoute } from "../src/node/capabilities.ts";
import type { CapabilitiesHandler } from "../src/node/host-client.ts";

export type StartAnswer = "allowed" | "refused" | "unread";

export interface StartQuestion {
  readonly app: string;
  readonly owner: string | null;
  readonly at: number;
  readonly answer: StartAnswer;
}

export const startAnswers = () => {
  let answer: StartAnswer = "allowed";
  const asked: Array<StartQuestion> = [];
  const waiting = new Set<() => void>();
  const capabilities: CapabilitiesHandler = capabilityRoute({
    broker: {},
    settings: {},
    events: {
      due: () => Effect.succeed({ events: [], next: null }),
    },
    mayStart: (app: string, owner: string | null) =>
      Effect.suspend(() => {
        asked.push({ app, owner, at: Date.now(), answer });
        for (const look of waiting) look();
        return answer === "unread"
          ? Effect.fail(new StorageError())
          : Effect.succeed(answer === "allowed");
      }),
  } as unknown as Parameters<typeof capabilityRoute>[0]);
  return {
    capabilities,
    answer: (next: StartAnswer) => {
      answer = next;
    },
    asked: () => [...asked],
    askedOf: (app: string, after: number) => {
      const questions = asked.slice(after).filter((question) => question.app === app);
      const [first] = questions;
      return { questions, sinceTheFirstMs: first === undefined ? 0 : Date.now() - first.at };
    },
    firstAsked: (app: string, after: number) =>
      new Promise<StartQuestion>((resolve) => {
        const look = () => {
          const found = asked.slice(after).find((question) => question.app === app);
          if (found === undefined) return;
          waiting.delete(look);
          resolve(found);
        };
        waiting.add(look);
        look();
      }),
  };
};
