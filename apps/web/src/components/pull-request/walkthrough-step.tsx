// One step, or one supporting group, of the walkthrough with its slices.

import type { DiffLine } from "@sift/api-types";
import {
  ArrowDown,
  ChevronDown,
  ChevronRight,
  FileText,
  FlaskConicalOff,
  MessageSquare,
  Repeat2,
  Signpost,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import { ThreadOnLine } from "@/components/pull-request/comment";
import { LineComments } from "@/components/pull-request/comment-form";
import { DecisionOnLines } from "@/components/pull-request/decision-card";
import { DiffBox, DiffRows, type DiffLayout } from "@/components/pull-request/diff-lines";
import {
  AttentionLabel,
  LineCounts,
  StatusTag,
  ViewedCheckbox,
} from "@/components/pull-request/file-parts";
import { HEADER_LINE, STICKY_HEADER } from "@/components/pull-request/file-card";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { useStayInView } from "@/components/pull-request/jump";
import { StepLink } from "@/components/pull-request/step-link";
import { StepNumber } from "@/components/pull-request/walkthrough-outline";
import { WriteError } from "@/components/problem";
import { Button } from "@/components/ui/button";
import { useLineCommenting, useSelectedLines } from "@/lib/comments";
import { plural } from "@/lib/format";
import { baseName, type DiffChoice, type FilesTarget } from "@/lib/pr-view";
import { cn } from "@/lib/utils";
import {
  cardId,
  sliceId,
  stepId,
  type GroupView,
  type SliceView,
  type StepView,
} from "@/lib/walkthrough-view";

interface SliceContext {
  layout: DiffLayout;
  /** How many decision cards the walkthrough has. */
  cardTotal: number;
  onCard: (position: number) => void;
  params: PrParams;
  diff: DiffChoice;
  /** Whether comments can be made on this diff at all. */
  commentable: boolean;
  /** The pull request on GitHub. */
  base: string;
}

/** What every step gets. */
export interface StepContext extends SliceContext {
  openSlices: ReadonlyMap<string, boolean>;
  onOpenSlice: (key: string, open: boolean) => void;
  /** The place that the address names, and the slice it is in. */
  target: FilesTarget | null;
  targetKey: string | null;
}

const isStep = (step: StepView | GroupView): step is StepView => "from" in step;

const TAG =
  "inline-flex h-5 items-center gap-1 rounded-full border bg-background px-2 text-xs font-medium whitespace-nowrap text-muted-foreground [&_svg]:size-3";

export function StepCard({
  step,
  open,
  onOpen,
  viewed = false,
  onViewed,
  viewedError = null,
  openSlices,
  onOpenSlice,
  target,
  targetKey,
  ...shared
}: StepContext & {
  step: StepView | GroupView;
  open: boolean;
  onOpen: (id: string, open: boolean) => void;
  viewed?: boolean;
  /** Marks the step as viewed or unmarks it; absent when that is not possible. */
  onViewed?: (id: string, viewed: boolean) => void;
  /** Why the last change of the mark failed. */
  viewedError?: string | null;
}) {
  const id = stepId(step.id);
  const name = isStep(step) ? `step ${step.number}` : step.title;
  const [section, beforeClose] = useStayInView<HTMLElement>();
  const head = useRef<HTMLDivElement>(null);
  // The headers of the slices stay under the step's, however many rows that takes.
  useLayoutEffect(() => {
    const row = head.current;
    const box = section.current;
    if (!row || !box || typeof ResizeObserver === "undefined") return;
    const measure = () => box.style.setProperty("--step-head", `${row.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [section]);
  const untested = isStep(step) ? step.untested : null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {isStep(step) && step.from && (
        <Connector from={step.from} params={shared.params} diff={shared.diff} />
      )}
      <section
        ref={section}
        id={id}
        tabIndex={-1}
        aria-labelledby={`${id}-name`}
        data-step={step.id}
        // Clipped to its corners without becoming what the headers stick to.
        className="min-w-0 scroll-mt-3 overflow-clip rounded-lg border border-ring bg-card outline-none"
      >
        {/* Stays at the top of the window while the step is read: which step this is, and its Viewed mark. */}
        <div
          ref={head}
          data-step-head=""
          className="z-20 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 bg-muted py-2.5 pr-3 pl-2 min-[900px]:sticky min-[900px]:top-0"
        >
          <Toggle
            open={open}
            label={`${open ? "Collapse" : "Expand"} ${name}`}
            onClick={() => {
              if (open) beforeClose();
              onOpen(step.id, !open);
            }}
          />
          {isStep(step) && <StepNumber number={step.number} large />}
          <div className="flex min-w-0 flex-[999_1_min(300px,60%)] flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              id={`${id}-name`}
              className="m-0 text-base leading-[1.35] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]"
            >
              {step.title}
            </h3>
            {isStep(step) && step.layer !== null && <span className={TAG}>{step.layer}</span>}
          </div>
          <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <span className="text-[13px]">
              <AttentionLabel attention={step.attention} />
            </span>
            <LineCounts additions={step.additions} deletions={step.deletions} />
            {isStep(step) && (
              <ViewedCheckbox
                viewed={viewed}
                label={`Viewed step ${step.number}`}
                onChange={
                  onViewed &&
                  ((value) => {
                    // Ticking closes the step.
                    if (value) beforeClose();
                    onViewed(step.id, value);
                  })
                }
              />
            )}
          </div>
          {viewedError !== null && (
            <WriteError>The viewed mark was not changed. {viewedError}</WriteError>
          )}
        </div>
        {/* What to check, under the title and in line with it. It scrolls away with the lines. */}
        <div
          className={cn(
            "flex flex-col gap-1.5 bg-muted pr-3 pb-3",
            isStep(step) ? "pl-[82px]" : "pl-[46px]",
          )}
        >
          <p className="m-0 text-[13px] [overflow-wrap:anywhere]">{step.note}</p>
          {untested !== null && (
            <p className="m-0 flex items-start gap-1.5 text-[13px] text-warn">
              <FlaskConicalOff aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">Not tested:</span> {untested}
              </span>
            </p>
          )}
        </div>
        {open &&
          step.slices.map((slice) => (
            <SliceCard
              key={slice.key}
              slice={slice}
              inGroup={!isStep(step)}
              open={openSlices.get(slice.key) ?? slice.startsOpen}
              onOpen={onOpenSlice}
              target={targetKey === slice.key ? target : null}
              {...shared}
            />
          ))}
      </section>
    </div>
  );
}

/** How the code gets to this step. It names the step it comes from: most are not the one above. */
function Connector({
  from: { step, text, symbol },
  params,
  diff,
}: {
  from: NonNullable<StepView["from"]>;
  params: PrParams;
  diff: DiffChoice;
}) {
  return (
    <p
      data-connector=""
      className="m-0 flex items-start gap-2 pl-4 text-[13px] text-muted-foreground"
    >
      <ArrowDown aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {step && (
          <>
            From{" "}
            <StepLink
              params={params}
              diff={diff}
              id={step.id}
              title={step.title}
              className="font-medium text-info hover:underline"
            >
              step {step.number}
            </StepLink>
            :{" "}
          </>
        )}
        {text} <code className="rounded bg-muted px-1 py-px font-mono text-xs">{symbol}</code>
      </span>
    </p>
  );
}

function Toggle({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7"
      aria-expanded={open}
      aria-label={label}
      title={open ? "Collapse" : "Expand"}
      onClick={onClick}
    >
      <Chevron aria-hidden="true" />
    </Button>
  );
}

/** Drawn again only when something about this slice changes. */
const SliceCard = memo(function SliceCard({
  slice,
  inGroup,
  open,
  onOpen,
  layout,
  target,
  cardTotal,
  onCard,
  params,
  diff,
  commentable,
  base,
}: SliceContext & {
  slice: SliceView;
  /** In a supporting group, which is Skim/skip as a whole. */
  inGroup: boolean;
  open: boolean;
  onOpen: (key: string, open: boolean) => void;
  target: FilesTarget | null;
}) {
  const { path, linesText, lines, notes, shownIn, part, cardCount, threadCount } = slice;
  const id = sliceId(slice.key);
  const file = slice.fileView?.file;
  const name = baseName(path);
  const what = linesText === null ? path : `${linesText} of ${path}`;
  const commenting = useLineCommenting(path, commentable);
  const selected = useSelectedLines(file);
  const [section, beforeClose] = useStayInView<HTMLElement>();

  const below = (line: DiffLine) => (
    <>
      {slice.cards.get(line)?.map(({ view, position, elsewhere }) => (
        <DecisionOnLines
          key={view.decision.id}
          view={view}
          id={cardId(position)}
          elsewhere={elsewhere}
          within="walkthrough"
          params={params}
          diff={diff}
          onPrevious={position > 0 ? () => onCard(position - 1) : undefined}
          onNext={position < cardTotal - 1 ? () => onCard(position + 1) : undefined}
        />
      ))}
      {notes.threads.get(line)?.map((thread) => (
        <ThreadOnLine key={thread.id} thread={thread} base={base} />
      ))}
      <LineComments path={path} line={line} drafts={notes.drafts.get(line)} base={base} />
    </>
  );

  return (
    <section
      ref={section}
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-name`}
      data-slice={path}
      data-repeat={slice.repeat || undefined}
      className={cn(
        // A link to it leaves room for the step's header above its own, where that one is held.
        "min-w-0 scroll-mt-3 border-t outline-none min-[900px]:scroll-mt-[calc(var(--step-head,0px)+12px)]",
        slice.repeat && "border-l-4 border-l-ring",
      )}
    >
      {/* Under the step's header, where that one is held at the top of the window. */}
      <div
        data-slice-header=""
        className={cn(
          STICKY_HEADER,
          "min-h-[38px] gap-y-1 py-1 min-[900px]:top-(--step-head,0px)",
          slice.repeat ? "bg-card-header" : "bg-card",
          open && HEADER_LINE,
        )}
      >
        <Toggle
          open={open}
          label={`${open ? "Collapse" : "Expand"} ${what}`}
          onClick={() => {
            if (open) beforeClose();
            onOpen(slice.key, !open);
          }}
        />
        <div className="min-w-0 flex-[999_1_min(260px,60%)] py-0.5">
          <h4
            id={`${id}-name`}
            className="m-0 font-mono text-[12.5px] font-normal [overflow-wrap:anywhere]"
          >
            {file && file.oldPath !== null && file.oldPath !== path && (
              <span className="text-muted-foreground">
                {file.oldPath} <span aria-hidden="true">→</span>
                <span className="sr-only">to</span>{" "}
              </span>
            )}
            <span className="text-muted-foreground">{path.slice(0, -name.length)}</span>
            {name}
            {linesText !== null && <span className="text-muted-foreground"> {linesText}</span>}
          </h4>
          {slice.note !== null && (
            <p className="m-0 mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
              {slice.note}
            </p>
          )}
        </div>
        {!open && cardCount > 0 && (
          <Hidden icon={<Signpost />} text={plural(cardCount, "decision")} />
        )}
        {!open && threadCount > 0 && (
          <Hidden icon={<MessageSquare />} text={plural(threadCount, "review thread")} />
        )}
        {slice.repeat && (
          <span className={TAG}>
            <Repeat2 aria-hidden="true" />
            {shownIn ? (
              <StepLink
                params={params}
                diff={diff}
                id={shownIn.id}
                title={shownIn.title}
                className="hover:underline"
              >
                Shown in {shownIn.number === null ? shownIn.title : `step ${shownIn.number}`}
              </StepLink>
            ) : (
              "Repeat"
            )}
          </span>
        )}
        {slice.isTest && <span className={TAG}>Test</span>}
        {file && <StatusTag status={file.status} />}
        {part && (
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            Part {part.number} of {part.total}
          </span>
        )}
        {!inGroup && (
          <span className="text-xs">
            <AttentionLabel attention={slice.attention} />
          </span>
        )}
        {!slice.repeat && <LineCounts additions={slice.additions} deletions={slice.deletions} />}
        <Button variant="ghost" size="icon" className="size-7" asChild>
          <FilesLink
            params={params}
            target={{ path, line: null }}
            diff={diff}
            title={`Show ${name} in file order`}
          >
            <FileText aria-hidden="true" className="size-3.5" />
            <span className="sr-only">Show {name} in file order</span>
          </FilesLink>
        </Button>
      </div>
      {open && (
        <div className="border-t">
          {slice.noLines !== null ? (
            <p className="m-0 px-3 py-2 text-[13px] text-muted-foreground">{slice.noLines}</p>
          ) : (
            <DiffBox label={`Diff of ${what}`} layout={layout}>
              <DiffRows
                lines={lines}
                path={path}
                layout={layout}
                notes={notes}
                target={target}
                below={below}
                comments={commenting}
                selected={selected}
              />
            </DiffBox>
          )}
        </div>
      )}
    </section>
  );
});

/** What a closed slice has inside, so that nothing is missed. */
function Hidden({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-info [&_svg]:size-3">
      <span aria-hidden="true">{icon}</span>
      {text}
    </span>
  );
}
