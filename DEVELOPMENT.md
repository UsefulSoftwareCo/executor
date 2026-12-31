# Developing Executor

See [AGENTS.md](AGENTS.md) for engineering workflow and [CONTEXT.md](CONTEXT.md) for domain vocabulary.

## Setup & local development

```sh
bun install
bun run dev          # Local dashboard + server with HMR (no 1Password required)
bun run hosted:dev   # Self-host with HMR
bun run hosted:cloud:dev  # Cloud locally with loopback stand-ins (no credentials/network)
```

Commands that need 1Password references use `bun run with:local`, `with:cloud`, `with:cloud:dev`, or `with:self-host` against ignored `.env.*.op` files (never commit resolved secrets).

## Verification

```sh
bun run format
bun run check
bun run test
```

[AGENTS.md](AGENTS.md) says which of these to run when. On shared hosts, offload full suites with `bun run remote -- <command>`.

## Public export

Public `UsefulSoftwareCo/executor` branch `v2` is exported from `main` via `scripts/export-public.sh` (`scripts/export-public.exclude` keeps `notes/` private). Port external `v2` PRs with `Public-PR: UsefulSoftwareCo/executor#<number> <full head sha>` and `Co-authored-by: <name> <<id>+<handle>@users.noreply.github.com>`, and leave the public PR open: the export then merges it, so its author is credited. Read the head again right before the merge; if the PR moved, record the new head only once its new commits are covered. A port that shipped without the line can still be credited: a later commit on `main` that carries it is enough.
