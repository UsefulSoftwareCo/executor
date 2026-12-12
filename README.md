# Executor

**Everything your agent needs, drivable as code.**

Think of Executor as Zapier or Retool, but fully drivable as code, with
everything exposed to your agent. Connect the services you already use once,
and any agent can use them through one MCP endpoint, without ever seeing a
credential.

[Source repository](https://github.com/ashutoshpw/executor) · [Documentation source](apps/docs/content/index.mdx)

https://github.com/user-attachments/assets/126c8117-2ef7-4f96-8fb8-8871728b0102

## What it does

You have an agent, and you want it to call something: an API, an MCP server, a
CLI, a service with no spec at all. Usually that means pasting the same keys into
every client, wiring the same servers up again, and writing an exception for
every API that does not fit the format.

Executor gives all of that one shape: the **app**. An app is a small TypeScript
program that turns your accounts into tools. One app can wrap an OpenAPI spec,
proxy a remote MCP server, or call an API by hand. It can also store data,
serve its own UI, run in the background, and ask before it does anything risky.

- **Connect once, use everywhere.** Save an account (an API key or an OAuth
  sign-in) once. Every app that needs the same service reuses it. The agent
  never sees the credential; Executor attaches it inside the app.
- **Your agent writes code, not tool calls.** Agents get two tools, `skills` and
  `execute`. They search for what they need and run a short program across as
  many apps as the task takes.
- **Approvals where they matter.** Each tool decides when to ask first: always,
  never, or only when the input looks risky. You approve through your agent, in
  your MCP client's own prompt, or on a browser page.
- **Build what isn't there yet.** Install from the catalog, add a remote MCP
  server by URL, or have your agent write and deploy a new app for you. Every
  deploy is a new version you can roll back.
- **For teams too.** Hosted and self-host add organizations, groups, shared
  accounts and browser sign-in.

## Get started

This fork has no hosted deployment or published CLI, Homebrew, or container
artifacts yet. It retains the source for local and self-host deployments.

**Run from source.** Your accounts and data stay local:

```sh
git clone --depth 1 --branch v2 https://github.com/ashutoshpw/executor.git executor
cd executor
bun install --frozen-lockfile
bun run hosted:dev
```

For a Docker self-host build, follow [the source instructions](apps/hosted/self-host/README.md).
The Compose file builds from this checkout and keeps data in its named volume.

## Connect your agent

Start `bun run hosted:dev` and use the self-host origin it prints, with `/mcp` appended. The origin
includes the checkout name when you run from a task worktree. With Claude Code:

```sh
claude mcp add --transport http --scope user executor '<self-host-origin>/mcp'
```

Then run `/mcp` inside Claude Code to sign in. See [MCP client setup](apps/docs/content/mcp-clients.mdx)
for other clients.

Once connected, ask your agent what it can do: "Show me the apps and tools in
my Executor workspace."

## Build an app

An app is ordinary async TypeScript. This one has a single tool:

```ts
import { defineApp, object, query, router, string } from "apps";

export default defineApp(
  {},
  {
    tools: router({
      greet: query(
        { description: "Greet someone by name", input: object({ name: string() }) },
        async (_ctx, { name }) => ({ message: `Hello, ${name}!` }),
      ),
    }),
  },
);
```

Declare the accounts it needs and Executor asks the person using it to connect
them. Read [Build an app](apps/docs/content/author-an-app.md) for accounts,
approvals, stored data and deploying. Or skip the reading and ask your agent to
build one: it can read the same guide through the `skills` tool.

## Learn more

- [What Executor is](apps/docs/content/index.mdx): accounts, apps and tools in two minutes
- [Providers and accounts](apps/docs/content/concepts/providers-and-accounts.md):
  what Executor stores and what an app sees
- [Tools and approvals](apps/docs/content/concepts/tools-and-approvals.md):
  how calls are checked before they run
- [MCP](apps/docs/content/mcp.md): code mode, `skills`, `execute` and resuming approvals

## Contributing

Issues and pull requests are welcome. [DEVELOPMENT.md](DEVELOPMENT.md) covers
running Executor from source, the repository layout and how the pieces fit
together; [AGENTS.md](AGENTS.md) gives the rules every change follows, including how it is tested
and proven. The public fork's default branch is `v2`. Use a registered task worktree under
`~/.worktrees/ashutoshpw/executor/<branch-name>`; PR worktrees use
`~/.worktrees/ashutoshpw/executor/pr-<number>`. Check `git worktree list` before
creating another checkout. Executor 1 remains on the upstream
[`main`](https://github.com/UsefulSoftwareCo/executor/tree/main) branch.

To report a security problem, follow [SECURITY.md](SECURITY.md) rather than
opening a public issue.

## License

[MIT](LICENSE)
