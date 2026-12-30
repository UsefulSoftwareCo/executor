import type { Journey } from "../contracts/journey.ts";

export const cli = {
  id: "rotate-api-key.cli",
  feature: "local.rotate-api-key",
  surface: "cli",
  title: "After rotate-key and a restart, the old key is refused and the new one served",
  instance: "service",
  proves: ["local.rotate-api-key/rotate-then-restart"],
  checkpoints: [],
} as const satisfies Journey;
