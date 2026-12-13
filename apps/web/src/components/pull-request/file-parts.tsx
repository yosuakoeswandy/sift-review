// Pieces of a file's presentation that the tree, the file cards and the toolbar share.

import type { Attention, DiffFile } from "@sift/api-types";
import { ATTENTION_LABELS } from "@sift/schema";
import { NOT_YET } from "@/components/pull-request/not-yet";
import { cn } from "@/lib/utils";

/**
 * The header of a file or of a walkthrough slice: it stays at the top of the
 * window while its lines scroll under it, so it is opaque and above them.
 */
export const STICKY_HEADER = "sticky top-0 z-10 flex flex-wrap items-center gap-x-2 pr-3 pl-2";
/** The line under an open header. It lies on the top border of what follows, and shows when that has scrolled away. */
export const HEADER_LINE = "shadow-[0_1px_0_var(--border)]";

const TINTS: Record<Attention, string> = {
  "must-read": "bg-bad-bg",
  "worth-a-look": "bg-warn-bg",
  "skim-or-skip": "text-muted-foreground",
};

/** A name in the tint of its attention level. The level is also in words, for those who do not see it. */
export function AttentionName({
  name,
  attention,
  title,
}: {
  name: string;
  attention: Attention | null;
  title?: string;
}) {
  if (!attention) return <span title={title}>{name}</span>;
  const label = ATTENTION_LABELS[attention];
  return (
    <>
      <span
        data-attention={attention}
        title={title ?? label}
        className={cn("rounded box-decoration-clone px-1 py-px", TINTS[attention])}
      >
        {name}
      </span>
      <span className="sr-only">, {label}</span>
    </>
  );
}

/** "Must read", in its tint. */
export function AttentionLabel({ attention }: { attention: Attention }) {
  return (
    <span className={cn("rounded px-1 py-px", TINTS[attention])}>
      {ATTENTION_LABELS[attention]}
    </span>
  );
}

const STATUSES: Record<DiffFile["status"], { label: string; mark: string; color: string }> = {
  added: { label: "Added", mark: "+", color: "text-ok" },
  deleted: { label: "Deleted", mark: "−", color: "text-bad" },
  modified: { label: "Modified", mark: "•", color: "text-warn" },
  renamed: { label: "Renamed", mark: "→", color: "text-muted-foreground" },
  copied: { label: "Copied", mark: "→", color: "text-muted-foreground" },
};

export function StatusMark({ status }: { status: DiffFile["status"] }) {
  const { label, mark, color } = STATUSES[status];
  return (
    <span
      title={label}
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded border border-current text-[10px] leading-none font-semibold",
        color,
      )}
    >
      <span aria-hidden="true">{mark}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Says so when a file was not simply modified. */
export function StatusTag({ status }: { status: DiffFile["status"] }) {
  if (status === "modified") return null;
  const { label, color } = STATUSES[status];
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full border px-2 font-sans text-xs font-medium",
        color,
      )}
    >
      {label}
    </span>
  );
}

export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex gap-1.5 font-mono text-xs font-medium">
      <span className="text-ok">+{additions}</span>
      <span className="text-bad">−{deletions}</span>
    </span>
  );
}

/** Ticks a file or a step as viewed. Without a handler it only shows whether it is. */
export function ViewedCheckbox({
  viewed,
  label,
  onChange,
  unavailable = NOT_YET,
}: {
  viewed: boolean;
  /** Names what it ticks, for those who do not see where it is. */
  label: string;
  onChange?: (viewed: boolean) => void;
  /** Why it cannot be changed, said when there is no handler. */
  unavailable?: string;
}) {
  return (
    <label
      title={onChange ? undefined : unavailable}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-[13px]",
        onChange ? "cursor-pointer" : "cursor-not-allowed text-muted-foreground",
      )}
    >
      <input
        type="checkbox"
        aria-label={label}
        checked={viewed}
        disabled={!onChange}
        onChange={(event) => onChange?.(event.target.checked)}
        className="m-0 size-3.5 accent-primary"
      />
      <span aria-hidden="true">Viewed</span>
    </label>
  );
}
