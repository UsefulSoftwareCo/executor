import { signAsync } from "@electron/osx-sign";
import { Clock, Effect, FileSystem, Path, Schema } from "effect";
import { parse } from "yaml";
import { UpdateFiles, updateDetail } from "../../contracts/products.ts";
import {
  codeDirectoryHash,
  gatekeeper,
  notarize,
  run as macRun,
  runOutput,
  signInstall,
  signingSession,
  staple,
  treeCodeHash,
  type SigningSession,
} from "../macos.ts";
import { failure, type BuildContext, type Recipe } from "../recipe.ts";
import { copyTree } from "../store-local.ts";
import { productId, targets, type Target } from "../targets.ts";
import { assembleUnversioned, cliExecutable, runtimeStage, signedInstall } from "./cli.ts";
import { desktop, desktopApp, releaseChannel, updateFile } from "./desktop.ts";
import { feedUrl } from "../destination.ts";

const recipeFile = "ci/src/implementation/recipes/macos.ts";
const signingSources = [recipeFile, "ci/src/implementation/macos.ts"];
const identityLabel = "Developer ID Application from the release environment";
export const cliIdentifier = "com.usefulsoftware.executor.v2.cli";

export const desktopRelease = (name: Target["name"]) => productId("desktop-release", name);

const seconds = (start: number) =>
  Effect.map(Clock.currentTimeMillis, (now) => String(Math.round((now - start) / 100) / 10));

const unsignable =
  /\.(pak|gz|wasm|woff2|nib|icns|png|gif|json|asar|txt|md|js|mjs|cjs|map|ts|html|css)$/u;

const signedInstallRecipe = (target: Target): Recipe => ({
  id: signedInstall(target.name),
  target: target.name,
  versioned: false,
  needsSigning: false,
  signs: true,
  buildsOn: ["darwin"],
  sources: [...signingSources, "scripts/releases/entitlements.standalone.plist"],
  needs: [runtimeStage(target.name), cliExecutable(target.name)],
  values: { identity: identityLabel, identifier: cliIdentifier },
  outputs: () => [{ path: "install", role: "intermediate", kind: "tree" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const install = path.join(context.out, "install");
        yield* assembleUnversioned(
          path.join(context.product(runtimeStage(target.name)), "stage"),
          path.join(context.product(cliExecutable(target.name)), target.executable),
          install,
          target,
        );
        const session = yield* signingSession;
        const started = yield* Clock.currentTimeMillis;
        const signed = yield* signInstall(session, install, path.join(install, target.executable), {
          entitlements: path.join(context.root, "scripts/releases/entitlements.standalone.plist"),
          identifier: cliIdentifier,
        });
        const signSeconds = yield* seconds(started);
        const codeHash = yield* treeCodeHash(install);
        const archive = path.join(context.scratch, "install.zip");
        yield* macRun(
          "/usr/bin/ditto",
          ["-c", "-k", "--keepParent", install, archive],
          "Zipping the install",
        );
        const notarized = yield* notarize(session, archive, {
          product: context.id,
          key: context.key,
          label: "install",
          codeHash,
        });
        if (notarized.resumed) {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.remove(install, { recursive: true });
          yield* macRun(
            "/usr/bin/ditto",
            ["-x", "-k", archive, context.out],
            "Restoring the submitted install",
          );
        }
        return {
          "signed Mach-O files": String(signed),
          "signing seconds": signSeconds,
          "code hash of every Mach-O": codeHash,
          "notary submission": notarized.submission,
          "notary seconds": String(notarized.seconds),
          "notary submitted at": notarized.submittedAt,
          "notary resumed an earlier submission": String(notarized.resumed),
        };
      }),
    ).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const executable = path.join(context.files, "install", target.executable);
      if (process.platform !== "darwin") return { verified: "not here: needs macOS" };
      yield* macRun(
        "/usr/bin/codesign",
        ["--verify", "--strict", "--verbose=2", executable],
        "Verifying",
      );
      const described = yield* runOutput("/usr/bin/codesign", ["-dvv", executable]);
      const authority = /^Authority=(Developer ID Application:.*)$/mu.exec(described.text)?.[1];
      if (authority === undefined)
        return yield* context.fail("The executable is not Developer ID signed");
      const runtime = /flags=0x[0-9a-f]+\(runtime\)/u.test(described.text);
      if (!runtime) return yield* context.fail("The executable lacks the hardened runtime");
      return {
        authority,
        "hardened runtime": "yes",
        cdhash: yield* codeDirectoryHash(executable),
      };
    }).pipe(failure(context)),
});

const UpdateInfo = Schema.Struct({ version: Schema.String, files: UpdateFiles });

const builderBase = (context: BuildContext, version: string, output: string) => ({
  appId: desktopApp.appId,
  productName: desktopApp.productName,
  directories: { output },
  artifactName: `${desktopApp.artifactPrefix}-` + "${version}-${os}-${arch}.${ext}",
  publish: {
    provider: "generic",
    url: feedUrl(),
    channel: `executor-v2-${releaseChannel(version)}`,
  },
  electronVersion: undefined,
  root: context.root,
});

const signApp = (session: SigningSession, app: string, entitlements: string) =>
  Effect.tryPromise({
    try: () =>
      signAsync({
        app,
        identity: session.identity,
        keychain: session.keychain,
        platform: "darwin",
        identityValidation: false,
        preAutoEntitlements: false,
        ignore: (file: string) => unsignable.test(file),
        optionsForFile: () => ({
          hardenedRuntime: true,
          entitlements,
          timestamp: "http://timestamp.apple.com/ts01",
        }),
      }),
    catch: (error) => new Error(`Signing the app failed: ${String(error)}`),
  });

const desktopReleaseRecipe = (target: Target): Recipe => ({
  id: desktopRelease(target.name),
  target: target.name,
  versioned: true,
  needsSigning: false,
  signs: true,
  buildsOn: ["darwin"],
  sources: [...signingSources, "scripts/releases/entitlements.mac.plist"],
  needs: [desktop(target.name)],
  values: { identity: identityLabel, feed: feedUrl() },
  outputs: (version) => {
    const prefix = `${desktopApp.artifactPrefix}-${version}-mac-${target.arch}`;
    return [
      { path: `${prefix}.dmg`, role: "release-asset", kind: "file" },
      { path: `${prefix}.zip`, role: "release-asset", kind: "file" },
      { path: `${prefix}.zip.blockmap`, role: "release-asset", kind: "file" },
    ];
  },
  writesSourceTree: false,
  build: (context) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const version = context.version ?? (yield* context.fail("no version"));
        const facts: Record<string, string> = {};
        const appName = `${desktopApp.productName}.app`;
        const signed = path.join(context.scratch, "signed");
        const app = path.join(signed, appName);
        yield* fs.makeDirectory(signed);
        yield* copyTree(path.join(context.product(desktop(target.name)), appName), app);
        const session = yield* signingSession;
        let started = yield* Clock.currentTimeMillis;
        yield* signApp(
          session,
          app,
          path.join(context.root, "scripts/releases/entitlements.mac.plist"),
        );
        yield* macRun(
          "/usr/bin/codesign",
          ["--verify", "--deep", "--strict", app],
          "Verifying the app",
        );
        facts["app signing seconds"] = yield* seconds(started);
        const appZip = path.join(context.scratch, "app.zip");
        yield* macRun(
          "/usr/bin/ditto",
          ["-c", "-k", "--keepParent", app, appZip],
          "Zipping the app",
        );
        const app_ = yield* notarize(session, appZip, {
          product: context.id,
          key: context.key,
          label: "app",
          codeHash: yield* codeDirectoryHash(app),
        });
        if (app_.resumed) {
          yield* fs.remove(app, { recursive: true });
          yield* macRun(
            "/usr/bin/ditto",
            ["-x", "-k", appZip, signed],
            "Restoring the submitted app",
          );
        }
        facts["app notary submission"] = app_.submission;
        facts["app notary seconds"] = String(app_.seconds);
        facts["app notary resumed an earlier submission"] = String(app_.resumed);
        started = yield* Clock.currentTimeMillis;
        yield* staple(app);
        facts["app staple seconds"] = yield* seconds(started);
        started = yield* Clock.currentTimeMillis;
        const project = path.join(context.scratch, "project");
        const artifacts = path.join(context.scratch, "artifacts");
        yield* fs.makeDirectory(project);
        yield* fs.writeFileString(
          path.join(project, "package.json"),
          JSON.stringify({
            name: desktopApp.executableName,
            version,
            private: true,
            main: "main.cjs",
          }),
        );
        const {
          root: _root,
          electronVersion: _electron,
          ...base
        } = builderBase(context, version, artifacts);
        const electron = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Struct({ devDependencies: Schema.Struct({ electron: Schema.String }) }),
          ),
        )(yield* fs.readFileString(path.join(context.root, "apps/local/desktop/package.json")));
        yield* fs.writeFileString(
          path.join(project, "electron-builder.json"),
          JSON.stringify({
            ...base,
            electronVersion: electron.devDependencies.electron,
            mac: {
              target: ["dmg", "zip"],
              identity: null,
              category: "public.app-category.developer-tools",
            },
            dmg: { sign: false, writeUpdateInfo: false },
          }),
        );
        yield* context.run(
          path.join(context.root, "apps/local/desktop/node_modules/.bin/electron-builder"),
          [
            "--mac",
            "dmg",
            "zip",
            `--${target.electronArch}`,
            "--prepackaged",
            app,
            "--projectDir",
            project,
            "--config",
            path.join(project, "electron-builder.json"),
            "--publish",
            "never",
          ],
          { cwd: project, env: { CSC_IDENTITY_AUTO_DISCOVERY: "false" } },
        );
        facts["zip and disk image seconds"] = yield* seconds(started);
        const prefix = `${desktopApp.artifactPrefix}-${version}-mac-${target.arch}`;
        const dmg = path.join(artifacts, `${prefix}.dmg`);
        yield* macRun(
          "/usr/bin/codesign",
          [
            "--force",
            "--sign",
            session.identity,
            "--keychain",
            session.keychain,
            "--timestamp",
            dmg,
          ],
          "Signing the disk image",
        );
        const dmg_ = yield* notarize(session, dmg, {
          product: context.id,
          key: context.key,
          label: "dmg",
          codeHash: yield* codeDirectoryHash(dmg),
        });
        facts["dmg notary submission"] = dmg_.submission;
        facts["dmg notary seconds"] = String(dmg_.seconds);
        facts["dmg notary resumed an earlier submission"] = String(dmg_.resumed);
        yield* staple(dmg);
        const info = Schema.decodeUnknownSync(UpdateInfo)(
          parse(
            yield* fs.readFileString(
              path.join(artifacts, updateFile(target, releaseChannel(version))),
            ),
          ),
        );
        if (info.version !== version)
          return yield* context.fail(`The update file names ${info.version}`);
        facts[updateDetail] = JSON.stringify(
          info.files.filter((file) => file.url.endsWith(".zip")),
        );
        for (const name of [`${prefix}.dmg`, `${prefix}.zip`, `${prefix}.zip.blockmap`])
          yield* fs.copyFile(path.join(artifacts, name), path.join(context.out, name));
        return facts;
      }),
    ).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const version = context.version ?? (yield* context.fail("no version"));
      if (process.platform !== "darwin") return { verified: "not here: needs macOS" };
      const prefix = `${desktopApp.artifactPrefix}-${version}-mac-${target.arch}`;
      const dmg = path.join(context.files, `${prefix}.dmg`);
      const unzipped = path.join(context.scratch, "unzipped");
      yield* fs.makeDirectory(unzipped);
      yield* macRun(
        "/usr/bin/ditto",
        ["-x", "-k", path.join(context.files, `${prefix}.zip`), unzipped],
        "Unzipping",
      );
      const app = path.join(unzipped, `${desktopApp.productName}.app`);
      const zipStaple = yield* runOutput("/usr/bin/xcrun", ["stapler", "validate", app]);
      if (zipStaple.code !== 0)
        return yield* context.fail(`The app in the zip is not stapled: ${zipStaple.text}`);
      const dmgStaple = yield* runOutput("/usr/bin/xcrun", ["stapler", "validate", dmg]);
      if (dmgStaple.code !== 0)
        return yield* context.fail(`The disk image is not stapled: ${dmgStaple.text}`);
      const appAssessment = yield* gatekeeper(app, "execute");
      if (appAssessment.code !== 0)
        return yield* context.fail(`Gatekeeper rejects the app: ${appAssessment.text}`);
      const dmgAssessment = yield* gatekeeper(dmg, "open");
      if (dmgAssessment.code !== 0)
        return yield* context.fail(`Gatekeeper rejects the disk image: ${dmgAssessment.text}`);
      return {
        "zip app stapler validate": zipStaple.text.trim().split("\n").at(-1) ?? "",
        "dmg stapler validate": dmgStaple.text.trim().split("\n").at(-1) ?? "",
        "Gatekeeper on the app": appAssessment.text.trim().replaceAll("\n", "; "),
        "Gatekeeper on the disk image": dmgAssessment.text.trim().replaceAll("\n", "; "),
      };
    }).pipe(failure(context)),
});

export const macRecipes: ReadonlyArray<Recipe> = targets
  .filter((target) => target.platform === "darwin")
  .flatMap((target) => [signedInstallRecipe(target), desktopReleaseRecipe(target)]);
