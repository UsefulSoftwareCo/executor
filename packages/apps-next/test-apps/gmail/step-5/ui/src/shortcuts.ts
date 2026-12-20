export type Command =
  | "next"
  | "previous"
  | "open"
  | "close"
  | "archive"
  | "star"
  | "note"
  | "search";

export const shortcuts: ReadonlyArray<{
  readonly key: string;
  readonly command: Command;
  readonly label: string;
}> = [
  { key: "j", command: "next", label: "Next message" },
  { key: "k", command: "previous", label: "Previous message" },
  { key: "Enter", command: "open", label: "Open" },
  { key: "Escape", command: "close", label: "Back to the list" },
  { key: "e", command: "archive", label: "Archive" },
  { key: "s", command: "star", label: "Star or unstar" },
  { key: "n", command: "note", label: "Add a note" },
  { key: "/", command: "search", label: "Search" },
];

export const commandFor = (event: KeyboardEvent): Command | undefined => {
  const target = event.target as HTMLElement | null;
  const typing = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
  if (typing && event.key !== "Escape") return undefined;
  if (event.metaKey || event.ctrlKey || event.altKey) return undefined;
  return shortcuts.find((entry) => entry.key === event.key)?.command;
};
