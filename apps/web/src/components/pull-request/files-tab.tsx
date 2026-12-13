// Files changed: what is above the diff, and the view by file. The other view is walkthrough.tsx.

import { ATTENTION_LABELS, ATTENTION_LEVELS } from "@sift/schema";
import type { Attention, PrDetail, PrDiff, ReviewThread, Triage } from "@sift/api-types";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronsDownUp, Eye, EyeOff, FileText, PanelLeft, Route, Search } from "lucide-react";
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { Notice } from "@/components/problem";
import { ThreadList } from "@/components/pull-request/comment";
import { TARGET_LINE_ID, type DiffLayout } from "@/components/pull-request/diff-lines";
import { cardKey, decisionId, FileCard, fileId } from "@/components/pull-request/file-card";
import { AttentionLabel } from "@/components/pull-request/file-parts";
import { FileTree } from "@/components/pull-request/file-tree";
import type { PrParams } from "@/components/pull-request/files-link";
import { useArrival, useJump } from "@/components/pull-request/jump";
import { PendingReviewNotice, ReviewButton } from "@/components/pull-request/review-panel";
import { Walkthrough } from "@/components/pull-request/walkthrough";
import { Button } from "@/components/ui/button";
import { useCommentState, useComments, useShownDrafts } from "@/lib/comments";
import { cardOrder, fileStartsOpen, fileViews, threadsElsewhere } from "@/lib/files-view";
import { plural, shortSha } from "@/lib/format";
import { filesView, type FilesViewName } from "@/lib/pr-search";
import {
  answeredCount,
  attentionCounts,
  decisionViews,
  parseFilesHash,
  shownDiff,
  type DecisionView,
  type DiffNotice,
  type ShownDiff,
} from "@/lib/pr-view";
import {
  useDecisionAnswers,
  useViewedFiles,
  useViewedSteps,
  type Viewed,
} from "@/lib/review-writes";
import { cn } from "@/lib/utils";

const route = getRouteApi("/$owner/$repo/pull/$number");

const NO_DECISIONS: readonly DecisionView[] = [];
const NO_THREADS: readonly ReviewThread[] = [];
const NO_LEVELS: ReadonlySet<Attention> = new Set();

export function FilesTab({ pr, params }: { pr: PrDetail; params: PrParams }) {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const shown = shownDiff(pr, search.diff);
  const view = filesView(search, shown);
  const layout: DiffLayout = search.layout ?? "unified";
  const [treeOpen, setTreeOpen] = useState(true);
  const [filter, setFilter] = useState("");
  const treeLabel = `${treeOpen ? "Hide" : "Show"} the ${view === "files" ? "file tree" : "outline"}`;

  // Reading the pull request again keeps the parts that did not change, so
  // these stay the same objects and the files are not drawn again. Answers
  // reach the cards apart from them, so answering draws only the cards.
  const triage = pr.triage?.triage;
  const triagedDiff = pr.triage?.diff;
  const decisions = useMemo(
    () => (triage && triagedDiff ? decisionViews({ triage, diff: triagedDiff }) : NO_DECISIONS),
    [triage, triagedDiff],
  );
  const steps = useViewedSteps(pr);
  const files = useViewedFiles(pr);

  const setView = (next: FilesViewName) =>
    void navigate({ search: (current) => ({ ...current, view: next }), resetScroll: false });
  const setLayout = (next: DiffLayout) =>
    void navigate({
      search: ({ layout: _old, ...current }) => ({
        ...current,
        ...(next === "split" && { layout: next }),
      }),
      replace: true,
      resetScroll: false,
    });

  return (
    <div className="flex flex-col gap-4">
      <DiffNotices pr={pr} shown={shown} />
      {shown.diff && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              variant="outline"
              size="icon"
              aria-pressed={treeOpen}
              aria-label={treeLabel}
              title={treeLabel}
              onClick={() => setTreeOpen(!treeOpen)}
            >
              <PanelLeft aria-hidden="true" />
            </Button>
            <ViewSwitch view={view} unavailable={shown.walkthroughUnavailable} onChange={setView} />
            {view === "files" && <FilterInput value={filter} onChange={setFilter} />}
            <span className="flex-[999_1_0]" />
            <Switch label="Diff layout">
              {(["unified", "split"] as const).map((value) => (
                <SwitchButton key={value} on={layout === value} onClick={() => setLayout(value)}>
                  {value === "unified" ? "Unified" : "Split"}
                </SwitchButton>
              ))}
            </Switch>
            <Counts
              viewed={
                view === "walkthrough"
                  ? viewedStepsText(shown.triage, steps.viewed)
                  : viewedFilesText(shown.diff, files.viewed)
              }
              // Decisions are of the triaged diff.
              decisions={shown.triage ? decisions : NO_DECISIONS}
            />
            <ReviewButton pr={pr} params={params} />
          </div>
          {view === "walkthrough" && shown.triage ? (
            <Walkthrough
              pr={pr}
              params={params}
              diff={shown.diff}
              triage={shown.triage}
              isCurrent={shown.threads}
              decisions={decisions}
              steps={steps}
              layout={layout}
              outline={treeOpen}
            />
          ) : (
            <ByFile
              pr={pr}
              params={params}
              diff={shown.diff}
              shown={shown}
              decisions={shown.triage ? decisions : NO_DECISIONS}
              files={files}
              layout={layout}
              tree={treeOpen}
              filter={filter}
            />
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Above the list

function DiffNotices({ pr, shown }: { pr: PrDetail; shown: ShownDiff }) {
  const { notice, diff } = shown;
  const partial = diff?.partial;
  return (
    <>
      <MovingNotice pr={pr} />
      {shown.threads && (
        <PendingReviewNotice pr={pr} extra="Comments you add to the review here wait in Sift." />
      )}
      {notice && <ShownDiffNotice notice={notice} />}
      {!diff && notice?.kind !== "unavailable" && (
        <Notice>{pr.liveDiffError ?? "The diff is not available."}</Notice>
      )}
      {partial && (
        <Notice>
          GitHub does not send all of a pull request this large.
          {partial.omittedPaths.length > 0 &&
            ` ${plural(partial.omittedPaths.length, "file")} without lines.`}
          {partial.missingFiles > 0 && ` ${plural(partial.missingFiles, "file")} not listed.`}
        </Notice>
      )}
    </>
  );
}

/** While a comment is being moved: where it was, and how to stop. */
function MovingNotice({ pr }: { pr: PrDetail }) {
  const comments = useComments();
  const moving = useCommentState((state) => state.moving);
  const draft = pr.drafts.find((one) => one.id === moving);
  if (!comments || !draft) return null;
  return (
    <p
      role="status"
      className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-info/45 bg-card px-3 py-2 text-[13px]"
    >
      <span className="min-w-0 flex-[1_1_300px] [overflow-wrap:anywhere]">
        Press + beside the line your comment on{" "}
        <span className="font-mono text-xs">{draft.path}</span> belongs on now. It said: “
        {draft.body.length > 80 ? `${draft.body.slice(0, 80)}…` : draft.body}”
      </span>
      <Button
        variant="outline"
        size="sm"
        className="h-7"
        onClick={() => comments.actions.startMove(null)}
      >
        Stop moving
      </Button>
    </p>
  );
}

function ShownDiffNotice({ notice }: { notice: DiffNotice }) {
  const sha = (value: string) => <code className="font-mono">{shortSha(value)}</code>;
  switch (notice.kind) {
    case "unavailable":
      return <Notice>{notice.message}</Notice>;
    case "stale":
      return (
        <Notice>
          This is the current diff, at {sha(notice.headSha)}. Sift triaged an older commit,{" "}
          {sha(notice.triagedSha)}, so its notes are not shown here.{" "}
          <DiffLink diff="triaged">Show the diff at the triaged commit</DiffLink>
        </Notice>
      );
    case "not-current":
      return (
        <Notice>
          This is not the current code. It is the diff at {sha(notice.triagedSha)}, the commit that
          Sift triaged; the pull request is now at {sha(notice.headSha)}. Review threads are not
          shown here. <DiffLink diff="current">Show the current diff</DiffLink>
        </Notice>
      );
  }
}

function DiffLink({ diff, children }: { diff: "current" | "triaged"; children: ReactNode }) {
  return (
    <route.Link
      search={({ diff: _old, ...current }) => ({
        ...current,
        ...(diff === "triaged" && { diff }),
      })}
      className="font-medium underline underline-offset-[3px]"
    >
      {children}
    </route.Link>
  );
}

function Switch({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-muted p-0.5">
      {children}
    </div>
  );
}

function SwitchButton({
  on,
  children,
  ...props
}: { on: boolean; children: ReactNode } & Omit<React.ComponentProps<"button">, "className">) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className="inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-border [&_svg]:size-3.5"
      {...props}
    >
      {children}
    </button>
  );
}

function ViewSwitch({
  view,
  unavailable,
  onChange,
}: {
  view: FilesViewName;
  /** Why there is no walkthrough; null when there is one. */
  unavailable: string | null;
  onChange: (view: FilesViewName) => void;
}) {
  const id = useId();
  return (
    <Switch label="Organize changes">
      <SwitchButton
        on={view === "files"}
        title="Changes grouped by file, in path order"
        onClick={() => onChange("files")}
      >
        <FileText aria-hidden="true" />
        Files
      </SwitchButton>
      <SwitchButton
        on={view === "walkthrough"}
        disabled={unavailable !== null}
        title={unavailable ?? "Changes grouped by what they do, in reading order"}
        aria-describedby={unavailable === null ? undefined : id}
        onClick={() => onChange("walkthrough")}
      >
        <Route aria-hidden="true" />
        Walkthrough
      </SwitchButton>
      {unavailable !== null && (
        <span id={id} className="sr-only">
          {unavailable}
        </span>
      )}
    </Switch>
  );
}

function FilterInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative max-w-[300px] min-w-0 flex-[1_1_220px]">
      <Search aria-hidden="true" className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
      <input
        type="search"
        aria-label="Filter changed files"
        placeholder="Filter changed files"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 w-full rounded-md border border-input bg-background pr-3 pl-8 text-[13px]"
      />
    </div>
  );
}

function viewedFilesText(diff: PrDiff, viewed: ReadonlySet<string>): string {
  const count = diff.files.filter((file) => viewed.has(file.path)).length;
  return `${count} of ${plural(diff.files.length, "file")} viewed`;
}

function viewedStepsText(triage: Triage | null, viewed: ReadonlySet<string>): string {
  const steps = triage?.walkthrough?.flows.flatMap((flow) => flow.steps) ?? [];
  const count = steps.filter((step) => viewed.has(step.id)).length;
  return `${count} of ${plural(steps.length, "step")} viewed`;
}

function Counts({ viewed, decisions }: { viewed: string; decisions: readonly DecisionView[] }) {
  const { answers } = useDecisionAnswers();
  return (
    <span className="inline-flex flex-wrap gap-x-3 text-[13px] text-muted-foreground tabular-nums">
      <span>{viewed}</span>
      {decisions.length > 0 && (
        <span>
          {answeredCount(answers)} of {plural(decisions.length, "decision")} answered
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// The files

function ByFile({
  pr,
  params,
  diff,
  shown,
  decisions,
  files: { viewed, setViewed, errors: viewedErrors },
  layout,
  tree,
  filter,
}: {
  pr: PrDetail;
  params: PrParams;
  diff: PrDiff;
  shown: ShownDiff;
  decisions: readonly DecisionView[];
  files: Viewed;
  layout: DiffLayout;
  tree: boolean;
  filter: string;
}) {
  const { triage } = shown;
  const choice = shown.notice?.kind === "not-current" ? "triaged" : "current";
  const threads = shown.threads ? pr.threads : NO_THREADS;
  const drafts = useShownDrafts(pr, shown.threads);
  const views = useMemo(
    () => fileViews(diff, triage, decisions, threads, drafts),
    [diff, triage, decisions, threads, drafts],
  );
  const cards = useMemo(() => cardOrder(views), [views]);
  const cardPositions = useMemo(
    () => new Map(cards.map(({ path, decisionId: id }, index) => [cardKey(path, id), index])),
    [cards],
  );
  const indexes = useMemo(
    () => new Map(views.map(({ file }, index) => [file.path, index])),
    [views],
  );
  const elsewhere = useMemo(() => threadsElsewhere(diff, threads), [diff, threads]);
  const { owner, repo, number } = params;
  const stableParams = useMemo(() => ({ owner, repo, number }), [owner, repo, number]);

  const [openByHand, setOpenByHand] = useState<ReadonlyMap<string, boolean>>(new Map());
  const setOpen = useCallback(
    (path: string, open: boolean) => setOpenByHand((current) => new Map(current).set(path, open)),
    [],
  );
  const [skimCollapsed, setSkimCollapsed] = useState(false);
  // The attention levels whose files the person took out of the list and the tree.
  // Without a triage no file has a level, so none is hidden.
  const [hidden, setHiddenLevels] = useState(NO_LEVELS);
  const setLevelHidden = useCallback(
    (attention: Attention, hide: boolean) =>
      setHiddenLevels((current) => {
        if (current.has(attention) === hide) return current;
        const next = new Set(current);
        if (hide) next.add(attention);
        else next.delete(attention);
        return next;
      }),
    [],
  );
  // Going to a place in a hidden file shows its level again.
  const showLevelOf = useCallback(
    (index: number) => {
      const attention = views[index]?.attention;
      if (attention) setLevelHidden(attention, false);
    },
    [views, setLevelHidden],
  );
  const isShown = useCallback(
    (view: (typeof views)[number]) => view.attention === null || !hidden.has(view.attention),
    [hidden],
  );
  const shownViews = useMemo(
    () => (hidden.size === 0 ? views : views.filter(isShown)),
    [views, hidden, isShown],
  );
  // Ticking a file closes it, as on GitHub; unticking opens it again. GitHub
  // keeps the mark for the current head, so another commit's diff cannot set it.
  const onViewed = useMemo(
    () =>
      shown.threads && setViewed
        ? (path: string, value: boolean) => {
            setViewed(path, value);
            setOpenByHand((current) => {
              const next = new Map(current);
              if (value) next.delete(path);
              else next.set(path, true);
              return next;
            });
          }
        : undefined,
    [setViewed, shown.threads],
  );
  const collapseSkim = (collapse: boolean) => {
    const next = new Map(openByHand);
    for (const { file, attention } of views) {
      if (attention !== "skim-or-skip") continue;
      if (collapse) next.set(file.path, false);
      // As they were at the start: open, unless deleted, large or viewed.
      else next.delete(file.path);
    }
    setOpenByHand(next);
    setSkimCollapsed(collapse);
  };

  const jumpTo = useJump();
  const hash = useArrival((arrivedAt) => {
    const place = parseFilesHash(arrivedAt);
    const index = place && indexes.get(place.path);
    if (!place || index === null || index === undefined) return;
    showLevelOf(index);
    setOpen(place.path, true);
    const file = fileId(index);
    jumpTo({
      ids: place.line ? [TARGET_LINE_ID, file] : [file],
      block: place.line ? "center" : "start",
      focus: file,
    });
  });
  const target = useMemo(() => parseFilesHash(hash), [hash]);

  const goToCard = useCallback(
    (position: number) => {
      const card = cards[position];
      const index = card && indexes.get(card.path);
      if (card === undefined || index === undefined) return;
      showLevelOf(index);
      setOpen(card.path, true);
      const id = decisionId(index, card.decisionId);
      jumpTo({ ids: [id], block: "center", focus: id });
    },
    [cards, indexes, setOpen, jumpTo, showLevelOf],
  );

  return (
    <>
      {triage && (
        <AttentionBar
          counts={attentionCounts(triage)}
          hidden={hidden}
          onToggle={(attention) => setLevelHidden(attention, !hidden.has(attention))}
          skimCollapsed={skimCollapsed}
          onCollapseSkim={collapseSkim}
        />
      )}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        {tree && (
          <FileTree
            views={shownViews}
            filter={filter}
            viewed={viewed}
            params={stableParams}
            diff={choice}
          />
        )}
        <div className="flex min-w-0 flex-[999_1_min(560px,100%)] flex-col gap-4">
          {shownViews.length === 0 && views.length > 0 && (
            <p className="m-0 rounded-lg border bg-card px-3 py-2 text-[13px] text-muted-foreground">
              Every file is hidden. Press an attention level above to show its files again.
            </p>
          )}
          {views.map((view, index) =>
            !isShown(view) ? null : (
              <FileCard
                key={view.file.path}
                view={view}
                index={index}
                open={
                  openByHand.get(view.file.path) ??
                  (fileStartsOpen(view.file) && !viewed.has(view.file.path))
                }
                onOpen={setOpen}
                layout={layout}
                target={target?.path === view.file.path ? target : null}
                viewed={viewed.has(view.file.path)}
                onViewed={onViewed}
                viewedError={viewedErrors.get(view.file.path) ?? null}
                cards={cardPositions}
                onCard={goToCard}
                params={stableParams}
                diff={choice}
                headSha={diff.headSha}
                commentable={shown.threads}
                base={pr.url}
              />
            ),
          )}
          <ThreadList
            title="Threads on files that are not in this diff"
            threads={elsewhere}
            base={pr.url}
            params={stableParams}
          />
        </div>
      </div>
    </>
  );
}

function AttentionBar({
  counts,
  hidden,
  onToggle,
  skimCollapsed,
  onCollapseSkim,
}: {
  counts: Record<Attention, number>;
  /** The levels whose files are not shown. */
  hidden: ReadonlySet<Attention>;
  onToggle: (attention: Attention) => void;
  skimCollapsed: boolean;
  onCollapseSkim: (collapse: boolean) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Files by attention"
      className="flex flex-wrap items-center gap-2 text-[13px]"
    >
      <span className="text-muted-foreground">Attention</span>
      {ATTENTION_LEVELS.map((attention) => {
        const label = ATTENTION_LABELS[attention];
        const count = counts[attention];
        const shown = !hidden.has(attention);
        const Icon = shown ? Eye : EyeOff;
        return (
          <button
            key={attention}
            type="button"
            disabled={count === 0}
            aria-pressed={shown}
            aria-label={`${label}: ${plural(count, "file")}${count > 0 ? (shown ? ", shown" : ", hidden") : ""}`}
            title={
              count === 0 ? `No ${label} files` : `${shown ? "Hide" : "Show"} the ${label} files`
            }
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border bg-background pr-2 pl-1 hover:bg-muted disabled:cursor-default disabled:opacity-60",
              !shown && "border-dashed text-muted-foreground",
            )}
            onClick={() => onToggle(attention)}
          >
            <span className={cn(!shown && "line-through opacity-60")}>
              <AttentionLabel attention={attention} />
            </span>
            <span className="font-semibold tabular-nums">{count}</span>
            {count > 0 && <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />}
          </button>
        );
      })}
      <span className="flex-[999_1_0]" />
      <button
        type="button"
        aria-pressed={skimCollapsed}
        disabled={counts["skim-or-skip"] === 0 || hidden.has("skim-or-skip")}
        className={cn(
          "inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-[12.5px] font-medium hover:bg-muted disabled:cursor-default disabled:opacity-60",
          skimCollapsed && "border-ring bg-muted",
        )}
        onClick={() => onCollapseSkim(!skimCollapsed)}
      >
        <ChevronsDownUp aria-hidden="true" className="size-3.5" />
        Collapse skim/skip
      </button>
    </div>
  );
}
