# Local workerd lifetime

Local supplies the Effect reference `executor/LocalHelperGuard` while starting
its server. Only there, on macOS and Linux, the Cloudflare runtime patch starts
workerd with the same pipe guard as the collector. It uses `node:child_process`
on both Node and Bun so the parent owns a stream it can destroy on child exit.
Standard input still carries the binary configuration and fd 3 still reports
readiness. The parent keeps fd 4 open until workerd exits. The shell reader
closes the other descriptors before waiting, so it cannot keep the startup
handshake or a finalizer waiting for EOF. The server owns the script and passes
all paths as separate arguments.

Keep both Workerd.ts and its distributed Workerd.mjs in sync. This part can
go when workerd offers a parent-lifetime pipe.

To check the real collector and workerd after an upgrade, use a fresh macOS VM
or Linux with Node 24.2 or later, Bun, rustup, Git and the platform C toolchain.
Run `bash apps/local/server/testing/check-helper-lifetime.sh` from the checkout
root. Each case should report zero remaining and isolation true. The offline
unit gate uses a stand-in for the collector executable and the real launcher
because the gate does not build the Rust collector.
