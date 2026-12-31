import { Effect, Schema } from "effect";
import type { Tool } from "../src/contracts/tools.ts";
import { parseJsonParts } from "../src/implementation/json-parts.ts";
import {
  decodeListing,
  type OwnListing,
  shareListing,
  shareOwnListing,
} from "../src/implementation/listing-json.ts";
import {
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

const invocation = JSON.stringify({
  app: "app_notes",
  build: "bld_notes",
  database: false,
  command: { operation: "inspect" },
  accounts: { app: {}, user: {} },
  headers: {},
  elicitation: false,
  workflowControls: false,
});
export const answerThrough = (value: Schema.Json, packs: RemoteCapabilities["packs"]) =>
  Effect.gen(function* () {
    const sent = yield* serveAppRunner(
      { invoke: () => Effect.succeed(value), declare: () => Effect.die("unused") },
      () => Effect.die("unused"),
    ).invoke(invocation, {
      load: async () => "",
      elicit: null,
      controls: null,
      workflow: null,
      ...(packs === undefined ? {} : { packs }),
    } as unknown as RemoteCapabilities);
    return {
      sent: typeof sent === "string" ? "text" : "parts" in sent ? "parts" : "body",
      value: yield* runnerResult(Effect.succeed(sent)),
    };
  });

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
