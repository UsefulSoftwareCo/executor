import { createServer, type ServerResponse } from "node:http";

const base = "/.well-known/agent-skills";

const files: Record<string, Record<string, string>> = {
  refunds: {
    "SKILL.md":
      "---\nname: refunds\ndescription: Process refunds with the billing tools\n---\n\nRead references/policy.md first.\n",
    "references/policy.md": "Refunds above 500 need a manager.\n",
  },
  triage: {
    "SKILL.md": "---\nname: triage\ndescription: Triage a new issue\n---\n\nLabel it.\n",
  },
};

const state = {
  versioned: true,
  version: 1,
  changeDuringRead: false,
  escaping: false,
  fileReads: 0,
  switchAfterIndex: null as { readonly triage: string } | null,
};
const received: Array<string> = [];

const indexText = () =>
  JSON.stringify({
    skills: [
      ...Object.entries(files).map(([name, entry]) => ({
        name,
        ...(state.versioned ? { version: String(state.version) } : {}),
        files: Object.keys(entry),
      })),
      ...(state.escaping ? [{ name: "sneaky", version: "1", files: ["../refunds/SKILL.md"] }] : []),
    ],
  });

const reply = (
  outgoing: ServerResponse,
  status: number,
  body: string,
  type = "application/json",
) => {
  outgoing.writeHead(status, { "content-type": type });
  outgoing.end(body);
};

const server = createServer((incoming, outgoing) => {
  const chunks: Array<Buffer> = [];
  incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
  incoming.on("end", () => {
    const path = decodeURIComponent(incoming.url ?? "/");
    if (path === "/control") {
      if (incoming.method === "GET") return reply(outgoing, 200, JSON.stringify({ received }));
      const change = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Partial<typeof state> & {
        readonly forget?: boolean;
        readonly triage?: string;
        readonly version?: number;
        readonly switchTriageAfterIndex?: string;
      };
      if (change.forget === true) received.length = 0;
      if (change.versioned !== undefined) state.versioned = change.versioned;
      if (change.changeDuringRead !== undefined) state.changeDuringRead = change.changeDuringRead;
      if (change.escaping !== undefined) state.escaping = change.escaping;
      if (change.triage !== undefined) {
        files["triage"] = { "SKILL.md": change.triage };
        state.version = change.version ?? state.version + 1;
      }
      if (change.switchTriageAfterIndex !== undefined)
        state.switchAfterIndex = { triage: change.switchTriageAfterIndex };
      return reply(outgoing, 200, "{}");
    }
    received.push(path);
    if (path === `${base}/index.json`) {
      reply(outgoing, 200, indexText());
      if (state.switchAfterIndex !== null) {
        files["triage"] = { "SKILL.md": state.switchAfterIndex.triage };
        state.version++;
        state.switchAfterIndex = null;
      }
      return;
    }
    const [name, ...rest] = path.slice(`${base}/`.length).split("/");
    const content = files[name ?? ""]?.[rest.join("/")];
    if (content === undefined) return reply(outgoing, 404, "{}");
    state.fileReads++;
    if (state.changeDuringRead) state.version++;
    return reply(outgoing, 200, content, "text/markdown");
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  console.log(
    JSON.stringify({ port: typeof address === "object" && address !== null ? address.port : 0 }),
  );
});
