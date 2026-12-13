// What the person changes while reviewing: answers to decisions, viewed
// steps and viewed files. Each change shows at once; when the server refuses
// it, the change goes back and the reason is kept next to its control.

import type { DecisionAnswer, DecisionResponse, PrDetail, ReviewThread } from "@sift/api-types";
import { notifyManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Comments } from "@/lib/comments";
import { answerViews, isAuthor, type AnswerView } from "@/lib/pr-view";
import { inboxQuery, pullRequestKey } from "@/lib/queries";

interface Writes<T> {
  /** The value each key is being changed to. */
  pending: ReadonlyMap<string, T>;
  /** Why the last change of a key failed. */
  errors: ReadonlyMap<string, string>;
  /** Change one key. Ignored while a change of the same key is on its way. */
  run: (key: string, value: T, write: () => Promise<void>) => void;
}

/** The map without one key; the same map when it does not have it. */
export const without = <K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> => {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
};

function useWrites<T>(): Writes<T> {
  const [pending, setPending] = useState<ReadonlyMap<string, T>>(new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  // Read when a control is used, before the state above is drawn.
  const busy = useRef(new Set<string>());
  // Writes go one at a time: each answers with the whole list, which must
  // include every write before it.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const run = useCallback((key: string, value: T, write: () => Promise<void>) => {
    if (busy.current.has(key)) return;
    busy.current.add(key);
    setPending((current) => new Map(current).set(key, value));
    setErrors((current) => without(current, key));
    const done = queue.current.then(write);
    queue.current = done.catch(() => undefined);
    done
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : "Something went wrong.";
        setErrors((current) => new Map(current).set(key, reason));
      })
      .finally(() => {
        busy.current.delete(key);
        setPending((current) => without(current, key));
      });
  }, []);
  return { pending, errors, run };
}

/**
 * Put the server's answer into the page's data, past any read that would bring
 * back the old one. Done once the page has been told: until then it still draws
 * the data of before, and a pending value dropped earlier would show that for a moment.
 */
export async function replacePage(
  queryClient: QueryClient,
  pr: Pick<PrDetail, "repo" | "number">,
  update: (old: PrDetail) => PrDetail,
): Promise<void> {
  const queryKey = pullRequestKey(pr.repo.owner, pr.repo.name, pr.number);
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<PrDetail>(queryKey, (old) => (old ? update(old) : old));
  // The page hears of new data in a later task; this one is queued behind it.
  await new Promise<void>((resolve) => notifyManager.schedule(resolve));
}

// ---------------------------------------------------------------------------
// Decision answers

/** What the person can do with one decision. A missing handler leaves its control disabled. */
export interface DecisionHandlers {
  onAgree?: () => void;
  /** Opens the form of a thread on the decision, or withdraws a "discuss" answer. */
  onDiscuss?: () => void;
  /** Why Discuss cannot be used; set when `onDiscuss` is missing for a reason. */
  discussUnavailable?: string;
}

/** Everything a decision card needs to show and change the person's answer. */
export interface DecisionAnswering {
  answers: ReadonlyMap<string, AnswerView>;
  handlersFor: (decisionId: string) => DecisionHandlers;
  /** Why the last change failed; null when it did not. */
  errorOf: (decisionId: string) => string | null;
  /** True while a change is on its way. */
  busy: (decisionId: string) => boolean;
  /** The review thread that a "discuss" answer opened, when the page has it. */
  threadOf: (threadId: string | null) => ReviewThread | null;
}

const NO_ANSWERS: DecisionAnswering = {
  answers: new Map(),
  handlersFor: () => ({}),
  errorOf: () => null,
  busy: () => false,
  threadOf: () => null,
};

/** The answers of the page's triage, for every decision card on the page. */
export const DecisionAnswers = createContext<DecisionAnswering>(NO_ANSWERS);

export const useDecisionAnswers = () => useContext(DecisionAnswers);

/** Why Discuss is not possible on a triage of an older commit than the head. */
export const DISCUSS_STALE =
  "This decision's lines are of an older commit, so a thread on them could land on the wrong " +
  "lines. Comment on the current diff instead.";

/**
 * The person's answers to the shown triage's decisions, and how to change them.
 * @param viewer the login of the person running Sift; null while it is not known
 * @param comments the page's comments, which Discuss opens a form of; null where nothing can be sent
 */
export function useDecisionAnswering(
  pr: PrDetail,
  viewer: string | null,
  comments: Comments | null,
): DecisionAnswering {
  const queryClient = useQueryClient();
  const { triage: prTriage, author } = pr;
  const writes = useWrites<DecisionResponse | null>();
  const role = isAuthor({ author }, viewer) ? "author" : "reviewer";

  const responses = useMemo(() => {
    const stored = prTriage?.responses ?? [];
    if (writes.pending.size === 0) return stored;
    const changing = (response: DecisionResponse) =>
      writes.pending.has(response.decisionId) && response.role === role;
    const shown = stored.filter((response) => !changing(response));
    for (const response of writes.pending.values()) if (response) shown.push(response);
    return shown;
  }, [prTriage, writes.pending, role]);

  const answers = useMemo(
    () => answerViews({ triage: prTriage, author }, viewer, responses),
    [prTriage, author, viewer, responses],
  );

  const { run, errors, pending } = writes;
  const { repo, number, threads, head } = pr;
  const handlersFor = useCallback(
    (decisionId: string): DecisionHandlers => {
      const answer = answers.get(decisionId);
      // Nothing to answer for the author of the pull request, who does not review it.
      if (!prTriage || viewer === null || !answer?.reviewer) return {};
      const triageId = prTriage.id;
      const send = (value: DecisionAnswer | null) =>
        run(
          decisionId,
          value && {
            decisionId,
            role,
            answer: value,
            headSha: prTriage.diff.headSha,
            githubThreadId: null,
            userLogin: viewer,
            answeredAt: new Date().toISOString(),
          },
          async () => {
            const stored = await api.setDecisionResponse(repo, number, triageId, decisionId, {
              role,
              answer: value,
            });
            await replacePage(queryClient, { repo, number }, (old) =>
              old.triage?.id === triageId
                ? { ...old, triage: { ...old.triage, responses: stored.responses } }
                : old,
            );
            // The inbox counts answers too.
            void queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
          },
        );
      // Pressing the chosen answer again withdraws it.
      const chosen = answer.reviewer?.response?.answer;
      const decision = prTriage.triage.decisions.find((one) => one.id === decisionId);
      const discussUnavailable =
        prTriage.diff.headSha !== head.sha
          ? DISCUSS_STALE
          : (comments?.limits.pending ?? undefined);
      const onAgree = () => send(chosen === "agree" ? null : "agree");
      if (chosen === "discuss") return { onAgree, onDiscuss: () => send(null) };
      if (!comments || !decision || discussUnavailable !== undefined) {
        return { onAgree, discussUnavailable };
      }
      const quoted = `> ${decision.title}\n\n`;
      return {
        onAgree,
        onDiscuss: () => comments.actions.open({ kind: "discuss", decisionId }, quoted),
      };
    },
    [answers, prTriage, viewer, role, run, repo, number, queryClient, comments, head.sha],
  );

  return useMemo(
    () => ({
      answers,
      handlersFor,
      errorOf: (decisionId: string) => errors.get(decisionId) ?? null,
      busy: (decisionId: string) => pending.has(decisionId),
      threadOf: (threadId: string | null) =>
        threadId === null ? null : (threads.find((one) => one.id === threadId) ?? null),
    }),
    [answers, handlersFor, errors, pending, threads],
  );
}

// ---------------------------------------------------------------------------
// Viewed steps and files

export interface Viewed {
  /** What is viewed, with changes on their way counted as made. */
  viewed: ReadonlySet<string>;
  /** Absent when nothing can be marked. */
  setViewed?: (key: string, viewed: boolean) => void;
  errors: ReadonlyMap<string, string>;
}

function withPending(
  stored: readonly string[] | undefined,
  pending: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const viewed = new Set(stored);
  for (const [key, value] of pending) {
    if (value) viewed.add(key);
    else viewed.delete(key);
  }
  return viewed;
}

/** The walkthrough steps of the shown triage that the person marked as viewed. Stored in Sift. */
export function useViewedSteps(pr: PrDetail): Viewed {
  const queryClient = useQueryClient();
  const { pending, errors, run } = useWrites<boolean>();
  const stored = pr.triage?.viewedSteps;
  const triageId = pr.triage?.id;
  const { repo, number } = pr;
  const viewed = useMemo(() => withPending(stored, pending), [stored, pending]);
  const setViewed = useCallback(
    (stepId: string, value: boolean) => {
      if (triageId === undefined) return;
      run(stepId, value, async () => {
        const { viewedSteps } = await api.setStepViewed(repo, number, triageId, stepId, value);
        await replacePage(queryClient, { repo, number }, (old) =>
          old.triage?.id === triageId ? { ...old, triage: { ...old.triage, viewedSteps } } : old,
        );
      });
    },
    [run, repo, number, triageId, queryClient],
  );
  return { viewed, setViewed: triageId === undefined ? undefined : setViewed, errors };
}

/**
 * The files the person ticked as viewed on GitHub. After each change the page
 * holds what GitHub then says, so a mark GitHub cleared after a push is gone.
 */
export function useViewedFiles(pr: PrDetail): Viewed {
  const queryClient = useQueryClient();
  const { pending, errors, run } = useWrites<boolean>();
  const { viewedFiles, repo, number } = pr;
  const viewed = useMemo(() => withPending(viewedFiles, pending), [viewedFiles, pending]);
  const setViewed = useCallback(
    (path: string, value: boolean) => {
      run(path, value, async () => {
        const fresh = await api.setFileViewed(repo, number, path, value);
        await replacePage(queryClient, { repo, number }, () => fresh);
      });
    },
    [run, repo, number, queryClient],
  );
  return { viewed, setViewed, errors };
}
