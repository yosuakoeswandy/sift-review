# Decisions to confirm

A pull request makes choices beyond "does the code work": a default, a threshold, what is left out, who may see what. Sift lists those choices as **decisions**, each one a statement a person can agree with or push back on, tied to the lines that make it.

For example: "An order of exactly $50.00 does not qualify for free shipping." The check in the code is "greater than", while the banner says "$50 or more".

## What a decision card shows

- **Title**: the choice, stated so you can confirm or reject it.
- **Detail**: the consequence, the alternative, or the author's stated reasoning.
- **Kind**: Product, Behavior, Data, Scope, Trade-off, Security or Architecture.
- **Impact**: High, Medium or Low: how much it matters if this is the wrong call. The list is ordered high to low.
- **Source**: **Stated in the description** (the author said so) or **Not stated in the description** (found only in the code).
- **Anchors**: the lines that make the decision. Click one to expand those lines in place.
- **Author** and **Reviewer** answers.

## Answering

Who answers depends on where the decision came from and who you are.

| You are | The decision is | You can |
|---|---|---|
| The pull request's author | Found in the code | **Confirm intended**: yes, I meant this. It then shows "Confirmed intended" |
| The author | Stated in the description | Nothing to do: you already said it |
| Anyone else | Any | **Agree**, or **Discuss** |

- **Agree** records that you are fine with the choice.
- **Discuss** opens a review thread on the decision's lines, with the decision quoted, so the conversation happens on GitHub where everyone sees it. Write the opening comment and **Start the thread**. The card then links to the thread.
- Press your answer again to withdraw it. Withdrawing Discuss keeps the thread on GitHub.

The merge summary and the inbox count how many decisions are answered.

## Where you see them

- On the **Overview**, as a list of cards.
- In **Files changed**, as markers beside their lines; open one to see its card in place, and use **Previous** and **Next** to move between decisions.
- In the **walkthrough**, inside the step that holds their lines.

## When the pull request changes

Answers belong to one triage. A new triage, after a push or a re-run, starts with no answers: the decisions may have changed with the code. Discussing a decision needs a triage of the latest commit.

## Who sees your answers

Agree and Confirm intended stay in Sift; they are not written to GitHub. On your own machine only you see them. On a team server everyone sees the same decisions, and each person's answers are their own. Discuss is the way to put a decision in front of everyone, because it writes a thread on GitHub.
