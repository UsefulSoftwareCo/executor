/**
 * Who may reach the app's routes. By default only signed-in members of the
 * organization reach the app; Executor refuses anyone else before the app
 * wakes. A path declared public is reachable by anyone (an inbound webhook, a
 * public page). The name `Access` is provisional.
 *
 * ```ts
 * export const access = Access.declare({ public: ["/webhooks/gmail"] })
 * ```
 *
 * A pattern is an exact path, or a prefix ending in `/*`.
 */

export interface AccessDeclaration {
  readonly public: ReadonlyArray<string>;
}

/** Every declaration in this bundle, for `describe()`. */
export const declarations: { readonly public: Array<string> } = { public: [] };

export const declare = (spec: { readonly public?: ReadonlyArray<string> }): AccessDeclaration => {
  for (const path of spec.public ?? []) {
    if (!path.startsWith("/")) throw new Error(`Access.declare: "${path}" must start with "/"`);
    if (path.includes("*") && !path.endsWith("/*"))
      throw new Error(`Access.declare: "${path}" may only end in "/*"`);
    if (!declarations.public.includes(path)) declarations.public.push(path);
  }
  return { public: [...(spec.public ?? [])] };
};

/** Whether `pathname` matches one of `patterns`. The host uses the same rule. */
export const isPublic = (patterns: ReadonlyArray<string>, pathname: string): boolean =>
  patterns.some((pattern) =>
    pattern.endsWith("/*")
      ? pathname === pattern.slice(0, -2) || pathname.startsWith(pattern.slice(0, -1))
      : pathname === pattern,
  );
