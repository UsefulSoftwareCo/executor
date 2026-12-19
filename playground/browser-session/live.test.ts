import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:https";
import { readFile } from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} for this isolated local run.`);
  return value;
};
const port = (name: string) => {
  const value = Number(required(name));
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error("Invalid port");
  return value;
};

const request = async (
  port: number,
  key: string,
  path: string,
  body?: unknown,
  remove = false,
): Promise<unknown> => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: remove ? "DELETE" : body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(40000),
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
};

const fixture = (companion: number, origin: string) => `
import { array, boolean, mutation, defineApp, object, query, router, string, type QueryContext } from "apps";
import { browserSession } from "apps/browser";
import { always } from "apps/operations/approval";

const browse = browserSession(${companion});
const requirements = { user: { accounts: { browser: browse.provider } } };
type Context = QueryContext<typeof requirements>;
const site = ${JSON.stringify(origin)};
const stories = array(object({ id: string(), title: string(), domain: string() }));
const comments = array(object({ author: string(), text: string() }));

const frontPage = query(
  {
    description: "Read up to ten front-page stories matching a title fragment.",
    input: object({ contains: string().default("") }),
    output: stories,
    approval: always(),
  },
  async ({ user, signal }: Context, { contains }) =>
    browse.withPage({ account: user.accounts.browser, signal }, site, async (page) => {
      await page.waitForSelector("article");
      return page.evaluate(
        \`({ contains }) => {
          const rows = document.querySelectorAll("article");
          if (!rows.length) return null;
          return Array.from(rows, row => ({
            id: row.id,
            title: row.querySelector("a").textContent,
            domain: row.querySelector("span")?.textContent
          })).filter(story => story.title.toLowerCase().includes(contains.toLowerCase())).slice(0, 10);
        }\`,
        { contains },
        stories,
      );
    }),
);

const discussion = query(
  {
    description: "Read the first five visible comments on a story by ID.",
    input: object({ id: string() }),
    output: comments,
    approval: always(),
  },
  async ({ user, signal }: Context, { id }) => {
    if (!/^[0-9]{1,12}$/u.test(id)) throw new Error("Enter a numeric story ID.");
    return browse.withPage(
      { account: user.accounts.browser, signal },
      site + "item?id=" + id,
      async (page) => {
        await page.waitForSelector("h1");
        return page.evaluate(
          \`() => {
            if (!document.querySelector("h1")) return null;
            return Array.from(document.querySelectorAll("section p"))
              .filter(node => node.getClientRects().length > 0)
              .slice(0, 5).map(node => ({
                author: node.closest("section")?.querySelector("strong")?.textContent,
                text: node.innerText.slice(0, 500)
              }));
          }\`,
          {},
          comments,
        );
      },
    );
  },
);

const check = mutation({
  input: object({ text: string(), invalid: boolean() }),
  approval: always(),
}, async ({ user, signal }, { text, invalid }) =>
  browse.withPage({ account: user.accounts.browser, signal }, site, async page => {
    const selector = "input[name=q]";
    await page.waitForSelector(selector);
    await page.click(selector);
    await page.fill(selector, text);
    return page.evaluate("({selector}) => document.querySelector(selector).value",
      { selector }, invalid ? boolean() : string());
  }));

export default defineApp(requirements, { tools: router({ frontPage, discussion, check }) });
`;

const Id = Schema.Struct({ id: Schema.String });
const Paused = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const Result = Schema.Struct({ status: Schema.String, value: Schema.optionalKey(Schema.Json) });
const Tabs = Schema.Struct({
  result: Schema.Struct({
    structuredContent: Schema.Struct({
      tabs: Schema.Array(Schema.Struct({ tabId: Schema.String })),
    }),
  }),
});

const exercise = async (origin: string) => {
  const local = port("EXECUTOR_PORT");
  const key = required("EXECUTOR_API_KEY");
  const companion = port("SQ_PORT");
  const token = required("SQ_TOKEN");
  const identity = required("SQ_IDENTITY");
  const api = (path: string, body?: unknown) => request(local, key, path, body);
  const tabs = async () => {
    const data = await request(companion, token, "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "browser_list_tabs",
        arguments: { identity, target: "headless" },
      },
    });
    return Schema.decodeUnknownSync(Tabs)(data)
      .result.structuredContent.tabs.map((tab) => tab.tabId)
      .sort();
  };
  const before = await tabs();
  const version = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))(
    JSON.parse(await readFile("packages/apps/package.json", "utf8")),
  ).version;
  const deployed = await api("/v1/apps/deploy", {
    owner: "local",
    name: "Browser proof " + randomUUID(),
    files: [
      { path: "index.ts", content: fixture(companion, origin) },
      {
        path: "package.json",
        content: JSON.stringify({ name: "browser-proof", dependencies: { apps: version } }),
      },
    ],
  });
  const app = Schema.decodeUnknownSync(Schema.Struct({ app: Id }))(deployed).app.id;
  let account: string | undefined;
  try {
    const link = await api(
      `/account-connect/api/apps/${app}/accounts/user/browser/connections`,
      {},
    );
    const connection = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }))(
      link,
    ).url.match(/con_[0-9a-f-]+/u)?.[0];
    if (!connection) throw new Error("Missing connection");
    account = Schema.decodeUnknownSync(Id)(
      await api("/v1/account-connections/submit", {
        connection,
        method: "token",
        fields: { identity, token },
        label: "Browser proof " + randomUUID(),
      }),
    ).id;
    const run = async (tool: string, input: unknown, action = "accept") => {
      const { requestId } = Schema.decodeUnknownSync(Paused)(
        await api("/v1/tools/call", { app, tool, input }),
      );
      expect(await tabs()).toEqual(before);
      const result = Schema.decodeUnknownSync(Result)(
        await api("/v1/tools/resume", { requestId, response: { action } }),
      );
      expect(await tabs()).toEqual(before);
      return result;
    };
    expect((await run("frontPage", {}, "decline")).status).toBe("denied");
    const front = await run("frontPage", { contains: "BROWSER" });
    expect(front.status).toBe("completed");
    const stories = Schema.decodeUnknownSync(Schema.Array(Id))(front.value);
    expect(front.value).toEqual([{ id: "42", title: "Browser tools", domain: "example.test" }]);
    const comments = await run("discussion", { id: stories[0]?.id });
    expect(comments.status).toBe("completed");
    expect(comments.value).toEqual([{ author: "Sam", text: "Looks good" }]);
    const text = 'quotes " and \\ and ${1+1}';
    expect(await run("check", { text, invalid: false })).toMatchObject({
      status: "completed",
      value: text,
    });
    expect((await run("check", { text, invalid: true })).status).toBe("failed");
  } finally {
    await request(local, key, "/v1/apps/" + app, undefined, true);
    if (account) await request(local, key, "/v1/accounts/" + account, undefined, true);
  }
};

it.effect(
  "discovers a scoped browser account, gates access, drives the page and closes tabs on success and failure",
  () =>
    Effect.promise(async () => {
      const server = createServer(
        {
          cert: await readFile(required("BROWSER_FIXTURE_CERT")),
          key: await readFile(required("BROWSER_FIXTURE_KEY")),
        },
        (req, res) => {
          res.setHeader("content-type", "text/html");
          if (req.url === "/")
            return res.end(`
        <article id="41"><a>Other news</a><span>example.test</span></article>
        <article id="42"><a>Browser tools</a><span>example.test</span></article>
        <input name="q">`);
          if (req.url === "/item?id=42")
            return res.end(`
        <h1>Browser tools</h1>
        <section><strong>Sam</strong><p>Looks good</p><p hidden>Hidden</p></section>`);
          res.writeHead(404).end();
        },
      );
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing fixture port");
        await exercise("https://127.0.0.1:" + address.port + "/");
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }),
);
