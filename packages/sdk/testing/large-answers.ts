import { Deferred, Effect, Fiber, Schema } from "effect";
import type { Tool } from "../src/contracts/tools.ts";
import { parseJsonParts } from "../src/implementation/json-parts.ts";
import {
  decodeListing,
  type OwnListing,
  shareListing,
  shareOwnListing,
} from "../src/implementation/listing-json.ts";
import { AnswerAdmission } from "../src/implementation/answer-admission.ts";
import type { AppCapabilities, AppInvocation } from "../src/implementation/app-runner.ts";
import {
  type RemoteAnswer,
  remoteAppRunner,
  type RemoteCapabilities,
  runnerResult,
  serveAppRunner,
} from "../src/implementation/remote-app-runner.ts";
import { collect } from "./listing-memory.ts";

const cutInto = (text: string, length: number) => {
  const parts: Array<string> = [];
  for (let at = 0; at < text.length; at += length) parts.push(text.slice(at, at + length));
  return parts.values();
};
const outcome = async (read: () => unknown) => {
  try {
    return { value: await read() };
  } catch {
    return "refused";
  }
};

export const readBothWays = (text: string, partLength: number, limit: number) =>
  Effect.promise(async () => {
    const parts = cutInto(text, partLength);
    return {
      inParts: await outcome(() => parseJsonParts(async () => parts.next().value, limit)),
      whole: await outcome(() => JSON.parse(text)),
    };
  });

const invocation = {
  app: "app_notes",
  build: "bld_notes",
  database: false,
  accounts: { app: {}, user: {} },
  headers: {},
};
const invocationOf = (command: object) =>
  JSON.stringify({ ...invocation, command, elicitation: false, workflowControls: false });
const formOf = (sent: RemoteAnswer) =>
  typeof sent === "string" ? "text" : "parts" in sent ? "parts" : "body";
export const answerThrough = (value: Schema.Json, packs: RemoteCapabilities["packs"]) =>
  Effect.gen(function* () {
    const sent = yield* serveAppRunner(
      { invoke: () => Effect.succeed(value), declare: () => Effect.die("unused") },
      () => Effect.die("unused"),
    ).invoke(invocationOf({ operation: "inspect" }), {
      load: async () => "",
      elicit: null,
      controls: null,
      workflow: null,
      ...(packs === undefined ? {} : { packs }),
    } as unknown as RemoteCapabilities);
    const form = formOf(sent);
    const read = yield* runnerResult(Effect.succeed(sent));
    return {
      sent: form,
      value: read,
      packedLeft: typeof sent === "object" && "parts" in sent ? sent.parts.length : 0,
    };
  });

const base64 = new TextEncoder().encode(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
);
export const fileOf = (characters: number) => {
  let state = 1;
  const bytes = new Uint8Array(characters);
  for (let at = 0; at < characters; at++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    bytes[at] = base64[state >>> 26]!;
  }
  return new TextDecoder().decode(bytes);
};

export const hardlyPackable = (characters: number) => {
  let state = 1;
  const units = new Uint16Array(characters);
  for (let at = 0; at < characters; at++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    units[at] = 0x4e00 + (((state >>> 16) * 20_992) >>> 16);
  }
  return new TextDecoder("utf-16le").decode(units);
};

export const toolCalls = (value: Schema.Json, server: "new" | "before") => {
  const served = serveAppRunner(
    { invoke: () => Effect.succeed(value), declare: () => Effect.die("unused") },
    () => Effect.die("unused"),
  );
  const unused: AppCapabilities = {
    load: () => Promise.reject(new Error("unused")),
    elicit: null,
    controls: null,
  };
  return Effect.gen(function* () {
    const steps: Array<string> = [];
    const asked = yield* Deferred.make<number>();
    const room = yield* Deferred.make<void>();
    const runner = remoteAppRunner({
      invoke: (encoded: string, { room, ...others }: RemoteCapabilities) =>
        served
          .invoke(encoded, {
            ...others,
            ...(server === "before" || room === undefined ? {} : { room }),
          })
          .pipe(Effect.tap((sent) => Effect.sync(() => steps.push(formOf(sent))))),
      declare: () => Effect.die("unused"),
    } as unknown as Parameters<typeof remoteAppRunner>[0]);
    const call = yield* Effect.forkChild(
      runner
        .invoke(
          {
            ...invocation,
            command: { operation: "call", tool: "read", input: {} },
          } as unknown as AppInvocation,
          unused,
        )
        .pipe(
          Effect.provideService(AnswerAdmission, (bytes) =>
            Effect.sync(() => steps.push("asked")).pipe(
              Effect.andThen(Deferred.succeed(asked, bytes)),
              Effect.andThen(Deferred.await(room)),
            ),
          ),
        ),
    );
    return {
      steps,
      asked: Deferred.await(asked),
      answer: Deferred.succeed(room, undefined).pipe(Effect.andThen(Fiber.join(call))),
    };
  });
};

export const manyTools = (tools: number, definitions: number, words: number): OwnListing =>
  ({
    catalog: { version: "dpl_one", accounts: { app: {}, user: {} } },
    routers: [{ path: "", title: "Root “quoted”" }],
    items: Array.from({ length: tools }, (_, index) => ({
      app: "app_one",
      version: "dpl_one",
      name: `tool_${String(index).padStart(4, "0")}`,
      description: `é\u2028"${index}" \ud83d\ude00 ${"word ".repeat(words)}`,
      inputSchema: {
        type: "object",
        ...(index % 3 === 0
          ? {}
          : {
              $defs: Object.fromEntries(
                Array.from({ length: definitions }, (_, at) => [
                  at === 1 ? "__proto__" : `Shared${at}`,
                  { type: "string", description: `ü ${at === 0 ? index % 7 : at}` },
                ]),
              ),
            }),
      },
    })),
  }) as unknown as OwnListing;

export const savedInPieces = (listing: () => OwnListing) =>
  Effect.gen(function* () {
    const shared = shareOwnListing(listing());
    const pieces = [...shared.json()];
    const text = pieces.join("");
    const read = yield* decodeListing(text);
    return {
      pieces: pieces.length,
      chars: text.length,
      items: read.items,
      routers: read.routers,
      itemChars: read.itemChars,
      counted: shared.itemChars,
      served: shared.listing.items,
      kept: [...shareListing(listing()).json()].join("") === text,
    };
  });

export const originalsWhileSharing = Effect.gen(function* () {
  const own = manyTools(400, 3, 40);
  const originals = own.items.map((tool: Tool) => new WeakRef(tool.inputSchema as object));
  const shared = shareOwnListing(own);
  yield* collect;
  return {
    emptied: own.items.length,
    shared: shared.listing.items.length,
    kept: originals.filter((_, index) => index % 3 !== 0).filter((ref) => ref.deref()).length,
  };
});
