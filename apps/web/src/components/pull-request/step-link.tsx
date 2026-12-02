import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { PrParams } from "@/components/pull-request/files-link";
import { filesSearch } from "@/lib/pr-search";
import { stepHash, type DiffChoice } from "@/lib/pr-view";

/** A link to a step, or to a supporting group, of the walkthrough. */
export function StepLink({
  params,
  diff,
  id,
  replace,
  className,
  title,
  children,
}: {
  params: PrParams;
  diff: DiffChoice;
  id: string;
  /** Leaves no step for the browser's Back button. */
  replace?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to="/$owner/$repo/pull/$number"
      params={params}
      search={(current) => filesSearch(current, { diff, keepView: true })}
      hash={stepHash(id)}
      // As FilesLink: following it again goes there again, and the page scrolls by itself.
      state={(current) => ({ visit: (current.visit ?? 0) + 1 })}
      hashScrollIntoView={false}
      resetScroll={false}
      activeOptions={{ exact: true, includeHash: true }}
      replace={replace}
      className={className}
      title={title}
    >
      {children}
    </Link>
  );
}
