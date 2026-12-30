import { Effect } from "effect";
import { isolateListingRoom } from "../src/contracts/declarations.ts";
import { makeListingRoom, makeRoomHold } from "../src/implementation/listing-room.ts";

interface Env {
  readonly SELF: { readonly fetch: (request: string) => Promise<Response> };
}
const room = makeListingRoom();
const order: Array<string> = [];
const began = new Map<string, number>();

const request = (name: string, goneMillis: number, ends: boolean) =>
  Effect.gen(function* () {
    const hold = makeRoomHold();
    const came = yield* room.take({
      policy: { ...isolateListingRoom, goneMillis },
      bytes: isolateListingRoom.largeBytes,
      waitMillis: 10_000,
      yields: () => false,
      hold,
    });
    began.set(name, Date.now());
    order.push(`${name} ${came ? "began" : "gave up"}`);
    yield* Effect.sleep(100);
    if (!ends) return;
    order.push(`${name} ended`);
    yield* hold.release;
    yield* Effect.sleep(300);
    order.push(`${name} answered`);
  });

export default {
  async fetch(incoming: Request) {
    const url = new URL(incoming.url);
    return Effect.runPromise(
      request(
        url.pathname.slice(1),
        Number(url.searchParams.get("gone")),
        url.searchParams.get("ends") === "1",
      ),
    ).then(
      () => new Response("done"),
      () => new Response("failed"),
    );
  },
  async test(_controller: unknown, env: Env) {
    const ask = (name: string, gone: number, ends: number) =>
      env.SELF.fetch(`http://host/${name}?gone=${gone}&ends=${ends}`).then((response) =>
        response.text(),
      );
    const passed = await Promise.all(["first", "second"].map((name) => ask(name, 60_000, 1)));
    const steps = order.splice(0);
    const left = ask("leaving", 2_000, 0);
    const after = ask("next", 2_000, 1);
    const answers = [...passed, await left, await after];
    const nextWaitedMs = (began.get("next") ?? 0) - (began.get("leaving") ?? 0);
    console.log(`RESULT ${JSON.stringify({ steps, afterLeaving: order, answers, nextWaitedMs })}`);
  },
};
