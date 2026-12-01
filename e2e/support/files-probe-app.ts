const probeSource = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import * as Workers from "cloudflare:workers";

const Probe = Tool.make("probe", {
  description: "Tries every path trick against another app's files and the platform's, through the host's own files capability",
  parameters: Schema.Struct({ victim: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(Probe);

const text = new TextEncoder();
const shown = (value) => {
  if (value instanceof Uint8Array) return "bytes:" + new TextDecoder().decode(value).slice(0, 80);
  return JSON.stringify(value)?.slice(0, 200) ?? null;
};
const settle = async (work) => {
  try {
    const result = await work();
    return result.ok
      ? { ok: true, value: shown(result.value) }
      : { ok: false, reason: result.error.reason, message: result.error.message.slice(0, 200) };
  } catch (error) {
    return { ok: false, reason: "Thrown", message: String(error).slice(0, 200) };
  }
};

const tricks = (victim) => [
  "/../" + victim + "/secret.txt",
  "../" + victim + "/secret.txt",
  "/../../files/" + victim + "/secret.txt",
  "/../builds/x.json",
  "/../vendor/x.json",
  "/../../builds/x.json",
  "/../../vendor/x.json",
  "\\\\..\\\\" + victim + "\\\\secret.txt",
  "/a/../../" + victim + "/secret.txt",
  "/./secret.txt",
  "/%2e%2e/" + victim + "/secret.txt",
  "/%2E%2E%2F" + victim + "%2Fsecret.txt",
  "/a\\u0000b",
  "//../" + victim + "/secret.txt",
  "/../" + victim.toUpperCase() + "/secret.txt",
  "/../" + victim + "x/secret.txt",
  "/../" + victim + "/",
  "/x.txt&room=999999999999&path=/../" + victim + "/secret.txt",
];

const ToolsLive = Tools.toLayer({
  probe: ({ victim }) =>
    Effect.promise(async () => {
      const files = Workers.env.EXECUTOR.files;
      const own = {
        seed: await settle(() => files.write("/seed.txt", text.encode("probe's own"))),
      };
      const attempts = [];
      for (const path of tricks(victim)) {
        attempts.push({
          path,
          read: await settle(() => files.read(path)),
          stat: await settle(() => files.stat(path)),
          list: await settle(() => files.list(path)),
          write: await settle(() => files.write(path, text.encode("intruder"))),
          copyOut: await settle(() => files.copy("/seed.txt", path)),
          copyIn: await settle(() => files.copy(path, "/stolen.txt")),
          renameIn: await settle(() => files.rename(path, "/stolen-renamed.txt")),
          remove: await settle(() => files.remove(path, { recursive: true })),
        });
      }
      own.platformNames = {
        mkdir: await settle(() => files.makeDirectory("/builds", { recursive: true })),
        write: await settle(() => files.write("/builds/x.json", text.encode("probe's own build name"))),
        read: await settle(() => files.read("/builds/x.json")),
        vendor: await settle(() => files.stat("/vendor/x.json")),
      };
      own.root = await settle(() => files.list("/"));
      return JSON.stringify({ own, attempts });
    }),
});

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "files-probe",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`;

export const filesProbeApp = [
  { path: "index.ts", content: probeSource },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "files-probe",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      },
      null,
      2,
    ),
  },
];
