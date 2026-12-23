import { Effect } from "effect";
import type { HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { makeListingQueue } from "../src/implementation/mcp-listing-queue.ts";

export const listingRequests = (slots: number, waitMillis: number) => {
  const queue = makeListingQueue(slots, waitMillis);
  return {
    arrive: <E, R>(work: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      Effect.forkChild(queue(work), { startImmediately: true }),
    pass: (millis: number) => TestClock.adjust(millis),
  };
};
