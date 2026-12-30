# Bundled Git

Executor bundles Git through dugite 3.2.3 (MIT) and its pinned dugite-native
v2.53.0-4 distributions (GPL-2.0). Upstream code is unmodified. The runtime retains
dugite's license and the native distribution's third-party notices.

Windows x64 also includes `git-http-backend.exe` from the matching official
Git-for-Windows package. The build verifies the installed Git, source archive,
and helper hashes before packaging. The source archive retains an older filename,
but its Git executable is byte-identical to the pinned MinGit 2.53.0.windows.4.
The companion Git-for-Windows source tree covers this unmodified helper too.

Build scripts and dependency/source revisions:
https://github.com/desktop/dugite-native/tree/v2.53.0-4

The release pipeline builds a checksum-verified source archive as the `git-sources` release
product (`ci/src/implementation/recipes/sources.ts`, built by `bun run ci products`) and
publishes it with each release's assets (`ci/src/implementation/publication.ts`). It includes the
exact POSIX Git source, patched Windows Git source and native build scripts; a repository link
alone is not the source artifact.

The additional MinGit components still need a source/license review before public
Windows distribution. See [source archive contents](git-sources.md).

MSYS2 retired `libcbor-0.11.0-1.src.tar.zst` from its rolling repository. The copy in
`windows/` is the unmodified source package from the
[beta.94 Git source archive](https://github.com/UsefulSoftwareCo/executor/releases/download/executor%402.0.0-beta.94/executor-git-sources-dugite-3.2.3.tar.gz).
The build checks it against the original SHA-256 in `windows-git-sources.json`.
