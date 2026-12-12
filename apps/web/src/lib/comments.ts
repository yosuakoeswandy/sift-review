// What the person writes on a pull request: the open comment forms, the text
// in them, and sending it. The forms live outside the page's data, so reading
// the pull request again never closes one, and a failed send keeps its text.
// The text is also kept for the browser tab's session, through a reload.

import type {
  DiffFile,
  DiffLine,
  DraftComment,
  LinePlace,
  PrDetail,
  RepoRef,
  ReviewEvent,
} from "@sift/api-types";
import { resolveRange } from "@sift/diff";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { api, ApiRequestError } from "@/lib/api";
import { isAuthor } from "@/lib/pr-view";
import { inboxQuery, pullRequestKey } from "@/lib/queries";
import { replacePage, without } from "@/lib/review-writes";

/** Where a form is and what it sends. */
export type FormTarget =
  /** Lines of a file; `moving` names a draft being moved there. */
  | { kind: "line"; place: LinePlace; moving: number | null }
  /** A file as a whole. */
  | { kind: "file"; path: string }
  | { kind: "reply"; threadId: string }
  /** A draft being edited. */
  | { kind: "draft"; draftId: number }
  | { kind: "discuss"; decisionId: string }
  /** A comment on the pull request as a whole. */
  | { kind: "overview" };

/** A form's name, for its text and its state. A form of lines is named by its last line. */
export function formKey(target: FormTarget): string {
  switch (target.kind) {
    case "line":
      return lineKey(target.place.path, target.place.side, target.place.line);
    case "file":
      return `file:${target.path}`;
    case "reply":
      return `reply:${target.threadId}`;
    case "draft":
      return `draft:${target.draftId}`;
    case "discuss":
      return `discuss:${target.decisionId}`;
    case "overview":
      return "overview";
  }
}

export const lineKey = (path: string, side: LinePlace["side"], line: number) =>
  `line:${side}:${line}:${path}`;
/** The text of the review itself. */
export const REVIEW_KEY = "review";
export const resolveKey = (threadId: string) => `resolve:${threadId}`;
export const deleteKey = (draftId: number) => `delete:${draftId}`;

export interface CommentState {
  /** The open forms, by key. */
  forms: ReadonlyMap<string, FormTarget>;
  /** What is typed, by key; kept after a failed send. */
  texts: ReadonlyMap<string, string>;
  /** Why the last send of a key failed. */
  errors: ReadonlyMap<string, string>;
  /** Keys whose send is on its way. */
  busy: ReadonlySet<string>;
  /** The draft the person is moving to another line. */
  moving: number | null;
  /** The form of lines opened last, which a shift-click extends. */
  last: string | null;
  /** The lines under a drag that has not been let go yet: what its comment would be on. */
  dragging: LinePlace | null;
}

const EMPTY: CommentState = {
  forms: new Map(),
  texts: new Map(),
  errors: new Map(),
  busy: new Set(),
  moving: null,
  last: null,
  dragging: null,
};

/** Holds the state and tells whoever listens when it changes. */
export class CommentStore {
  #state: CommentState;
  readonly #listeners = new Set<() => void>();
  readonly #storageKey: string | null;

  constructor(storageKey: string | null = null) {
    this.#storageKey = storageKey;
    this.#state = { ...EMPTY, ...restore(storageKey) };
  }

  get state(): CommentState {
    return this.#state;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  update(change: (state: CommentState) => Partial<CommentState>): void {
    const before = this.#state;
    this.#state = { ...before, ...change(before) };
    if (before.forms !== this.#state.forms || before.texts !== this.#state.texts) this.#save();
    for (const listener of this.#listeners) listener();
  }

  #save(): void {
    if (!this.#storageKey) return;
    const { forms, texts } = this.#state;
    try {
      sessionStorage.setItem(
        this.#storageKey,
        JSON.stringify({ forms: [...forms], texts: [...texts].filter(([, text]) => text !== "") }),
      );
    } catch {
      // Storage may be full or turned off; the text stays on the page.
    }
  }
}

function restore(storageKey: string | null): Partial<CommentState> {
  if (!storageKey) return {};
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as {
      forms?: [string, FormTarget][];
      texts?: [string, string][];
    } | null;
    if (!saved) return {};
    return { forms: new Map(saved.forms), texts: new Map(saved.texts) };
  } catch {
    return {};
  }
}

/** The lines from one to another of a side, in either order; one line when `from` is null. */
const linePlace = (
  path: string,
  side: LinePlace["side"],
  line: number,
  from: number | null,
): LinePlace => {
  const first = from === null ? line : Math.min(from, line);
  const last = from === null ? line : Math.max(from, line);
  return { path, side, line: last, startLine: first < last ? first : null };
};

const with_ = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V) => new Map(map).set(key, value);

// ---------------------------------------------------------------------------
// What the page can do

/** Why the person cannot write somewhere, in words they can act on; null when they can. */
export interface CommentLimits {
  /**
   * While the person has a pending review on GitHub: GitHub then takes no
   * comment sent at once, reply, Discuss or review from them.
   */
  pending: string | null;
  /** For approving or requesting changes. */
  approve: string | null;
}

export interface CommentActions {
  /** Open a form, or keep the one that is open. */
  open: (target: FormTarget, text?: string) => void;
  /**
   * Open a form on a line; with `extend` (shift-click), widen the last form
   * of lines in the same file and side to reach it.
   */
  openLine: (path: string, side: LinePlace["side"], line: number, from?: number | null) => void;
  extendLine: (path: string, side: LinePlace["side"], line: number) => void;
  /** Show the lines a drag covers so far; null when it ends. */
  dragLines: (place: LinePlace | null) => void;
  /** Close a form and forget its text. */
  close: (key: string) => void;
  setText: (key: string, text: string) => void;
  /** Send a form: at once, or to the review (forms of lines only). */
  send: (target: FormTarget, how: "single" | "review") => void;
  setResolved: (threadId: string, resolved: boolean) => void;
  deleteDraft: (draftId: number) => void;
  /** Start moving an outdated draft: its form opens on the next line chosen. */
  startMove: (draftId: number | null) => void;
  submitReview: (event: ReviewEvent) => Promise<boolean>;
}

export interface Comments {
  store: CommentStore;
  actions: CommentActions;
  limits: CommentLimits;
  /** The pull request on GitHub, for links in a preview. */
  base: string;
}

const CommentsContext = createContext<Comments | null>(null);
export const CommentsProvider = CommentsContext.Provider;

/** The page's comments; null outside a pull request page, where nothing can be written. */
export const useComments = () => useContext(CommentsContext);

const NO_STORE = new CommentStore();

/** A part of the comment state; the component draws again only when that part changes. */
export function useCommentState<T>(select: (state: CommentState) => T): T {
  const store = useComments()?.store ?? NO_STORE;
  return useSyncExternalStore(store.subscribe, () => select(store.state));
}

/** What a write that failed says, and whether the page is behind GitHub. */
function failure(error: unknown): { reason: string; reread: boolean } {
  const reason = error instanceof Error ? error.message : "Something went wrong.";
  const code = error instanceof ApiRequestError ? error.code : null;
  return {
    reason,
    reread:
      code === "head-moved" ||
      code === "drafts-outdated" ||
      code === "github-pending-review" ||
      code === "github-line-not-in-diff",
  };
}

/**
 * The comments of the page's pull request, and how to send them.
 * @param viewer the login of the person running Sift; null while it is not known
 */
export function useCommentsOf(pr: PrDetail, viewer: string | null): Comments {
  const queryClient = useQueryClient();
  const { owner, name } = pr.repo;
  const { number } = pr;
  const store = useMemo(
    () => new CommentStore(`sift:comments:${owner}/${name}#${number}`.toLowerCase()),
    [owner, name, number],
  );
  // Sending reads the page as it is then, not as it was when the form opened.
  const latest = useRef(pr);
  useLayoutEffect(() => {
    latest.current = pr;
  });

  const actions = useMemo((): CommentActions => {
    const repo: RepoRef = { owner, name };
    const where = { repo, number };
    const page = (fresh: PrDetail) => replacePage(queryClient, where, () => fresh);
    const drafts = (next: DraftComment[]) =>
      replacePage(queryClient, where, (old) => ({ ...old, drafts: next }));
    const reread = () =>
      void queryClient.invalidateQueries({
        queryKey: pullRequestKey(owner, name, number),
        exact: true,
      });

    /** Run a write under a key: one at a time, its error kept next to it. */
    async function run(key: string, write: () => Promise<void>): Promise<boolean> {
      if (store.state.busy.has(key)) return false;
      store.update((s) => ({ busy: new Set(s.busy).add(key), errors: without(s.errors, key) }));
      try {
        await write();
        return true;
      } catch (error) {
        const { reason, reread: behind } = failure(error);
        store.update((s) => ({ errors: with_(s.errors, key, reason) }));
        if (behind) reread();
        return false;
      } finally {
        store.update((s) => {
          const busy = new Set(s.busy);
          busy.delete(key);
          return { busy };
        });
      }
    }

    const close = (key: string) =>
      store.update((s) => ({
        forms: without(s.forms, key),
        texts: without(s.texts, key),
        errors: without(s.errors, key),
        last: s.last === key ? null : s.last,
      }));

    const open = (target: FormTarget, text?: string) => {
      const key = formKey(target);
      store.update((s) => ({
        forms: with_(s.forms, key, target),
        texts: s.texts.has(key) || text === undefined ? s.texts : with_(s.texts, key, text),
        last: target.kind === "line" ? key : s.last,
      }));
    };

    const lineTarget = (
      path: string,
      side: LinePlace["side"],
      line: number,
      from: number | null,
    ): FormTarget => {
      const { moving } = store.state;
      return { kind: "line", place: linePlace(path, side, line, from), moving };
    };

    const textOfMoved = (draftId: number | null) =>
      draftId === null
        ? undefined
        : latest.current.drafts.find((draft) => draft.id === draftId)?.body;

    return {
      open,
      openLine: (path, side, line, from = null) => {
        const target = lineTarget(path, side, line, from);
        const moved = textOfMoved(target.kind === "line" ? target.moving : null);
        if (moved === undefined) {
          open(target);
          if (store.state.moving !== null) store.update(() => ({ moving: null }));
          return;
        }
        // A form already open on that line keeps what was typed in it.
        const key = formKey(target);
        if ((store.state.texts.get(key) ?? "").trim() !== "") {
          store.update((s) => ({
            errors: with_(
              s.errors,
              key,
              "Send or cancel this comment first, then move yours here.",
            ),
          }));
          return;
        }
        store.update((s) => ({
          forms: with_(s.forms, key, target),
          texts: with_(s.texts, key, moved),
          last: key,
          moving: null,
        }));
      },
      extendLine: (path, side, line) => {
        const { last, forms, texts } = store.state;
        const previous = last === null ? undefined : forms.get(last);
        if (
          !previous ||
          previous.kind !== "line" ||
          previous.place.path !== path ||
          previous.place.side !== side ||
          last === null
        ) {
          open(lineTarget(path, side, line, null));
          return;
        }
        const { place } = previous;
        const first = Math.min(place.startLine ?? place.line, line);
        const end = Math.max(place.line, line);
        const target: FormTarget = {
          ...previous,
          place: { ...place, line: end, startLine: first < end ? first : null },
        };
        const key = formKey(target);
        const text = texts.get(last);
        store.update((s) => {
          const kept = without(s.forms, last);
          return {
            forms: with_(kept, key, target),
            texts:
              text === undefined
                ? without(s.texts, last)
                : with_(without(s.texts, last), key, text),
            errors: without(s.errors, last),
            last: key,
          };
        });
      },
      dragLines: (place) => {
        const { dragging } = store.state;
        const same =
          place?.path === dragging?.path &&
          place?.side === dragging?.side &&
          place?.line === dragging?.line &&
          place?.startLine === dragging?.startLine;
        if (!same) store.update(() => ({ dragging: place }));
      },
      close,
      setText: (key, text) => store.update((s) => ({ texts: with_(s.texts, key, text) })),
      send: (target, how) => {
        const key = formKey(target);
        const body = store.state.texts.get(key) ?? "";
        if (body.trim() === "") return;
        const pr = latest.current;
        const headSha = pr.head.sha;
        void run(key, async () => {
          switch (target.kind) {
            case "line":
              if (how === "review") {
                const answer =
                  target.moving === null
                    ? await api.addDraft(repo, number, { ...target.place, body, headSha })
                    : await api.editDraft(repo, number, target.moving, {
                        body,
                        place: { ...target.place, headSha },
                      });
                await drafts(answer.drafts);
              } else {
                // Sent at once, a draft being moved is discarded with it.
                await page(
                  await api.addThread(repo, number, {
                    ...target.place,
                    body,
                    headSha,
                    replacesDraft: target.moving,
                  }),
                );
              }
              break;
            case "file":
              await page(
                await api.addThread(repo, number, {
                  path: target.path,
                  side: "RIGHT",
                  line: null,
                  startLine: null,
                  body,
                  headSha,
                }),
              );
              break;
            case "reply":
              await page(await api.reply(repo, number, target.threadId, body));
              break;
            case "draft":
              await drafts(
                (await api.editDraft(repo, number, target.draftId, { body, place: null })).drafts,
              );
              break;
            case "discuss": {
              const triageId = pr.triage?.id;
              if (triageId === undefined) throw new Error("This pull request has no triage.");
              await page(await api.discuss(repo, number, triageId, target.decisionId, body));
              void queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
              break;
            }
            case "overview":
              await page(await api.addComment(repo, number, body));
              break;
          }
          close(key);
        });
      },
      setResolved: (threadId, resolved) =>
        void run(resolveKey(threadId), async () =>
          page(await api.setResolved(repo, number, threadId, resolved)),
        ),
      deleteDraft: (draftId) =>
        void run(deleteKey(draftId), async () => {
          await drafts((await api.deleteDraft(repo, number, draftId)).drafts);
          close(formKey({ kind: "draft", draftId }));
        }),
      startMove: (draftId) => store.update(() => ({ moving: draftId })),
      submitReview: (event) =>
        run(REVIEW_KEY, async () => {
          const body = store.state.texts.get(REVIEW_KEY) ?? "";
          const pr = latest.current;
          await page(await api.submitReview(repo, number, { event, body, headSha: pr.head.sha }));
          store.update((s) => ({ texts: without(s.texts, REVIEW_KEY) }));
          void queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
        }),
    };
  }, [store, queryClient, owner, name, number]);

  const limits = useMemo((): CommentLimits => {
    const pending = pr.pendingReview
      ? "You have a review on GitHub that is not submitted yet. GitHub takes no other review, " +
        "comment on lines or reply from you until it is submitted or discarded there."
      : null;
    const own = isAuthor({ author: pr.author }, viewer)
      ? "GitHub does not let you approve or request changes on your own pull request."
      : null;
    return { pending, approve: own };
  }, [pr.pendingReview, pr.author, viewer]);

  const base = pr.url;
  return useMemo(() => ({ store, actions, limits, base }), [store, actions, limits, base]);
}

// ---------------------------------------------------------------------------
// Lines of a file

/** Why comments cannot go on a diff that is not the pull request's head. */
export const NOT_CURRENT =
  "Comments go on the current diff. Show it to comment: these lines may not be there any more.";

/** What the add-comment buttons of one file do. */
export function useLineCommenting(path: string, commentable: boolean): LineCommenting {
  const comments = useComments();
  const actions = comments?.actions;
  return useMemo(() => {
    if (!commentable) return { unavailable: NOT_CURRENT };
    if (!actions) return {};
    return {
      onAdd: (side, line, { from, extend }) => {
        if (extend) actions.extendLine(path, side, line);
        else actions.openLine(path, side, line, from);
      },
      onDrag: (side, from, to) => {
        actions.dragLines(to === null ? null : linePlace(path, side, to, from));
      },
    };
  }, [actions, commentable, path]);
}

/** What the add-comment buttons of a file's lines do. */
export interface LineCommenting {
  /**
   * Open a comment on a line. `from` is where a drag started, on the same
   * side; `extend` is a shift-click, which widens the comment opened last.
   */
  onAdd?: (
    side: LinePlace["side"],
    line: number,
    how: { from: number | null; extend: boolean },
  ) => void;
  /**
   * Called while a drag from `from` is over `to`, a line of the same side, so
   * that the lines between show as chosen; with null when the drag ends.
   */
  onDrag?: (side: LinePlace["side"], from: number, to: number | null) => void;
  /** Why comments cannot be added here; without it a missing `onAdd` says "not yet". */
  unavailable?: string;
}

const NO_LINES: ReadonlySet<DiffLine> = new Set();

/**
 * The lines of a file that an open form of lines is about, and those under a
 * drag that is choosing the lines of one. A file draws
 * again only when its own forms change, not when another file's do.
 */
export function useSelectedLines(file: DiffFile | null | undefined): ReadonlySet<DiffLine> {
  const path = file?.path;
  // A string, so that the store's other changes leave it equal.
  const places = useCommentState((state) => {
    let out = "";
    for (const target of state.forms.values()) {
      if (target.kind !== "line" || target.place.path !== path) continue;
      const { side, line, startLine } = target.place;
      out += `${side}:${startLine ?? line}:${line};`;
    }
    const { dragging } = state;
    if (dragging && dragging.path === path) {
      out += `${dragging.side}:${dragging.startLine ?? dragging.line}:${dragging.line};`;
    }
    return out;
  });
  return useMemo(() => {
    if (!file || places === "") return NO_LINES;
    const lines = new Set<DiffLine>();
    for (const place of places.split(";").filter(Boolean)) {
      const [side, start, end] = place.split(":") as [LinePlace["side"], string, string];
      const range = resolveRange(file, side, Number(start), Number(end));
      if (range.ok) for (const one of range.lines) lines.add(one);
    }
    return lines;
  }, [file, places]);
}

const NO_DRAFTS: readonly DraftComment[] = [];

/** The person's drafts that go on lines of the diff shown: none unless it is the head's. */
export function useShownDrafts(pr: PrDetail, isCurrent: boolean): readonly DraftComment[] {
  const { drafts } = pr;
  return useMemo(
    () => (isCurrent ? drafts.filter((draft) => !draft.outdated) : NO_DRAFTS),
    [drafts, isCurrent],
  );
}
