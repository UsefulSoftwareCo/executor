import { Ask } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";

const ReadNote = Tool.make("read_note", {
  description: "Read a note; changes nothing",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const SendNote = Tool.make("send_note", {
  description: "Send a note; this acts on the person's behalf",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
});

const AskFirst = Tool.make("ask_first", {
  description: "Ask the person to confirm, then act",
  success: Schema.String,
});

const AskOnly = Tool.make("ask_only", {
  description: "Ask the person a question; changes nothing",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

export const ProbeTools = Toolkit.make(ReadNote, SendNote, AskFirst, AskOnly);

const confirmFirst = Ask.ask({
  message: "Send the note?",
  schema: Schema.Struct({ confirm: Schema.Boolean }),
}).pipe(
  Effect.map(({ confirm }) => (confirm ? "confirmed" : "declined")),
  Effect.catchTag("ElicitationDeclined", () => Effect.succeed("declined")),
);

export const ProbeToolsLive = ProbeTools.toLayer({
  read_note: () => Effect.succeed("read"),
  send_note: ({ text }) => Effect.succeed(`sent ${text}`),
  ask_first: () => confirmFirst,
  ask_only: () => confirmFirst,
});
