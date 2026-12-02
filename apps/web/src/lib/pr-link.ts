export interface PrLink {
  owner: string;
  repo: string;
  number: number;
}

const OWNER = "[A-Za-z0-9_-]+";
const REPO = "[A-Za-z0-9._-]+";
const URL_FORM = new RegExp(
  `^(?:https?://)?(?:www\\.)?github\\.com/(${OWNER})/(${REPO})/pull/([1-9]\\d*)(?:[/?#].*)?$`,
  "i",
);
const SHORT_FORM = new RegExp(`^(${OWNER})/(${REPO})#([1-9]\\d*)$`);

/** A pull request from a pasted GitHub link or "owner/repo#12"; null for any other text. */
export function parsePrLink(text: string): PrLink | null {
  const match = URL_FORM.exec(text.trim()) ?? SHORT_FORM.exec(text.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

/** A repository from "owner/name" or a GitHub link to it; null for any other text. */
export function parseRepo(text: string): { owner: string; name: string } | null {
  const match = new RegExp(
    `^(?:(?:https?://)?(?:www\\.)?github\\.com/)?(${OWNER})/(${REPO}?)(?:\\.git)?(?:/.*)?$`,
    "i",
  ).exec(text.trim());
  if (!match?.[1] || !match[2]) return null;
  return { owner: match[1], name: match[2] };
}
