import { networkInterfaces } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

export const emulatePort = 4000;

export interface EmulateServerOptions {
  readonly entry: string;
  readonly service: string;
  readonly strict: boolean;
}

export type EmulateServerLine =
  | { readonly kind: "ready"; readonly url: string }
  | { readonly kind: "request"; readonly method: string; readonly path: string }
  | {
      readonly kind: "delivery";
      readonly method: string;
      readonly path: string;
      readonly status: number;
      readonly event: string;
    };

const say = (line: EmulateServerLine) => process.stdout.write(`${JSON.stringify(line)}\n`);

const ownAddress = () => {
  const found = Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry !== undefined && entry.family === "IPv4" && !entry.internal);
  if (found === undefined) throw new Error("the container has no network address");
  return found.address;
};

const deliveryHeaders = ["x-github-event"];

const observeDeliveries = () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await original(input, init);
    const headers = new Headers(init?.headers);
    if (!deliveryHeaders.some((name) => headers.has(name))) return response;
    const url = new URL(input instanceof Request ? input.url : input);
    say({
      kind: "delivery",
      method: init?.method ?? "POST",
      path: url.pathname,
      status: response.status,
      event: headers.get("x-github-event") ?? "",
    });
    return response;
  };
};

const main = async () => {
  const options = JSON.parse(process.argv[2] ?? "{}") as EmulateServerOptions;
  observeDeliveries();
  const { createEmulator } = (await import(pathToFileURL(options.entry).href)) as {
    readonly createEmulator: (options: {
      readonly service: string;
      readonly port: number;
      readonly hostname: string;
      readonly baseUrl: string;
      readonly strict: boolean;
    }) => Promise<{
      readonly url: string;
      readonly onRequest: (
        listener: (entry: { readonly method: string; readonly path: string }) => void,
      ) => () => void;
      readonly close: () => Promise<void>;
    }>;
  };
  const emulator = await createEmulator({
    service: options.service,
    port: emulatePort,
    hostname: "0.0.0.0",
    baseUrl: `http://${ownAddress()}:${emulatePort}`,
    strict: options.strict,
  });
  emulator.onRequest(({ method, path }) => say({ kind: "request", method, path }));
  say({ kind: "ready", url: emulator.url });
  process.once("SIGTERM", () => void emulator.close().then(() => process.exit(0)));
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
