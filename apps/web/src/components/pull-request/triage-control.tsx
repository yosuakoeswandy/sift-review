// Starting, following and cancelling a pull request's triage run, beside its tier.

import type { PrDetail, TriageRun, TriageState } from "@sift/api-types";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LoaderCircle, Play, RotateCcw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { settingsQuery, useSetTriageState } from "@/lib/queries";
import { phaseText, queuePosition, runElapsed, triageAction } from "@/lib/triage-run";
import { cn } from "@/lib/utils";

/** The current time, every second. */
export function useTicking(on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** Why runs cannot be started here, such as sample data; null when they can. */
export function useTriageDisabled(): string | null {
  const { data } = useQuery(settingsQuery);
  return data?.triageDisabled ?? null;
}

/** Ask for a run, or cancel one, and show the answer on the page at once. */
export function useTriageActions(pr: PrDetail) {
  const setState = useSetTriageState(pr);
  const ask = useMutation({
    mutationFn: () => api.askTriage(pr.repo, pr.number),
    onSuccess: setState,
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelTriage(pr.repo, pr.number),
    onSuccess: setState,
  });
  const error = ask.error ?? cancel.error;
  return {
    ask: () => {
      cancel.reset();
      ask.mutate();
    },
    cancel: () => {
      ask.reset();
      cancel.mutate();
    },
    busy: ask.isPending || cancel.isPending,
    error: error ? error.message : null,
  };
}

/**
 * The phase of an active run and how long it has taken.
 * @param besidePill the "Analyzing" pill is next to it, so that phase is not named again
 */
export function RunProgress({
  run,
  className,
  besidePill = false,
}: {
  run: TriageRun;
  className?: string;
  besidePill?: boolean;
}) {
  const now = useTicking();
  const position = queuePosition(run);
  const quiet = besidePill && run.progress?.phase === "analysing";
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 text-[13px] tabular-nums", className)}
      title={position ?? undefined}
    >
      {!quiet && <LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />}
      <span>
        {quiet ? `for ${runElapsed(run, now)}` : `${phaseText(run)} · ${runElapsed(run, now)}`}
      </span>
    </span>
  );
}

const LABELS = {
  start: { text: "Triage this pull request", Icon: Play },
  retry: { text: "Try again", Icon: RotateCcw },
  again: { text: "Run again", Icon: RotateCcw },
} as const;

/**
 * Beside the tier in the page's header: the active run with Cancel, or the
 * button that starts one. "Run again" of a triaged head is in the tier's popover.
 */
export function TriageControl({ pr, state }: { pr: PrDetail; state: TriageState }) {
  const disabled = useTriageDisabled();
  const actions = useTriageActions(pr);
  const run = state.activeRun;
  const action = triageAction(state);
  if (!run && (disabled || action === null || action === "again")) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {run ? (
        <>
          <RunProgress run={run} besidePill={!state.summary} />
          {!disabled && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              aria-label="Cancel the triage run"
              disabled={actions.busy}
              onClick={actions.cancel}
            >
              <X aria-hidden="true" className="size-3.5" />
              Cancel
            </Button>
          )}
        </>
      ) : (
        action && <TriageButton action={action} busy={actions.busy} onClick={actions.ask} />
      )}
      {actions.error && (
        <span role="alert" className="text-[13px] text-bad">
          {actions.error}
        </span>
      )}
    </span>
  );
}

export function TriageButton({
  action,
  busy,
  onClick,
}: {
  action: "start" | "retry" | "again";
  busy: boolean;
  onClick: () => void;
}) {
  const { text, Icon } = LABELS[action];
  return (
    <Button variant="outline" size="sm" className="h-7 px-2.5" disabled={busy} onClick={onClick}>
      <Icon aria-hidden="true" className="size-3.5" />
      {text}
    </Button>
  );
}
