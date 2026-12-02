// The changed files by folder, beside the diff.

import { Check, ChevronDown, ChevronRight, File, Folder, MessageSquare } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { AttentionName, StatusMark } from "@/components/pull-request/file-parts";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { ATTENTION_LABELS } from "@sift/schema";
import { fileTree, type FileView, type TreeNode } from "@/lib/files-view";
import { plural } from "@/lib/format";
import type { DiffChoice } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

const ROW =
  "flex min-h-[30px] w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground";

interface Shared {
  byPath: ReadonlyMap<string, FileView>;
  viewed: ReadonlySet<string>;
  params: PrParams;
  diff: DiffChoice;
}

export const FileTree = memo(function FileTree({
  views,
  filter,
  ...shared
}: { views: readonly FileView[]; filter: string } & Omit<Shared, "byPath">) {
  const byPath = useMemo(() => new Map(views.map((view) => [view.file.path, view])), [views]);
  const nodes = useMemo(() => fileTree([...byPath.keys()], filter), [byPath, filter]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) => {
    const next = new Set(closed);
    if (!next.delete(path)) next.add(path);
    setClosed(next);
  };
  return (
    <nav
      aria-label="Changed files"
      className="max-h-80 min-w-0 flex-[1_1_240px] overflow-y-auto min-[900px]:sticky min-[900px]:top-3 min-[900px]:max-h-[calc(100dvh-24px)] min-[900px]:max-w-[300px]"
    >
      {nodes.length > 0 ? (
        <Nodes
          nodes={nodes}
          depth={0}
          // A filter shows all it finds.
          closed={filter.trim() ? NONE : closed}
          toggle={toggle}
          byPath={byPath}
          {...shared}
        />
      ) : (
        <p className="m-0 p-2 text-[13px] text-muted-foreground">No files match the filter.</p>
      )}
    </nav>
  );
});

const NONE: ReadonlySet<string> = new Set();

function Nodes({
  nodes,
  depth,
  closed,
  toggle,
  ...shared
}: {
  nodes: readonly TreeNode[];
  depth: number;
  closed: ReadonlySet<string>;
  toggle: (path: string) => void;
} & Shared) {
  return (
    <ul className="m-0 flex list-none flex-col gap-px p-0">
      {nodes.map((node) => {
        if (node.kind === "file") {
          return (
            <li key={node.path}>
              <FileRow path={node.path} name={node.name} depth={depth} {...shared} />
            </li>
          );
        }
        const open = !closed.has(node.path);
        const Chevron = open ? ChevronDown : ChevronRight;
        return (
          <li key={`${node.path}/`}>
            <button
              type="button"
              aria-expanded={open}
              className={cn(ROW, "cursor-pointer")}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => toggle(node.path)}
            >
              <Chevron aria-hidden="true" />
              <Folder aria-hidden="true" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{node.name}</span>
            </button>
            {open && (
              <Nodes
                nodes={node.children}
                depth={depth + 1}
                closed={closed}
                toggle={toggle}
                {...shared}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function FileRow({
  path,
  name,
  depth,
  byPath,
  viewed,
  params,
  diff,
}: { path: string; name: string; depth: number } & Shared) {
  const view = byPath.get(path);
  if (!view) return null;
  let threads = view.looseThreads.length;
  for (const list of view.notes.threads.values()) threads += list.length;
  const isViewed = viewed.has(path);
  const { attention, reason } = view;
  return (
    <FilesLink params={params} target={{ path, line: null }} diff={diff} replace className="block">
      <span
        className={cn(ROW, isViewed && "opacity-60")}
        style={{ paddingLeft: 30 + depth * 14 }}
        title={attention && reason ? `${ATTENTION_LABELS[attention]}: ${reason}` : path}
      >
        <File aria-hidden="true" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <AttentionName
            name={name}
            attention={attention}
            title={attention && reason ? `${ATTENTION_LABELS[attention]}: ${reason}` : path}
          />
        </span>
        {threads > 0 && (
          <span title={plural(threads, "review thread")} className="text-muted-foreground">
            <MessageSquare aria-hidden="true" className="size-3.5" />
            <span className="sr-only">{plural(threads, "review thread")}</span>
          </span>
        )}
        {isViewed && (
          <span title="Viewed" className="text-muted-foreground">
            <Check aria-hidden="true" className="size-3.5" />
            <span className="sr-only">Viewed</span>
          </span>
        )}
        <StatusMark status={view.file.status} />
      </span>
    </FilesLink>
  );
}
