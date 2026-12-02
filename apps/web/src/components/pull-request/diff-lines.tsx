// Lines of a diff, unified or split. Colours and widths follow the theme tokens in styles.css.

import type { DiffHunk, DiffLine, DiffSide } from "@sift/api-types";
import type { CSSProperties, ReactNode } from "react";
import { actionProps } from "@/components/pull-request/not-yet";
import { isTargetLine, splitRows, type FocusBand, type LineNotes } from "@/lib/files-view";
import type { FilesTarget } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

export type DiffLayout = "unified" | "split";

/** The id of the line that the address names. */
export const TARGET_LINE_ID = "diff-target";

const LINE = "font-mono text-[12.5px] leading-5";
const NUMBER = "w-11 shrink-0 pr-2.5 text-right text-muted-foreground tabular-nums select-none";
const SIGNS = {
  add: { sign: "+", label: "added", row: "bg-ok-bg", color: "text-ok" },
  del: { sign: "−", label: "removed", row: "bg-bad-bg", color: "text-bad" },
  context: { sign: "", label: null, row: "", color: "" },
};

export interface DiffRowsProps {
  lines: readonly DiffLine[];
  layout?: DiffLayout;
  /** Markers and focus ranges, drawn in a gutter beside the numbers. */
  notes?: LineNotes;
  /** The place the address names, when it is in this file. */
  target?: FilesTarget | null;
  /** What goes under a line: decision cards and threads. */
  below?: (line: DiffLine) => ReactNode;
  /** Set to offer a comment on every line. Without `onAdd` the control is disabled. */
  comments?: { onAdd?: (side: DiffSide, line: number) => void };
}

/** Scrolls sideways in its own box; never widens the page. */
export function DiffBox({
  label,
  layout = "unified",
  children,
}: {
  label: string;
  layout?: DiffLayout;
  children: ReactNode;
}) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      // A container, so that what goes under a line can be as wide as what is visible.
      className="@container overflow-x-auto"
    >
      <div className={layout === "split" ? "min-w-[640px]" : "inline-block min-w-full"}>
        {children}
      </div>
    </div>
  );
}

export function DiffLines({ label, ...rows }: DiffRowsProps & { label: string }) {
  return (
    <DiffBox label={label} layout={rows.layout}>
      <DiffRows {...rows} />
    </DiffBox>
  );
}

export function HunkHeader({ hunk }: { hunk: DiffHunk }) {
  return (
    <div data-hunk="" className={cn(LINE, "bg-muted px-3 whitespace-pre text-muted-foreground")}>
      @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@ {hunk.section}
    </div>
  );
}

export function DiffRows({ layout = "unified", ...props }: DiffRowsProps) {
  const { lines, notes } = props;
  // No gutter in a file without anything to put there.
  let most = 0;
  for (const marks of notes?.marks.values() ?? []) most = Math.max(most, marks.length);
  const style =
    notes && (most > 0 || notes.focus.size > 0)
      ? ({ "--gutter": `${8 + 20 * Math.max(1, most)}px` } as CSSProperties)
      : undefined;
  const row = { ...props, gutter: style !== undefined };
  return (
    <div style={style}>
      {layout === "unified"
        ? lines.map((line) => <UnifiedRow key={keyOf(line)} line={line} {...row} />)
        : splitRows(lines).map(({ left, right }) => (
            <SplitRow key={`${keyOf(left)}|${keyOf(right)}`} left={left} right={right} {...row} />
          ))}
    </div>
  );
}

const keyOf = (line: DiffLine | null) => (line ? `${line.oldLine}:${line.newLine}` : "");

type RowProps = Omit<DiffRowsProps, "lines" | "layout"> & { gutter: boolean };

function UnifiedRow({ line, ...row }: RowProps & { line: DiffLine }) {
  const { notes, target = null, below, comments, gutter } = row;
  const side = line.kind === "del" ? "LEFT" : "RIGHT";
  const isTarget = isTargetLine(line, target);
  return (
    <>
      <FocusNotes bands={notes?.focusStart.get(line)} gutter={gutter} />
      <div
        data-kind={line.kind}
        data-target={isTarget || undefined}
        id={isTarget ? TARGET_LINE_ID : undefined}
        className={cn("group/line relative flex", LINE, SIGNS[line.kind].row, isTarget && TARGET)}
      >
        {gutter && <Gutter line={line} notes={notes} />}
        <span className={NUMBER}>{line.oldLine}</span>
        <span className={NUMBER}>{line.newLine}</span>
        <Sign line={line}>
          {comments && <AddComment side={side} line={line} onAdd={comments.onAdd} />}
        </Sign>
        <span className="pr-6 whitespace-pre">
          {line.text}
          <NoNewline line={line} />
        </span>
      </div>
      {below?.(line)}
    </>
  );
}

function SplitRow({
  left,
  right,
  ...row
}: RowProps & { left: DiffLine | null; right: DiffLine | null }) {
  const lines = [left, right].filter((line, i, all) => line !== null && all.indexOf(line) === i);
  return (
    <>
      {lines.map(
        (line) =>
          line && (
            <FocusNotes
              key={keyOf(line)}
              bands={row.notes?.focusStart.get(line)}
              gutter={row.gutter}
            />
          ),
      )}
      <div className="flex">
        <Half side="LEFT" line={left} {...row} />
        <Half side="RIGHT" line={right} {...row} />
      </div>
      {lines.map((line) => line && row.below?.(line))}
    </>
  );
}

function Half({
  side,
  line,
  notes,
  target = null,
  comments,
  gutter,
}: RowProps & { side: DiffSide; line: DiffLine | null }) {
  const half = cn(
    "group/line relative flex min-w-0 flex-[1_1_0]",
    LINE,
    side === "RIGHT" && "border-l",
  );
  if (!line) return <div data-kind="none" className={cn(half, "bg-muted/60")} />;
  // An unchanged line is in both halves; it is the target in one of them.
  const isTarget = isTargetLine(line, target) && target?.line?.side === side;
  return (
    <div
      data-kind={line.kind}
      data-target={isTarget || undefined}
      id={isTarget ? TARGET_LINE_ID : undefined}
      className={cn(half, SIGNS[line.kind].row, isTarget && TARGET)}
    >
      {gutter && <Gutter line={line} notes={notes} side={side} />}
      <span className={NUMBER}>{side === "LEFT" ? line.oldLine : line.newLine}</span>
      <Sign line={line}>
        {/* An unchanged line takes its comment on the new side. */}
        {comments && (side === "RIGHT" || line.kind === "del") && (
          <AddComment side={side} line={line} onAdd={comments.onAdd} />
        )}
      </Sign>
      <span className="min-w-0 flex-1 pr-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
        {line.text}
        <NoNewline line={line} />
      </span>
    </div>
  );
}

const TARGET = "outline-2 -outline-offset-2 outline-info";

function Sign({ line, children }: { line: DiffLine; children: ReactNode }) {
  const { sign, label, color } = SIGNS[line.kind];
  return (
    <span className={cn("relative w-5 shrink-0 text-center select-none", color)}>
      {sign && <span aria-hidden="true">{sign}</span>}
      {label && <span className="sr-only">{label}</span>}
      {children}
    </span>
  );
}

function NoNewline({ line }: { line: DiffLine }) {
  return line.noNewline ? (
    <span className="ml-3 font-sans text-xs text-muted-foreground select-none">
      (no newline at end of file)
    </span>
  ) : null;
}

function AddComment({
  side,
  line,
  onAdd,
}: {
  side: DiffSide;
  line: DiffLine;
  onAdd?: (side: DiffSide, line: number) => void;
}) {
  const number = side === "LEFT" ? line.oldLine : line.newLine;
  if (number === null) return null;
  const { className, ...props } = {
    className: "",
    ...actionProps(onAdd && (() => onAdd(side, number))),
  };
  return (
    <button
      type="button"
      aria-label={`Add a comment on ${side === "LEFT" ? "old line" : "line"} ${number}`}
      className={cn(
        "absolute inset-0 grid size-5 cursor-pointer place-items-center rounded-[5px] bg-info p-0 text-white opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 disabled:bg-muted-foreground",
        className,
      )}
      {...props}
    >
      <span aria-hidden="true">+</span>
    </button>
  );
}

/** The focus band and the decision markers of a line. With a side, only what is of that side. */
function Gutter({ line, notes, side }: { line: DiffLine; notes?: LineNotes; side?: DiffSide }) {
  // A changed line is in one half only; an unchanged one shows its notes on their side.
  const here = (note: { side: DiffSide }) =>
    side === undefined || line.kind !== "context" || note.side === side;
  const bands = notes?.focus.get(line)?.filter(here) ?? [];
  const marks = notes?.marks.get(line)?.filter(here) ?? [];
  return (
    <span className="relative flex w-(--gutter) shrink-0 items-center gap-0.5 pl-2 select-none">
      {bands.length > 0 && <Band title={bands.map((band) => band.note).join("\n")} />}
      {marks.map(({ number, title }) => (
        <span
          key={number}
          data-mark={number}
          title={`Decision ${number}: ${title}`}
          className="grid size-[18px] place-items-center rounded-full bg-info font-sans text-[11px] leading-none font-semibold text-white tabular-nums dark:text-black"
        >
          <span className="sr-only">Decision </span>
          {number}
        </span>
      ))}
    </span>
  );
}

function Band({ title }: { title: string }) {
  return <span data-focus="" title={title} className="absolute inset-y-0 left-0 w-1 bg-warn" />;
}

/** What to look for in a focus range, at its first line. */
function FocusNotes({ bands, gutter }: { bands?: readonly FocusBand[]; gutter: boolean }) {
  if (!bands || !gutter) return null;
  return bands.map((band, index) => (
    <div key={index} data-focus-note="" className="relative bg-warn-bg">
      <Band title={band.note} />
      <p className="sticky left-0 m-0 w-[100cqi] py-0.5 pr-3 pl-3 text-xs leading-4 [overflow-wrap:anywhere] text-warn">
        <span className="font-medium">Focus, {band.linesText}:</span> {band.note}
      </p>
    </div>
  ));
}
