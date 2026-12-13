// What a diff leaves out before a hunk or after the last one: a bar that says
// so and shows more of it, with the lines already shown above and below it.

import type { DiffLine } from "@sift/api-types";
import { ChevronsDown, ChevronsUp, ChevronsUpDown, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { DiffRows, type DiffLayout } from "@/components/pull-request/diff-lines";
import {
  EXPAND_STEP,
  gapParts,
  hunkHeaderText,
  type ExpandDirection,
  type Gap,
  type GapShown,
} from "@/lib/expand";
import type { LineNotes } from "@/lib/files-view";
import { plural } from "@/lib/format";

const BAR =
  "flex min-h-7 items-center bg-muted font-mono text-[12.5px] leading-5 text-muted-foreground";

export function GapRows({
  gap,
  lines,
  shown,
  loading,
  onExpand,
  path,
  layout,
  notes,
}: {
  gap: Gap;
  /** Every line of the gap, once the file is read. */
  lines: readonly DiffLine[] | null;
  shown: GapShown | undefined;
  /** True while the file is being read. */
  loading: boolean;
  onExpand: (direction: ExpandDirection) => void;
  path: string;
  layout: DiffLayout;
  /** The file's notes: none is on these lines, but they keep the numbers in line with the hunks'. */
  notes: LineNotes;
}) {
  // Until the file is read, nothing of it is shown, and how long it is after the last hunk is not known.
  const size = lines?.length ?? gap.size;
  const parts = lines ? gapParts(lines.length, shown) : { top: 0, bottom: 0, hidden: size };
  const { top, bottom, hidden } = parts;
  const above = useMemo(() => lines?.slice(0, top) ?? [], [lines, top]);
  const below = useMemo(
    () => (lines && bottom > 0 ? lines.slice(lines.length - bottom) : []),
    [lines, bottom],
  );
  const rows = { path, layout, notes, beyond: true };
  // Nothing was left out here: the hunk starts the file, and keeps its header.
  const nothing = size === 0 && gap.hunk !== null;
  return (
    <>
      {above.length > 0 && <DiffRows lines={above} {...rows} />}
      {(nothing || hidden !== 0) && (
        <div data-gap="" data-hunk={gap.hunk ? "" : undefined} className={BAR}>
          {!nothing && (
            <span className="sticky left-0 flex shrink-0 items-center gap-0.5 bg-muted px-1.5">
              <Buttons
                gap={gap}
                hidden={hidden}
                // Asked for and on its way.
                busy={loading && shown !== undefined}
                onExpand={onExpand}
              />
            </span>
          )}
          {gap.hunk && (
            <span className={nothing ? "px-3 whitespace-pre" : "pr-3 whitespace-pre"}>
              {hunkHeaderText(gap.hunk, bottom)}
            </span>
          )}
        </div>
      )}
      {below.length > 0 && <DiffRows lines={below} {...rows} />}
    </>
  );
}

function Buttons({
  gap,
  hidden,
  busy,
  onExpand,
}: {
  gap: Gap;
  /** How many lines are hidden; null when only the file says. */
  hidden: number | null;
  busy: boolean;
  onExpand: (direction: ExpandDirection) => void;
}) {
  const count = hidden === null ? "the lines" : `the ${plural(hidden, "hidden line")}`;
  // Few enough to show at once, when they sit between two hunks.
  if (gap.hunk && gap.hunkAbove && hidden !== null && hidden <= EXPAND_STEP) {
    return (
      <ExpandButton
        icon={ChevronsUpDown}
        label="Expand all"
        title={`Show ${count} between these changes`}
        busy={busy}
        onClick={() => onExpand("all")}
      />
    );
  }
  const some = hidden !== null && hidden <= EXPAND_STEP ? count : `${EXPAND_STEP} more lines`;
  return (
    <>
      {gap.hunkAbove && (
        <ExpandButton
          icon={ChevronsDown}
          label="Expand down"
          title={`Show ${some} below the change above`}
          busy={busy}
          onClick={() => onExpand("down")}
        />
      )}
      {gap.hunk && (
        <ExpandButton
          icon={ChevronsUp}
          label="Expand up"
          title={`Show ${some} above the change below`}
          busy={busy}
          onClick={() => onExpand("up")}
        />
      )}
    </>
  );
}

function ExpandButton({
  icon: Icon,
  label,
  title,
  busy,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      disabled={busy}
      className="grid size-6 cursor-pointer place-items-center rounded-[5px] text-muted-foreground hover:bg-info hover:text-white disabled:cursor-progress disabled:opacity-50 dark:hover:text-black"
      onClick={onClick}
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </button>
  );
}
