// Sign-ins to a shared Sift. One row per sign-in, found by the hash of the
// cookie; the person's GitHub tokens are stored encrypted, nothing else of a
// session is secret.

import type { UserRef } from "@sift/api-types";
import { GitHubError } from "@sift/github";
import { and, desc, eq, gte, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { Store } from "../db/open.ts";
import { sessions } from "../db/schema.ts";
import { SignInRefused, type GitHubApp, type TokenPair } from "./github-app.ts";
import { hashSecret, randomSecret, type Cipher } from "./secrets.ts";

type Row = typeof sessions.$inferSelect;

/** A signed-in person's session, with the token decrypted. */
export interface LiveSession {
  id: string;
  viewer: UserRef;
  accessToken: string;
  accessExpiresAt: Date | null;
}

/** GitHub no longer accepts the person's token and it cannot be renewed. */
export class SignedOutError extends GitHubError {
  override name = "SignedOutError";
  constructor() {
    super("auth", "Your sign-in to Sift has ended. Sign in again.", { status: 401 });
  }
}

/** A token is renewed this long before it expires. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** `last_used_at` is written at most this often per session. */
const TOUCH_EVERY_MS = 60_000;

export class SessionStore {
  readonly #store: Store;
  readonly #cipher: Cipher;
  readonly #app: GitHubApp;
  readonly #now: () => number;
  /** One renewal at a time per session: a refresh token works once. */
  #renewing = new Map<string, Promise<LiveSession>>();

  constructor(store: Store, cipher: Cipher, app: GitHubApp, now: () => number = Date.now) {
    this.#store = store;
    this.#cipher = cipher;
    this.#app = app;
    this.#now = now;
  }

  /** Store a new sign-in. Returns the cookie's value, which only the browser keeps. */
  create(viewer: UserRef, pair: TokenPair): string {
    const secret = randomSecret();
    const id = hashSecret(secret);
    const now = new Date(this.#now());
    this.#store.db
      .insert(sessions)
      .values({
        id,
        userLogin: viewer.login,
        avatarUrl: viewer.avatarUrl,
        ...this.#sealed(id, pair),
        createdAt: now,
        lastUsedAt: now,
      })
      .run();
    return secret;
  }

  /** The session of a cookie, or null when there is none or it has ended. */
  find(secret: string | undefined): Row | null {
    if (!secret || secret.length > 200) return null;
    const id = hashSecret(secret);
    const row = this.#store.db.select().from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return null;
    const now = this.#now();
    if (this.#over(row, now)) {
      this.end(id);
      return null;
    }
    if (now - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
      this.#store.db
        .update(sessions)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(sessions.id, id))
        .run();
    }
    return row;
  }

  /**
   * The person's session to act with: the one used last that has not ended,
   * with a token renewed when it is about to expire. A session that cannot be
   * read or renewed ends, and the next one is tried.
   * @throws SignedOutError when they have none
   */
  async current(login: string): Promise<LiveSession> {
    const now = this.#now();
    const rows = this.#store.db
      .select()
      .from(sessions)
      .where(eq(sessions.userLogin, login))
      .orderBy(desc(sessions.lastUsedAt))
      .all();
    for (const row of rows) {
      if (this.#over(row, now)) continue;
      const live = this.#open(row);
      if (live === null) {
        this.end(row.id);
        continue;
      }
      if (live.accessExpiresAt && live.accessExpiresAt.getTime() - now < RENEW_BEFORE_MS) {
        try {
          return await this.renew(live);
        } catch (error) {
          if (error instanceof SignedOutError) continue;
          throw error;
        }
      }
      return live;
    }
    throw new SignedOutError();
  }

  /**
   * Renew a session's token, once however many ask at the same time. The new
   * pair is stored before anyone uses it. A session that GitHub no longer
   * renews ends.
   * @param stale the session as the caller saw it; when the stored token is already another, that one is used
   * @throws SignedOutError when it cannot be renewed; GitHubError when GitHub cannot be reached
   */
  renew(stale: LiveSession): Promise<LiveSession> {
    const running = this.#renewing.get(stale.id);
    if (running) return running;
    const work = (async () => {
      const row = this.#store.db.select().from(sessions).where(eq(sessions.id, stale.id)).get();
      if (!row) throw new SignedOutError();
      const live = this.#open(row);
      if (!live) {
        this.end(row.id);
        throw new SignedOutError();
      }
      // Somebody renewed it since the caller read it.
      if (live.accessToken !== stale.accessToken) return live;
      const refresh = row.refreshToken
        ? this.#decrypt(row.refreshToken, `${row.id}:refresh`)
        : null;
      if (!refresh) {
        this.end(row.id);
        throw new SignedOutError();
      }
      let pair: TokenPair;
      try {
        pair = await this.#app.refresh(refresh);
      } catch (error) {
        if (error instanceof SignInRefused) {
          this.end(row.id);
          throw new SignedOutError();
        }
        throw error;
      }
      this.#store.db
        .update(sessions)
        .set(this.#sealed(row.id, pair))
        .where(eq(sessions.id, row.id))
        .run();
      return {
        id: row.id,
        viewer: live.viewer,
        accessToken: pair.accessToken,
        accessExpiresAt: pair.accessExpiresAt,
      };
    })().finally(() => this.#renewing.delete(stale.id));
    this.#renewing.set(stale.id, work);
    return work;
  }

  /** End a session. Returns its token so it can be revoked, when it could be read. */
  end(id: string): string | null {
    const row = this.#store.db.select().from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return null;
    this.#store.db.delete(sessions).where(eq(sessions.id, id)).run();
    return this.#decrypt(row.accessToken, `${id}:access`);
  }

  /** People who used Sift since a time, and still have a session. */
  activeSince(since: Date): string[] {
    const rows = this.#store.db
      .selectDistinct({ login: sessions.userLogin })
      .from(sessions)
      .where(gte(sessions.lastUsedAt, since))
      .all();
    return rows.map((row) => row.login);
  }

  /** Remove sessions that can no longer be renewed. */
  prune(): void {
    const now = new Date(this.#now());
    this.#store.db
      .delete(sessions)
      .where(
        or(
          and(isNotNull(sessions.refreshExpiresAt), lt(sessions.refreshExpiresAt, now)),
          and(
            isNull(sessions.refreshToken),
            isNotNull(sessions.accessExpiresAt),
            lt(sessions.accessExpiresAt, now),
          ),
        ),
      )
      .run();
  }

  /** True when the session can no longer be renewed. */
  #over(row: Row, now: number): boolean {
    if (row.refreshExpiresAt && row.refreshExpiresAt.getTime() <= now) return true;
    if (!row.refreshToken && row.accessExpiresAt && row.accessExpiresAt.getTime() <= now) {
      return true;
    }
    return false;
  }

  #open(row: Row): LiveSession | null {
    const accessToken = this.#decrypt(row.accessToken, `${row.id}:access`);
    if (accessToken === null) return null;
    return {
      id: row.id,
      viewer: { login: row.userLogin, avatarUrl: row.avatarUrl },
      accessToken,
      accessExpiresAt: row.accessExpiresAt,
    };
  }

  /** Null when it was encrypted with another key, such as after the key was changed. */
  #decrypt(value: string, context: string): string | null {
    try {
      return this.#cipher.decrypt(value, context);
    } catch {
      return null;
    }
  }

  #sealed(id: string, pair: TokenPair) {
    return {
      accessToken: this.#cipher.encrypt(pair.accessToken, `${id}:access`),
      accessExpiresAt: pair.accessExpiresAt,
      refreshToken: pair.refreshToken
        ? this.#cipher.encrypt(pair.refreshToken, `${id}:refresh`)
        : null,
      refreshExpiresAt: pair.refreshExpiresAt,
    };
  }
}
