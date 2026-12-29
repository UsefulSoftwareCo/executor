import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  promotePackages,
  releaseOrder,
  stagePackages,
  type ReleaseOptions,
  type ReleasePackage,
} from "../scripts/npm-release";
import { FakeRegistry } from "./fake-npm-registry";

describe("npm release", () => {
  let registry: FakeRegistry;
  let dir: string;
  let options: ReleaseOptions;

  const pack = (name: string, dependencies: Record<string, string> = {}): ReleasePackage => {
    const source = join(dir, name.replace("/", "-"));
    mkdirSync(source, { recursive: true });
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify({ name, version: "1.0.1", dependencies }),
    );
    const file = execFileSync("npm", ["pack", "--silent", "--pack-destination", dir], {
      cwd: source,
      env: { ...process.env, ...options.env },
    });
    return {
      name,
      version: "1.0.1",
      channel: "latest",
      tarball: join(dir, file.toString().trim()),
      dependsOn: Object.keys(dependencies),
    };
  };

  const packAll = () => [
    pack("@t/plugin", { "@t/sdk": "1.0.1", "@t/config": "1.0.1" }),
    pack("@t/config", { "@t/sdk": "1.0.1" }),
    pack("@t/sdk"),
  ];

  beforeEach(async () => {
    registry = new FakeRegistry();
    await registry.start();
    for (const name of ["@t/sdk", "@t/config", "@t/plugin"]) registry.add(name, "1.0.0", "latest");
    dir = mkdtempSync(join(tmpdir(), "npm-release-"));
    const npmrc = join(dir, "npmrc");
    writeFileSync(npmrc, `//${new URL(registry.url).host}/:_authToken=fake\n`);
    options = {
      registry: registry.url,
      provenance: false,
      resumed: false,
      visibleWithinMs: 6_000,
      pollEveryMs: 100,
      env: { npm_config_userconfig: npmrc, npm_config_cache: join(dir, "cache") },
      log: () => {},
    };
  });

  afterEach(async () => {
    registry.server.closeAllConnections();
    await new Promise((done) => registry.server.close(done));
    rmSync(dir, { recursive: true, force: true });
  });

  it("puts dependencies first and rejects cycles", () => {
    const pkg = (name: string, ...dependsOn: string[]) => ({
      name,
      version: "1.0.1",
      channel: "latest",
      dependsOn,
    });
    expect(
      releaseOrder([pkg("c", "a", "b"), pkg("b", "a"), pkg("a")]).map((group) =>
        group.map(({ name }) => name),
      ),
    ).toEqual([["a"], ["b"], ["c"]]);
    expect(() => releaseOrder([pkg("a", "b"), pkg("b", "a")])).toThrow("cycle");
  });

  it(
    "waits out npm's delay, publishes once in order, then moves latest",
    { timeout: 30_000 },
    async () => {
      for (const name of ["@t/sdk", "@t/config", "@t/plugin"]) registry.delayMs.set(name, 1_500);
      const packages = packAll();
      await stagePackages(packages, options);
      expect(registry.events).toEqual([
        "publish @t/sdk@1.0.1 missing=",
        "publish @t/config@1.0.1 missing=",
        "publish @t/plugin@1.0.1 missing=",
      ]);
      expect(registry.tag("@t/sdk")).toBe("1.0.0");
      expect(registry.tag("@t/sdk", "staged")).toBe("1.0.1");

      await promotePackages(packages, options);
      expect(registry.events.slice(3)).toEqual([
        "tag @t/sdk@1.0.1 latest hidden=",
        "tag @t/config@1.0.1 latest hidden=",
        "tag @t/plugin@1.0.1 latest hidden=",
      ]);

      // A second run changes nothing.
      await stagePackages(packages, options);
      await promotePackages(packages, options);
      expect(registry.events).toHaveLength(6);
    },
  );

  it(
    "gives up after the wait without publishing again or moving latest",
    { timeout: 30_000 },
    async () => {
      registry.delayMs.set("@t/sdk", 3_600_000);
      const short = { ...options, visibleWithinMs: 600 };
      await expect(stagePackages(packAll(), short)).rejects.toThrow(
        "@t/sdk@1.0.1 can't be installed",
      );
      expect(registry.events).toEqual(["publish @t/sdk@1.0.1 missing="]);
      expect(registry.tag("@t/sdk")).toBe("1.0.0");
    },
  );

  it(
    "waits for a version an earlier attempt sent instead of publishing it",
    { timeout: 30_000 },
    async () => {
      const packages = packAll();
      registry.add("@t/sdk", "1.0.1", "staged", 1_500);
      await stagePackages(
        packages.filter(({ name }) => name === "@t/sdk"),
        { ...options, resumed: true },
      );
      expect(registry.published("@t/sdk")).toEqual([]);
    },
  );

  it("treats npm's refusal to overwrite as accepted", { timeout: 30_000 }, async () => {
    const packages = packAll().filter(({ name }) => name === "@t/sdk");
    registry.add("@t/sdk", "1.0.1", "staged", 2_500);
    await stagePackages(packages, options);
    expect(registry.published("@t/sdk")).toHaveLength(1);
  });

  it("checks the registry when npm's answer is unclear", { timeout: 30_000 }, async () => {
    registry.answers.set("@t/sdk", "accept-then-fail");
    registry.delayMs.set("@t/sdk", 1_000);
    await stagePackages(packAll(), options);
    expect(registry.published("@t/sdk")).toHaveLength(1);
    expect(registry.published("@t/plugin")).toHaveLength(1);
  });

  it("stops at once when npm refuses a package", { timeout: 30_000 }, async () => {
    registry.answers.set("@t/config", "refuse");
    await expect(stagePackages(packAll(), options)).rejects.toThrow("npm refused @t/config@1.0.1");
    expect(registry.published("@t/plugin")).toEqual([]);
  });

  it(
    "moves no tag while any package is missing, or back to an older version",
    { timeout: 30_000 },
    async () => {
      const packages = packAll();
      await stagePackages(
        packages.filter(({ name }) => name !== "@t/plugin"),
        options,
      );
      const short = { ...options, visibleWithinMs: 600 };
      await expect(promotePackages(packages, short)).rejects.toThrow("@t/plugin@1.0.1");
      expect(registry.tag("@t/sdk")).toBe("1.0.0");

      await stagePackages(packages, options);
      registry.add("@t/plugin", "1.1.0", "latest");
      await expect(promotePackages(packages, options)).rejects.toThrow("newer than 1.0.1");
      expect(registry.tag("@t/sdk")).toBe("1.0.0");
    },
  );

  it(
    "with directly, makes each package latest as it is published, dependencies first",
    { timeout: 30_000 },
    async () => {
      registry.refuseTags = true;
      registry.answers.set("@t/plugin", "refuse");
      registry.delayMs.set("@t/sdk", 1_000);
      const packages = packAll();
      const direct = { ...options, directly: true };
      await expect(stagePackages(packages, direct)).rejects.toThrow("npm refused @t/plugin");
      expect(registry.tag("@t/sdk")).toBe("1.0.1");
      expect(registry.tag("@t/config")).toBe("1.0.1");
      expect(registry.tag("@t/plugin")).toBe("1.0.0");

      registry.answers.clear();
      await stagePackages(packages, { ...direct, resumed: true, visibleWithinMs: 600 });
      await promotePackages(packages, direct);
      expect(registry.published("@t/sdk")).toHaveLength(1);
      expect(registry.published("@t/config")).toHaveLength(1);
      expect(registry.tag("@t/plugin")).toBe("1.0.1");

      const before = registry.events.length;
      registry.add("@t/sdk", "1.0.0", "latest");
      await expect(promotePackages(packages, { ...direct, visibleWithinMs: 600 })).rejects.toThrow(
        "@t/sdk@1.0.1 is on npm, but npm doesn't show it as latest",
      );
      expect(registry.events).toHaveLength(before);

      registry.add("@t/config", "1.1.0", "latest");
      await expect(stagePackages(packages, direct)).rejects.toThrow("newer than 1.0.1");
    },
  );

  it("says how to finish when CI may not move tags", { timeout: 30_000 }, async () => {
    const packages = packAll();
    await stagePackages(packages, options);
    registry.refuseTags = true;
    await expect(promotePackages(packages, options)).rejects.toThrow("--promote");
    registry.refuseTags = false;
    await promotePackages(packages, { ...options, interactive: true });
    expect(registry.tag("@t/plugin")).toBe("1.0.1");
  });
});
