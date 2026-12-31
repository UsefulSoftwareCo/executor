import {
  block,
  code,
  groups,
  pageLink,
  partLinks,
  prose,
  table,
  wordCount,
  type Page,
} from "./markdown.ts";

interface Command {
  readonly path: readonly string[];
  readonly help: ReadonlyMap<string, string>;
}

const rows = (section: string | undefined) =>
  section?.split("\n").map((line) => {
    const match = /^(.*?) {2,}(.*)$/u.exec(line);
    return match ? ([match[1]!, match[2]!] as const) : ([line, ""] as const);
  }) ?? [];

const flags = (section: string | undefined) =>
  table(
    ["Option", "Description"],
    rows(section).map(([name, description]) => [code(name), prose(description)]),
  );

export function commands(
  helpOutput: (path: readonly string[]) => string,
  path: readonly string[] = [],
): Command[] {
  const help = new Map(
    [
      ...helpOutput(path)
        .trimEnd()
        .matchAll(/^([A-Z ]+)\n((?: {2}.*\n|\n)* {2}.*$)/gmu),
    ].map(([, name, content]) => [name!, content!.replace(/^ {2}/gmu, "").trimEnd()]),
  );
  if (!help.has("USAGE")) throw new Error(`Cannot read help for executor ${path.join(" ")}`);
  return [
    { path, help },
    ...rows(help.get("SUBCOMMANDS")).flatMap(([child]) => commands(helpOutput, [...path, child])),
  ];
}

const name = ({ path }: Command) => ["executor", ...path].join(" ");

const commandSection = ({ path, help }: Command) =>
  [
    `## ${code(name({ path, help }))}`,
    prose(help.get("DESCRIPTION") ?? ""),
    block("text", help.get("USAGE")!),
    help.has("ARGUMENTS") ? flags(help.get("ARGUMENTS")) : undefined,
    help.has("FLAGS") ? flags(help.get("FLAGS")) : undefined,
    help.has("EXAMPLES") ? block("sh", help.get("EXAMPLES")!) : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");

const sharedFlags = (root: Command, children: readonly Command[]) => {
  const everywhere = rows(root.help.get("GLOBAL FLAGS")).map(([flag]) => flag);
  const lines = new Map<string, Command[]>();
  for (const child of children)
    for (const line of child.help.get("GLOBAL FLAGS")?.split("\n") ?? [])
      if (!everywhere.includes(rows(line)[0]![0]))
        lines.set(line, [...(lines.get(line) ?? []), child]);
  return [...lines].flatMap(([line, commands]) => {
    const whole = (group: string) =>
      children.every((child) => child.path[0] !== group || commands.includes(child));
    const names = commands.flatMap((command) => {
      const [group] = command.path;
      if (!whole(group!)) return [code(name(command))];
      if (command.path.length > 1) return [];
      const alone = children.every((child) => child === command || child.path[0] !== group);
      return [code(name(command)) + (alone ? "" : " with its subcommands")];
    });
    return [`Only these commands take the next flag: ${names.join(", ")}.`, flags(line)];
  });
};

const localGroups = ["service", "serve", "local-commands", "upgrade"];

export function cliPages(version: string, helpOutput: (path: readonly string[]) => string): Page[] {
  const [root, ...children] = commands(helpOutput);
  if (root === undefined || children.length === 0) throw new Error("Executor help has no commands");
  const pages = [
    {
      label: "Tools and sign-in",
      slug: "tools",
      include: ({ path }: Command) => !["apps", ...localGroups].includes(path[0]!),
    },
    { label: "App commands", slug: "apps", include: ({ path }: Command) => path[0] === "apps" },
    {
      label: "Local service and upgrades",
      slug: "service",
      include: ({ path }: Command) => localGroups.includes(path[0]!),
    },
  ].flatMap(({ label, slug, include }) => {
    const selected = children.filter(include).map((command) => ({
      name: name(command),
      body: commandSection(command),
    }));
    const parts = groups(selected, ({ body }) => wordCount(body), 1550).map((part, index) => ({
      route: `/reference/cli/${slug}${index === 0 ? "" : `-${index + 1}`}`,
      title: index === 0 ? label : `${label} starting at ${part[0]!.name}`,
      part,
    }));
    return parts.map(({ route, title, part }, index): Page => ({
      route,
      title,
      description: `Executor CLI ${version} usage, arguments, flags and examples for ${label.toLowerCase()}.`,
      body: [
        `These commands come from Executor CLI ${code(version)} and cover ${code(part[0]!.name)} through ${code(part.at(-1)!.name)}. See [global flags and command groups](/reference/cli#global-flags).`,
        partLinks(parts, index),
        ...part.map(({ body }) => body),
      ]
        .filter(Boolean)
        .join("\n\n"),
    }));
  });

  return [
    {
      route: "/reference/cli",
      title: "CLI reference",
      description: `Commands, flags and examples for Executor CLI ${version}.`,
      body: [
        `This reference lists the commands, arguments, flags and examples shown by \`executor --help\` and its subcommands in Executor CLI ${code(version)}. Open a command group for its full usage and examples.`,
        table(
          ["Command group", "Reference"],
          [
            [
              "Sign in, search, call tools, read skills and serve MCP",
              pageLink(pages[0]!) +
                pages
                  .filter((page) => page.route.startsWith("/reference/cli/tools-"))
                  .map((page) => `, ${pageLink(page)}`)
                  .join(""),
            ],
            [
              "Create, build, deploy and publish apps",
              pages
                .filter((page) => page.route.startsWith("/reference/cli/apps"))
                .map(pageLink)
                .join(", "),
            ],
            [
              "Manage the local server, allow local commands and install upgrades",
              pages
                .filter((page) => page.route.startsWith("/reference/cli/service"))
                .map(pageLink)
                .join(", "),
            ],
          ],
        ),
        commandSection(root),
        "## Global flags",
        flags(root.help.get("GLOBAL FLAGS")),
        ...sharedFlags(root, children),
      ].join("\n\n"),
    },
    ...pages,
  ];
}
