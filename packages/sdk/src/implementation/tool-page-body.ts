import { Effect, Schema } from "effect";
import { Tool, ToolPage } from "../contracts/tools.ts";

const pieceChars = 256 * 1024;
const encodePage = Schema.encodeEffect(ToolPage);
const encodeTool = Schema.encodeEffect(Tool);

export const toolPageBody = (page: ToolPage) =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const pieces: Array<Uint8Array<ArrayBuffer>> = [];
    let text = "";
    const add = (more: string) => {
      text += more;
      if (text.length < pieceChars) return;
      pieces.push(encoder.encode(text));
      text = "";
    };
    let open = "{";
    for (const [key, value] of Object.entries(yield* encodePage({ ...page, items: [] }))) {
      const json: string | undefined = JSON.stringify(value);
      if (json === undefined) continue;
      add(`${open}${JSON.stringify(key)}:`);
      open = ",";
      if (key !== "items") {
        add(json);
        continue;
      }
      add("[");
      for (const [index, tool] of page.items.entries())
        add(`${index === 0 ? "" : ","}${JSON.stringify(yield* encodeTool(tool))}`);
      add("]");
    }
    add("}");
    pieces.push(encoder.encode(text));
    return pieces;
  }).pipe(Effect.orDie, Effect.withSpan("sdk.tools.page.encode"));
