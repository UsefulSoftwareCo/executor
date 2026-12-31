---
title: Background server and key storage
description: "Start, stop, configure, pair, and rotate keys for the local background Executor server with executor service."
---

By default, local `executor` commands and the desktop app share one background Executor server per data directory (**Local** only; **Self-host** runs in Docker and **Cloud** is managed for you).

Run `executor service start` to start the background server without opening a browser, and `executor service status` to inspect its URL, version, and process ID.

**Prerequisites:** Install the [Executor CLI](/docs/run/cli) to run these commands. The desktop app can share its server and data directory. When using an OS credential store (macOS Keychain, Windows Credential Manager, or Linux Secret Service), unlock it or grant access if prompted on first launch.

**You'll know it worked when** `executor service start` prints `http://127.0.0.1:4312` (or your configured port) and `executor service status` prints `http://127.0.0.1:4312 (version <version>, process <pid>)`.

## Manage the background server

With the background service enabled, the first hostless command that needs Local starts it. It keeps running until you stop it or restart your computer.

| Command | Purpose |
| --- | --- |
| `executor service start` | Start the background server, or confirm it is running, and print its URL. |
| `executor service stop` | Stop the background server. |
| `executor service restart` | Stop the background server and start this installed version. |
| `executor service status` | Print its URL, version, and process ID (`starting`, `stopping`, or `not responding` while transitioning), or `stopped`. |
| `executor service get [<key>] [<name>]` | Print all settings as JSON, one setting (`port`, `env`, or `disabled`), or one `env` variable. |
| `executor service set <key> <value> [<env-value>]` | Change a setting. Changing `port` or `env`, or setting `disabled true`, stops the background server so the next start picks it up; setting `disabled false` only saves the setting. |
| `executor service unset <key> [<name>]` | Remove a setting (or one `env` variable). Unsetting `port` or `env` stops the background server; unsetting `disabled` only saves the setting. |
| `executor service pair` | Create and print a one-use dashboard connection link (valid for five minutes) for the running background server. |
| `executor service rotate-key` | Replace the saved managed local API key (leaving the encryption key unchanged). Run `executor service restart` to apply it, then update clients that used the old key. |

`executor service pair` creates a one-use dashboard grant in server memory without starting Executor. Keep the link private and use it within five minutes. The CLI uses the registered per-start credential by default. For client commands that accept a supplied `EXECUTOR_API_KEY`, that key takes precedence.

To rotate an externally supplied API key, change it at its source and restart the server. `executor service rotate-key` rotates managed Local keys.

### Settings stored in `service.json`

| Setting | Purpose |
| --- | --- |
| `port` | Listening port (`1`–`65535`; default `4312`). The effective `EXECUTOR_PORT` takes precedence. Each data directory needs its own port. |
| `env` | Extra environment variables stored in `service.json` and passed to the background server: `executor service set env <name> <value>` and `executor service unset env <name>`. |
| `disabled` | Set to `true` to make `executor` and hostless client commands run a temporary private server (like `--standalone`) instead of the background server. `executor service start`, `executor service pair`, and the desktop app still use the background server. |

Changing or removing `port` or `env`, or setting `disabled true`, stops the running background server so the next start picks up the change; re-enabling the background server (`set disabled false` or `unset disabled`) only saves the setting. Values set in `service.json`'s `env` override the launching shell's values for the same variable, and the resulting `EXECUTOR_PORT` overrides `port`. Because `executor service set env` writes values as JSON in `service.json` and `executor service get` can print them, use `env` for non-secret settings such as `EXECUTOR_BROWSER_ORIGIN` and keep secrets out of service settings. `EXECUTOR_API_KEY` and `EXECUTOR_ENCRYPTION_KEY` are forwarded to the background server only when both are set; `EXECUTOR_API_KEY` alone is dropped when launching a background process and is used only as a caller credential on commands that consume it.

Inside the data directory (default `~/.executor/v2/cli`), `service.json` stores `port`, `env`, and `disabled`, `server.json` records the running URL and PID, and `.server.lock` prevents a second server from opening the same directory. New key, service settings, and registration files request POSIX mode `0600`.

### Foreground, standalone, and remote modes

- `executor serve` runs the local server in your terminal until Ctrl+C without opening a browser (stop the background server first). Other local commands use it while it runs.
- `executor --standalone` runs a temporary standalone server on a free port for one command until Ctrl+C, reading its configuration from the launching process (without the persisted `service.json` `env` overlay). Stop the background server first or set `EXECUTOR_DATA_DIR` to another folder.
- `executor --server <url>` opens the dashboard of an already-running local server at `<url>`.

### Sharing with the desktop app

The desktop app shares the same background server and `~/.executor/v2/cli` data directory by default (desktop can override its directory independently). Stopping it from the CLI (`executor service stop` or changing a setting) shows it as stopped in the desktop app without restarting it automatically; it reconnects when a CLI command starts it or you click **Start**.

Older desktop releases kept a separate data folder. Desktop can migrate a nonempty legacy data directory into `~/.executor/v2/cli` once, without merging. It moves existing shared CLI data (with apps, accounts, and `service.json`) to `~/.executor/v2/backups/cli-data-<time>`. It carries over a saved port from a readable legacy `desktop.json`; otherwise the shared port uses its default. It also carries over the CLI's `env` settings except `EXECUTOR_PORT`, `EXECUTOR_KEY_STORAGE`, `EXECUTOR_API_KEY`, and `EXECUTOR_ENCRYPTION_KEY`. Migration also clears `disabled`. Keep the original key source with each backup, and check the shared service settings after migration. The old desktop folder moves to `~/.executor/v2/backups/desktop-data-<time>` (or stays in place on another drive). If the legacy directory is missing or empty, CLI data is untouched.

## Configure it

| Variable | Purpose |
| --- | --- |
| `EXECUTOR_PORT` | Port to listen on (`1`–`65535`). Overrides `port` in `service.json`; default `4312`. |
| `EXECUTOR_DATA_DIR` | Data directory path. Default `~/.executor/v2/cli`. |
| `EXECUTOR_KEY_STORAGE` | `file` or `os`: choose key storage for a brand-new data directory. |
| `EXECUTOR_API_KEY` | Supplied Local API key. Pair with `EXECUTOR_ENCRYPTION_KEY` for server startup; set alone for client requests. |
| `EXECUTOR_ENCRYPTION_KEY` | Supplied credential encryption key (exactly 64 hexadecimal characters). Must be paired with `EXECUTOR_API_KEY`. |
| `EXECUTOR_BROWSER_ORIGIN` | Exact HTTPS origin used for browser links and accepted by Local’s browser-origin checks. A reverse proxy can forward traffic to the loopback listener. See [Websites you visit (Local)](/docs/security/credentials#websites-you-visit-local). |
| `EXECUTOR_WEBHOOK_ORIGIN` | Exact HTTPS origin used when generating public app webhook URLs. Forward incoming webhook requests to the Local server if you use an external origin. |
| `EXECUTOR_CATALOG_URL` | Official app catalog feed (`index.json`, default `https://catalog.executor.sh/index.json`). Set to `off` to disable the catalog listing. |
| `EXECUTOR_COMMAND_VARIABLES` | Names of further environment variables, separated by commas, for commands that new-format apps start on this computer, such as `SSH_AUTH_SOCK,DOCKER_HOST`. See [New-format apps](#new-format-apps). |
| `EXECUTOR_NO_UPDATE_CHECK` | Set to `1` to skip the daily npm check for a newer release. |
| `DO_NOT_TRACK` or `EXECUTOR_DISABLE_ANALYTICS` | Set to `1` before startup to disable product [usage analytics](/docs/run/usage-analytics) and feedback (local tracing and log collection are separate). |

### New-format apps

New-format apps (apps whose `package.json` depends on `apps` 2 or later) are on by default. To turn them off, run `executor service set env EXECUTOR_APPS_PLATFORM false` (the desktop app uses the same setting), or set the variable for a foreground `executor serve`; only `false` turns them off. A change takes effect at the next start. With them off, Executor starts nothing for them: no app-host process, port, directory or database tables. A new-format deploy is refused with "New-format apps are switched off on this Executor. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true." Turning them off does not delete or hide apps made while they were on: those apps stay listed with no deployed version, stop running, and refuse a redeploy with the same sentence. When new-format apps are on again, those apps come back with their data. Turning them on creates whatever is missing at the next start. With new-format apps off, nothing of the new format starts, and what today's apps and their users get is unchanged except for these differences: the published API document names fields and errors that only the new format produces (an app's `accounts` and `hostDeployment`, an app host's 503, and a new-format account's 409), so the built-in Executor app takes one new version the first time an install starts on this release; an OAuth client's refusal names both issuers when the client and the account's provider sign in at different ones; a connection that would link one owner's account to another owner's app is refused; the CLI checks a new-format source on your machine, and builds its page, before an Executor with them off refuses it; and what ships is the same either way, so the CLI package is about 9 MB larger to download (about 37 MB unpacked) and the image about 40 MB larger than before new-format apps existed.

A new-format app can start a command on this computer. The command runs as you, with your access to files. It gets a short list of environment variables: `PATH`, your home and temporary folders, language, display, proxy and certificate settings, plus what the app sets itself. On Linux and macOS, Executor asks your login shell for its `PATH` and adds those folders, which often hold programs such as `npx` and `uvx`. If the shell does not answer, the command gets the ordinary `PATH`. An app can also give a command only its own values. A proxy address that holds a login is not passed, and a failed call then says so. To allow a further variable, add its name: `executor service set env EXECUTOR_COMMAND_VARIABLES SSH_AUTH_SOCK`. Separate several names with commas. Every new-format app's commands then get it, once Executor has started again. Names that start with `EXECUTOR_` can't be allowed. If a call fails and the command or its error output names a variable that was not passed, the error names it.

## Key storage

Executor encrypts saved account fields in PGlite (`EXECUTOR_DATA_DIR/executor.pglite`) with AES-256-GCM using a 64-hex-character key and a fresh random nonce, binding each record to its account ID. On first launch of a new data directory, Executor generates a local API key and credential encryption key and tries the OS credential store (macOS Keychain, Windows Credential Manager, or Linux Secret Service).

- **Absent OS credential store:** When the OS credential store is absent (for example on headless Linux without Secret Service, or Windows without a logon session) and `EXECUTOR_KEY_STORAGE=os` is not forced, Executor can save newly generated keys in `keys.json` (POSIX mode `0600`) inside a new data directory. Keep that directory private.
- **Locked or denied OS store.** If Local startup fails because the OS credential store is locked or denies access, Executor stops before opening the workspace database or saving keys to `keys.json`. Unlock the original store and retry startup, or grant access when prompted. While the store waits for an answer, Executor says so after a few seconds and keeps waiting; on Linux without a display, such as over SSH, it stops at once instead. See [Locked or denied keychain](/docs/desktop/troubleshooting#locked-or-denied-keychain).
- **Explicit choice on a new directory:** Set `EXECUTOR_KEY_STORAGE=file` to force `keys.json`, or `EXECUTOR_KEY_STORAGE=os` to require the OS store. An initialized directory keeps its recorded key source.
- **Supplied keys:** Supply both `EXECUTOR_API_KEY` and `EXECUTOR_ENCRYPTION_KEY` (exactly 64 hexadecimal characters) from your secret manager before first start and on every start. Server startup leaves supplied keys in their original source. Saving them through `executor service set env` writes them to `service.json` and lets `executor service get` print them — keep secrets out of service settings.

## Back up your data and keys

Stop the background server and back up the whole data directory with its original key source. Depending on the installation, keep the original OS credential, the `keys.json` inside the directory, or both original supplied keys. Restore that key source with the data directory and keep the original encryption key to read stored account fields.

## Example

Start the background server, change its port and an environment variable, rotate its local API key, and verify status:

```bash
executor service start
executor service status
executor service set port 14312
executor service set env EXECUTOR_NO_UPDATE_CHECK 1
executor service get env EXECUTOR_NO_UPDATE_CHECK
executor service rotate-key
executor service restart
executor service status
```

Expected output from `executor service status` after restart:

```text
http://127.0.0.1:14312 (version 2.0.0-beta.79, process 3488)
```

To restore the default port and stop the server:

```bash
executor service unset port
executor service stop
executor service status
# stopped
```

## Limits

- The background server does not auto-start on OS boot; MCP clients connecting to `http://127.0.0.1:4312/mcp` receive connection refused after a reboot until you run `executor` or `executor service start`.
- Bare `executor` and `executor service restart` switch a running background server to the invoked version; other local client subcommands reuse a responsive registered server on whichever version is running.
- On Windows, package managers (`npm`, `pnpm`, `bun`, `yarn`) cannot replace binaries of a running process; run `executor service stop` before upgrading outside `executor upgrade`.
- `executor service set` takes positional arguments (`executor service set port 14312`), not flags.

## Related

- [Command line](/docs/run/cli)
- [Use Executor from a shell](/docs/run/cli/from-a-shell)
- [Upgrade and migrate from Executor 1](/docs/run/cli/upgrade)
- [Desktop troubleshooting](/docs/desktop/troubleshooting)
- [Usage analytics](/docs/run/usage-analytics)
