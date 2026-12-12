// What the tier popover says beyond the headline. Agent-written; plain text.

import type { PrDetail, TriageState } from "@sift/api-types";
import { ArrowDown, ArrowUp } from "lucide-react";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import {
  TriageButton,
  useTriageActions,
  useTriageDisabled,
} from "@/components/pull-request/triage-control";
import { relativeTime } from "@/lib/format";
import { shownDiff } from "@/lib/pr-view";
import { PROVIDER_LABELS, triageAction } from "@/lib/triage-run";

export function TierDetails({
  pr,
  params,
  state,
}: {
  pr: PrDetail;
  params: PrParams;
  state: TriageState;
}) {
  if (!pr.triage) return null;
  const { reasons, sensitiveAreas } = pr.triage.triage.risk;
  const files = new Set(shownDiff(pr).diff?.files.map((file) => file.path));
  return (
    <>
      <ul aria-label="Reasons" className="m-0 mt-2.5 flex list-none flex-col gap-2 p-0">
        {reasons.map((reason, index) => {
          const raises = reason.direction === "raises";
          const Arrow = raises ? ArrowUp : ArrowDown;
          return (
            <li key={index} className="flex items-start gap-2">
              <Arrow
                aria-hidden="true"
                className={`mt-0.5 size-3.5 shrink-0 ${raises ? "text-bad" : "text-ok"}`}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="sr-only">{raises ? "raises" : "lowers"}: </span>
                {reason.text}
                {reason.paths?.map((path) => (
                  <span key={path} className="block font-mono text-xs">
                    {files.has(path) ? (
                      <FilesLink
                        params={params}
                        target={{ path, line: null }}
                        className="text-info hover:underline"
                      >
                        {path}
                      </FilesLink>
                    ) : (
                      <span className="text-muted-foreground">{path}</span>
                    )}
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
      {sensitiveAreas.length > 0 && (
        <ul
          aria-label="Sensitive areas"
          className="m-0 mt-2.5 flex list-none flex-wrap gap-1.5 p-0"
        >
          {sensitiveAreas.map((area) => (
            <li
              key={area}
              className="rounded border px-1.5 py-px text-xs text-muted-foreground [overflow-wrap:anywhere]"
            >
              {area}
            </li>
          ))}
        </ul>
      )}
      <MadeBy pr={pr} state={state} />
    </>
  );
}

/** Who made the triage and when, and a button to make it again. */
function MadeBy({ pr, state }: { pr: PrDetail; state: TriageState }) {
  const disabled = useTriageDisabled();
  const actions = useTriageActions(pr);
  if (!pr.triage) return null;
  const { provider, model, effort, createdAt } = pr.triage;
  const who = [provider && PROVIDER_LABELS[provider], model, effort && `${effort} effort`]
    .filter(Boolean)
    .join(", ");
  const again = !disabled && triageAction(state) === "again";
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t pt-2.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        Made by {who || "an unknown agent"},{" "}
        <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>
          {relativeTime(createdAt)}
        </time>
      </span>
      {again && <TriageButton action="again" busy={actions.busy} onClick={actions.ask} />}
      {actions.error && (
        <span role="alert" className="basis-full text-bad">
          {actions.error}
        </span>
      )}
    </div>
  );
}
