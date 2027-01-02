# Data folders of older versions

Each archive here is the whole data folder of a published beta of version 2, filled by that beta:
`local-beta-<number>.tar.xz` by the command line's server, `self-host-beta-<number>.tar.xz` by the
Docker image. The `older-data.*` journeys start this checkout on a copy of each and check what a
person and an agent then see. Run them before merging a change to saved data and in the full run
before each beta. They need no network and no older version. A self-host copy runs at the address in its
`facts.json`, so two runs of the same self-host journey on one machine collide.

## What is in one

- An app, Ledger, with a line in its own database and a made-up account, "Ada's account", linked.
- A saved OAuth client for a service that does not exist (nothing listens at its address).
- One tool call made by an agent over MCP.
- Self-host: a person with a password, an organization, an API key and the built-in Executor app.
- `facts.json`: the version, the address, the API key and the password. They open nothing but the
  copy a journey starts.

## What differs from a folder someone used

- The tool call is dated ten years ahead. Activity shows 30 days, so a call dated on the day it was
  made would drop out of the stored folder a month later. The self-host image made the call itself
  with its calendar clock ten years ahead (`clock-ahead.c`), so whatever it saved during that last
  start carries such dates. Local made it at the right time; afterwards `make.ts` moved
  `started_at` of that one row in `executor.pglite`, the only change to what Local saved. `make.ts`
  reads the date back and stops when it is not that far ahead.
- Local's `diagnostics` folder is left out.
- Local kept its keys in a file, `keys.json`, because the system's keyring can't be packed.

## Which betas, and when to add one

| Beta | Why                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------ |
| 85   | The oldest one that updates straight to a current version, and the step that older data must take first (storage 4.0.17) |
| 100  | The first with today's storage version, 4.0.21, and before self-host wrote its database once per transaction             |
| 120  | The newest published when this was made                                                                                  |

Betas 86 to 99 used the storage versions in between, which data from beta 85 passes through.
Betas up to 17 are refused, which `self-host-older-data` and `local-older-data` test.

Add a version only when the storage format changes, not for every beta: the storage version in
`packages/sdk/src/implementation/storage-migrations.ts`, a data step, or the layout of the data
folder. Then add the newest beta published before that change:

1. `node lab/older-data/make.ts --product self-host --beta <number> --work <empty directory>`, and
   the same with `--product local`. It downloads that beta, so it needs the internet, Docker and
   Linux x64. On a busy disk, put the directory in `/dev/shm`.
2. Add it to `olderReleases` in `journeys/src/contracts/journey.ts`.
3. `bun run journeys journeys/test/older-data.journey.ts --update`, then add the two breaks.

Never make an archive again to get a failing journey to pass: people have the data it holds.
