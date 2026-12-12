# Decisions to confirm: technical

Decisions come from the triage JSON; answers are Sift's own data. The rules for answers are decided in `docs/architecture.md` section 11; contract in `skills/sift-pr-triage/references/schema.md`.

## In the contract

Each entry of `decisions[]` has an `id` (`d1`, `d2`, …), `title`, `detail`, `kind`, `impact`, `source` (`description` or `code`), `askOf` (`reviewer` for a stated decision, `author` for one found in code), `status` and at least one anchor (`path`, `side`, `startLine`, `endLine`). The first anchor is primary: threads open there and navigation jumps there.

The validator enforces what keeps decisions placeable and unambiguous:

- every anchor's lines are visible in the diff;
- anchors of one decision in the same file and side are more than five lines apart;
- no line is anchored by two decisions;
- the list is ordered by impact, high to low;
- with a walkthrough, every anchor lies inside a slice of a step, not of a supporting group.

## Answers

| Table | Holds |
|---|---|
| `decision_responses` | Per decision of one triage and per person: role (author or reviewer), answer (`confirmed-intended`, `agree`, `discuss`), the triage and head commit it was given for, and the linked GitHub thread for `discuss` |

- **Keyed to the triage.** Answers belong to one stored triage. A new triage, of a new head or the same one, starts with none; old rows stay, which is why `triage_id` is not a foreign key. Decision ids are only unique within one triage, so carrying answers across would attach them to different choices.
- **Who answers what is checked on the server,** not only in the page: the pull request's author may confirm a decision with `askOf: author`; everyone else may agree or discuss.
- **The page offers the reviewer's answers only.** A card shows neither the decision's `source` nor a line for the author, and has no control for `confirmed-intended`. The server still accepts and counts that answer.
- **Discuss writes to GitHub.** It posts a review comment on the primary anchor of the current head, quoting the title, and stores the thread's id with the answer. It needs a triage of the current head, because the anchor's line numbers mean nothing on another diff. Withdrawing the answer deletes the row, not the thread.
- **Agree and confirm stay in Sift.** They are not written to GitHub.

## In the UI

| Where | Code |
|---|---|
| Cards, answers, the Discuss form | `apps/web/src/components/pull-request/decision-card.tsx` |
| Answer writes, optimistic with rollback | `apps/web/src/lib/review-writes.ts` |
| Decision views, counts | `apps/web/src/lib/pr-view.ts` |
| Markers on lines | `components/pull-request/diff-lines.tsx`, from `lib/files-view.ts` |

Markers are placed with `resolveRange` from `packages/diff`. A RIGHT range also covers the removed lines that travel with it, so the marker's band covers those too. In the walkthrough, a card is shown in the narrowest slice of a step that contains its anchor (`lib/walkthrough-view.ts`).

## Server mode

There is one triage per head commit for everyone, so everyone sees the same decisions. Answers stay per person, keyed by login. Every route that reads or writes answers is behind the repository read check ([team server](../team-server/technical.md)).
