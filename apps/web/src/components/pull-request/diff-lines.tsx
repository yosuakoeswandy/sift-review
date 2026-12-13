// Lines of a diff, unified or split. Colours and widths follow the theme tokens in styles.css.

import type { DiffHunk, DiffLine, DiffSide } from "@sift/api-types";
import type { CSSProperties, ReactNode } from "react";
import { memo, useRef } from "react";
import { actionProps } from "@/components/pull-request/not-yet";
import type { LineCommenting } from "@/lib/comments";
import { hunkHeaderText } from "@/lib/expand";
import { isTargetLine, splitRows, type FocusBand, type LineNotes } from "@/lib/files-view";
import { useHighlight, type CodeToken } from "@/lib/highlight";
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
  /** The file the lines are of; its name says how to colour them. Without it they stay plain. */
  path?: string;
  layout?: DiffLayout;
  /** Markers and focus ranges, drawn in a gutter beside the numbers. */
  notes?: LineNotes;
  /** The place the address names, when it is in this file. */
  target?: FilesTarget | null;
  /** What goes under a line: decision cards and threads. */
  below?: (line: DiffLine) => ReactNode;
  /** Set to offer a comment on every line. Without `onAdd` the control is disabled. */
  comments?: LineCommenting;
  /** Lines that an open comment form is about. */
  selected?: ReadonlySet<DiffLine>;
  /** Lines of the file that are not in the diff. A drag never ends a comment on them. */
  beyond?: boolean;
}

export type { LineCommenting };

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
      {hunkHeaderText(hunk)}
    </div>
  );
}

/** Drawn again only when what it is given changes: a file's other rows stay as they are. */
export const DiffRows = memo(function DiffRows({ layout = "unified", ...props }: DiffRowsProps) {
  const { lines, notes, path } = props;
  const tokensOf = useHighlight(lines, path);
  // No gutter in a file without anything to put there.
  let most = 0;
  for (const marks of notes?.marks.values() ?? []) most = Math.max(most, marks.length);
  const style =
    notes && (most > 0 || notes.focus.size > 0)
      ? ({ "--gutter": `${8 + 20 * Math.max(1, most)}px` } as CSSProperties)
      : undefined;
  const row = { ...props, gutter: style !== undefined, tokensOf };
  return (
    <div style={style}>
      {layout === "unified"
        ? lines.map((line) => <UnifiedRow key={keyOf(line)} line={line} {...row} />)
        : splitRows(lines).map(({ left, right }) => (
            <SplitRow key={`${keyOf(left)}|${keyOf(right)}`} left={left} right={right} {...row} />
          ))}
    </div>
  );
});

const keyOf = (line: DiffLine | null) => (line ? `${line.oldLine}:${line.newLine}` : "");

type RowProps = Omit<DiffRowsProps, "lines" | "layout"> & {
  gutter: boolean;
  tokensOf: (line: DiffLine) => readonly CodeToken[] | null;
};

function UnifiedRow({ line, ...row }: RowProps & { line: DiffLine }) {
  const { notes, target = null, below, comments, gutter, selected, tokensOf, beyond } = row;
  const side = line.kind === "del" ? "LEFT" : "RIGHT";
  const isTarget = isTargetLine(line, target);
  return (
    <>
      <FocusNotes bands={notes?.focusStart.get(line)} gutter={gutter} />
      <div
        data-kind={line.kind}
        data-target={isTarget || undefined}
        data-selected={selected?.has(line) || undefined}
        data-beyond={beyond || undefined}
        {...(!beyond && lineData(side, line))}
        id={isTarget ? TARGET_LINE_ID : undefined}
        className={cn(
          "group/line relative flex",
          LINE,
          SIGNS[line.kind].row,
          isTarget && TARGET,
          selected?.has(line) && SELECTED,
        )}
      >
        {gutter && <Gutter line={line} notes={notes} />}
        <span className={NUMBER}>{line.oldLine}</span>
        <span className={NUMBER}>{line.newLine}</span>
        <Sign line={line}>{comments && <AddComment side={side} line={line} {...comments} />}</Sign>
        <span className="pr-6 whitespace-pre">
          <Code line={line} tokens={tokensOf(line)} />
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
  selected,
  tokensOf,
  beyond,
}: RowProps & { side: DiffSide; line: DiffLine | null }) {
  const half = cn(
    "group/line relative flex min-w-0 flex-[1_1_0]",
    LINE,
    side === "RIGHT" && "border-l",
  );
  if (!line) return <div data-kind="none" className={cn(half, "bg-muted/60")} />;
  // An unchanged line is in both halves; it is the target in one of them.
  const isTarget = isTargetLine(line, target) && target?.line?.side === side;
  // An unchanged line takes its comment on the new side.
  const commentSide = line.kind === "del" ? "LEFT" : side === "RIGHT" ? "RIGHT" : null;
  const isSelected = selected?.has(line) && commentSide !== null;
  return (
    <div
      data-kind={line.kind}
      data-target={isTarget || undefined}
      data-selected={isSelected || undefined}
      data-beyond={beyond || undefined}
      {...(commentSide && !beyond && lineData(commentSide, line))}
      id={isTarget ? TARGET_LINE_ID : undefined}
      className={cn(half, SIGNS[line.kind].row, isTarget && TARGET, isSelected && SELECTED)}
    >
      {gutter && <Gutter line={line} notes={notes} side={side} />}
      <span className={NUMBER}>{side === "LEFT" ? line.oldLine : line.newLine}</span>
      <Sign line={line}>
        {/* An unchanged line takes its comment on the new side. */}
        {comments && (side === "RIGHT" || line.kind === "del") && (
          <AddComment side={side} line={line} {...comments} />
        )}
      </Sign>
      <span className="min-w-0 flex-1 pr-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
        <Code line={line} tokens={tokensOf(line)} />
        <NoNewline line={line} />
      </span>
    </div>
  );
}

const TARGET = "outline-2 -outline-offset-2 outline-info";
const SELECTED =
  "shadow-[inset_4px_0_0_var(--info)] bg-[color-mix(in_srgb,var(--info)_14%,transparent)]";

/** Where a comment on this row goes, for a drag that ends on it. */
function lineData(side: DiffSide, line: DiffLine) {
  const number = side === "LEFT" ? line.oldLine : line.newLine;
  return number === null ? {} : { "data-comment-side": side, "data-comment-line": number };
}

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

/** The text of a line, in its syntax colours once they are known. */
function Code({ line, tokens }: { line: DiffLine; tokens: readonly CodeToken[] | null }) {
  if (!tokens) return line.text;
  return tokens.map(({ text, light, dark }, index) =>
    light || dark ? (
      <span
        key={index}
        data-token=""
        className="text-(--code-light) dark:text-(--code-dark)"
        style={{ "--code-light": light, "--code-dark": dark } as CSSProperties}
      >
        {text}
      </span>
    ) : (
      text
    ),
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
  onDrag,
  unavailable,
}: {
  side: DiffSide;
  line: DiffLine;
} & LineCommenting) {
  const number = side === "LEFT" ? line.oldLine : line.newLine;
  const button = useRef<HTMLButtonElement>(null);
  if (number === null) return null;
  // The handlers below open the form; without `onAdd` the button is disabled and says why.
  const off = onAdd ? null : actionProps(undefined, unavailable);
  // A drag from here to another line of the same side and the same box makes a range.
  const startDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!onAdd || event.button !== 0) return;
    const box = button.current?.closest("[role=region]");
    const extend = event.shiftKey;
    event.preventDefault();
    // The line the drag has reached: the last line of this side that the pointer
    // was on, and the line it started on once the pointer is outside the box.
    let reached = number;
    const reach = (pointer: PointerEvent): number => {
      // Not every browser engine places points (a test's does not).
      const under = document.elementFromPoint?.(pointer.clientX, pointer.clientY);
      if (under?.closest("[role=region]") !== box) return (reached = number);
      const row = under?.closest<HTMLElement>("[data-comment-line]");
      if (row?.dataset.commentSide === side) reached = Number(row.dataset.commentLine);
      return reached;
    };
    // The lines the comment would be on show as chosen while the pointer is down.
    const move = (at: PointerEvent) => onDrag?.(side, number, reach(at));
    // A pointer the browser takes back (a touch that scrolls) adds nothing.
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", stop);
      document.documentElement.style.removeProperty("cursor");
      onDrag?.(side, number, null);
    };
    const end = (up: PointerEvent) => {
      stop();
      const to = reach(up);
      if (to !== number) onAdd(side, to, { from: number, extend: false });
      else onAdd(side, number, { from: null, extend });
    };
    onDrag?.(side, number, number);
    document.documentElement.style.setProperty("cursor", "row-resize");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", stop);
  };
  return (
    <button
      ref={button}
      type="button"
      aria-label={`Add a comment on ${side === "LEFT" ? "old line" : "line"} ${number}`}
      title={off?.title ?? "Comment on this line. Drag, or shift-click another line, for several."}
      disabled={off?.disabled}
      className={cn(
        "absolute inset-0 grid size-5 cursor-pointer place-items-center rounded-[5px] bg-info p-0 text-white opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 disabled:bg-muted-foreground",
        off?.className,
      )}
      onPointerDown={startDrag}
      onClick={(event) => {
        // A pointer is handled when it is let go; this is the keyboard's click.
        if (event.detail !== 0 || !onAdd) return;
        onAdd(side, number, { from: null, extend: event.shiftKey });
      }}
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
