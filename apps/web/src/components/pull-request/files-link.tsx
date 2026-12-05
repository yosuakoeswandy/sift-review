import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { filesSearch } from "@/lib/pr-search";
import { filesHash, type DiffChoice, type FilesTarget } from "@/lib/pr-view";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Counts the links followed to a place in Files changed. */
    visit?: number;
  }
}

/** The pull request as its address has it. */
export interface PrParams {
  owner: string;
  repo: string;
  number: string;
}

/** A link to a file, or to a line of it, in Files changed. */
export function FilesLink({
  params,
  target,
  diff,
  keepView,
  replace,
  className,
  title,
  onClick,
  children,
}: {
  params: PrParams;
  target: FilesTarget;
  /** Which diff the target is in. */
  diff?: DiffChoice;
  /** Stay in the view of before, which can be the walkthrough. Otherwise in file order. */
  keepView?: boolean;
  /** Leaves no step for the browser's Back button. */
  replace?: boolean;
  className?: string;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Link
      to="/$owner/$repo/pull/$number"
      params={params}
      search={(current) => filesSearch(current, { diff, keepView })}
      hash={filesHash(target)}
      // Following the same link again goes to the place again.
      state={(current) => ({ visit: (current.visit ?? 0) + 1 })}
      // Files changed scrolls by itself, once the line is there.
      hashScrollIntoView={false}
      resetScroll={false}
      // Marked as current only at its own place, not all over Files changed.
      activeOptions={{ exact: true, includeHash: true }}
      replace={replace}
      className={className}
      title={title}
      onClick={onClick}
    >
      {children}
    </Link>
  );
}
