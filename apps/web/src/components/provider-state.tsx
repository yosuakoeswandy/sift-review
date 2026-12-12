import type { ProviderCheck } from "@sift/api-types";
import { CircleAlert, CircleCheck } from "lucide-react";

/**
 * Installed, the version, signed in; or what is wrong and what to do. Without
 * an agent tool (`tool` false) there is nothing installed: the API takes the key.
 */
export function ProviderState({
  label,
  check,
  tool = true,
}: {
  label: string;
  check: ProviderCheck;
  tool?: boolean;
}) {
  if (check.ok) {
    return (
      <p className="m-0 flex items-start gap-2">
        <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
        {tool ? (
          <span>
            {label} {check.version} is installed and signed in
            {check.account ? ` (${check.account})` : ""}.
          </span>
        ) : (
          <span>
            The Anthropic API accepts the key
            {check.version ? `. Sift calls it with ${check.version}` : ""}.
          </span>
        )}
      </p>
    );
  }
  return (
    <div className="flex items-start gap-2">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-bad" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="m-0 [overflow-wrap:anywhere]">{check.message}</p>
        {check.toolMessage && (
          <pre className="m-0 rounded bg-muted px-2 py-1.5 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {check.toolMessage}
          </pre>
        )}
      </div>
    </div>
  );
}
