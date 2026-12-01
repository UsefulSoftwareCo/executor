import { expect } from "@effect/vitest";
import type { HoldRequest } from "./realtime-hold.ts";
import type { RawStream } from "./raw-stream.ts";

interface HeldSummary {
  readonly status: number | null;
  readonly complete: boolean;
  readonly answered: number;
  readonly errors: ReadonlyArray<unknown>;
  readonly idleGapMs: number | null;
}

export const expectHeldThrough = (summary: HeldSummary, hold: HoldRequest) => {
  const shown = JSON.stringify(summary);
  expect(summary.status, shown).toBe(200);
  expect(summary.errors, shown).toEqual([]);
  expect(summary.answered, shown).toBe(hold.messages);
  expect(summary.complete, shown).toBe(true);
  if (hold.idleMs !== undefined)
    expect(summary.idleGapMs ?? 0, shown).toBeGreaterThanOrEqual(hold.idleMs);
};

export const chunkTimes = (stream: Pick<RawStream, "lines">) =>
  stream.lines.filter((line) => line.text.startsWith("data: {")).map((line) => line.at);

export interface Paced {
  readonly chunks: number;
  readonly intervalMs: number;
}

export const expectStreamedAsSent = (
  stream: Pick<RawStream, "lines" | "startedAt">,
  paced: Paced,
) => {
  const times = chunkTimes(stream);
  const pacingMs = (paced.chunks - 1) * paced.intervalMs;
  const firstMs = times[0] === undefined ? null : times[0] - stream.startedAt;
  const spreadMs = times.length < 2 ? 0 : times.at(-1)! - times[0]!;
  const middle = times[Math.floor(times.length / 2)];
  const middleMs = middle === undefined || times[0] === undefined ? null : middle - times[0];
  const shown = JSON.stringify({ firstMs, middleMs, spreadMs, pacingMs, chunks: times.length });
  expect(firstMs, `the first chunk arrives while the upstream is still sending: ${shown}`).not.toBe(
    null,
  );
  expect(
    firstMs!,
    `the first chunk arrives while the upstream is still sending: ${shown}`,
  ).toBeLessThan(pacingMs / 4);
  expect(
    spreadMs,
    `the chunks arrive spread out as they were sent: ${shown}`,
  ).toBeGreaterThanOrEqual(pacingMs * 0.8);
  expect(middleMs, `the middle chunk arrives midway through the stream: ${shown}`).not.toBe(null);
  expect(middleMs!, `the middle chunk arrives midway through the stream: ${shown}`).toBeGreaterThan(
    pacingMs * 0.25,
  );
  expect(middleMs!, `the middle chunk arrives midway through the stream: ${shown}`).toBeLessThan(
    pacingMs * 0.75,
  );
};

export const expectRedeployMidStream = (
  stream: Pick<RawStream, "lines" | "done" | "how" | "complete">,
  paced: Paced,
  wholeChunks: number,
  redeployStartedAt: number,
  cut: "aborted" | "ended without [DONE]",
) => {
  const times = chunkTimes(stream);
  const beforeRedeploy = times.filter((at) => at <= redeployStartedAt).length;
  const shown = JSON.stringify({
    beforeRedeploy,
    chunks: times.length,
    done: stream.done,
    how: stream.how,
    complete: stream.complete,
    firstChunkBeforeRedeployMs: times[0] === undefined ? null : redeployStartedAt - times[0],
  });
  expect(
    beforeRedeploy,
    `the redeploy starts after the first chunk arrived: ${shown}`,
  ).toBeGreaterThan(0);
  expect(
    redeployStartedAt - times[0]!,
    `the upstream is still sending when the redeploy starts: ${shown}`,
  ).toBeLessThan((paced.chunks - 1) * paced.intervalMs);
  expect(
    beforeRedeploy,
    `the response is not finished when the redeploy starts: ${shown}`,
  ).toBeLessThan(wholeChunks);
  if (stream.done) {
    expect(times.length, `a response marked [DONE] carries every chunk: ${shown}`).toBe(
      wholeChunks,
    );
    return;
  }
  expect(times.length, `a cut response is short: ${shown}`).toBeLessThan(wholeChunks);
  if (cut === "aborted") {
    expect(stream.how, `a cut ends as an abort: ${shown}`).toBe("aborted");
    expect(stream.complete, `a cut ends as an abort: ${shown}`).toBe(false);
  }
};
