import { Effect } from "effect";
import { StorageError } from "@executor-js/sdk/core";
import { capabilityRoute } from "../src/node/capabilities.ts";
import type { CapabilitiesHandler } from "../src/node/host-client.ts";

export type StartAnswer = "allowed" | "refused" | "unread";

export const startAnswers = () => {
  let answer: StartAnswer = "allowed";
  const asked: Array<string | null> = [];
  const capabilities: CapabilitiesHandler = capabilityRoute({
    broker: {},
    settings: {},
    events: {
      due: () => Effect.succeed({ events: [], next: null }),
    },
    mayStart: (_app: string, owner: string | null) =>
      Effect.suspend(() => {
        asked.push(owner);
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
  };
};
