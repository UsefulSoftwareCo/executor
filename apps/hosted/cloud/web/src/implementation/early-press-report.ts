import { PageTelemetry } from "@executor-js/hosted-web/contracts/telemetry";
import { Effect, Option, Schema } from "effect";

const EarlyPresses = Schema.Array(
  Schema.Struct({
    control: Schema.Literals(["menu", "dialog", "tab"]),
    outcome: Schema.Literals(["opened", "late", "changed", "unopened"]),
    waited: Schema.Number,
  }),
);

const reportEarlyPresses = () => {
  const presses = Schema.decodeUnknownOption(EarlyPresses)(
    Reflect.get(window, "executorEarlyPresses"),
  );
  Reflect.deleteProperty(window, "executorEarlyPresses");
  for (const { control, outcome, waited } of Option.getOrElse(presses, () => []))
    PageTelemetry.runFork(
      Effect.void.pipe(
        Effect.withSpan("ui.early-press", {
          root: true,
          attributes: {
            "executor.early_press.control": control,
            "executor.early_press.outcome": outcome,
            "executor.early_press.waited_ms": waited,
          },
        }),
      ),
    );
};

export const followEarlyPresses = () => {
  window.addEventListener("executor:early-press", reportEarlyPresses);
  reportEarlyPresses();
};
