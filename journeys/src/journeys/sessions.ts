import { onBoth } from "./hosted-pair.ts";

export const signOut = onBoth({
  prefix: "sessions",
  name: "sign-out",
  feature: "profile.sessions",
  title: (product) =>
    `Active sessions on ${product} lists this browser and another client, and signs the other out`,
  proves: ["profile.sessions/list-sessions", "profile.sessions/sign-out-session"],
  checkpoints: [
    {
      id: "listed",
      behavior: "profile.sessions/list-sessions",
      caption:
        "Signing in from this browser adds a row marked This browser beside the other client",
    },
    {
      id: "signed-out",
      behavior: "profile.sessions/sign-out-session",
      caption: "Signing the other client out removes its row",
    },
  ],
});
