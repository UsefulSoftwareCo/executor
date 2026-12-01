import { missingMachineBindings, requireMachineBindings } from "../src/worker/machine-bindings.ts";

const refused = (env: Parameters<typeof requireMachineBindings>[0]) => {
  try {
    requireMachineBindings(env);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

console.log(
  JSON.stringify({
    machine: missingMachineBindings({ WAKES: {}, STARTS: {}, LOADED_APPS_LIMIT: 200 }),
    forgotten: missingMachineBindings({ WAKES: {} }),
    cloudflare: missingMachineBindings({ ON_CLOUDFLARE: true }),
    forgottenRefused: refused({ WAKES: {}, LOADED_APPS_LIMIT: 200 }),
    cloudflareRefused: refused({ ON_CLOUDFLARE: true }),
  }),
);
