import type { ProviderCheck } from "@sift/api-types";
import { CircleAlert, CircleCheck } from "lucide-react";

/** Installed, the version, signed in; or what is wrong and what to do. */
export function ProviderState({ label, check }: { label: string; check: ProviderCheck }) {
  if (check.ok) {
    return (
      <p className="m-0 flex items-start gap-2">
        <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
        <span>
          {label} {check.version} is installed and signed in
          {check.account ? ` (${check.account})` : ""}.
        </span>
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
