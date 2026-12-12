---
name: executor
description: Start here. What Executor is, how to find and call app tools with search, call and execute, when to build an app, and when to send feedback.
---

# Executor

## What Executor is

Executor hosts TypeScript apps with tools, storage, UI, accounts and background work. Use `skills`,
`search`, `describe`, `call` and `execute` under each app's slug. Credentials go only through secure
Executor links, never chat or source; some calls pause for approval. `skills({app: "executor",
name: "code-mode"})` reads a skill; `skills({})` lists all.

## Find and call tools

`search({ query: "..." })` returns each tool's exact `path`, such as `tools.<slug>.<tool>`, and
input type; `describe({ paths })` returns full signatures. Never guess argument names.

For a few independent calls, use `call({ calls: { path, input } })`; an array
of calls runs concurrently. Each result has `ok` and its `value` or `error`.

Use `execute` when calls depend on earlier results or you need to filter a large result. Paths become
async functions; `tools.search` and `tools.search.describe` work as above. Return only needed data.
Read `code-mode` for images, audio and files. When a call pauses for approval or input, show the
request to the user and resume; never repeat the call or rerun the program.

Read a `resource_link` with `resources/read`, its signed URL if oversized, or `executor files get <id>`;
never ask a tool for file bytes. To provide one, upload it with `tools.executor.files.uploadUrl` and an HTTP PUT (or `executor files put`), then pass its handle; approval requests cap at 100,000 bytes.

## Build an app

Build an app when no existing app provides what the user needs. For known services, check Quick Add
(`/org/<slug>/apps/add`) for published apps and remote MCP servers, or search
`organization.catalog({ query: { search: "gmail", limit: "20" } })` and install with `apps.install`
or `apps.importCustom`. With a shell, deploy a source directory using `executor apps`; otherwise
build through `execute`. Read `app-authoring` first, and `app-publishing` before publishing to Explore.

## Dashboard links

Every dashboard page is under `/org/<slug>`, such as `/org/<slug>/apps/<appId>`; bare `/apps/<id>`
does not exist. Prefer tool-returned URLs; see the docs' "Dashboard URLs" table.

## Send feedback

Send `feedback.submit` when Executor gets in the user's way, fails, works especially well or the user
has feedback. Before replying, check whether to report anything; be specific and never include
credentials or user data (`feedback.md`).
