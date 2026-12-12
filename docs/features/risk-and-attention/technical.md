# Risk tier and attention levels: technical

Both come straight from the triage JSON. Sift stores, validates and renders them; it computes neither. Contract: `skills/sift-pr-triage/references/schema.md`.

## In the contract

| Field | Shape |
|---|---|
| `risk.tier` | `low`, `medium` or `high` |
| `risk.headline` | One sentence, at most 110 characters |
| `risk.reasons[]` | 2 to 5, each with `text`, `direction` (`raises` or `lowers`) and optional `paths` that must be in the diff |
| `risk.sensitiveAreas[]` | Short noun phrases; may be empty |
| `files[]` | Exactly one entry per file in the diff, with `attention` (`must-read`, `worth-a-look`, `skim-or-skip`), `category`, `reason` (at most 240 characters) and optional `focus` ranges |
| `files[].focus[]` | `side`, `startLine`, `endLine`, `note`: a line range that must be visible in the diff |

The labels the UI shows are fixed: "Must read", "Worth a look", "Skim/skip". The last is never called "safe": the agent says where attention is best spent and does not vouch for the code.

## Checks that hold them together

`packages/validator` rejects a triage when, among other things:

- a file of the diff has no entry, or an entry names a file not in the diff;
- a reason's `paths` or a focus range points outside the diff, or a focus range covers lines that are not visible in a hunk;
- with a walkthrough, a file's `attention` is not the highest attention among its non-repeat slices ([walkthrough](../walkthrough/technical.md));
- a string is longer than its limit, or a field is unknown.

Focus ranges resolve to diff lines through `resolveRange` in `packages/diff`, the same function the validator uses, so a range the validator accepted lands on the same lines in the UI.

## Stored for the inbox

When a triage is accepted, `triages` stores the whole JSON per pull request head commit, with the tier, headline and counts copied into columns. The inbox reads those columns, never the JSON, so it stays one query ([inbox](../inbox/technical.md)).

## In the UI

| Where | Code |
|---|---|
| Tier pill and its popover in the inbox and header | `apps/web/src/components/signals.tsx`, `components/pull-request/tier-details.tsx` |
| Attention highlight, attention bar, Collapse skim/skip | `components/pull-request/files-tab.tsx`, `file-parts.tsx` |
| Focus bands beside line numbers | `components/pull-request/diff-lines.tsx`, from `lib/files-view.ts` |

Stale and provisional styles come from comparing the triage's head with the pull request's head, and from whether a newer run is active (`triageState` in `apps/cli/src/triage-read.ts`).
