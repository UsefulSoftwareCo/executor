import { Effect, Schema } from "effect";
import { Tool, ToolPage } from "../contracts/tools.ts";

const pieceChars = 256 * 1024;
const encodePage = Schema.encodeEffect(ToolPage);
const encodeTool = Schema.encodeEffect(Tool);

export const toolPageBody = (
  page: ToolPage,
  write: (piece: Uint8Array<ArrayBuffer>) => Effect.Effect<unknown>,
) =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    let text = "";
    const add = (more: string) => {
      text += more;
      if (text.length < pieceChars) return Effect.void;
      const piece = encoder.encode(text);
      text = "";
      return write(piece);
    };
    let open = "{";
    for (const [key, value] of Object.entries(yield* encodePage({ ...page, items: [] }))) {
      const json: string | undefined = JSON.stringify(value);
      if (json === undefined) continue;
      yield* add(`${open}${JSON.stringify(key)}:`);
      open = ",";
      if (key !== "items") {
        yield* add(json);
        continue;
      }
      yield* add("[");
      for (const [index, tool] of page.items.entries())
        yield* add(`${index === 0 ? "" : ","}${JSON.stringify(yield* encodeTool(tool))}`);
      yield* add("]");
    }
    yield* add("}");
    if (text !== "") yield* write(encoder.encode(text));
  }).pipe(Effect.orDie, Effect.withSpan("sdk.tools.page.encode"));
