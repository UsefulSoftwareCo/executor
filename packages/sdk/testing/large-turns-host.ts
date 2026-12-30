import { Effect } from "effect";
import { makeLargeListingTurns } from "../src/implementation/large-turns.ts";
import type { LargeListingTurn } from "../src/contracts/declarations.ts";

interface Env {
  readonly SELF: { readonly fetch: (request: string) => Promise<Response> };
}
const turns = makeLargeListingTurns();
const order: Array<string> = [];

const request = (name: string, holdMs: number, input: { turnMs: number; ends: boolean }) =>
  Effect.gen(function* () {
    let turn: LargeListingTurn | undefined;
    const came = yield* turns.take({
      waitMillis: 5_000,
      turnMillis: input.turnMs,
      yields: () => false,
      taken: (next) => {
        turn = next;
      },
    });
    order.push(`${name} ${came ? "began" : "gave up"}`);
    yield* Effect.sleep(holdMs);
    if (!input.ends) return;
    order.push(`${name} ended`);
    if (turn !== undefined) yield* turn.end;
    yield* Effect.sleep(300);
    order.push(`${name} answered`);
  });

export default {
  async fetch(incoming: Request) {
    const url = new URL(incoming.url);
    const number = (name: string) => Number(url.searchParams.get(name));
    return Effect.runPromise(
      request(url.pathname.slice(1), number("hold"), {
        turnMs: number("turn"),
        ends: number("ends") === 1,
      }),
    ).then(
      () => new Response("done"),
      () => new Response("failed"),
    );
  },
  async test(_controller: unknown, env: Env) {
    const ask = (name: string, turn: number, ends: number) =>
      env.SELF.fetch(`http://host/${name}?hold=100&turn=${turn}&ends=${ends}`).then((response) =>
        response.text(),
      );
    const passed = await Promise.all(["first", "second"].map((name) => ask(name, 60_000, 1)));
    const steps = order.splice(0);
    const left = ask("leaving", 1_000, 0);
    const after = ask("next", 60_000, 1);
    const answers = [...passed, await left, await after];
    console.log(`RESULT ${JSON.stringify({ steps, afterLeaving: order, answers })}`);
  },
};
