export interface PackageImportFiles {
  read(path: string): string | null;
}

const conditionsInclude = (conditions: ReadonlyArray<string>, key: string) =>
  key === "default" || conditions.includes(key);

const targetOf = (value: unknown, conditions: ReadonlyArray<string>): string | undefined => {
  if (typeof value === "string") return value.startsWith("./") ? value : undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = targetOf(item, conditions);
      if (target !== undefined) return target;
    }
    return undefined;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, branch] of Object.entries(value)) {
      if (!conditionsInclude(conditions, key)) continue;
      const target = targetOf(branch, conditions);
      if (target !== undefined) return target;
    }
  }
  return undefined;
};

const manifestScope = (files: PackageImportFiles, importer: string) => {
  let directory = importer.includes("/") ? importer.slice(0, importer.lastIndexOf("/")) : "";
  for (;;) {
    const manifest = files.read(directory === "" ? "package.json" : `${directory}/package.json`);
    if (manifest !== null) return { directory, manifest };
    if (directory === "") return undefined;
    directory = directory.includes("/") ? directory.slice(0, directory.lastIndexOf("/")) : "";
  }
};

const importEntry = (imports: Record<string, unknown>, specifier: string) => {
  if (Object.hasOwn(imports, specifier)) return { value: imports[specifier], match: undefined };
  let best: { key: string; prefixLength: number; match: string } | undefined;
  for (const key of Object.keys(imports)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (specifier.length < prefix.length + suffix.length) continue;
    const match = specifier.slice(prefix.length, specifier.length - suffix.length);
    if (
      best === undefined ||
      prefix.length > best.prefixLength ||
      (prefix.length === best.prefixLength && key.length > best.key.length)
    )
      best = { key, prefixLength: prefix.length, match };
  }
  return best === undefined ? undefined : { value: imports[best.key], match: best.match };
};

const packagePath = (directory: string, target: string) => {
  if (!target.startsWith("./")) return undefined;
  const segments = target.slice(2).split("/");
  const kept: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (kept.length === 0) return undefined;
      kept.pop();
      continue;
    }
    kept.push(segment);
  }
  if (kept.length === 0) return undefined;
  const path = kept.join("/");
  return directory === "" ? path : `${directory}/${path}`;
};

export const resolvePackageImport = (
  files: PackageImportFiles,
  specifier: string,
  importer: string,
  conditions: ReadonlyArray<string>,
): string | undefined => {
  if (!specifier.startsWith("#") || specifier === "#" || specifier.startsWith("#/"))
    return undefined;
  const scope = manifestScope(files, importer);
  if (scope === undefined) return undefined;
  let manifest: unknown;
  try {
    manifest = JSON.parse(scope.manifest);
  } catch {
    return undefined;
  }
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest))
    return undefined;
  const imports = (manifest as { imports?: unknown }).imports;
  if (typeof imports !== "object" || imports === null || Array.isArray(imports)) return undefined;
  const entry = importEntry(imports as Record<string, unknown>, specifier);
  if (entry === undefined) return undefined;
  const selected = targetOf(entry.value, conditions);
  if (selected === undefined) return undefined;
  const target = entry.match === undefined ? selected : selected.split("*").join(entry.match);
  const resolved = packagePath(scope.directory, target);
  return resolved !== undefined && files.read(resolved) !== null ? resolved : undefined;
};
