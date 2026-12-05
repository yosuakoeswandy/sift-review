// Small helpers for words Sift compares or writes.

/** GitHub logins and names, compared as GitHub does: without case. */
export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "1 comment", "2 comments". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
