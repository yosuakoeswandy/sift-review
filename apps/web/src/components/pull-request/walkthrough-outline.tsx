// The flows and steps of the walkthrough, beside the diff.

import { Check, Signpost } from "lucide-react";
import { memo } from "react";
import { AttentionLabel } from "@/components/pull-request/file-parts";
import type { PrParams } from "@/components/pull-request/files-link";
import { StepLink } from "@/components/pull-request/step-link";
import { plural } from "@/lib/format";
import type { DiffChoice } from "@/lib/pr-view";
import { cn } from "@/lib/utils";
import type { GroupView, StepView, WalkthroughView } from "@/lib/walkthrough-view";

export const WalkthroughOutline = memo(function WalkthroughOutline({
  walk,
  viewed,
  params,
  diff,
}: {
  walk: WalkthroughView;
  viewed: ReadonlySet<string>;
  params: PrParams;
  diff: DiffChoice;
}) {
  const shared = { params, diff };
  return (
    <nav
      aria-label="Walkthrough outline"
      className="flex max-h-80 min-w-0 flex-[1_1_240px] flex-col gap-3.5 overflow-y-auto min-[900px]:sticky min-[900px]:top-3 min-[900px]:max-h-[calc(100dvh-24px)] min-[900px]:max-w-[300px]"
    >
      {walk.flows.map((flow) => (
        <Section key={flow.id} title={flow.title}>
          {flow.steps.map((step) => (
            <Row key={step.id} step={step} viewed={viewed.has(step.id)} {...shared} />
          ))}
        </Section>
      ))}
      {walk.supporting.length > 0 && (
        <Section title="Supporting changes">
          {walk.supporting.map((group) => (
            <Row key={group.id} step={group} viewed={false} {...shared} />
          ))}
        </Section>
      )}
    </nav>
  );
});

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="m-0 px-2 py-0.5 text-xs font-semibold text-muted-foreground [overflow-wrap:anywhere]">
        {title}
      </p>
      <ul className="m-0 flex list-none flex-col gap-px p-0">{children}</ul>
    </div>
  );
}

function Row({
  step,
  viewed,
  params,
  diff,
}: {
  step: StepView | GroupView;
  viewed: boolean;
  params: PrParams;
  diff: DiffChoice;
}) {
  const decisions = "decisions" in step ? step.decisions : 0;
  return (
    <li>
      <StepLink
        params={params}
        diff={diff}
        id={step.id}
        replace
        className="flex items-start gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted"
      >
        {step.number !== null && <StepNumber number={step.number} />}
        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <span className={cn("[overflow-wrap:anywhere]", viewed && "text-muted-foreground")}>
            {step.title}
          </span>
          <span className="flex flex-wrap items-center gap-x-2.5 text-xs">
            <span className="-ml-1">
              <AttentionLabel attention={step.attention} />
            </span>
            {decisions > 0 && (
              <span className="inline-flex items-center gap-1 font-semibold text-info">
                <Signpost aria-hidden="true" className="size-3" />
                <span aria-hidden="true">{decisions}</span>
                <span className="sr-only">{plural(decisions, "decision")}</span>
              </span>
            )}
            {viewed && (
              <span className="inline-flex items-center gap-1 text-ok">
                <Check aria-hidden="true" className="size-3" />
                Viewed
              </span>
            )}
          </span>
        </span>
      </StepLink>
    </li>
  );
}

export function StepNumber({ number, large = false }: { number: number; large?: boolean }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-full border font-semibold tabular-nums",
        large
          ? "h-[26px] min-w-[26px] border-primary bg-primary text-[13px] text-primary-foreground"
          : "h-[22px] min-w-[22px] text-xs text-muted-foreground",
      )}
    >
      <span className="sr-only">Step </span>
      {number}
    </span>
  );
}
