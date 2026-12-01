import { Settings } from "apps";

export const settings = Settings.declare({
  PUBSUB_TOPIC: Settings.text("Google Cloud Pub/Sub topic for Gmail's notifications", {
    default: "",
    description:
      "projects/<project>/topics/<topic>, in the Google project that owns your OAuth client. Leave empty and no mailbox is watched.",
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
