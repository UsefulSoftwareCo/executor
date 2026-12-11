# Surface snapshots

Everything in this directory is generated: it records, as plain text, what the product offers the
outside world, so a change to any of it shows up as a diff in review and in the proof page's
contract diff. Do not edit these files by hand. This file is copied from
`ci/src/implementation/surface/surface-readme.md` by `bun run surface`.

| Files                                                                               | What they record                                                                                                               | Written by                               |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `surface/http/`, `surface/web/`, `surface/cli/`, `surface/mcp/`, `surface/desktop/` | the HTTP routes and their schemas, web routes, the `executor` command tree, MCP tools and desktop channels each product serves | `bun run surface`                        |
| `surface/config/`                                                                   | the settings each product reads while it starts and serves                                                                     | `bun run surface`                        |
| `surface/database/`                                                                 | each product's tables, and the shapes of the values stored in them                                                             | `bun run surface`                        |
| `surface/packages/`                                                                 | the public exports of the published packages                                                                                   | `bun run surface`                        |
| `surface/entrypoints.txt`                                                           | every entrypoint, with the features that claim it or why none does                                                             | `bun run surface`                        |
| `surface/features.md`                                                               | the feature map as text                                                                                                        | `bun run features` and `bun run surface` |
| `surface/journeys.md`                                                               | each behavior on each surface: its journey, its block, or neither                                                              | `bun run features` and `bun run surface` |

`bun run surface` starts the products with no network to read what they serve, so on a shared host
run it through `bun run remote` and bring the files back with `--back surface`.
`bun run surface:check` (a step of `bun run check`) fails when a snapshot differs from what the code
serves, or when an entrypoint is served and claimed by no feature (see
[the feature map](../journeys/src/features/README.md#entrypoints)). After regenerating, read the
diff: it is the change to the product's contract.
