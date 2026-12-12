# Sift for a team

`sift serve` runs Sift as a website your team signs in to with GitHub. Everyone uses the same app as on their own machine, with three differences: you sign in instead of using a login on your machine, triage is shared, and the team's spending on triage has daily limits.

Setting one up is in `docs/deploy.md` (any host), `docs/deploy-azure.md` and `docs/deploy-aws.md`.

## For people using it

### Signing in

Open the team's Sift address and choose **Sign in with GitHub**, with the GitHub account you review with. You are let in when your GitHub login is on the team's list, or when you belong to an organization the team allowed. Anyone else is turned away, and nothing about them is kept.

You stay signed in for months as long as you keep using Sift. If you are removed from the list or the organization, you are signed out.

### What you see

Through Sift you see:

- the private repositories Sift's GitHub App is installed on, as far as you can read them on GitHub, and
- every public repository.

Private repositories the App is not installed on, even your own, do not appear: their pull requests are not in your inbox, and a link to one says "not found". The account menu names where the App is installed and links to installing it on more.

### What is yours, and what is shared

| Shared with everyone | Yours alone |
|---|---|
| The triage of each commit | Your inbox, filters, saved views and added repositories |
| The run queue and the day's spending | Your decision answers, viewed steps, pending comments |
| | Your comments and reviews, posted on GitHub as you |

One triage per commit means you and your teammates read the same risk tier, the same attention levels and the same decisions. Your answers to decisions are still your own; use **Discuss** to put one in front of everyone.

In the run queue, runs of repositories you cannot read show as "another run", with nothing about them.

### Differences from Sift on your machine

- Triage is written by the team's Anthropic API key, or by the Copilot of the repository's organization. Your own Claude Code or Copilot CLI is not used.
- Review threads have **Resolve on GitHub** instead of Resolve.
- **Settings** shows your own settings first. **Automatic triage** can be turned off for yourself when the team turned it on. Below them, what the team set, read only.

## Limits on spending

Each run costs money, so a team server has three limits a day (in UTC):

| Limit | Default |
|---|---|
| Runs for everybody | 200 |
| Runs one person may cause | 50 |
| Dollars | $20 |

At a limit, Sift starts no new run until the day ends. Asking for one shows a sentence next to the button that names the limit and when it ends. Asking for a pull request that already has a run in progress joins that run and is not refused. A run that has started is never stopped by a limit.

Automatic runs stop earlier, at 80% of each limit, so the rest of the day is kept for runs people ask for.

The Settings page shows, for everyone, the runs and cost of today and this month, the limits, and how many runs each person caused and their cost. It names no repository or pull request.

## For the people running it

- One container, one copy, one data volume. Configured only by environment variables; `sift serve --help` lists them, and a missing one stops the start with a sentence that names it.
- People sign in through a GitHub App you create with `pnpm github-app`. Who may sign in is `SIFT_ALLOWED_USERS` and `SIFT_ALLOWED_ORGS`.
- Runs are paid by `ANTHROPIC_API_KEY`, or with `SIFT_AGENT_PROVIDER=copilot-sdk` by each organization's Copilot. Set a spending limit on the key's workspace in the Claude Console, or the organization's Copilot budget, as the hard cap; Sift's limits bound what Sift starts.
- Put HTTPS in front of it. Back it up with `sift backup` ([backup and restore](../backup-and-restore/product.md)).
- There is no admin page, and no way yet to remove one person's data on request.

## What Sift stores about a person

Their GitHub login and avatar address; per sign-in, their GitHub token and the token that renews it, encrypted; their inbox, saved views and filters, added repositories, personal settings, decision answers, viewed walkthrough steps, pending review comments and last reviewed commit.
