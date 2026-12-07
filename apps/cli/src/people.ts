// Who a request is from. One person's Sift has one person, whoever `gh` is
// signed in as. A shared Sift has one per signed-in GitHub login, each with
// their own token, inbox and caches, and each limited to the repositories
// GitHub lets them read.

import { GitHubError } from "@sift/github";
import { Comments } from "./comments.ts";
import type { Store } from "./db/open.ts";
import type { GitHubAccess } from "./github-access.ts";
import { Inbox } from "./inbox.ts";
import { silent, type Logger } from "./log.ts";
import { PullRequestDetails } from "./pull-request-detail.ts";
import { RefusedError } from "./review-marks.ts";
import type { TriageQueue } from "./triage/queue.ts";

export interface Person {
  access: GitHubAccess;
  inbox: Inbox;
  details: PullRequestDetails;
  comments: Comments;
  /**
   * Whether GitHub, asked with this person's token, says they can read the
   * repository. Every route that answers with something from a repository
   * passes this first.
   */
  canRead(owner: string, name: string): Promise<boolean>;
}

/** The answer for a repository the person may not read: the same as for one that does not exist. */
export function notReadable(server: boolean): RefusedError {
  return new RefusedError(
    404,
    server
      ? "Not found on GitHub. If the repository is private, Sift's GitHub App may not be installed on it, or your account cannot read it."
      : "Not found on GitHub.",
    "github-not-found",
  );
}

interface Deps {
  store: Store;
  triage: TriageQueue;
  log?: Logger;
  now?: () => number;
}

/** Whatever GitHub lets the token read: one person's Sift asks nothing more. */
const readsAll: Person["canRead"] = () => Promise.resolve(true);

/** A person made of parts made elsewhere, such as in tests. */
export function personFrom(
  store: Store,
  access: GitHubAccess,
  inbox: Inbox,
  details: PullRequestDetails,
  canRead: Person["canRead"] = readsAll,
): Person {
  return { access, inbox, details, comments: new Comments(store, details), canRead };
}

function makePerson(access: GitHubAccess, deps: Deps, canRead: Person["canRead"]): Person {
  const now = deps.now ?? Date.now;
  const inbox = new Inbox(deps.store, access, now, deps.triage, deps.log ?? silent);
  const details = new PullRequestDetails(deps.store, access, now, deps.triage);
  return personFrom(deps.store, access, inbox, details, canRead);
}

/** The one person of a local Sift. GitHub decides what their token reads. */
export function onePerson(access: GitHubAccess, deps: Deps): Person {
  return makePerson(access, deps, readsAll);
}

/** How long GitHub's answer about reading a repository is reused. */
const READABLE_MS = 2 * 60_000;
/** A person not seen for this long has no inbox refreshed and their caches dropped. */
const ACTIVE_MS = 30 * 60_000;

/** The people of a shared Sift, made when they are first seen. */
export class People {
  readonly #deps: Deps;
  readonly #accessFor: (login: string) => GitHubAccess;
  readonly #now: () => number;
  #people = new Map<string, { person: Person; seenAt: number }>();

  constructor(deps: Deps, accessFor: (login: string) => GitHubAccess) {
    this.#deps = deps;
    this.#accessFor = accessFor;
    this.#now = deps.now ?? Date.now;
  }

  /** The person of a GitHub login, now seen. */
  get(login: string): Person {
    const key = login.toLowerCase();
    const known = this.#people.get(key);
    if (known) {
      known.seenAt = this.#now();
      return known.person;
    }
    const access = this.#accessFor(login);
    // The answer in progress is shared: a page asks for one repository several times at once.
    const readable = new Map<string, { ok: Promise<boolean>; at: number }>();
    const canRead = (owner: string, name: string): Promise<boolean> => {
      const repo = `${owner}/${name}`.toLowerCase();
      const cached = readable.get(repo);
      if (cached && this.#now() - cached.at < READABLE_MS) return cached.ok;
      const ok = access
        .use(({ client }) => client.repository(owner, name))
        .then(
          () => true,
          (error: unknown) => {
            if (!(error instanceof GitHubError)) throw error;
            if (error.kind !== "not-found" && error.kind !== "forbidden") throw error;
            return false;
          },
        );
      const entry = { ok, at: this.#now() };
      readable.delete(repo);
      readable.set(repo, entry);
      // Not kept when GitHub could not say.
      ok.catch(() => {
        if (readable.get(repo) === entry) readable.delete(repo);
      });
      for (const oldest of readable.keys()) {
        if (readable.size <= 500) break;
        readable.delete(oldest);
      }
      return ok;
    };
    const person = makePerson(access, this.#deps, canRead);
    this.#people.set(key, { person, seenAt: this.#now() });
    return person;
  }

  /** Refresh the inboxes of the people seen lately; forget the others. */
  refresh(): void {
    const now = this.#now();
    for (const [key, { person, seenAt }] of this.#people) {
      if (now - seenAt > ACTIVE_MS) {
        person.inbox.close();
        this.#people.delete(key);
        continue;
      }
      void person.inbox.sync();
    }
  }

  close(): void {
    for (const { person } of this.#people.values()) person.inbox.close();
    this.#people.clear();
  }
}
