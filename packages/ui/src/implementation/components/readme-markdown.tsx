import { Component, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Components } from "react-markdown";

const maxReadmeChars = 32_768;
const maxSkillChars = 65_536;
const maxNestingDepth = 16;

interface MdastNode {
  readonly type: string;
  readonly depth?: number;
  children?: Array<MdastNode>;
}

const stripCodeAndBoundDepth = (nodes: Array<MdastNode>, depth: number): Array<MdastNode> => {
  const kept: Array<MdastNode> = [];
  for (const node of nodes) {
    if (node.type === "code" || node.type === "html") continue;
    if (Array.isArray(node.children)) {
      if (depth >= maxNestingDepth) {
        if (node.type === "blockquote" || node.type === "list" || node.type === "listItem") {
          continue;
        }
      }
      node.children = stripCodeAndBoundDepth(node.children, depth + 1);
      if (
        (node.type === "blockquote" || node.type === "list" || node.type === "listItem") &&
        node.children.length === 0
      ) {
        continue;
      }
    }
    kept.push(node);
  }
  return kept;
};

const stripHtmlAndBoundDepth = (nodes: Array<MdastNode>, depth: number): Array<MdastNode> => {
  const kept: Array<MdastNode> = [];
  for (const node of nodes) {
    if (node.type === "html") continue;
    if (Array.isArray(node.children)) {
      if (depth >= maxNestingDepth) {
        if (node.type === "blockquote" || node.type === "list" || node.type === "listItem") {
          continue;
        }
      }
      node.children = stripHtmlAndBoundDepth(node.children, depth + 1);
      if (
        (node.type === "blockquote" || node.type === "list" || node.type === "listItem") &&
        node.children.length === 0
      ) {
        continue;
      }
    }
    kept.push(node);
  }
  return kept;
};

const stripHtmlOnly = () => (tree: MdastNode) => {
  if (!Array.isArray(tree.children)) return;
  tree.children = stripHtmlAndBoundDepth(tree.children, 0);
};

const stripCodeAndTopHeading = () => (tree: MdastNode) => {
  if (!Array.isArray(tree.children)) return;
  tree.children = stripCodeAndBoundDepth(tree.children, 0);
  const firstVisible = tree.children.findIndex((node) => node.type !== "definition");
  if (firstVisible !== -1) {
    const first = tree.children[firstVisible];
    if (first !== undefined && first.type === "heading" && first.depth === 1) {
      tree.children.splice(firstVisible, 1);
    }
  }
};

const safeHref = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
};

const components: Components = {
  a: ({ href, children }) => {
    const allowed = safeHref(href);
    return allowed === undefined ? (
      <span>{children}</span>
    ) : (
      <a href={allowed} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  h1: ({ children }) => <h2>{children}</h2>,
  h2: ({ children }) => <h2>{children}</h2>,
  h3: ({ children }) => <h3>{children}</h3>,
  h4: ({ children }) => <h4>{children}</h4>,
  h5: ({ children }) => <h4>{children}</h4>,
  h6: ({ children }) => <h4>{children}</h4>,
  ol: ({ children, start }) => <ol start={start}>{children}</ol>,
  pre: () => null,
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  table: ({ children }) => (
    <div>
      <table>{children}</table>
    </div>
  ),
};

class ReadmeErrorBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

const boundMarkdown = (raw: string, maxChars: number): string => {
  if (raw.length <= maxChars) return raw;
  const slice = raw.slice(0, maxChars);
  const lastBreak = slice.lastIndexOf("\n");
  return lastBreak > 0 ? slice.slice(0, lastBreak) : slice;
};

export function boundReadmeMarkdown(raw: string): string {
  return boundMarkdown(raw, maxReadmeChars);
}

const skillComponents: Components = {
  ...components,
  pre: ({ children }) => <pre>{children}</pre>,
};

export function SkillMarkdown({ children }: { readonly children: string }) {
  const bounded = boundMarkdown(children, maxSkillChars);
  return (
    <ReadmeErrorBoundary key={bounded}>
      <Markdown remarkPlugins={[remarkGfm, stripHtmlOnly]} skipHtml components={skillComponents}>
        {bounded}
      </Markdown>
    </ReadmeErrorBoundary>
  );
}

export function ReadmeMarkdown({ children }: { readonly children: string }) {
  const bounded = boundReadmeMarkdown(children);
  return (
    <ReadmeErrorBoundary key={bounded}>
      <Markdown
        remarkPlugins={[remarkGfm, stripCodeAndTopHeading]}
        skipHtml
        components={components}
      >
        {bounded}
      </Markdown>
    </ReadmeErrorBoundary>
  );
}
