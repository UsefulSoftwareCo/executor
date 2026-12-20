import { Settings } from "apps";

export const settings = Settings.declare({
  SEND_HOLD: Settings.text("How long a sent email is held before it goes", {
    default: "5 minutes",
    description:
      "A duration such as 5 minutes or 30 seconds. Until it is up, a send can be cancelled.",
  }),
  PUBSUB_TOPIC: Settings.text("Google Cloud Pub/Sub topic for Gmail's notifications", {
    default: "",
    description:
      "projects/<project>/topics/<topic>, in the Google project that owns your OAuth client. Leave empty and the app checks every minute instead.",
  }),
  PUBSUB_SUBSCRIPTION: Settings.text("The push subscription that delivers the topic to this app", {
    default: "",
    description:
      "projects/<project>/subscriptions/<subscription>. The app takes Gmail's notifications only through this subscription.",
  }),
  PUBSUB_PUSH_SERVICE_ACCOUNT: Settings.text("The service account the push subscription signs as", {
    default: "",
    description:
      "The email of the service account set on the push subscription's authentication. The app takes a push only when Google signed it for this service account.",
  }),
});
