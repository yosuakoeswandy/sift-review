# Fixtures

Everything here is made up for Sift. No file contains code from a real project.

## `acme-shop-88/`

A fictional pull request: number 88 of `acme/shop`, "Free shipping over $50", from `feature/free-shipping` into `main`, head commit `20565a6b885a30e5b91e657bc94c42c4116a91f1`. Eleven files change: logic, a feature flag, three UI files, an invoice renderer, tests, three locale files and a docs page.

| File | What |
|---|---|
| `pr.diff` | The diff of the pull request (`git diff main...feature/free-shipping`), 11 files, +107 −7 |
| `sift-triage.json` | A triage of that diff in schema version 1, with six decisions and a walkthrough of two flows, seven steps and three supporting groups. Written by hand, not by the agent. It passes the validator |
| `sift-triage.agent.json` | A triage of the same diff written by the agent (Claude Code, `claude-opus-5-5`, unedited). Compare with care: the skill's own worked example is this pull request |
| `pr.json` | Pull request metadata in the shape of `gh pr view --json`: title, description, author, commits, checks |
| `shop.bundle` | The fictional repository as a git bundle, with both branches. The commit ids match the files above |

The triage exercises: all three attention levels, decisions from the description and from the code, a decision with anchors in two files, an anchor on an unchanged context line, connectors between steps, an `untested` note, a repeat slice, and removed lines that travel with the new line after them.

It does not exercise: renamed, deleted or binary files, and `LEFT` ranges. Cover those with small hand-written diffs next to the tests that need them.

### Check the triage

```
python3 skills/sift-pr-triage/scripts/validate_triage.py fixtures/acme-shop-88/sift-triage.json fixtures/acme-shop-88/pr.diff
```

### Recreate the repository

```
git clone fixtures/acme-shop-88/shop.bundle shop
cd shop
git diff origin/main...origin/feature/free-shipping    # identical to pr.diff
```

Pushing both branches to a GitHub repository and opening a pull request from `feature/free-shipping` into `main`, with the body from `pr.json`, gives a real pull request to run the triage agent against without using private code.

## Runs against real pull requests

Output of the triage agent on a real private repository must not be committed. Write it under `local/` at the repository root, which git ignores.
