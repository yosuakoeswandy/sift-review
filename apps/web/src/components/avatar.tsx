import type { UserRef } from "@sift/api-types";
import { initials, personColor } from "@/lib/person";
import { cn } from "@/lib/utils";

/**
 * A person's initials. Not their GitHub picture: the page makes no request to
 * any host but Sift's own server.
 */
export function Avatar({
  user,
  label,
  className,
}: {
  user: UserRef;
  /** What it says; defaults to the login. */
  label?: string;
  className?: string;
}) {
  const text = label ?? user.login;
  return (
    <span
      role="img"
      aria-label={text}
      title={text}
      style={{ background: personColor(user.login) }}
      className={cn(
        "inline-grid size-[18px] shrink-0 place-items-center rounded-full text-[8.5px] leading-none font-semibold text-white",
        className,
      )}
    >
      {initials(user.login)}
    </span>
  );
}
