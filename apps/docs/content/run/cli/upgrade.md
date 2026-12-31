---
title: Upgrade and migrate from Executor 1
description: "Upgrade or roll back the Executor CLI, move to Executor 2 beside Executor 1, resolve local owner migration banners, and keep Cloud v1 MCP URLs working."
---

Use `executor upgrade` to install the newest Executor release on your channel (**Local** CLI), `executor upgrade --rollback` to revert a standalone script install, and the guides below when moving from Executor 1 (**Local** and **Cloud**). For **Self-host** Docker servers, see [Storage, backups, and updates](/docs/run/self-host/storage-and-updates#updates), or [Self-host: move from Executor 1](/docs/run/self-host/from-executor-1).

**Prerequisites:** An existing Executor 2 CLI install (to upgrade) or an Executor 1 installation or **Cloud** v1 organization (to migrate).

**You'll know it worked when** `executor --version` prints the target release, and if the background server is running (or after `executor service start`), `executor service status` reports that version.

## Upgrade or roll back the CLI

`executor` and `executor serve` check npm for a newer release on your channel and reuse a successful check written to disk for up to one day (command-error upgrade hints can make a separate check). Beta installs are notified when a newer stable release ships. The check never installs anything, skips in CI, and can be disabled with `EXECUTOR_NO_UPDATE_CHECK=1`.

Choose one upgrade command for your installation:

| Command | Purpose |
| --- | --- |
| `executor upgrade` | Install the newest release on your channel. |
| `executor upgrade <version>` | Install a specific release. |
| `executor upgrade --rollback` | Switch a standalone script install back to its previous release, if that release can open your data. |
| `executor upgrade --method pnpm` | Force a specific package manager (`npm`, `pnpm`, `bun`, or `yarn`). |
| `executor upgrade --yes` | Skip the confirmation prompt (required for downgrades without a terminal). |

How `executor upgrade` behaves depends on how Executor was installed:

- **Install script (standalone):** Confirms first, downloads the release, checks its archive against the release's `SHA256SUMS`, confirms the new binary starts, stops an already-running release background server if needed, and flips `~/.executor/v2/runtime/current` to the new release. The previous version stays in `~/.executor/v2/runtime/versions/`, so `executor upgrade --rollback` can switch back to it as long as it can open your data.
- **npm, pnpm, Bun, or Yarn:** Detects which package manager installed Executor (or uses `--method npm|pnpm|bun|yarn`), verifies your Node.js version meets the new launcher's requirement, runs the package manager install, and checks `executor --version`. If Executor cannot tell which package manager installed it, it prints the install command for each one instead of guessing.
- **Homebrew:** Upgrade with `brew upgrade executor-beta` (for the beta formula) or `brew upgrade executor` (for stable) instead of `executor upgrade`.
- **`npx`, `bunx`, or `pnpm dlx`:** There is nothing installed to upgrade; run `npx executor@beta` to launch the newest release.

On an interactive terminal, `executor upgrade` asks for confirmation before installing unless you pass `--yes` (`-y`). Without a terminal (agents or CI), upgrades proceed automatically, while downgrading to an older version still requires an explicit version and `--yes`.

Upgrading or rolling back restarts an already-running release background server on the selected version when possible. If the background server was stopped beforehand, it stays stopped. If an install fails after stopping the server, Executor tries to restart the previous version (which can fail). If the new version fails to start, the upgrade itself still finishes and instructs you to run `executor service start`.

If you installed Executor with npm, pnpm, Bun, or Yarn, updating from `2.0.0-beta.122` or older with `executor upgrade` stops the background Executor for as long as the download takes, this one time. An agent that is open may have to reconnect once: in Claude Code, type `/mcp reconnect executor`.

After an external package update (such as `npm i -g`, `brew upgrade executor-beta`, or another package manager), run `executor service restart` (or bare `executor`) to move a running background server to the new version. If a package replaces or removes the running native executable directly, the local server normally detects it on its next five-second check and stops (an npm launcher update can leave the old cached native executable running until you restart). The standalone install scripts stop a known release background server automatically. On Windows, stop the server first with `executor service stop` because Windows locks running executables.

Your `~/.executor/v2/cli` data directory stays the same when beta transitions to stable.

### Before you go back to an older version

An older version can refuse data that a newer one has opened. For example, versions before `2.0.0-beta.100` don't start on data that `2.0.0-beta.100` or later has used, and print `Local startup failed at storage`. The data isn't lost: the newer version still opens it.

Before you upgrade, run `executor service stop` and [back up the data folder and its keys](/docs/run/cli/background-server#back-up-your-data-and-keys).

How to go back depends on the version you have now. Run `executor upgrade --help`: if it mentions opening your data beside `--rollback`, your version checks that before it switches.

- **With this check:** Run `executor upgrade <version>`, or `executor upgrade --rollback` if you used the install script. If the older version can't open your data, Executor says so and changes nothing. Then either stay on the newer version, or stop Executor, put a backup that the older version can open in place of `~/.executor/v2/cli`, and run the command again.
- **Without it, or with `npm install -g executor@<version>`, another package manager's own command, or Homebrew:** Nothing checks your data first. Stop Executor and make a copy of your current data first. Then switch to the older version and start it. If it doesn't start, install the newer version again, or stop Executor, put a backup that the older version can open in place of `~/.executor/v2/cli`, and start it again.

A backup doesn't contain anything you did after making it, so keep a copy of your current data before you replace it.

### Desktop app updates

The desktop app shares the background Executor with the CLI, but checks for and confirms desktop app updates separately from `executor upgrade`. Beta installs follow beta releases and move to stable once stable is newer. On Linux, only the AppImage auto-updates; for `.deb` packages, install the newer `.deb` over the existing one.

## Update Local from an older beta

A Local Executor last run on `2.0.0-beta.17` or earlier can't update straight to the current version: its linked accounts, profiles and saved sign-in clients would be lost. The current version then doesn't start, changes nothing in your data, and names the version to run first. Run `2.0.0-beta.85` on the same data once:

1. **Back up.** Quit the desktop app. Press `Ctrl+C` where Executor runs in a terminal, or run `executor service stop` if it runs in the background. Then copy your data somewhere safe. Don't reset it: nothing is wrong with it.
   - **Always:** the folder `~/.executor/v2/cli`, if it exists.
   - **If you used an old desktop app:** also its own folder, `Executor v2/data`, if it exists. It is in `~/Library/Application Support` on macOS, in `%APPDATA%` on Windows and in `~/.config` on Linux.
   - **If you set `EXECUTOR_DATA_DIR` or `EXECUTOR_DESKTOP_DATA_DIR`:** that folder.
2. **Start `2.0.0-beta.85` once.** Leave out `EXECUTOR_DATA_STEPS` if you normally set it.
   - **With Node.js:** run `npx executor@2.0.0-beta.85 serve`. This doesn't change your installed Executor, and it doesn't open an old desktop app's own folder: for that data, use the desktop app.
   - **With the desktop app:** download [Executor 2.0.0-beta.85](https://github.com/UsefulSoftwareCo/executor/releases/tag/executor%402.0.0-beta.85) for your computer, install it over the current one and open it.
   - **With an install script:** run `executor upgrade 2.0.0-beta.85 --yes`, then `executor serve`.
   - **With Homebrew:** use one of the other ways. It only installs the current version.
3. **Wait until it is done.** That is when the terminal prints `Executor: http://127.0.0.1:…`, or when the desktop app shows your apps instead of **Starting Executor**. In a terminal, stop it with `Ctrl+C`.
4. **Install the current version right away.** `2.0.0-beta.85` is an old version without later fixes. If you used `npx`, update your installed Executor the way you installed it, unless you already did, and then start it. If you have none installed, start `npx executor@beta`. In the desktop app, choose **Updates → Check for updates…** and then **Restart**, or install the current version over it. With an install script, run `executor upgrade`.

Your apps, accounts and API key keep working, and accounts that sign in with OAuth don't need to be connected again. An app you used with more than one profile becomes one app for each profile, such as **Notes** and **Notes (Work)**.

If Local last ran `2.0.0-beta.8` or earlier, an app split by profile can ask to be deployed. Open its source and deploy it. If the build names something to change, ask your agent to update the source first.

If you already updated past `2.0.0-beta.86` and the links are gone, this route can't bring them back. Restore a backup from before that update and start from step 2, or link the accounts again.

## Coming from Executor 1

Executor 2 starts empty. It doesn't import anything from Executor 1, and it leaves Executor 1's data where it is. You can run both while you move, and go back to Executor 1 at any time.

This section is about the command line and the desktop app. For a server in Docker, see [Self-host: move from Executor 1](/docs/run/self-host/from-executor-1). For Cloud, see [Executor v1 MCP URLs](#executor-v1-mcp-urls-cloud).

| | Executor 1 | Executor 2 |
| --- | --- | --- |
| npm package | `executor@1` | `executor@beta` |
| Desktop app | **Executor** | **Executor 2** |
| Data folder | `~/.executor` | `~/.executor/v2` |
| MCP address | `http://127.0.0.1:4788/mcp`, or port `4789` for the background service and the desktop app | `http://127.0.0.1:4312/mcp` |

### Run both side by side

Run Executor 2 without installing it. This leaves an Executor 1 from npm, pnpm, Bun, or Yarn as it is:

```bash
npx executor@beta
```

While Executor 1 stays installed, the bare `executor` command still runs Executor 1. Put `npx executor@beta` in its place for every Executor 2 command:

| To | Run |
| --- | --- |
| Stop Executor 2 | `npx executor@beta service stop` |
| Start it again, for example after a restart | `npx executor@beta service start` |
| Give a client its command | `npx -y executor@beta mcp` |

The two desktop apps can also be installed next to each other. If you set `EXECUTOR_DATA_DIR`, both versions use it: give each its own folder.

### Replace Executor 1

When you no longer need Executor 1's command, install Executor 2 in its place. The rest of these docs then apply as written, with `executor` running Executor 2.

`npm i -g executor@beta` replaces the `executor` command and removes Executor 1's program, but not its data. If you ran `executor install` in Executor 1, its background service can't start again after that, so remove the service first:

```bash
executor service uninstall
npm i -g executor@beta
```

If you already replaced it, run `npx executor@1 service uninstall`.

With the beta from npm installed, you can still run Executor 1 for one command by setting `EXECUTOR_MAJOR=1`:

- **macOS and Linux:** `EXECUTOR_MAJOR=1 executor --version`.
- **Windows, in PowerShell:** `$env:EXECUTOR_MAJOR=1; executor --version`. It stays set in that window until you run `Remove-Item Env:EXECUTOR_MAJOR`.

On macOS, don't use `brew uninstall --zap` to remove the Executor 1 desktop app. It deletes all of `~/.executor`, including Executor 2's data.

### Go back to Executor 1

If you ran both side by side, stop Executor 2 with `npx executor@beta service stop`. Executor 1 is still there. If you replaced Executor 1, stop Executor 2 and install Executor 1 again:

```bash
executor service stop
npm i -g executor@1
```

Start it the way you did before: `executor install` for the background service, or `executor web --foreground`. Your Executor 1 data is as you left it. Point your clients at Executor 1's address again. Executor 2's data stays in `~/.executor/v2`.

### Back up Executor 1

Stop Executor 1 and copy the whole `~/.executor` folder, not only `data.db`: after a normal stop, the data can still be in `data.db-wal`. If you set `EXECUTOR_DATA_DIR`, copy that folder instead.

Saved keys can be in a second place. If this file exists, copy it too, and keep the copies private:

- **macOS and Linux:** `~/.local/share/executor/auth.json`.
- **Windows:** `%LOCALAPPDATA%\executor\auth.json`, or the same path under `%APPDATA%` if `LOCALAPPDATA` isn't set.
- **Any system where you set `XDG_DATA_HOME`:** `executor/auth.json` in that folder instead.

Keys that Executor 1 saved in your system's keychain aren't in these files.

### What to set up again

- **Apps.** Add each Executor 1 integration as an app: from the catalog, from the address of an MCP server, or from scratch with your agent. See [Add an app](/docs/apps/add).
- **Accounts.** Enter API keys again, and sign in again to services that use OAuth. See [Connect an account](/docs/connect-an-account).
- **1Password references.** On Local, install 1Password's command line, then choose the item from 1Password again when you connect the account. See [Keep a key in 1Password](/docs/connect-an-account#keep-a-key-in-1password-local). Self-host can't read from 1Password: enter the key itself, and update it in Executor when it changes.
- **Policies.** In Executor 2, approval rules are part of each app's code. See [Tools and approvals](/docs/concepts/tools-and-approvals#approvals).
- **Toolkits.** Use a [scoped connection](/docs/mcp/scoped-connections) to limit a client to certain apps and tools.
- **Local command (stdio) servers.** Ask your agent to add them again. See [below](#local-command-stdio-servers).

### Change your client entries

| Your Executor 1 entry | In Executor 2 |
| --- | --- |
| `http://127.0.0.1:4788/mcp` or `http://127.0.0.1:4789/mcp` | `http://127.0.0.1:4312/mcp`. Sign in again. |
| `executor mcp` | `npx -y executor@beta mcp` while Executor 1 is installed. After you replace Executor 1, the same command reaches Executor 2, which has none of your Executor 1 tools. |
| `executor mcp` with `--scope`, `--elicitation-mode`, `--no-artifacts`, `--search-tools`, or `--mode` | As above; you can keep the flags. Tools that need approval ask at least as strictly as in Executor 1: in your browser with `--elicitation-mode browser`, otherwise through your agent. If your sign-in is set to **Automatic** and can't be stricter for one client, `executor mcp` stops and says so. The flags have no other effect: Executor 2 doesn't use the Executor 1 setup of a folder. |

Executor 2 doesn't start with your computer. After a restart, start it before a client connects to the address: `npx executor@beta service start` while Executor 1 is installed, otherwise `executor service start`. See [Add an MCP client](/docs/mcp-clients).

### Choose how approvals are handled

By default, Executor 1 paused a call that needed approval, and your agent asked you. In Executor 2 it depends on how the client connects:

- **Sign-in through the browser:** **Automatic** is preselected, and Executor then accepts these calls without asking. To be asked, choose **Through your agent** or **In your browser** under **Approvals** on the sign-in page.
- **A client that uses the Local API key, or runs the `mcp` command:** your agent asks you, as before. But once you sign in to Cloud or your own server with `executor login`, the command uses that server and what you chose there under **Approvals**, where **Automatic** is also preselected.

You can also add `?elicitation_mode=browser` to the address, which preselects **In your browser**. See [Approval modes](/docs/mcp/approval-modes).

### Local command (stdio) servers

Ask your connected agent, for example: *"Add this MCP server to Executor: `npx -y some-mcp`. It needs `SOME_API_KEY`."* Give it the command, arguments, working folder and variable names you used in Executor 1, but not the keys: it sends you a link where you enter those.

Then read the command and allow it, in the window of the desktop app or with `executor local-commands` in a terminal. While Executor 1 stays installed, that is `npx executor@beta local-commands`. See [An MCP server that starts with a command](/docs/apps/add#5-an-mcp-server-that-starts-with-a-command-local-only).

If you already run an HTTP bridge in front of a server, it keeps working. Your agent adds the server as a new app, so remove the bridge only after you have tried that app and chosen it in each [scoped connection](/docs/mcp/scoped-connections) that used the old one.

### Find an old install

If `executor --version` still reports v1 after installing Executor 2, your shell is resolving an older install earlier on `PATH`. Check which binary wins:

On macOS or Linux:

```bash
type -a executor
```

On Windows, in PowerShell:

```powershell
where.exe executor
```

Remove the old install with the package manager that installed it (for example `bun remove -g executor`), then open a new terminal. Removing the v1 package binary does not delete your data.

### Replace old commands

Executor 2 removes Executor 1's `web`, `open`, `daemon`, `install`, `tools`, `server`, and `docs` commands; running them says that they are Executor 1 commands. `npx executor@1` runs Executor 1.

| Executor 1 | Executor 2 |
| --- | --- |
| `executor web` | `executor` starts the background Executor if needed and opens the dashboard. |
| `executor open` | `executor service pair` prints a connection link for the background Executor. |
| `executor daemon run` | `executor service start` starts the background Executor without opening a browser. |
| `executor install`, `executor service install` | Nothing to install. `executor` or `executor service start` runs the background Executor until `executor service stop`; it does not start on OS boot. |
| `executor service uninstall` | Nothing to remove. Run `executor service stop`. |
| `executor tools` | `executor search` and `executor describe`. |
| `executor call`, `executor resume`, `executor mcp`, `executor login` | Still present with updated flags; see [Use Executor from a shell](/docs/run/cli/from-a-shell). |
| `executor server` | No server profiles. Commands accept `--host` and remember the last host you signed in to; `executor service rotate-key` replaces `executor server rotate-token`. |
| `executor docs` | Open [executor.sh/docs](https://executor.sh/docs). |

## Records under another owner (Local)

Local Executor puts your apps, accounts, and OAuth clients under one local owner. Executor normally moves eligible older-owner records at startup (this is separate from moving Local v1 installations to v2 or Cloud migration). If the dashboard shows a migration banner, follow the instructions for the reported status. There are two banners:

- **"Records of other owners wait to move"**: Shown when the server was started with `EXECUTOR_DATA_STEPS=report` (dry-run mode). Restart Executor without `EXECUTOR_DATA_STEPS` so the move can run.
- **"Records of other owners could not move"**: Shown when moving records failed because of either:
  - **Collisions (`collision`)**: Another owner already holds an `app_name`, `app_slug`, or `oauth_client_credentials` entry matching the active owner. Rename or remove the duplicate app, or for duplicate OAuth client credentials remove all but one of the matching clients listed by the banner, then restart Executor.
  - **Unreadable encrypted records (`blocked`)**: Follow the recovery action printed beside each listed record. For a printed request, use the exact request from the banner, including its owner query if present. If the banner directs you to restore a backup, choose one from before the record was written and use its original key source.

Restart Executor after resolving the listed records (`executor service restart`). You'll know it worked when the banner disappears from the dashboard.

## Executor v1 MCP URLs (Cloud)

Cloud has compatibility routes for migrated v1 organizations. Older client configurations may use one of these paths:

- `/<v1-slug-or-org_id>/mcp`
- `/mcp/toolkits/<toolkit>`
- `/<selector>/mcp/toolkits/<toolkit>`

Each legacy URL advertises its own OAuth resource. When moving a client from Executor v1, reconnect it through OAuth using the legacy URL. The new grant is scoped to the migrated organization. A toolkit URL limits access to your migrated copy of that toolkit.

To update a client configuration to the current endpoint instead, open **Connections** in that organization, select the connection you want, and follow [Add an MCP client](/docs/mcp-clients).

## Example

Upgrade an installed CLI to the newest release on your channel and verify both the binary and the background server:

```bash
executor upgrade --yes
executor --version
executor service start
executor service status
```

On a standalone script install that has a previous release, [back up first](#before-you-go-back-to-an-older-version), then roll back and verify:

```bash
executor upgrade --rollback
executor --version
executor service start
executor service status
```

## Limits

- `executor upgrade --rollback` works only for installations created by the standalone install script (`install.sh` / `install.ps1`) that have a previous release, not npm, pnpm, Bun, Yarn, or Homebrew installs.
- In versions with [the check above](#before-you-go-back-to-an-older-version), rolling back or downgrading is refused, also with `--yes`, when the older release can't open your data. Nothing changes, and the message says which releases can. For example, only `2.0.0-beta.100` and later open data that one of them has used.
- Rolling back or downgrading to a release from before the background Executor existed removes `executor service`; on such releases, run `executor serve` or `executor` and keep it running.
- A background Executor started from a development build is left running during `executor upgrade`.
- Executor never upgrades the CLI automatically without you running `executor upgrade` or an external installer.

## Related

- [Command line](/docs/run/cli)
- [Background server and key storage](/docs/run/cli/background-server)
- [Use Executor from a shell](/docs/run/cli/from-a-shell)
- [Self-host: move from Executor 1](/docs/run/self-host/from-executor-1)
- [Add an MCP client](/docs/mcp-clients)
- [Desktop troubleshooting](/docs/desktop/troubleshooting)
