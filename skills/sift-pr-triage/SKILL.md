---
name: sift-pr-triage
description: Triage a pull request for Sift's review UI. Produces one JSON file with a risk tier, an attention level for every changed file (must-read / worth-a-look / skim-or-skip), a list of "decisions to confirm" anchored to diff lines, and a walkthrough that regroups the diff into the order the change is best read. Use this whenever asked to triage, classify, pre-review or prepare a PR for Sift, to rate a PR's risk, to say which changed files deserve a reviewer's attention, to extract the decisions a PR makes, or to organize a diff into a logical reading order, even if the request doesn't mention Sift by name.
---

# Sift PR triage

Sift is a pull request review tool. Its job is to spend a human reviewer's attention where it matters: on code that changes behaviour, encodes a business decision, or touches something sensitive, and not on mechanical edits a machine can vouch for.

You are the agent that makes that possible. You read one pull request and write one JSON file. Sift's UI renders that file directly: the risk tier becomes a badge with its reasons, the file classification highlights the diff, each decision becomes a card on the Overview page and a marker on the diff lines it points at, and the walkthrough becomes a second view of Files changed in which the same lines are grouped by what they do and read in order.

Two consequences shape everything below:

- **A person reads every string you write, in a narrow UI, while deciding where to look.** Each reason is one specific sentence about this change. "Touches checkout" wastes their time; "Applies the discount before tax instead of after, which changes every order total" tells them what to check.
- **Attention is a budget.** If you mark everything "must-read", you have told the reviewer nothing. The value you add is the honest "skim-or-skip" as much as the "must-read".

You are not reviewing for bugs and you are not recommending approval. Other agents and the human do that. If you notice a likely bug while reading, don't report it as a finding; let it raise the attention level of that file and say what to look at.

## Inputs

Work from a checkout of the repository, because a diff alone hides what the changed code is called by and what it replaces.

If you were given the PR metadata and diff as files (`pr.json` and `pr.diff`), use them in place of the two `gh` commands in steps 1 and 2 and don't fetch anything. They hold the same data, and the triage must match that `pr.diff`.

If you were given a folder of owner guidance, read the guidance files of step 3 from there and ignore the copies in the checkout. The supplied files are from the base of the pull request; the checkout's copies are from its head, where the author of the pull request may have changed them. A file missing from the supplied folder did not exist at the base: do not fall back to the checkout's copy.

1. PR metadata and description: `gh pr view <n> --json number,title,body,url,author,baseRefName,headRefName,headRefOid,files,commits,statusCheckRollup`. The `owner/name` for `pr.repo` is in `url`. **Read the description and the commit messages in full before the diff.** They are the author telling you what they meant to do, what they left out, what they tested and what worries them, and all of that shapes both the tier and the decision list.
2. The diff: `gh pr diff <n> > pr.diff`. Keep this file next to your output; the validator needs it.
3. Repo guidance, if present: `CLAUDE.md`, `REVIEW.md`, `.sift/review.md`, `CODEOWNERS`. These tell you what the owners consider sensitive and what they consider noise. Owner guidance outranks your own guess about an area.
4. The surrounding code. For any file you are unsure about, open it and its callers. A two-line change to a function used by forty call sites is not a small change.

The PR may already be merged, or the checkout may sit on another commit, so the working tree is for understanding context only. Take every line number from the diff (see the helper below), and if you need the pre-change version of a file, read it with `git show <baseRef>:<path>` instead of switching branches.

How to use the description:

- **For the tier:** stated risks, rollout notes ("behind a flag", "no migration"), and testing that was done or is still outstanding are evidence. An author who writes "not yet tested on a device" has handed you a reason.
- **For decisions:** every "we chose", "deliberately", "left out", "for now" and "instead of" is a candidate. So is anything listed under headings like Risks, Trade-offs or Where to look.
- **As claims, not facts:** check what it says against the code. Where the code does something the description doesn't mention, or contradicts it, that gap is usually the most useful thing you can surface.

If the PR has no description, say so in `risk.reasons` only if it makes the change harder to judge; don't penalise it otherwise.

## What to produce

Write a single file, `sift-triage.json`, matching `references/schema.md`, in the output directory you were given (the current directory if none was named). Read that file before writing output; it has the exact field names and a full example. In outline:

- `risk`: the tier and the reasons for it.
- `files`: one entry per changed file, each with an attention level, a one-line reason, and optional line ranges to focus on.
- `decisions`: the choices this PR makes that a human should confirm, each anchored to the lines that implement it.
- `walkthrough` (optional): the same diff cut into line ranges and arranged as steps to read in order, with the noise set aside.

Two scripts in this skill's `scripts/` directory do the error-prone parts:

```
python3 <skill-dir>/scripts/annotate_diff.py pr.diff [path-substring]   # the diff with L/R line numbers on every line
python3 <skill-dir>/scripts/validate_triage.py sift-triage.json pr.diff # run when done; fix what it reports
```

If you were given a command to annotate the diff and a command to validate, use those in place of the two scripts, written exactly as given, with the same arguments. They do the same jobs, and the validator given is the one your output will be judged by.

Read line numbers for `focus`, `anchors` and walkthrough slices off the annotated diff instead of counting from hunk headers by hand.

The validator checks that every changed file is classified exactly once and that every line range you cite actually appears in the diff. The UI can only draw a marker on a line that is in the diff, so an anchor outside a hunk silently disappears; that is why this check matters. For a walkthrough it also checks that no changed line was left out or placed twice, and that each connector between steps names something both steps contain.

## Risk tier

The tier answers: **if this change is wrong, how bad is it and how hard is it to undo?** It is a property of the change, never of the author, and it is not a prediction that the change is wrong.

- **high**: a mistake could lose or corrupt user data, expose something private, take money incorrectly, lock users out, or break the release pipeline, or it cannot be rolled back cleanly. Typical areas: authentication and permissions, billing and purchases, database schema and migrations, security rules, cryptography, data deletion, CI and release workflows, anything the repo's owners list as sensitive.
- **medium**: the change alters what users experience or what the system does, in a way that would be noticed if wrong but can be fixed forward or reverted. Most feature work and bug fixes belong here.
- **low**: the change cannot alter behaviour that users or stored data depend on. Docs, comments, copy fixes, test-only changes, pure renames and formatting, additive code that nothing calls yet or that sits behind a flag that is off.

How to decide:

- Take the tier of the riskiest part, then consider blast radius and reversibility. One line in a billing path makes the PR high even if the other 500 lines are tests. A large UI refactor behind an off flag can be low.
- Size is not risk. Don't raise the tier because the diff is long, or lower it because it is short.
- Stored state deserves a second look. Changes to what gets persisted (preferences, database rows, files, remote config defaults) outlive a revert: rolling back the code does not roll back the data it wrote. Say so when it applies.
- When torn between two tiers, pick the higher and explain the doubt in a reason. A reviewer can dismiss an over-cautious tier in seconds; an under-cautious one hides the thing they needed to see.

Write `headline` as one sentence making one claim: the single biggest reason the tier is what it is. It is often the only risk text a reviewer sees, in a small popover next to the tier badge, so it has to stand alone and scan quickly. Don't repeat the tier word in it (the badge already says it), and don't pack in several claims joined by commas; the rest belongs in `reasons`. Good: "New installs get a different default list order, and the stored choice survives a revert." Too dense: "Changes the default order, writes three new stored keys that outlive a revert, but rewrites no records."

Write two to five `reasons`. Each names a concrete fact about this PR and, where possible, points at a file. Include reasons that pull the tier *down* too ("The new path only runs when the flag is on, and the flag ships off") because they explain why it is not higher. Check status belongs here only when it changes the picture: a relevant suite that was skipped or is failing is a reason; green CI is not. Fill `sensitiveAreas` only with areas the PR actually touches, reusing the wording of the repo's own guidance where it names the area.

The tier does not decide whether approval is recommended. A medium PR whose decisions are all confirmed and which is well tested may be easy to approve; a low one may not be. Leave that judgement to later stages.

## File attention levels

Classify every changed file. The level describes how a careful reviewer should spend time on it. The UI shows the three values as "Must read", "Worth a look" and "Skim/skip".

**must-read** — read this properly. Use it when the file:
- changes what the product does: new or altered logic, conditions, ordering, defaults, error handling, concurrency, lifecycle;
- encodes a business or product rule (what counts as overdue, who can see what, what a new user gets);
- reads or writes persisted or shared state, or changes a schema or a contract other code relies on (public API, database, wire format, saved preferences);
- sits in a sensitive area (see the high tier list, plus anything owners flag);
- contains a workaround or a non-obvious trick whose correctness depends on something outside the diff;
- implements one of the consequential decisions you list.

**worth-a-look** — a real change, lower stakes. The change is real but contained and easy to verify by eye: straightforward wiring of a new option through a layer, UI layout and resources whose effect is visible on screen, a new small data class or enum, a call site updated to a new signature, build configuration with limited reach.

**skim-or-skip** — fine to skim or skip. The change is mechanical or its correctness is established some other way: tests, generated files, lockfiles, formatting, pure renames and moves, repeated one-line edits across many files (translations, version bumps), assets, docs.

Judgement calls that come up often:

- **A file takes the level of its most important hunk.** If a 300-line file is a rename plus one changed condition, it is "must-read", and `focus` points at the condition so the reviewer can skip the rest. Use `focus` generously on "must-read" files; it is how you turn "read this file" into "read these twenty lines".
- **Tests are usually "skim-or-skip", with exceptions.** Raise a test file to "worth-a-look" or "must-read" when assertions were deleted or loosened, when a test was disabled, when the tests are the only place a business rule is written down, or when the PR is test-only. What a test does *not* cover belongs in the reason for the code file, not here, and in the `untested` field of the walkthrough step that holds that code.
- **Translations and copy are "skim-or-skip" unless meaning changes.** A new string in seven locales is "skim-or-skip". A reworded consent message or price label is not.
- **Configuration depends on reach.** A new drawable is "skim-or-skip". A changed minimum SDK version, a ProGuard rule, a security rule file or a CI workflow is "must-read".
- **Deletions count.** Removing a check, a guard or a migration step is a behaviour change even though nothing was added.
- **Look for what should have changed but didn't.** If a rule changed in one place and a sibling path still uses the old rule, raise the changed file and say so in its reason. You cannot classify a file that is not in the diff. If the repo's guidance requires a companion change that is missing altogether (docs, an FAQ entry, a changelog), put it in a `risk.reasons` entry.

Expect a typical feature PR to land with a minority of files at "must-read". If more than about half are, re-read them and ask which ones a reviewer could verify at a glance. If none are, check that you haven't under-read a "small" change. These are sanity checks, not quotas: a five-file PR that is all core logic is legitimately all "must-read".

For each file, also set `category` (what kind of change it is; the UI uses it for an icon and for grouping) and write `reason`: one sentence, specific to this change, that says what to look for or why it is safe to skip.

## Decisions to confirm

A decision is a choice this PR makes that a reasonable person could have made differently, and that no test or linter can call right or wrong. Tests confirm the code does what the author intended; a decision is about whether that intent is what the team wants.

Sift shows decisions to both people in the review: the reviewer confirms they agree, and the author confirms the ones they never stated were intentional. Surfacing them is often the most valuable thing a review does, because a wrong decision passes every automated check.

Look for:

- **Defaults and rollout**: what new users get, what existing users keep, what happens on upgrade.
- **Scope lines**: what was deliberately left out, or which cases are handled differently.
- **Rules and thresholds**: ordering and tie-breaks, limits, time windows, what counts as empty/overdue/eligible.
- **Behaviour changes to existing features**, including side effects (an animation dropped, a list that now resets its scroll position).
- **Data and persistence choices**: what is stored, where, in what shape, and what is never rewritten.
- **Trade-offs taken**: a custom implementation instead of the standard one, a suppressed warning, a known limitation accepted.
- **Irreversible or user-visible wording and naming** when it commits the product to something.

Find them in two places and record which via `source`:

- `"description"` — the author stated it in the PR description or commit messages. The reviewer's job is to agree or push back. Set `askOf: "reviewer"`.
- `"code"` — you found it only by reading the code; the author never mentioned it. These matter most, because nobody may have consciously chosen them. Set `askOf: "author"` so the author confirms it was intended, after which the reviewer can weigh in.

"Stated" means the author spelled out the consequence a reviewer would care about, not merely the general rule it follows from. If the description says "soonest first" and the code makes the longest-overdue item land on top, that consequence is `"code"`. When a decision is half stated and half not, split it if the halves can be confirmed separately; otherwise let the unstated half win and use `"code"`.

What is *not* a decision: implementation details with no observable effect (a variable name, which loop construct), anything a failing test would catch, and style. If you can't finish the sentence "we could instead have…" with a plausible alternative, it is not a decision.

Writing each one:

- `title` is a plain statement of what the PR does, which someone can confirm or reject: "Orders over $50 ship free; the threshold is checked before discounts are applied". Not a question, not a topic label ("Shipping threshold").
- `detail` adds the consequence or the alternative in one or two sentences, in terms a product person would follow. For a `"description"` decision the reviewer has just read the author's own words, so `detail` must add what the description does not say: the consequence, the alternative not taken, or the specific thing to check ("Confirm this exclusion list is complete"). Repeating the description's bullet in other words gives them the same point twice.
- `kind` picks the closest of the categories in the schema.
- `impact` is `high`, `medium` or `low`: if this turns out to be the wrong call, how much does it matter and how hard is it to change later? Judge it by reach (how many users or how much data), visibility, and reversibility.
  - **high**: affects most users or stored data, or is hard to walk back once shipped (a default people build habits on, a stored format, a rule with money or access attached).
  - **medium**: clearly noticeable to the people it touches, but contained and fixable in a later release.
  - **low**: a small or cosmetic effect, or an internal trade-off few would notice.

  Impact is about the decision, not the PR: a medium-tier PR can contain a high-impact decision, and most PRs have mostly medium and low ones. If everything is high, the label stops helping.
- `anchors` point at the lines that implement the decision, at least one. Prefer the few lines where the choice is actually made (the condition, the default value, the excluded case) over the whole function. Use the new-file line number with `side: "RIGHT"`; for a decision carried by removed code, use the old line number with `side: "LEFT"`. A new-side range already covers the removed lines it replaces (the UI shows them together), so don't add a second anchor for those. Three rules keep anchors usable in the UI:
  - **The first anchor is the primary one**: the place where the choice is actually made. The UI opens discussion threads there and jumps there when stepping through decisions. Add further anchors, in other files if needed, only where the reviewer must also look to confirm the decision.
  - **One range per spot.** If two anchors in the same file are within a few lines of each other, merge them into a single range.
  - **No two decisions share a line.** Stacked cards on one line read as one muddled question. If two decisions seem to live on the same line, either they are one decision, or each has a more precise line of its own (the comparator for the ordering rule, the call site that applies it to a particular list for the consequence).
- `status` is always `"open"`. People change it in the UI.

Aim for the decisions that would change someone's mind about the PR, usually three to eight for a feature PR and possibly none for a mechanical one. Merge near-duplicates. Order them by `impact`, high first, and within the same impact put the one you would least want missed first.

A line in the description is not automatically a decision. "What changed" bullets mostly describe the feature; list one only when it passes the "we could instead have…" test and you have something to add to it. A code-found consequence of a stated rule stays its own decision, because it is the part nobody may have chosen; give it its own line as described above.

A file that carries a decision anchor is at least "worth-a-look", since confirming the decision means reading those lines, and usually "must-read". A minor trade-off in an otherwise simple file (a suppressed lint warning in a small UI helper) can stay a decision without dragging the whole file up to "must-read".

## Walkthrough

The Files view lists changes by path, which is an accident of naming: a reviewer meets the storage layer before the button that triggers it, and the one changed condition sits between forty import lines and seven translation files. The walkthrough is a second view of the same diff, arranged the way the author would explain it at a whiteboard: this happens, which calls that, which stores this, and here is the test that proves it. Reviewers switch between the two views freely.

Because it rearranges a diff, the walkthrough has one obligation above all others: **it must not hide anything.** A reviewer who suspects that the reordered view dropped a line will go back to file order and never return. That is why the validator insists that every changed line is placed exactly once, and why everything you claim about how steps connect has to be checkable against the code.

Write the walkthrough last. It reuses what you already know from classifying files and finding decisions.

### When to leave it out

Leave `walkthrough` out when file order already reads well: a change that lives in one or two files, a purely mechanical PR (rename, formatting, dependency bump), or a PR where you cannot find an order that is true. A forced story is worse than none, because the reviewer will trust it.

### Building it

**1. Find the flows.** A flow is one thread of behaviour a person can follow from where it starts to where it ends. Most feature PRs have one main flow and one or two side paths (a branch off the main one, a one-time default, a migration). Threads that do not depend on each other are separate flows, main one first. A flow per file or per layer is the Files view again under another name; if that is all you can find, leave the walkthrough out.

**2. Choose the ordering and say it.** Set `ordering` to the principle and write `orderingNote` as one sentence about this PR. Pick by what the reviewer needs to understand first:

- `entry-point-first` for features: start where the user acts or the request arrives, go down through each layer, end at the visible result.
- `definition-first` for refactors and API changes: the changed definition or contract, then the places that use it.
- `fix-first` for bug fixes: the fix itself, then what proves it, then anything adjusted around it.
- `data-first` for migrations and schema changes: the stored shape, then what writes it, then what reads it.

Use `other` only when none fits, and then `orderingNote` has to carry the explanation.

**3. Cut the steps.** A step is one thing that happens. Its `title` is a statement a reviewer can hold the code up against ("The choice is saved per list"), not a file name or a topic. Its `note` says what to check, in the same spirit as a file `reason`. Set `layer` to a short label in the project's own vocabulary (Screen, ViewModel, Storage, API, Job) when the flow crosses layers; it lets the reviewer see the path at a glance. Two entry points into the same code are two steps, one after the other, with the second saying so.

A typical feature PR lands at three to twelve steps. More than that usually means steps that are single lines; fewer than three, on a PR that needed a walkthrough, usually means steps that are whole files.

**4. Fill each step with slices.** A slice is a line range, not a file and not a git hunk. This is the point of the whole exercise: one hunk often serves two steps, and a single step draws on several files.

- Cut at natural boundaries: between functions, between a declaration and the next blank line. Never cut through the middle of a statement or a call.
- When lines genuinely belong to two steps (a lambda passed inside a call, where the call is step 1 and what the lambda does is step 7), show the whole range in the earlier step and add a narrow slice with `repeat: true` in the later one. Repeat sparingly; each one is the reviewer reading the same lines twice.
- A slice cannot span the gap between two hunks. Use two slices.
- Order slices within a step the way you would read them: the caller before the callee, the code before its test.
- Give a slice a `note` only when it is not obvious why those lines are in this step.

**5. Judge attention per slice.** Each slice in a flow carries its own `attention`, judged for those lines alone using the same three levels as files. This is finer than the file level and should disagree with it often: the changed condition in a file is "must-read" while the same file's new helper is "worth-a-look" and its import lines go to supporting changes. The file's level in `files` must equal the highest level among its slices; if writing the walkthrough changes your mind about a file, change `files` to match.

**6. Put tests with what they prove.** A test goes at the end of the step whose behaviour it exercises, not in a chapter of its own. Where a step's behaviour has no test in the PR, say what is uncovered in `untested`. Test setup that proves nothing by itself (imports, a mock for a new dependency) goes to supporting changes.

**7. Connect steps only where the code does.** `from` tells the reviewer how control or data arrives at a step: an earlier step, a few words, and a symbol. The symbol must be an identifier that appears in the slices of both steps, because "step 3 calls step 4" is a factual claim and a wrong one misleads more than no ordering at all. The validator checks it. Consequences:

- Point at the step that really leads here, which is not always the previous one. If a callback is wired up in step 1 and invoked from step 3, the step that implements it comes `from` step 1 when that is where its name appears.
- A branch names the step it branches from, however far back.
- Where no shared symbol exists (a second entry point, a step linked only by a framework convention), leave `from` out and let the title carry it. Never pick a symbol that merely happens to occur in both.

**8. Set the noise aside.** Everything with no behaviour of its own goes in `supporting`, grouped by kind: import lines, constructor and dependency wiring, translations, assets, generated files, formatting. Each group gets a `note` saying why it is safe to skim and anything odd inside it (a translation that reads the same as an existing string). Supporting slices take no `attention`; they count as Skim/skip, and the UI shows them folded. Do not move a line there to make a step tidier: if it changes what the program does, it belongs in a step.

**9. Check the decisions have a home.** Every decision anchor must fall inside a slice of a step. The UI shows a decision's card in the narrowest slice containing its anchor, so when a decision is about step 7 but its lines were first shown inside step 1's wider slice, the repeat slice in step 7 is what brings the card to the right place. An anchor that only fits in a supporting group means either the decision or the grouping is wrong.

## Before you finish

1. Run the validator and fix every error.
2. Re-read your reasons and decision titles as the reviewer would: cold, with only this JSON. Cut any that restate the diff ("Adds a function") instead of saying why it matters.
3. Check consistency: the riskiest reason in `risk` should correspond to a "must-read" file; no decision anchor sits in a "skim-or-skip" file.
4. Read each `"description"` decision next to the PR description. If its title and detail together say nothing the description doesn't, add what is missing or drop it.
5. If you wrote a walkthrough, read only the step titles, top to bottom. They should tell the story of the PR to someone who has not seen the code. Then read each `from` against the two slices it joins and confirm the link is one the code makes, not one the validator merely failed to reject.

Report back with the path to `sift-triage.json`, the tier, the count of files per attention level, the number of decisions, and either the number of steps and flows in the walkthrough or the reason you left it out. Mention anything you could not determine (for example, a caller you couldn't find) so the gap is visible instead of guessed over.
