import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";

const Note = Tool.make("note", {
  description: "Keep a note",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
});

export const NotesTools = Toolkit.make(Note);

export const NotesToolsLive = NotesTools.toLayer({
  note: ({ text }) => Effect.succeed(`noted: ${text}`),
});
