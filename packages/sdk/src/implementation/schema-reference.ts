const pointerKeys = (reference: string) =>
  reference === "#"
    ? []
    : reference.startsWith("#/")
      ? reference
          .slice(2)
          .split("/")
          .map((key) => decodeURIComponent(key).replaceAll("~1", "/").replaceAll("~0", "~"))
      : undefined;

export const schemaAt = (root: object, reference: string): unknown => {
  const keys = pointerKeys(reference);
  if (keys === undefined) return undefined;
  let target: unknown = root;
  for (const key of keys) {
    if (typeof target !== "object" || target === null || !Object.hasOwn(target, key))
      return undefined;
    target = Reflect.get(target, key);
  }
  return target;
};
