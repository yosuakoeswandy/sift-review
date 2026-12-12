# Sift: what it is and how you use it

Sift helps you review pull requests by telling you where your attention is best spent. It sits beside GitHub: your code, comments, reviews and merges all stay on GitHub. Sift adds four things GitHub does not show you.

| What | Question it answers |
|---|---|
| **Risk tier** (low, medium, high) with its reasons | How careful do I need to be with this pull request, and why? |
| **Attention level** per file: Must read, Worth a look, Skim/skip | Which files do I read line by line, and which can I glance over? |
| **Decisions to confirm** | Which choices did this pull request make that a person should agree with? |
| **Walkthrough** | In what order should I read the changes so they make sense? |

A triage agent writes all four by reading the pull request. Sift shows them next to the live pull request, where you also comment, reply and submit your review.

## What Sift does not do

- It does not look for bugs and does not tell you whether to approve. It points you at what matters; the judgment is yours.
- "Skim/skip" means the agent thinks your time is better spent elsewhere. It is not a promise that the file is correct.
- Nothing happens automatically because of a triage. It cannot approve, merge or comment.

## A reviewer's flow

1. **Open Sift.** The inbox lists the open pull requests that involve you: ones you wrote, ones waiting for your review, ones assigned to you or that you reviewed. Each shows its risk tier, checks, decisions answered and unresolved comments. See [inbox](../inbox/product.md).
2. **Pick a pull request.** Start with high-risk ones, or the ones that need your review. Opening one that has no triage yet starts one; you see "Analyzing" while it runs. See [triage runs](../triage-runs/product.md).
3. **Read the Overview.** The risk tier and its headline say why the pull request is risky. The merge summary shows checks, comments, approvals and decisions. The decisions list the choices to confirm. See [pull request page](../pull-request-page/product.md), [risk and attention](../risk-and-attention/product.md), [decisions](../decisions/product.md).
4. **Read the changes.** In Files changed, start with Must read files and their highlighted lines, and collapse the Skim/skip ones. Or switch to the walkthrough and read the change step by step, in the order someone would explain it. See [files changed](../files-changed/product.md), [walkthrough](../walkthrough/product.md).
5. **Answer decisions.** Agree with each decision, or Discuss it, which opens a thread on its lines. If you wrote the pull request, confirm the decisions the agent found in your code.
6. **Comment and review.** Comment on lines, reply to threads, mark files as Viewed, and submit your review with Comment, Approve or Request changes. All of it lands on GitHub as you. See [comments and reviews](../comments-and-reviews/product.md).
7. **Come back after a push.** The triage of the old commit shows as stale and a new one is made for the new commit. Your pending comments follow the lines they were written on, or ask you to move them.

## Two ways to run Sift

| | On your machine | For a team |
|---|---|---|
| How it starts | `sift`, which opens Sift in your browser | `sift serve`, on a server people open in their browser |
| Who you are | Your own GitHub login on the machine | You sign in with GitHub |
| What writes the triage | A coding agent you are already signed in to (Claude Code or the GitHub Copilot CLI), or the Anthropic API with your key | The team's Anthropic API key, or the Copilot of the repository's organization |
| Triage | Your own, for you | One per commit, shared by everyone |
| Guide | [Running Sift](../running-sift/product.md) | [Team server](../team-server/product.md) |

In both, everything you write on GitHub is written as you, and you only see what GitHub lets you see.
