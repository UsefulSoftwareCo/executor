import { Match, Schema } from "effect";
import { RecordedMessage } from "@executor-js/utils/recorded-message";

export const ElicitationMode = Schema.Literals(["model", "native", "browser", "automatic"]);
export type ElicitationMode = typeof ElicitationMode.Type;

const ranBefore =
  "earlier tool calls may have completed, and the tool that asked may already have changed data. Check the current state before you repeat anything.";

export class NativeElicitationFailed extends Schema.TaggedError<NativeElicitationFailed>()(
  "NativeElicitationFailed",
  {
    reason: Schema.Literals(["unsupported", "transport", "expired"]),
    stopped: Schema.optionalKey(Schema.Literal(true)),
  },
) {
  override get message(): string {
    return Match.value(this.reason).pipe(
      Match.when(
        "unsupported",
        () =>
          `Native elicitation requires an MCP client and protocol with form elicitation support. Reconnect with a compatible client, or connect again and choose model approval.${this.stopped === true ? ` The program was stopped; ${ranBefore}` : ""}`,
      ),
      Match.when(
        "transport",
        () => `The MCP input prompt failed. The program was stopped; ${ranBefore}`,
      ),
      Match.when(
        "expired",
        () => `The input request expired. The program was stopped; ${ranBefore}`,
      ),
      Match.exhaustive,
    );
  }
  get [RecordedMessage]() {
    return this.message;
  }
}
