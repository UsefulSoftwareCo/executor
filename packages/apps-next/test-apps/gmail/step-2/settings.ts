import { Settings } from "apps";

export const settings = Settings.declare({
  SEND_HOLD: Settings.text("How long a sent email is held before it goes", {
    default: "5 minutes",
    description:
      "A duration such as 5 minutes or 30 seconds. Until it is up, a send can be cancelled.",
  }),
});
