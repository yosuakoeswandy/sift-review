// Files changed, walkthrough: the diff in flows and steps, in reading order.
// Everything the agent wrote is rendered as text.

import type { PrDetail, PrDiff, ReviewThread, Triage } from "@sift/api-types";
import { useCallback, useMemo, useState } from "react";
import { Notice } from "@/components/problem";
import { ThreadList } from "@/components/pull-request/comment";
import { TARGET_LINE_ID, type DiffLayout } from "@/components/pull-request/diff-lines";
import { LineCounts } from "@/components/pull-request/file-parts";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { useArrival, useJump } from "@/components/pull-request/jump";
import { WalkthroughOutline } from "@/components/pull-request/walkthrough-outline";
import { StepCard, type StepContext } from "@/components/pull-request/walkthrough-step";
import { useShownDrafts } from "@/lib/comments";
import { fileViews, threadsElsewhere } from "@/lib/files-view";
import { plural } from "@/lib/format";
import type { Viewed } from "@/lib/review-writes";
import { parseFilesHash, parseStepHash, type DecisionView, type DiffChoice } from "@/lib/pr-view";
import {
  cardId,
  placeOf,
  sliceId,
  stepId,
  walkthroughView,
  type Coverage,
  type SliceView,
} from "@/lib/walkthrough-view";

const NO_THREADS: readonly ReviewThread[] = [];

export function Walkthrough({
  pr,
  params,
  diff,
  triage,
  isCurrent,
  decisions,
  steps: { viewed, setViewed, errors: viewedErrors },
  layout,
  outline,
}: {
  pr: PrDetail;
  params: PrParams;
  /** The diff that was triaged. */
  diff: PrDiff;
  triage: Triage;
  /** Whether that is the diff of the pull request's head. */
  isCurrent: boolean;
  decisions: readonly DecisionView[];
  /** The steps the person marked as viewed, and how to mark them. */
  steps: Viewed;
  layout: DiffLayout;
  outline: boolean;
}) {
  const threads = isCurrent ? pr.threads : NO_THREADS;
  const choice: DiffChoice = isCurrent ? "current" : "triaged";
  const drafts = useShownDrafts(pr, isCurrent);
  const files = useMemo(
    () => fileViews(diff, triage, decisions, threads, drafts),
    [diff, triage, decisions, threads, drafts],
  );
  const walk = useMemo(() => walkthroughView(triage, files, decisions), [triage, files, decisions]);
  const homeless = useMemo(
    () => [...(walk?.unplacedThreads ?? []), ...threadsElsewhere(diff, threads)],
    [walk, diff, threads],
  );
  const groups = useMemo(
    () =>
      new Map(
        walk &&
          [...walk.flows.flatMap((flow) => flow.steps), ...walk.supporting].map((one) => [
            one.id,
            one,
          ]),
      ),
    [walk],
  );
  const { owner, repo, number } = params;
  const stableParams = useMemo(() => ({ owner, repo, number }), [owner, repo, number]);

  const [openSteps, setOpenSteps] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [openSlices, setOpenSlices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const openStep = useCallback(
    (id: string, open: boolean) => setOpenSteps((current) => new Map(current).set(id, open)),
    [],
  );
  const openSlice = useCallback(
    (key: string, open: boolean) => setOpenSlices((current) => new Map(current).set(key, open)),
    [],
  );
  const reveal = useCallback(
    (slice: SliceView) => {
      openStep(slice.stepId, true);
      openSlice(slice.key, true);
    },
    [openStep, openSlice],
  );

  const jumpTo = useJump();
  const hash = useArrival((arrivedAt) => {
    const id = parseStepHash(arrivedAt);
    if (id !== null && groups.has(id)) {
      openStep(id, true);
      jumpTo({ ids: [stepId(id)], block: "start", focus: stepId(id) });
    }
    const named = parseFilesHash(arrivedAt);
    const place = walk && named && placeOf(walk, named);
    if (!place) return;
    reveal(place.slice);
    const slice = sliceId(place.slice.key);
    if (place.card !== null) {
      const card = cardId(place.card);
      jumpTo({ ids: [card], block: "center", focus: card });
    } else if (named.line) {
      jumpTo({ ids: [TARGET_LINE_ID, slice], block: "center", focus: slice });
    } else {
      jumpTo({ ids: [slice], block: "start", focus: slice });
    }
  });
  const target = useMemo(() => parseFilesHash(hash), [hash]);
  const targetKey = useMemo(
    () => (walk && target ? (placeOf(walk, target)?.slice.key ?? null) : null),
    [walk, target],
  );

  const goToCard = useCallback(
    (position: number) => {
      const place = walk?.cards[position];
      if (!place) return;
      reveal(place.slice);
      jumpTo({ ids: [cardId(position)], block: "center", focus: cardId(position) });
    },
    [walk, reveal, jumpTo],
  );

  /** Ticking closes the step and moves on to the next one not yet viewed; unticking opens it again. */
  const onViewed =
    setViewed &&
    ((id: string, value: boolean) => {
      setViewed(id, value);
      setOpenSteps((current) => {
        const next = new Map(current);
        // A viewed step is closed unless opened by hand.
        next.delete(id);
        return next;
      });
      if (!value || !walk) return;
      const order = walk.flows.flatMap((flow) => flow.steps.map((step) => step.id));
      const at = order.indexOf(id);
      const next = [...order.slice(at + 1), ...order.slice(0, at)].find(
        (other) => !viewed.has(other),
      );
      if (next === undefined) return;
      openStep(next, true);
      jumpTo({ ids: [stepId(next)], block: "start", focus: stepId(next) });
    });

  if (!walk) return null;
  const context: StepContext = {
    openSlices,
    onOpenSlice: openSlice,
    layout,
    target,
    targetKey,
    cardTotal: walk.cards.length,
    onCard: goToCard,
    params: stableParams,
    diff: choice,
    commentable: isCurrent,
    base: pr.url,
  };
  const toFile = (path: string) => (
    <FilesLink
      params={stableParams}
      target={{ path, line: null }}
      diff={choice}
      className="font-mono text-[12.5px] underline underline-offset-[3px] [overflow-wrap:anywhere]"
    >
      {path}
    </FilesLink>
  );

  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
      {outline && (
        <WalkthroughOutline walk={walk} viewed={viewed} params={stableParams} diff={choice} />
      )}
      <div className="flex min-w-0 flex-[999_1_min(560px,100%)] flex-col gap-10">
        <div className="flex flex-col gap-2 text-[13px] text-muted-foreground">
          <p className="m-0 [overflow-wrap:anywhere]">{walk.orderingNote}</p>
          <CoverageLine coverage={walk.coverage} toFile={toFile} />
          {walk.unplacedDecisions.length > 0 && (
            <Notice>
              {plural(walk.unplacedDecisions.length, "decision")} with a place that no step shows:{" "}
              {walk.unplacedDecisions.map((view) => view.number).join(", ")}. Files has every
              decision.
            </Notice>
          )}
          {target && targetKey === null && files.some((one) => one.file.path === target.path) && (
            <Notice>
              The walkthrough does not show the line that this address names. It is in{" "}
              <FilesLink
                params={stableParams}
                target={target}
                diff={choice}
                className="font-medium underline underline-offset-[3px]"
              >
                file order
              </FilesLink>
              .
            </Notice>
          )}
        </div>
        {walk.flows.map((flow) => (
          <section
            key={flow.id}
            aria-labelledby={`${stepId(flow.id)}-name`}
            data-flow={flow.id}
            className="flex flex-col gap-6"
          >
            <div className="flex flex-col gap-1 border-b-2 border-foreground pb-2.5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2
                  id={`${stepId(flow.id)}-name`}
                  className="m-0 text-xl font-semibold tracking-[-0.015em] [overflow-wrap:anywhere]"
                >
                  {flow.title}
                </h2>
                <span className="text-[13px] text-muted-foreground tabular-nums">
                  {plural(flow.steps.length, "step")}
                </span>
                <LineCounts additions={flow.additions} deletions={flow.deletions} />
              </div>
              <p className="m-0 text-muted-foreground [overflow-wrap:anywhere]">{flow.summary}</p>
            </div>
            {flow.steps.map((step) => (
              <StepCard
                key={step.id}
                step={step}
                open={openSteps.get(step.id) ?? !viewed.has(step.id)}
                onOpen={openStep}
                viewed={viewed.has(step.id)}
                onViewed={onViewed}
                viewedError={viewedErrors.get(step.id) ?? null}
                {...context}
              />
            ))}
          </section>
        ))}
        {walk.supporting.length > 0 && (
          <section aria-labelledby="walkthrough-supporting" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b-2 border-foreground pb-2.5">
              <h2
                id="walkthrough-supporting"
                className="m-0 text-xl font-semibold tracking-[-0.015em]"
              >
                Supporting changes
              </h2>
              <span className="text-[13px] text-muted-foreground tabular-nums">
                {plural(walk.supporting.length, "group")}
              </span>
            </div>
            {walk.supporting.map((group) => (
              <StepCard
                key={group.id}
                step={group}
                open={openSteps.get(group.id) ?? false}
                onOpen={openStep}
                {...context}
              />
            ))}
          </section>
        )}
        <ThreadList
          title="Threads on lines that the walkthrough does not show"
          threads={homeless}
          base={pr.url}
          params={stableParams}
        />
      </div>
    </div>
  );
}

/** Says that nothing was left out, or what was. */
function CoverageLine({
  coverage: { changed, placed, repeats, unplaced },
  toFile,
}: {
  coverage: Coverage;
  toFile: (path: string) => React.ReactNode;
}) {
  const again = repeats > 0 ? `, ${plural(repeats, "excerpt")} shown twice` : "";
  if (unplaced.length === 0) {
    return (
      <p data-coverage="complete" className="m-0 tabular-nums">
        {changed === 1
          ? `The only changed line placed${again}`
          : `All ${changed} changed lines placed${again}`}
      </p>
    );
  }
  const missing = changed - placed;
  return (
    <div data-coverage="incomplete">
      <Notice>
        {missing > 0
          ? `${missing} of ${plural(changed, "changed line")} not placed in the walkthrough`
          : `All ${changed} changed lines placed, but not every file`}
        {again}. Read in file order:{" "}
        {unplaced.map(({ path, lines }, index) => (
          <span key={path}>
            {index > 0 && ", "}
            {toFile(path)} {lines > 0 && `(${plural(lines, "line")})`}
          </span>
        ))}
      </Notice>
    </div>
  );
}
