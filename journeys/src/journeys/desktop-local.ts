import type { Journey } from "../contracts/journey.ts";

export const rotateKey = {
  id: "desktop-local.rotate-key",
  feature: "local.rotate-api-key",
  surface: "desktop",
  title: "Rotate local API key… replaces the key, and the old key is refused",
  instance: "desktop",
  proves: ["local.rotate-api-key/desktop-rotates"],
  checkpoints: [
    {
      id: "confirm",
      behavior: "local.rotate-api-key/desktop-rotates",
      caption: "Executor asks before rotating the key",
    },
    {
      id: "rotated",
      behavior: "local.rotate-api-key/desktop-rotates",
      caption: "Executor says the key was rotated and the server restarted",
    },
  ],
} as const satisfies Journey;
