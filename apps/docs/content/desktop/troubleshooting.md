---
title: Desktop troubleshooting
description: "Recover from startup, port, or keychain errors, open or export diagnostics logs, and reset local data as a last resort in the Executor desktop app."
---

When the Executor desktop app (**Local** workspace) cannot start or shows a recovery screen, start with the non-destructive recovery steps below and inspect diagnostics from the **Help** menu. **Help → Reset Executor data…** moves your active Local data directory aside and initializes a fresh workspace. Use it as a last resort for damaged data or when you intentionally want to start over.

**Prerequisites:** The Executor desktop app (`2.0.0-beta.79`) installed on macOS, Windows, or Linux.

**You'll know it worked when** the Local dashboard loads after restarting from a recovery screen, or **Help → Export diagnostics…** reveals `executor-diagnostics-<timestamp>.zip` in your file manager.

## Recover from startup, port, or key errors

When the local server cannot start or stops unexpectedly, the desktop app displays a recovery screen instead of the dashboard:

### Locked or denied keychain

If Local startup fails because the OS credential store is locked or denies access, Executor stops before opening the workspace database or saving keys to `keys.json`. In Desktop, **Executor needs access to your keychain** offers **Restart**, **Show logs**, and **Quit**. Click **Restart** and grant access if prompted, or unlock the original credential store first. If the store does not answer within a few seconds, the start page says **Executor needs your keychain** and how to unlock it.

- On macOS, unlock the keychain that holds the Executor entry in **Keychain Access**, or use `security unlock-keychain` for the relevant keychain, then click **Restart**.
- On Linux, unlock the Secret Service used by your desktop session, then click **Restart**. Over SSH or without a desktop session, unlock GNOME Keyring with `systemd-ask-password | tr -d '\n' | gnome-keyring-daemon --replace --unlock`, then run `executor service restart` in the same terminal. The keyring can lock again when that terminal closes; Executor needs it only while it starts.
- On Windows, retry from the Windows user session that stores the Executor credential.

### Other recovery screens

- **Stopped externally:** If you stopped the background server from the CLI (`executor service stop` or by changing a setting), the desktop app waits and shows **Start**. Click **Start** (or start it from the CLI) to reconnect.
- **Crash loop:** If the background server stops unexpectedly **3 times within 60 seconds**, the desktop app stops retrying automatically and shows **Restart**, **Show logs**, **Reset data…**, and **Quit**.
- **Port conflict or unreachable port:** Change the local port from **File → Server port…** (validates `1024`–`65535`, refuses edits while an `EXECUTOR_PORT` override is active, and restarts the server automatically on save). If an `EXECUTOR_PORT` override is active, change or unset it first. From the CLI, `executor service set port <port>` accepts `1`–`65535` and stops the server; then click **Start** or **Restart** on the recovery screen (or run `executor service start`).
- **Unavailable OS credential store:** The recorded OS credential store was not found. Make the original OS credential store available (for example, start Linux Secret Service), then click **Restart**.
- **Missing saved keys or damaged key setup:** Restore the whole Local backup with its original key source. Both screens offer **Reset data…** if you need to start over. The separate **Executor's key settings do not match its data** screen calls for restoring the recorded key settings.
- **API key mismatch:** Use **File → Rotate local API key…** (or `executor service rotate-key` followed by `executor service restart`) to replace a managed local API key, then update any MCP clients that used the previous key. Rotating the API key does not recover a missing or inaccessible encryption key.

## Open or export diagnostics logs

The desktop app writes structured JSONL logs for the desktop shell, local server, and telemetry collector to `<data-dir>/diagnostics` (by default `~/.executor/v2/cli/diagnostics`, or `$EXECUTOR_DESKTOP_DATA_DIR/diagnostics` if that override is set).

### Show diagnostics folder

1. Click **Show logs** on a recovery screen, or open the **Help** menu and choose **Help → Show diagnostics folder**.
2. Your operating system file manager opens `<data-dir>/diagnostics`.

You'll know it worked when the diagnostics directory opens showing `executor-*.jsonl` log files.

### Export a diagnostics archive

1. Choose **Help → Export diagnostics…**.
2. Wait for the export to finish. Executor saves `executor-diagnostics-<timestamp>.zip` to your **Downloads** folder (a new ZIP requests POSIX mode `0600`) and reveals it in your file manager.

**What the archive includes:**

- `manifest.json` — app name, version, packaged status, OS platform and architecture, runtime versions, process uptime, Local server origin, port source, data directory path, included file paths, and fixed categories excluded from collection. The manifest is written as-is without log masking.
- `executor-[a-z]+.jsonl` logs, rotated `.1` through `.4` log files, and `collector.json` — skipping files over **50 MiB** or with a known modification time older than **14 days**.

**Best-effort log masking:** Executor masks recognized credential patterns in included file contents. Review both the logs and the manifest before sharing the archive.

**Excluded from collection:** Under the normal layout, encryption and API keys (`keys.json`), `installation.json`, PGlite databases (`*.pglite`), retained app builds, browser profile data, and telemetry collector storage are outside the export allowlist.

## Reset Executor data (destructive)

**Destructive for your active Local workspace.** Resetting moves the current data directory out of place. Desktop and the CLI share `~/.executor/v2/cli` by default. The fresh workspace starts with the built-in Executor app and its linked **Local Executor** account. For [locked or denied keychain](#locked-or-denied-keychain) recovery, unlock the original store and restart.

Use **Help → Reset Executor data…** (or **Reset data…** on recovery screens that offer it) only when your local database or key state is broken and cannot be repaired, or when you intentionally want to start over cleanly.

1. Choose **Help → Reset Executor data…** (or click **Reset data…** on a recovery screen).
2. In the **Reset Executor data?** dialog ("Start over with fresh Executor data?"), click **Reset and back up** (or **Cancel** to keep your current data).
3. Executor stops the background server and telemetry collector, moves the selected Local data directory to a sibling `backups/data-<timestamp>-<suffix>` folder (by default under `~/.executor/v2/backups/`), attempts to write a best-effort `executor-backup.json` manifest (recording key-source metadata when `installation.json` can be decoded), and starts a fresh local server.
4. When the **Executor data reset** dialog reports that Executor is running with fresh data, click **Show in folder** to inspect the backup or **OK** to close the dialog.

The backup retains access to managed keys. Keep externally supplied keys separately, and use the original key source when restoring the backup.

You'll know it worked when the **Executor data reset** dialog reports that Executor is running with fresh data and the desktop window loads a fresh Local dashboard.

## Downloaded update did not install

Quitting **Executor 2** leaves a downloaded update uninstalled. When the update is ready, choose one of these actions.

- **Updates → Restart to update (v…)** in the application menu.
- **Restart to update** on the Local dashboard's **Update ready** card. If the card opens **What's new in v…**, you can also restart from that dialog.
- **Updates → Check for updates…**. If the dialog says the update is ready, choose **Restart**. Choose **Later** to postpone installation.

The background server keeps running until the new version replaces it. On Linux packages with manual updates, such as `.deb`, **Updates → Check for updates…** tells you to install the current version. Get it from the [download page](https://executor.sh/#install).

## Example

The desktop app bundles its own runtime without putting `executor` on your shell `PATH`. If you also have the [`executor` CLI](/docs/run/cli) installed, you can inspect the shared background server and default Local diagnostics folder from a POSIX shell (macOS or Linux):

```bash
# Inspect the shared background server state and default diagnostics folder
executor service status
ls -la ~/.executor/v2/cli/diagnostics
```

After resetting data from the desktop app, confirm the backup folder was created and the new server is healthy:

```bash
ls -la ~/.executor/v2/backups
executor service status
```

If you changed `EXECUTOR_DESKTOP_DATA_DIR`, inspect logs under that directory instead and pass the same path in `EXECUTOR_DATA_DIR` for CLI service commands.

## Limits

- **Help → Reset Executor data…** is available for the Local workspace and on recovery screens that offer **Reset data…** (not for hosted workspaces).
- Resetting data in the desktop app resets the shared `~/.executor/v2/cli` directory used by the `executor` CLI by default.
- Diagnostics export skips files over 50 MiB or with a known modification time older than 14 days. Pattern-based masking is best-effort on included file contents and does not run on `manifest.json`; review the archive before sharing, and note that POSIX mode `0600` applies only to newly created files on POSIX systems.

## Related

- [Executor desktop app](/docs/desktop)
- [Command line](/docs/run/cli)
- [Background server and key storage](/docs/run/cli/background-server)
- [Upgrade and migrate from Executor 1](/docs/run/cli/upgrade)
- [Usage analytics](/docs/run/usage-analytics)
