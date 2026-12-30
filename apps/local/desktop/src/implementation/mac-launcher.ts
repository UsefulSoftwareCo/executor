import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

class LauncherSignatureFailed extends Schema.TaggedError<LauncherSignatureFailed>()(
  "LauncherSignatureFailed",
  { step: Schema.Literals(["sign", "verify"]), exitCode: Schema.Number },
) {}

const xml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character] ??
      character,
  );

export const macLauncherOutdated = (bundle: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const contents = path.join(bundle, "Contents");
    const executable = path.join(contents, "MacOS", "launcher");
    if (!(yield* fs.exists(executable))) return false;
    if (!(yield* fs.exists(path.join(contents, "_CodeSignature", "CodeResources")))) return true;
    const head = yield* fs.readFile(executable);
    return head[0] === 0x23 && head[1] === 0x21;
  });

interface MacLauncher {
  readonly directory: string;
  readonly stub: string;
  readonly name: string;
  readonly icon: Uint8Array;
  readonly identifier: string;
  readonly link: string;
  readonly executorBundleId: Option.Option<string>;
}

export const stageMacLauncher = ({
  directory,
  stub,
  name,
  icon,
  identifier,
  link,
  executorBundleId,
}: MacLauncher) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const scratch = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".executor-" });
    const staging = path.join(scratch, "Launcher.app");
    yield* fs.makeDirectory(path.join(staging, "Contents", "MacOS"), { recursive: true });
    yield* fs.makeDirectory(path.join(staging, "Contents", "Resources"), { recursive: true });
    const executable = path.join(staging, "Contents", "MacOS", "launcher");
    yield* fs.copyFile(stub, executable);
    yield* fs.chmod(executable, 0o755);
    yield* fs.writeFile(path.join(staging, "Contents", "Resources", "icon.icns"), icon);
    yield* fs.writeFileString(
      path.join(staging, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>${xml(name)}</string>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${xml(name)}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>ExecutorAppLink</key><string>${xml(link)}</string>${Option.match(executorBundleId, {
    onNone: () => "",
    onSome: (id) => `\n  <key>ExecutorBundleIdentifier</key><string>${xml(id)}</string>`,
  })}
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`,
    );
    const sign = yield* spawner.exitCode(
      ChildProcess.make("/usr/bin/codesign", [
        "--force",
        "--sign",
        "-",
        "--identifier",
        identifier,
        "--options",
        "runtime",
        "--timestamp=none",
        staging,
      ]),
    );
    if (sign !== 0) return yield* new LauncherSignatureFailed({ step: "sign", exitCode: sign });
    const verify = yield* spawner.exitCode(
      ChildProcess.make("/usr/bin/codesign", [
        "--verify",
        "--strict",
        "--all-architectures",
        staging,
      ]),
    );
    if (verify !== 0) {
      return yield* new LauncherSignatureFailed({ step: "verify", exitCode: verify });
    }
    return staging;
  });
