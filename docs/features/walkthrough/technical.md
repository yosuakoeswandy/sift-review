# Walkthrough: technical

The walkthrough is an optional part of the triage JSON that lays the same diff out by what the lines do. The validator makes it a complete, non-overlapping cover of the diff; the UI renders it from the stored diff. Contract: `skills/sift-pr-triage/references/schema.md`, "Walkthrough".

## In the contract

```
walkthrough
├── ordering, orderingNote       entry-point-first | definition-first | fix-first | data-first | other
├── flows[]                      id f1…, title, summary
│   └── steps[]                  id s1…, title, note, layer?, from?, untested?
│       └── slices[]             path, side, startLine, endLine, attention, note?, repeat?
└── supporting[]                 id g1…, title, note
    └── slices[]                 path, side, startLine, endLine (no attention, no repeat)
```

A slice is a line range, not a file or a git hunk. It follows the anchor rules: `RIGHT` uses new-file numbers, every line must be visible in the diff, so a slice cannot bridge two hunks. A file with no lines in the diff (binary, rename only) is a slice with `path` alone.

## What the validator guarantees

These rules are what let the UI treat the walkthrough as a full second view of the diff, rather than a summary:

| Rule | Why |
|---|---|
| **Coverage**: every added and removed line is in exactly one non-repeat slice | The reviewer can read only the walkthrough and miss nothing |
| A `repeat` slice lies inside one non-repeat slice of a different step | Context can be shown twice without counting twice |
| A file's `attention` equals the highest attention among its non-repeat slices; a file only in `supporting` is `skim-or-skip` | The Files view's levels and which walkthrough slices start closed come from the same judgement |
| `from.symbol` is one identifier that appears as a whole word in the slices of both steps | "Comes from" is a checkable claim, not prose |
| Every decision anchor lies inside a slice of a step | Every decision card has a place |
| Ids are unique across the whole walkthrough | Steps can be linked and marked viewed |

Removed lines travel with the new-side line that follows them (`resolveRange` in `packages/diff`), so a RIGHT slice carries the removals it replaces, and LEFT slices are needed only where a hunk has no new-side lines.

## In the UI

| Part | Where |
|---|---|
| Layout: outline, steps, coverage line, leftover threads | `apps/web/src/components/pull-request/walkthrough.tsx`, `walkthrough-outline.tsx` |
| One step and its slices | `walkthrough-step.tsx`, `step-link.tsx` |
| Placement and coverage | `apps/web/src/lib/walkthrough-view.ts` |

`walkthrough-view.ts` does not rely on the validator: whatever has no place (a changed line, a decision, a thread) is counted and listed, so the page states its own coverage. A decision card goes into the narrowest slice of a step that contains its anchor, so a repeat slice can bring a card into the step where the decision belongs. A slice's `attention` is not shown; it only decides whether the slice starts open (`skim-or-skip` starts closed). With more than 1,500 lines in slices that would start open, slices start closed.

A step's title row and each slice's header are sticky, the slice's under the step's. The title row can take one row or several, so the step measures it with a `ResizeObserver` and gives its height to the slices as `--step-head`, which is where their headers stick and how much room a link to a slice leaves above it. Below 900px the title row is not sticky, since it would take too much of a small window, and slices stick at the top. The note and "Not tested" are a separate block under the title row so that they scroll away. Closing a step or a slice whose header is held keeps it in view, as for a file ([files changed](../files-changed/technical.md)).

The view is chosen in the URL (`view=walkthrough`); file order is the default, and the walkthrough is offered only when the triage has one. A step's address is `#step:<id>`. Links to a place in the diff open file order, except those of decision anchors, which keep the view.

## Viewed steps

`review_marks` stores, per person and pull request, the viewed step ids and the triage they belong to. A new triage starts with none, because step ids are only meaningful within one triage. Unlike a file's Viewed mark, steps are Sift's own and are not written to GitHub, which has no such concept.
