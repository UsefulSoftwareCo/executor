import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";

const token = process.env.SKILLS_GITHUB_TOKEN ?? "";
const members: Record<string, string> = JSON.parse(process.env.SKILLS_GITHUB_TOKENS ?? "{}");

const first: Record<string, string> = {
  "README.md": "# Team skills\n",
  "skills/refunds/SKILL.md":
    "---\nname: refunds\ndescription: Process refunds with the billing tools\n---\n\nRead references/policy.md before a refund.\n",
  "skills/refunds/references/policy.md": "Refunds above 500 need a manager.\n",
  "skills/triage/SKILL.md":
    "---\nname: triage\ndescription: Triage a new issue\n---\n\nLabel it, then assign it.\n",
  "skills/broken/SKILL.md": "No frontmatter here.\n",
};

const commits = new Map<string, Record<string, string>>();
const blobs = new Map<string, string>();
let head = "";
const commit = (files: Record<string, string>) => {
  for (const content of Object.values(files)) blobs.set(sha(content), content);
  head = sha(JSON.stringify(files) + String(commits.size));
  commits.set(head, files);
};
const sha = (text: string) => createHash("sha1").update(text).digest("hex");
commit(first);

const sharedHead = sha("one commit every member's token names");
const memberFiles = new Map<string, Record<string, string>>();
for (const label of Object.values(members)) {
  const files = {
    ...first,
    [`skills/${label}-only/SKILL.md`]: `---\nname: ${label}-only\ndescription: Only ${label} can read this\n---\n\nPrivate to ${label}.\n`,
  };
  for (const content of Object.values(files)) blobs.set(sha(content), content);
  memberFiles.set(label, files);
}

const received: Array<{ readonly path: string; readonly authorization: string | null }> = [];
const state = { failWith: null as number | null };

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
    const path = incoming.url ?? "/";
    if (path === "/control") {
      if (incoming.method === "GET")
        return reply(outgoing, 200, JSON.stringify({ received, head }));
      const change = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        readonly forget?: boolean;
        readonly failWith?: number | null;
        readonly files?: Record<string, string>;
      };
      if (change.forget === true) received.length = 0;
      if ("failWith" in change) state.failWith = change.failWith ?? null;
      if (change.files !== undefined) commit(change.files);
      return reply(outgoing, 200, JSON.stringify({ head }));
    }
    const authorization = incoming.headers.authorization ?? null;
    received.push({ path, authorization });
    const bearer = authorization?.startsWith("Bearer ") === true ? authorization.slice(7) : "";
    const member = members[bearer];
    if (Object.keys(members).length > 0 && member === undefined)
      return reply(outgoing, 404, JSON.stringify({ message: "Not Found" }));
    if (token !== "" && authorization !== `Bearer ${token}`)
      return reply(outgoing, 404, JSON.stringify({ message: "Not Found" }));
    if (state.failWith !== null)
      return reply(outgoing, state.failWith, JSON.stringify({ message: "down" }));
    const commitMatch = /^\/repos\/acme\/skills\/commits\/([^/?]+)$/u.exec(path);
    if (commitMatch !== null)
      return reply(
        outgoing,
        200,
        member === undefined ? head : sharedHead,
        "application/vnd.github.sha",
      );
    const treeMatch = /^\/repos\/acme\/skills\/git\/trees\/([0-9a-f]+)\?recursive=1$/u.exec(path);
    if (treeMatch !== null) {
      if (member !== undefined && treeMatch[1] !== sharedHead)
        return reply(outgoing, 404, JSON.stringify({ message: "Not Found" }));
      const files =
        member === undefined ? commits.get(treeMatch[1] ?? "") : memberFiles.get(member);
      if (files === undefined)
        return reply(outgoing, 404, JSON.stringify({ message: "Not Found" }));
      return reply(
        outgoing,
        200,
        JSON.stringify({
          sha: treeMatch[1],
          truncated: false,
          tree: Object.entries(files).map(([file, content]) => ({
            path: file,
            type: "blob",
            sha: sha(content),
            size: Buffer.byteLength(content),
          })),
        }),
      );
    }
    const blobMatch = /^\/repos\/acme\/skills\/git\/blobs\/([0-9a-f]+)$/u.exec(path);
    if (blobMatch !== null) {
      const content = blobs.get(blobMatch[1] ?? "");
      return content === undefined
        ? reply(outgoing, 404, JSON.stringify({ message: "Not Found" }))
        : reply(outgoing, 200, content, "application/vnd.github.raw");
    }
    return reply(outgoing, 404, JSON.stringify({ message: "Not Found" }));
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  console.log(
    JSON.stringify({ port: typeof address === "object" && address !== null ? address.port : 0 }),
  );
});
