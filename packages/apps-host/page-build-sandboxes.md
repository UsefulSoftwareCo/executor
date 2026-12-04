# Building an app's page on a host

An app's `ui/` is an ordinary Vite project. `vite build` runs the app's own
`vite.config.ts` and plugins as a process, so building on the host runs the
author's code outside workerd. The rule: a host builds a page only inside a
sandbox.

There are three ways a page gets built, in this order:

1. **The deploy carries it.** The built files sit under `ui/dist/`, beside
   `ui/index.html`, with `ui/dist/index.html` at the top. The host serves them
   as they are and runs nothing.
2. **The CLI builds it.** `executor apps deploy --files <dir>` runs the
   project's own Vite with the `bun` or `node` on the author's path, in the
   author's directory, and uploads the output as `ui/dist/`.
3. **The host builds it in a sandbox.** This is the only case the host builds,
   and it happens only when the deploy has `ui/index.html` and no `ui/dist/`.

## The builder interface

`PageBuilder.build(source)` answers one of:

- a built page;
- "not built", with a message saying how to get a page;
- a failure.

| Builder                             | Where                                                                              | Status    |
| ----------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| `noPageBuilder`                     | Released builds where no sandbox is available (Windows, self-host and Cloud today) | Built     |
| `unsandboxedDevelopmentPageBuilder` | Running from source only                                                           | Built     |
| `sandboxedPageBuilder`              | Released local build on Linux and macOS                                            | Built     |
| Operating-system sandbox            | Local on Windows                                                                   | Not built |
| Container builder                   | Cloud                                                                              | Not built |
| Builder container                   | Self-host                                                                          | Not built |

**`noPageBuilder`.** The deploy succeeds without a page, and its answer has a
`PageNotBuilt` warning naming the two ways out: build `ui/` before deploying,
or deploy with the CLI.

**`unsandboxedDevelopmentPageBuilder`.** Three things keep it out of a release:

- it lives in its own module that the package index does not export;
- both release bundles (the local executable and the desktop server) replace
  that module with one whose `hostPageBuilder` is `sandboxedPageBuilder`, and
  fail if the unsandboxed builder's marker string is in their output;
- it refuses to start inside a compiled executable.

The self-host released runtime is workerd and cannot start a process at all.

## What every sandboxed builder must guarantee

1. **No access to the host's files.** The build can read only:
   - its own scratch directory, holding the app's files and their installed
     `node_modules`;
   - the runtime (Bun or Node) and the system libraries it loads.

   There is no shared package cache on disk: each build starts with an empty
   cache of its own and downloads its whole tree, except that the host's
   registry proxy serves version tarballs it fetched for an earlier build
   again (see **The proxy** below).

   It can write only its scratch directory and a private temporary directory.
   Nothing else is readable: not `$HOME`, not Executor's data directory, not
   other apps' scratch directories, not `/proc/<other pid>`.

2. **No secrets.**
   - The environment is built from nothing: `PATH`, `HOME` set to the scratch
     directory, `NO_COLOR`, `CI`, and the registry. The `BUN_*`/`NPM_*` cache
     variables point inside the sandbox.
   - No file descriptors inherited from the host besides standard input,
     output and error.
   - No credential agent sockets: no `SSH_AUTH_SOCK`, no keychain, no
     1Password.
3. **No network beyond the package registry.** The work splits into two steps
   with different rules:
   - **Install** (`bun install --ignore-scripts`, frozen when there is a
     lockfile) runs none of the app's code or any package's scripts. It may
     reach the registry and nothing else: through a registry proxy the host
     runs, with the sandbox only able to reach the proxy.
   - **Build** (`vite build`) runs the author's code and has no network at
     all.

   With this split, "registry only" needs enforcing only where no author code
   runs.

4. **Time, memory and disk limits.** Today's defaults are 3 minutes each for
   install and build. Add about 2 GB of memory, a process count of about 256,
   and a cap on what the build writes equal to the page limits (32 MB per
   file, 1 GB in total). Going over any of these stops the whole process tree.
   The page's third limit, 10,000 files, is checked while it runs too.
5. **Output only.** The host takes back only the files under the output
   directory, checked as a page sent with a deploy is checked:
   - `index.html` is present;
   - the size limits hold;
   - paths are relative, with no `..` and no links followed.

   Exit codes and the tail of the build's output go into the deploy's failure
   message. Nothing else leaves the sandbox.

## Local: built (`page-build-sandboxed.ts`)

`sandboxedPageBuilder` is what a released local build uses. The release bundles
swap `hostPageBuilder` for it. From source, set
`EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS=sandboxed` in an e2e environment to use it.
Where no sandbox is available it becomes `noPageBuilder`, never the unsandboxed
one, and logs why.

**Finding a Bun.** It uses a `bun` on the path first. Otherwise it downloads
the official `bun-v1.4.4` archive for the platform, checks it against a pinned
SHA-256, and keeps it in the builder's own directory. The download happens only
here.

**Both steps run sandboxed.**

- **Install:** `bun install --ignore-scripts`, frozen when there is a lockfile.
  It reaches the registry only through a proxy the host runs for that build
  (`registry-proxy.ts`):
  - **The proxy:** listens on `127.0.0.1` at a port the system picks for each
    build, and closes when the install ends. The install's registry setting
    points at it, and the sandbox may connect to that one port and nothing
    else.
  - **What it forwards:** `GET` and `HEAD` for paths under the configured
    registry. It follows no redirect, and rewrites the registry's address in
    JSON answers to its own, so tarballs come through it too. Anything else is
    refused and logged when the proxy closes.
  - **Its bounds:** it runs in Executor's own process, outside the sandbox's
    limits. So tarballs are streamed, a JSON answer (which it reads whole to
    rewrite) is refused over 32 MB, and each request to the registry is given
    up after 3 minutes.
  - **What it keeps:** a versioned package's tarball is immutable, so the
    proxy holds the last 256 MB of them in memory (each at most 32 MB, keyed
    by its registry URL) and serves a later build of the same app from there
    instead of downloading them again. It keeps a tarball only when exactly
    its `content-length` arrived, and drops the download when the build hangs
    up. A metadata answer can change, so it is fetched every time.
  - **Lockfiles:** a lockfile's addresses must already be the configured
    registry's (the source check refuses others). The build rewrites them to
    the proxy's address in its own copy, so a frozen install goes through the
    proxy too.

  What it does not support:
  - **A package named by an address**, whether in the app or inside a registry
    package's own dependencies: it isn't fetched, and the install's failure
    names the address.
  - **A registry that serves its packages from another host:** those tarballs
    aren't fetched either, and fail the same way.
  - **A registry that needs a token:** the proxy passes no credentials.

  On Linux, Landlock allows a TCP port, not an address. So the install could
  also connect to that same port on another host. The port is a fresh
  ephemeral one for every build, so that host would have to be listening on
  it by chance; this is narrower than "only the proxy", not equal to it. The
  seccomp filter governs socket families, not addresses.

  It installs into a package cache inside the build's own directory
  (`cache/`), empty at the start, so every build downloads its whole tree.

- **Build:** `vite build` has no sockets at all.

**Writes** are confined to the build's own directory (`app/`, `home/`, `tmp/`,
`out/`) and, for the install, its own `cache/`.

**Disk while it runs.** Every half second during `bun install` and `vite build`
the host measures the build's directory with `du -sk` and counts its files
with `find`, and during `vite build` it also looks under `out/` with
`find -size` for a file over 32 MB; the checks run at once, so one takes as
long as its slowest walk rather than their sum. The build's budgets are the
directory's size and file count right after the install plus 1 GB and 10,000
files; the install's are what its directory held when it started plus 1 GB and
100,000 files. Past any limit, the host stops the whole
process tree with `SIGKILL` (on Linux through the build's systemd scope, so a
process that left the process group is stopped too; on macOS through the
process group and then the sandbox sweep below), the deploy fails with
"The page's build wrote more than the page limits allow" (or "made more files
than the page limits allow"), naming the limit, and "The build was stopped and nothing was kept", and the build's directory is
removed. If `du` cannot read part of the directory (a build can take its own
permissions away), the build is stopped the same way, saying its directory
could not be measured. Before removing the directory the host gives itself
back read and write permission on all of it, so a build cannot leave it
behind. A build can write up to half a second's worth past the budget before
it is stopped.

**Output only.** The host reads only `out/`. It refuses a symbolic link or a
hard-linked file there, because the host reads the output outside the sandbox.

### Linux

**How it is built:**

- A launcher (`page-build-sandbox-launcher.ts`, written into the builder's
  directory at start) runs under Bun.
  - It sets `no_new_privs` and applies Landlock (ABI 4 or later):
    - reads and execution are allowed only in `/usr`, `/lib`, `/lib64`, `/bin`
      and `/sbin`, the `bun` executable itself (not its directory), and four
      files of `/etc`: `resolv.conf`, `hosts`, `nsswitch.conf` and `localtime`
      (with the files they link to). The rest of `/etc`, `/etc/passwd`
      included, is refused;
    - writes are allowed only in the policy's directories;
    - TCP connections are allowed only to the registry proxy's port (install)
      or none (build).
  - It also applies a seccomp filter that refuses `socket()` for anything but
    IPv4 and IPv6 (install) or entirely (build). This covers Unix sockets, such
    as the user's D-Bus session bus, an ssh-agent or a Docker socket, which
    Landlock does not govern.
  - The filter also refuses `ptrace`, `process_vm_readv`/`writev`, the key
    ring calls and `io_uring_setup`, and kills the process on a foreign
    architecture or an x32 call.
- **`/proc`:** Bun needs it. Allowing all of it would expose every same-user
  process's environment, so the build runs Vite inside the launcher process
  itself. That way only `/proc/<launcher pid>` and a few system-wide files are
  allowed. The install, which runs only Bun's own code, gets `/proc`.
- **File descriptors:** because Vite runs inside the launcher, the
  descriptors it finds open are standard input, output and error from the
  host, plus the launcher's own: Bun's event loop (an epoll and an eventfd),
  and Bun's copies of standard output and error. The launcher closes the
  Landlock ruleset once it has applied it.
- **Limits:** the launcher runs under
  `systemd-run --user --scope --unit=executor-page-… -p MemoryMax=…
-p MemorySwapMax=0 -p TasksMax=… -p RuntimeMaxSec=…`, with a timeout on the
  host's side as well, and `KillSignal=SIGKILL`, so a build that ignores
  `SIGTERM` is not waited for. Defaults are 2 GB of memory, 256 processes, and
  3 minutes each for install and build. Over the disk budget or the host's
  time limit, the host runs `systemctl --user kill --signal=SIGKILL` on the
  scope at once. It runs the same at the end of every install and build,
  successful ones too, so a process the build left running (detached, or in a
  group of its own) is stopped when the build ends.
- **Requirements:** without Landlock ABI 4 or a user systemd scope, the
  builder is `noPageBuilder`.

### macOS

**How it is built:**

- `sandbox-exec -f <profile>` with a generated profile. It starts from
  `(deny default)` plus Apple's `bsd.sb`, and allows:
  - file reads and execution only in the system directories, Bun's directory
    and the build's directory;
  - writes only in the build's directories;
  - for the install only, outgoing TCP to `localhost` at the registry proxy's
    port. No DNS: the install names no host.
- **Memory:** macOS has no cgroups, so every half second the host adds up the
  resident memory of the build's process group and of every process the sweep
  below would kill (asked of the same helper, in its `list` mode), and over the
  limit kills the group and sweeps. A child that left the group is counted
  while the build runs, not only stopped once it ends. While the sweep is off
  (below), only the process group is counted.
- **Time:** the same timeout as Linux, which kills the process group with
  `SIGKILL`, so a build that ignores `SIGTERM` is not waited for. `systemctl`
  is never called.
- **Processes that left the group.** A process can leave the build's process
  group (`setsid`) but not its sandbox. So after every install and build, a
  successful one too, and after the disk or memory limit stops one, the host
  runs a helper (`page-build-sandbox-sweep.ts`, under the build's Bun) that
  lists this user's processes and kills, with `SIGKILL`, each one whose sandbox
  allows writing in the build's `tmp/` but denies it in the build's directory
  itself (the parent of `tmp/`) and in the home directory. The build's
  directory has a random name, so no other process's sandbox allows it.
  `sandbox_check` answers "denied" about any file that does not exist yet,
  whoever asks, so all three probes are directories that exist. It asks through `sandbox_check` with `SANDBOX_CHECK_NO_REPORT`. It
  never touches the host or its ancestors, and skips zombies. It repeats until
  nothing matches, for at most five seconds; if a process still matches, the
  build fails with "left a process that could not be stopped" and its pid.
  - **Two different failures.** If the helper passed its self-test when the
    host started and then cannot answer after a build, that build fails,
    saying it could not be checked for processes it left running. If the
    self-test failed when the host started, the sweep never runs: pages still
    build, and every stop is the process-group kill alone. Every page build's
    deploy answer then carries a `PageBuildWarning` saying so, with the reason,
    and so does the app's "page built" record: on local the person deploying
    owns the Mac, and refusing would leave them `executor apps deploy`, which
    runs the same build with no sandbox at all.
  - `sandbox_check` is variadic. On Apple arm64 a variadic argument goes on the
    stack, so the helper declares five padding arguments to put the path in the
    first stack slot; on x64 it goes in the fourth register as for a fixed
    argument.
  - **Self-test, before the sweep may ever kill.** When the host starts it
    checks the call against `snprintf` (a variadic `%s` must come back as
    passed), then asks about two processes whose answer is known: the host
    (unsandboxed: allowed both inside and beside), after checking it is not
    itself sandboxed, and a `sandbox-exec` child it
    starts with a known profile (allowed inside, denied beside and in home). If
    any answer is wrong, the host logs "Processes that leave a page build's
    process group are not stopped on this Mac" once, with the reason, and the
    sweep is off until it restarts: stops fall back to the process group.

### Windows

Pages are not built on Windows: the builder is `noPageBuilder`, and the host logs
"App pages are not built on Windows".

## Container builders (Cloud and self-host)

These carry the same five guarantees, in a container with:

- no mounts besides its scratch directory;
- no service account;
- egress only to the registry proxy in the install step and none in the build
  step;
- memory and CPU limits.

On Cloud this is a Cloudflare Container or a separate build service. On
self-host it is a builder container the compose file starts beside Executor;
Executor's own container stays free of the Docker socket. Not designed further
here.

## Not doing yet

- The Windows sandbox, and the container builders for Cloud and self-host.
- The process-count limit on macOS.
