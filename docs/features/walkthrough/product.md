# Walkthrough

A diff in file order puts a screen next to the function it calls only if their paths happen to sort together. The walkthrough rearranges the same changes into the order someone would explain them: for a feature, from what the user does down to where it is stored; for a bug fix, the fix first, then what proves it.

Switch to it in **Files changed** with **Walkthrough** at the top. It is there when the triage made one; for a small pull request whose file order already reads well, the agent may leave it out.

## How it is organized

- **Flows**: the main paths through the change, the most important first. A flow has a title and a one-line summary of where it starts and ends.
- **Steps**: each flow is a list of steps in reading order, numbered across the whole walkthrough. A step has a title saying what happens there and a note on what to check.
- **Slices**: each step shows the lines that belong to it, from one or more files. A slice is a range of lines, not a whole file, so one file can appear in several steps.
- **Supporting changes**: changes with no behavior of their own (translations, renames, generated files), grouped at the end and folded.

The outline at the top lists the flows and steps and the order principle in one sentence, such as "Follows a basket from the checkout screen into the totals function, then the flag that gates the rule."

## What each step tells you

- **Layer**: a short label such as Screen, API or Database.
- **Where it comes from**: for example "The submit handler calls `computeTotals`", linking to the earlier step.
- **Not tested**: behavior in this step that no test in the pull request exercises.
- **Test** labels on slices from test files, and **Repeat** on lines already shown in full in another step, included here for context.
- **Decision cards** in the step that holds their lines.

Every slice links to its place in the Files view.

## Nothing is left out

The walkthrough shows every changed line exactly once outside repeats. A line under the outline says so ("All 312 changed lines placed"), or says how many are not, in which case the Files view has them. Review threads on lines no slice shows are listed at the end.

## Reading through it

While you scroll through a step, two headers stay at the top of the window: the step's, with its number, title and **Viewed**, so you can tick it where you finish reading; and under it the header of the slice you are in, with its file and lines. The step's note on what to check scrolls away with the lines. On a narrow window only the slice's header stays.

Tick **Viewed** on a step when you are done: it closes and the next step you have not viewed opens. Viewed steps start closed when you come back. These marks stay in Sift and belong to this triage; a new triage starts fresh.

Steps and slices show no attention level: the walkthrough is about the flow, and the Files view has the levels. Slices the agent judged Skim/skip, and supporting changes, start closed. For a very large walkthrough, every slice starts closed so the page stays fast; open them as you go.

You can comment on lines in the walkthrough as in the Files view. See [comments and reviews](../comments-and-reviews/product.md).
