# Risk tier and attention levels

Two parts of a triage tell you how much care a pull request needs and where to put it.

## Risk tier

Every triaged pull request gets a tier: **low**, **medium** or **high**. You see it on the inbox row and in the pull request's header. Click it for:

- **Headline**: one sentence with the biggest reason for the tier. For example: "Changes how every order total is calculated; a wrong total charges customers the wrong amount."
- **Reasons**: two to five specific facts about this pull request, most important first. An up arrow marks a fact that raises the risk, a down arrow one that holds it down (such as "the change is behind a flag that ships off").
- **Sensitive areas**: short names of the areas the change actually touches, such as "order totals" or "payments".
- **Triaged commit**: which commit the triage describes, and whether that is still the latest.

Use the tier to choose what to review first and how closely. Sort the inbox by **Highest risk** to put high-risk pull requests on top.

## Attention levels

Every changed file gets one of three levels:

| Level | Means |
|---|---|
| **Must read** | Read this file line by line. It holds the behavior the pull request is about, or something that is costly to get wrong |
| **Worth a look** | Read it, but less closely: supporting logic, configuration, screens |
| **Skim/skip** | Your time is better spent elsewhere: generated files, lockfiles, renames, translations, tests that only add cases |

Each file also has a one-sentence **reason** (what to look for, or why it is fine to skim) and a **category** such as logic, data, ui, config, test or generated.

A file can name **focus ranges**: the lines in it where your time is best spent, with a short note on what they do. They are marked with a band beside the line numbers.

## Where you see them

- In **Files changed**, each file's name is highlighted by its level, and an attention bar counts the files at each level; click a level to hide or show its files. **Collapse skim/skip** closes every Skim/skip file at once. See [files changed](../files-changed/product.md).
- In the **walkthrough**, each slice of lines has its own level. See [walkthrough](../walkthrough/product.md).

## What they are not

The tier and levels say where attention is best spent. They do not say the code is correct. A Skim/skip file can still have a bug; the agent judged that the bigger risks are elsewhere. Sift does not look for bugs and does not recommend approval.

## When the pull request changes

A triage describes one commit. After a new push the tier and levels are shown as from an older commit until the new triage is ready.
