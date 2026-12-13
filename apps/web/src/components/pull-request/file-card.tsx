// One file of the diff, with what Sift and GitHub add to it.

import type { DiffLine } from "@sift/api-types";
import {
  ChevronDown,
  ChevronRight,
  FoldVertical,
  LoaderCircle,
  UnfoldVertical,
} from "lucide-react";
import { memo, useMemo } from "react";
import { ThreadCard, ThreadOnLine } from "@/components/pull-request/comment";
import {
  FileCommentButton,
  FileCommentForm,
  LineComments,
} from "@/components/pull-request/comment-form";
import { CopyButton } from "@/components/pull-request/copy-button";
import { DecisionOnLines } from "@/components/pull-request/decision-card";
import {
  DiffBox,
  DiffRows,
  HunkHeader,
  type DiffLayout,
} from "@/components/pull-request/diff-lines";
import { GapRows } from "@/components/pull-request/expand-lines";
import {
  AttentionName,
  LineCounts,
  StatusTag,
  ViewedCheckbox,
} from "@/components/pull-request/file-parts";
import type { PrParams } from "@/components/pull-request/files-link";
import { useStayInView } from "@/components/pull-request/jump";
import { WriteError } from "@/components/problem";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLineCommenting, useSelectedLines } from "@/lib/comments";
import { useExpansion, type Expansion } from "@/lib/expand";
import type { FileView } from "@/lib/files-view";
import type { DiffChoice, FilesTarget } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

/**
 * The header of a file or of a walkthrough slice: it stays at the top of the
 * window while its lines scroll under it, so it is opaque and above them.
 */
export const STICKY_HEADER = "sticky top-0 z-10 flex flex-wrap items-center gap-x-2 pr-3 pl-2";
/** The line under an open header. It lies on the top border of what follows, and shows when that has scrolled away. */
export const HEADER_LINE = "shadow-[0_1px_0_var(--border)]";

export const fileId = (index: number) => `file-${index}`;
export const decisionId = (index: number, id: string) => `file-${index}-decision-${id}`;
/** Identifies a card among all cards of the diff. */
export const cardKey = (path: string, id: string) => `${id}:${path}`;

export interface FileCardProps {
  view: FileView;
  /** Its place in the diff; makes its ids. */
  index: number;
  open: boolean;
  onOpen: (path: string, open: boolean) => void;
  layout: DiffLayout;
  /** The place that the address names, when it is in this file. */
  target: FilesTarget | null;
  viewed: boolean;
  /** Ticks or unticks the file as viewed; absent when that is not possible. */
  onViewed?: (path: string, viewed: boolean) => void;
  /** Why the last change of the viewed mark failed. */
  viewedError: string | null;
  /** Where each decision card is in the order of all of them, counted from 0. */
  cards: ReadonlyMap<string, number>;
  onCard: (position: number) => void;
  params: PrParams;
  diff: DiffChoice;
  /** The commit the diff is of, where the rest of the file is read. */
  headSha: string;
  /** Whether comments can be made on this diff at all. */
  commentable: boolean;
  /** The pull request on GitHub. */
  base: string;
}

/** Drawn again only when something about this file changes: there can be hundreds. */
export const FileCard = memo(function FileCard({
  view,
  index,
  open,
  onOpen,
  layout,
  target,
  viewed,
  onViewed,
  viewedError,
  cards,
  onCard,
  params,
  diff,
  headSha,
  commentable,
  base,
}: FileCardProps) {
  const { file, name, notes, looseThreads, noLines } = view;
  const { path } = file;
  const id = fileId(index);
  const Chevron = open ? ChevronDown : ChevronRight;
  const toggleLabel = `${open ? "Collapse" : "Expand"} ${path}`;
  const commenting = useLineCommenting(path, commentable);
  const selected = useSelectedLines(file);
  const [section, beforeClose] = useStayInView<HTMLElement>();
  const repo = useMemo(() => ({ owner: params.owner, name: params.repo }), [params]);
  const expansion = useExpansion(file, repo, headSha);
  const gap = (at: number) => {
    const found = expansion.gaps[at];
    return (
      found && (
        <GapRows
          gap={found}
          lines={expansion.lines?.[at] ?? null}
          shown={expansion.shown.get(at)}
          loading={expansion.loading}
          onExpand={(direction) => expansion.expand(at, direction)}
          path={path}
          layout={layout}
          notes={notes}
        />
      )
    );
  };

  const below = (line: DiffLine) => (
    <>
      {notes.cards.get(line)?.map((decision) => {
        const position = cards.get(cardKey(path, decision.decision.id)) ?? 0;
        return (
          <DecisionOnLines
            key={decision.decision.id}
            view={decision}
            id={decisionId(index, decision.decision.id)}
            elsewhere={decision.anchors.filter((anchor) => anchor.path !== path)}
            within="files"
            params={params}
            diff={diff}
            onPrevious={position > 0 ? () => onCard(position - 1) : undefined}
            onNext={position < cards.size - 1 ? () => onCard(position + 1) : undefined}
          />
        );
      })}
      {notes.threads.get(line)?.map((thread) => (
        <ThreadOnLine key={thread.id} thread={thread} base={base} />
      ))}
      <LineComments path={path} line={line} drafts={notes.drafts.get(line)} base={base} />
    </>
  );

  return (
    <section
      ref={section}
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-name`}
      data-file={path}
      // Clipped to its corners without becoming what the header sticks to.
      className="min-w-0 scroll-mt-3 overflow-clip rounded-lg border bg-card outline-none"
    >
      <div
        data-file-header=""
        className={cn(
          STICKY_HEADER,
          "min-h-11 gap-y-1.5 bg-card-header py-1.5",
          open && HEADER_LINE,
        )}
      >
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-expanded={open}
          aria-label={toggleLabel}
          title={open ? "Collapse" : "Expand"}
          onClick={() => {
            if (open) beforeClose();
            onOpen(path, !open);
          }}
        >
          <Chevron aria-hidden="true" />
        </Button>
        <div className="flex min-w-0 flex-[999_1_min(260px,60%)] items-center gap-x-0.5">
          <div className="min-w-0 pr-1">
            <FilePath id={`${id}-name`} view={view} />
          </div>
          <CopyButton text={path} label="Copy file path" />
          {expansion.available && noLines === null && (
            <ExpandAllButton
              expansion={expansion}
              onExpand={() => {
                expansion.expandAll();
                if (!open) onOpen(path, true);
              }}
            />
          )}
        </div>
        <StatusTag status={file.status} />
        <FileCommentButton path={path} unavailable={commenting.unavailable ?? null} />
        <LineCounts additions={file.additions} deletions={file.deletions} />
        <ViewedCheckbox
          viewed={viewed}
          label={`Viewed ${path}`}
          onChange={
            onViewed &&
            ((value) => {
              // Ticking closes the file.
              if (value) beforeClose();
              onViewed(path, value);
            })
          }
          unavailable={
            commentable
              ? undefined
              : "GitHub keeps Viewed for the current diff. Show it to change the mark."
          }
        />
        {viewedError !== null && (
          <WriteError>The viewed mark was not changed. {viewedError}</WriteError>
        )}
        {expansion.error !== null && (
          <WriteError>The rest of this file could not be shown. {expansion.error}</WriteError>
        )}
      </div>
      <FileCommentForm path={path} />
      {open && (
        <div className="border-t">
          {looseThreads.length > 0 && (
            <div
              role="group"
              aria-label={`Threads on lines of ${name} that are not in this diff`}
              className="flex flex-col gap-2 border-b p-3"
            >
              <p className="m-0 text-xs text-muted-foreground">
                On lines that are not in this diff
              </p>
              {looseThreads.map((thread) => (
                <ThreadCard key={thread.id} thread={thread} base={base} params={params} />
              ))}
            </div>
          )}
          {noLines !== null ? (
            <p className="m-0 px-3 py-2 text-[13px] text-muted-foreground">{noLines}</p>
          ) : (
            <DiffBox label={`Diff of ${path}`} layout={layout}>
              {file.hunks.map((hunk, hunkIndex) => (
                <div key={hunkIndex}>
                  {expansion.available ? gap(hunkIndex) : <HunkHeader hunk={hunk} />}
                  <DiffRows
                    lines={hunk.lines}
                    path={path}
                    layout={layout}
                    notes={notes}
                    target={target}
                    below={below}
                    comments={commenting}
                    selected={selected}
                  />
                </div>
              ))}
              {expansion.available && gap(file.hunks.length)}
            </DiffBox>
          )}
        </div>
      )}
    </section>
  );
});

/** Shows every line of the file around its changes, or only the diff again. */
function ExpandAllButton({ expansion, onExpand }: { expansion: Expansion; onExpand: () => void }) {
  const { complete, loading, error } = expansion;
  // After a failure it also goes back to the diff alone, which clears the error.
  const collapsing = complete || error !== null;
  const label = collapsing ? "Collapse expanded lines" : "Expand all lines";
  const Icon = loading ? LoaderCircle : collapsing ? FoldVertical : UnfoldVertical;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7"
      aria-label={label}
      title={label}
      disabled={loading}
      onClick={collapsing ? expansion.collapse : onExpand}
    >
      <Icon aria-hidden="true" className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
    </Button>
  );
}

/**
 * The path of a file, as the file's heading. The agent's reason for its
 * attention level shows while the pointer is on the path; it is in the page
 * for those who do not point.
 */
function FilePath({ id, view }: { id: string; view: FileView }) {
  const { file, folder, name, attention, reason } = view;
  const explained = attention !== null && reason !== null;
  const heading = (
    <h2
      id={id}
      // Focus shows the reason too, for those who use the keyboard.
      tabIndex={explained ? 0 : undefined}
      className="m-0 inline rounded-sm font-mono text-[12.5px] font-normal [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {file.oldPath !== null && file.oldPath !== file.path && (
        <span className="text-muted-foreground">
          {file.oldPath} <span aria-hidden="true">→</span>
          <span className="sr-only">to</span>{" "}
        </span>
      )}
      <span className="text-muted-foreground">{folder}</span>
      {/* An empty title, so that the browser shows no second tooltip beside the reason. */}
      <AttentionName name={name} attention={attention} title={explained ? "" : undefined} />
    </h2>
  );
  if (!explained) return heading;
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>{heading}</TooltipTrigger>
        <TooltipContent data-reason="">{reason}</TooltipContent>
      </Tooltip>
      <p className="sr-only">{reason}</p>
    </>
  );
}
