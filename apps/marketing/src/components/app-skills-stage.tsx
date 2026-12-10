import { useAtomValue } from "@effect/atom-react";
import { stripSkillFrontmatter } from "@executor-js/sdk/core";
import { SkillMarkdown } from "@executor-js/ui/components/readme-markdown";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  exploreSkillFileUrl,
  publicAppSkillFile,
  type ExploreSkill,
} from "../contracts/public-apps.ts";

export const skillsStageSlotClassName =
  "h-[560px] w-full min-w-0 max-md:h-[min(720px,calc(100dvh-96px))] max-md:min-h-[520px]";

const skillProseClassName =
  "max-w-3xl space-y-3.5 text-[13.5px] leading-6 text-ink-2 [&_a]:break-words [&_a]:underline [&_a]:decoration-rule-strong [&_a]:underline-offset-2 [&_a:hover]:text-ink [&_blockquote]:border-l-2 [&_blockquote]:border-rule-strong [&_blockquote]:pl-3.5 [&_blockquote]:text-ink-2 [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_code]:text-ink [&_h1]:pt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-ink [&_h2]:pt-3 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-ink [&_h3]:pt-2 [&_h3]:text-[13.5px] [&_h3]:font-semibold [&_h3]:text-ink [&_h4]:pt-1 [&_h4]:text-[13px] [&_h4]:font-medium [&_h4]:text-ink [&_hr]:border-rule [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-rule [&_pre]:bg-surface-2 [&_pre]:px-3.5 [&_pre]:py-2.5 [&_pre]:font-mono [&_pre]:text-[12.5px] [&_pre]:leading-relaxed [&_pre]:text-ink [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-inherit [&_strong]:font-medium [&_strong]:text-ink [&_table]:w-full [&_table]:border-collapse [&_table]:text-left [&_table]:text-xs [&_td]:border-b [&_td]:border-rule [&_td]:px-2 [&_td]:py-1.5 [&_th]:border-b [&_th]:border-rule [&_th]:px-2 [&_th]:py-1.5 [&_th]:font-medium [&_th]:text-ink [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5 [&_ul.contains-task-list]:list-none [&_ul.contains-task-list]:pl-0.5 [&_li.task-list-item_input]:mr-2 [&_li.task-list-item_input]:align-[-1px]";

export function SkillsStageLoading() {
  return (
    <div
      className={`${skillsStageSlotClassName} grid grid-cols-[248px_minmax(0,1fr)] overflow-hidden rounded-2xl border border-rule bg-surface max-md:flex max-md:flex-col max-sm:rounded-xl`}
    >
      <div className="flex flex-col gap-2 border-r border-rule bg-surface-2/60 p-3 max-md:flex-row max-md:border-r-0 max-md:border-b">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="h-11 rounded-lg bg-surface-3/80 motion-safe:animate-pulse max-md:h-8 max-md:w-28 max-md:shrink-0"
          />
        ))}
      </div>
      <div className="flex flex-col p-6 max-sm:p-4">
        <div className="h-5 w-44 rounded bg-surface-3/80 motion-safe:animate-pulse" />
        <div className="mt-5 space-y-3">
          <div className="h-3.5 w-full rounded bg-surface-3/70 motion-safe:animate-pulse" />
          <div className="h-3.5 w-11/12 rounded bg-surface-3/70 motion-safe:animate-pulse" />
          <div className="h-3.5 w-3/4 rounded bg-surface-3/70 motion-safe:animate-pulse" />
          <div className="h-24 w-full rounded-lg bg-surface-2 motion-safe:animate-pulse" />
        </div>
      </div>
    </div>
  );
}

function SkillDocumentLoaded({
  url,
  file,
  description,
  onRawChange,
}: {
  readonly url: string;
  readonly file: string;
  readonly description: string;
  readonly onRawChange: (raw: string | undefined) => void;
}) {
  const result = useAtomValue(publicAppSkillFile(url));
  const value = AsyncResult.isSuccess(result) ? result.value : undefined;

  useEffect(() => {
    onRawChange(value);
  }, [value, onRawChange]);

  if (AsyncResult.isFailure(result)) {
    return <p className="text-sm text-ink-3">Could not load {file}. Try refreshing the page.</p>;
  }
  if (!AsyncResult.isSuccess(result)) {
    return (
      <div role="status" aria-label={`Loading ${file}`} className="max-w-2xl space-y-3.5">
        <div className="h-4 w-2/3 rounded bg-surface-3/75 motion-safe:animate-pulse" />
        <div className="h-3.5 w-full rounded bg-surface-3/65 motion-safe:animate-pulse" />
        <div className="h-3.5 w-11/12 rounded bg-surface-3/65 motion-safe:animate-pulse" />
        <div className="h-3.5 w-4/5 rounded bg-surface-3/65 motion-safe:animate-pulse" />
        <div className="h-24 w-full rounded-lg bg-surface-2 motion-safe:animate-pulse" />
        <span className="sr-only">Loading {file}…</span>
      </div>
    );
  }
  const markdown = file === "SKILL.md" ? stripSkillFrontmatter(result.value) : result.value;
  return (
    <div className="min-w-0">
      {file === "SKILL.md" && description !== "" && (
        <p className="mb-4 rounded-xl border border-rule bg-surface-2/60 px-4 py-3 text-[13.5px] leading-6 text-ink-2">
          {description}
        </p>
      )}
      {markdown.trim() === "" ? (
        <p className="text-sm text-ink-3">This file has no additional body content.</p>
      ) : (
        <div className={skillProseClassName}>
          <SkillMarkdown>{markdown}</SkillMarkdown>
        </div>
      )}
    </div>
  );
}

function SkillDocumentBody({
  url,
  file,
  description,
  onRawChange,
}: {
  readonly url: string | undefined;
  readonly file: string;
  readonly description: string;
  readonly onRawChange: (raw: string | undefined) => void;
}) {
  useEffect(() => {
    if (url === undefined) onRawChange(undefined);
  }, [url, onRawChange]);

  if (url === undefined) {
    return (
      <p className="text-sm text-ink-3">This skill file is unavailable from the registry origin.</p>
    );
  }
  return (
    <SkillDocumentLoaded
      url={url}
      file={file}
      description={description}
      onRawChange={onRawChange}
    />
  );
}

function CopyAction({
  text,
  idleLabel,
  copiedLabel = "Copied",
  title,
}: {
  readonly text: string | undefined;
  readonly idleLabel: string;
  readonly copiedLabel?: string;
  readonly title?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <button
      type="button"
      title={title}
      disabled={text === undefined}
      onClick={async () => {
        if (text === undefined) return;
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
      className="inline-flex h-7 items-center rounded-md border border-rule bg-surface px-2.5 text-xs font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink disabled:opacity-40 focus-visible:outline-ink"
    >
      {copied ? copiedLabel : idleLabel}
    </button>
  );
}

function SkillsReaderBody({
  skills,
  appSlug,
  selectedName,
  selectedFile,
  filter,
  onSelectSkill,
  onSelectFile,
  onFilter,
  expanded,
  onToggleExpand,
  toggleButtonRef,
}: {
  readonly skills: ReadonlyArray<ExploreSkill>;
  readonly appSlug: string;
  readonly selectedName: string;
  readonly selectedFile: string;
  readonly filter: string;
  readonly onSelectSkill: (name: string) => void;
  readonly onSelectFile: (file: string) => void;
  readonly onFilter: (value: string) => void;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly toggleButtonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const [rawContent, setRawContent] = useState<string | undefined>(undefined);
  const needle = filter.trim().toLowerCase();
  const visibleSkills = useMemo(
    () =>
      needle === ""
        ? skills
        : skills.filter((skill) =>
            `${skill.name} ${skill.description}`.toLowerCase().includes(needle),
          ),
    [skills, needle],
  );
  const activeSkill =
    skills.find((skill) => skill.name === selectedName) ?? visibleSkills[0] ?? skills[0]!;
  const activeFile = activeSkill.files.includes(selectedFile)
    ? selectedFile
    : (activeSkill.files[0] ?? "SKILL.md");
  const fileUrl = exploreSkillFileUrl(
    activeSkill,
    activeFile,
    import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN,
  );
  const toolCall =
    activeFile === "SKILL.md"
      ? `skills({ app: ${JSON.stringify(appSlug)}, name: ${JSON.stringify(activeSkill.name)} })`
      : `skills({ app: ${JSON.stringify(appSlug)}, name: ${JSON.stringify(activeSkill.name)}, file: ${JSON.stringify(activeFile)} })`;

  return (
    <div
      className={
        expanded
          ? "grid h-full min-h-0 w-full grid-cols-[264px_minmax(0,1fr)] overflow-hidden rounded-2xl border border-rule bg-surface shadow-[0_24px_80px_rgba(0,0,0,0.35)] max-md:flex max-md:flex-col max-sm:rounded-xl"
          : `${skillsStageSlotClassName} grid grid-cols-[248px_minmax(0,1fr)] overflow-hidden rounded-2xl border border-rule bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.03)] max-md:flex max-md:flex-col max-sm:rounded-xl`
      }
    >
      <aside
        aria-label="Skills in this app"
        className="flex min-h-0 flex-col border-r border-rule bg-surface-2/60 max-md:shrink-0 max-md:border-r-0 max-md:border-b"
      >
        <div className="flex items-center justify-between gap-2 border-b border-rule px-3.5 py-2.5">
          <span className="text-xs font-semibold uppercase tracking-[0.04em] text-ink-3">
            Skills
          </span>
          <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium tabular-nums text-ink-2 ring-1 ring-rule">
            {skills.length}
          </span>
        </div>
        {skills.length > 6 && (
          <div className="border-b border-rule px-2.5 py-2 max-md:hidden">
            <input
              type="search"
              value={filter}
              onChange={(event) => onFilter(event.target.value)}
              placeholder="Filter skills…"
              aria-label="Filter skills"
              className="h-7 w-full rounded-md border border-rule bg-surface px-2.5 text-xs text-ink placeholder:text-ink-3 focus:border-rule-strong focus:outline-none"
            />
          </div>
        )}
        <div
          role="tablist"
          aria-label="Available skills"
          className="flex flex-1 flex-col gap-1 overflow-y-auto p-2 max-md:flex-none max-md:flex-row max-md:gap-1.5 max-md:overflow-x-auto max-md:overflow-y-hidden max-md:px-2.5 max-md:py-2"
        >
          {visibleSkills.length === 0 ? (
            <p className="px-2 py-3 text-xs text-ink-3">No matching skills.</p>
          ) : (
            visibleSkills.map((skill) => {
              const selected = skill.name === activeSkill.name;
              return (
                <button
                  key={skill.name}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onSelectSkill(skill.name)}
                  className={`group flex min-w-0 flex-col rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-ink max-md:shrink-0 max-md:py-1.5 ${
                    selected
                      ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-rule"
                      : "text-ink-2 hover:bg-surface/70 hover:text-ink"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[12.5px] font-medium">
                      {skill.name}
                    </span>
                    {skill.files.length > 1 && (
                      <span className="shrink-0 text-[11px] tabular-nums text-ink-3 max-md:hidden">
                        {skill.files.length} files
                      </span>
                    )}
                  </div>
                  {skill.description !== "" && (
                    <span className="mt-0.5 line-clamp-2 text-[11.5px] leading-4 text-ink-3 max-md:hidden">
                      {skill.description}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
        <div className="shrink-0 border-b border-rule">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 max-sm:px-3.5">
            <span className="min-w-0 truncate font-mono text-[13px] font-semibold text-ink">
              {activeSkill.name}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <CopyAction
                text={toolCall}
                idleLabel="Copy call"
                copiedLabel="Copied call"
                title={toolCall}
              />
              <CopyAction text={rawContent} idleLabel="Copy markdown" copiedLabel="Copied" />
              <button
                ref={toggleButtonRef}
                type="button"
                onClick={onToggleExpand}
                className="inline-flex h-7 items-center rounded-md border border-rule bg-surface px-2.5 text-xs font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink focus-visible:outline-ink"
              >
                {expanded ? "Close" : "Expand"}
              </button>
            </div>
          </div>
          {activeSkill.files.length > 1 && (
            <div
              role="tablist"
              aria-label={`Files in ${activeSkill.name}`}
              className="flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-rule/70 px-5 py-1.5 max-sm:px-3.5"
            >
              {activeSkill.files.map((file) => {
                const active = file === activeFile;
                return (
                  <button
                    key={file}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSelectFile(file)}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 font-mono text-[11.5px] transition-colors focus-visible:outline-ink ${
                      active
                        ? "bg-surface-2 font-medium text-ink ring-1 ring-rule"
                        : "text-ink-3 hover:text-ink"
                    }`}
                  >
                    {file}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div
          tabIndex={0}
          aria-label={`${activeSkill.name} ${activeFile}`}
          className="min-h-0 flex-1 overflow-y-auto px-6 py-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink/25 max-sm:px-4 max-sm:py-4"
        >
          <SkillDocumentBody
            url={fileUrl}
            file={activeFile}
            description={activeSkill.description}
            onRawChange={setRawContent}
          />
        </div>
      </div>
    </div>
  );
}

export function SkillsStage({
  skills,
  appSlug,
  title,
}: {
  readonly skills: ReadonlyArray<ExploreSkill>;
  readonly appSlug: string;
  readonly title: string;
}) {
  const [selectedName, setSelectedName] = useState(() => skills[0]?.name ?? "");
  const [selectedFile, setSelectedFile] = useState("SKILL.md");
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(false);
  const expandButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const wasExpandedRef = useRef(false);

  useEffect(() => {
    if (!expanded) {
      if (wasExpandedRef.current) {
        wasExpandedRef.current = false;
        expandButtonRef.current?.focus();
      }
      return;
    }
    wasExpandedRef.current = true;
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    (closeButtonRef.current ?? dialogRef.current)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setExpanded(false);
        return;
      }
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (root === null) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.documentElement.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded]);

  if (skills.length === 0) return null;

  const selectSkill = (name: string) => {
    setSelectedName(name);
    setSelectedFile("SKILL.md");
  };

  return (
    <>
      <SkillsReaderBody
        skills={skills}
        appSlug={appSlug}
        selectedName={selectedName}
        selectedFile={selectedFile}
        filter={filter}
        onSelectSkill={selectSkill}
        onSelectFile={setSelectedFile}
        onFilter={setFilter}
        expanded={false}
        onToggleExpand={() => setExpanded(true)}
        toggleButtonRef={expandButtonRef}
      />
      {expanded && (
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`${title} skills reader`}
          onClick={(event) => {
            if (event.target === event.currentTarget) setExpanded(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-xs max-sm:p-2"
        >
          <div className="h-[min(86dvh,860px)] w-[min(1120px,100%)]">
            <SkillsReaderBody
              skills={skills}
              appSlug={appSlug}
              selectedName={selectedName}
              selectedFile={selectedFile}
              filter={filter}
              onSelectSkill={selectSkill}
              onSelectFile={setSelectedFile}
              onFilter={setFilter}
              expanded
              onToggleExpand={() => setExpanded(false)}
              toggleButtonRef={closeButtonRef}
            />
          </div>
        </div>
      )}
    </>
  );
}
