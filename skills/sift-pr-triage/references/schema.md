# sift-triage.json schema (version 1)

One JSON object. All fields are required unless marked optional. Strings shown in the UI are plain text (no Markdown), written as full sentences and kept short. Use only the fields listed here; the validator rejects unknown ones and enforces the length limits noted below.

```jsonc
{
  "schemaVersion": 1,

  "pr": {
    "repo": "owner/name",
    "number": 88,
    "title": "Free shipping over $50",
    "headSha": "9f2c1ab4e0d7c3b1a5f6e8d9c0b1a2f3e4d5c6b7", // the commit this triage describes
    "baseRef": "main"
  },

  "risk": {
    "tier": "low" | "medium" | "high",
    "headline": "One sentence making one claim, at most 110 characters: the biggest reason for this tier.",
    "reasons": [                       // 2 to 5, most important first
      {
        "text": "One specific sentence about this PR.",
        "direction": "raises" | "lowers",   // does this fact push the tier up or hold it down?
        "paths": ["src/.../file.ts"]        // optional; files this reason is about, must be in the diff
      }
    ],
    "sensitiveAreas": ["order totals"]  // may be empty; short noun phrases, only areas actually touched
  },

  "files": [                           // exactly one entry per file in the diff
    {
      "path": "src/.../file.ts",       // as it appears in the diff (new path for renames)
      "attention": "must-read" | "worth-a-look" | "skim-or-skip",
      "category": "logic" | "data" | "ui" | "config" | "test" | "resource" | "i18n" | "docs" | "generated" | "mechanical",
      "reason": "One sentence, at most 240 characters: what to look for, or why it is safe to skip.",
      "focus": [                       // optional; where in the file to spend the time
        { "side": "RIGHT", "startLine": 40, "endLine": 58, "note": "Short phrase, at most 120 characters: what these lines do." }
      ]
    }
  ],

  "decisions": [                       // may be empty; most consequential first
    {
      "id": "d1",                      // unique within the file: d1, d2, ...
      "title": "A statement of what the PR does, which someone can confirm or reject. At most 160 characters.",
      "detail": "One or two sentences, at most 400 characters: consequence, alternative, or the author's stated reasoning.",
      "kind": "product" | "behavior" | "data" | "scope" | "tradeoff" | "security" | "architecture",
      "impact": "high" | "medium" | "low",  // how much it matters if this is the wrong call; list is ordered high to low
      "source": "description" | "code",     // stated by the author, or found only in the code
      "askOf": "reviewer" | "author",       // description -> reviewer, code -> author
      "status": "open",
      "anchors": [                          // at least one; the first is the primary anchor
        { "path": "src/.../file.ts", "side": "RIGHT", "startLine": 61, "endLine": 66 }
      ]
    }
  ],

  "walkthrough": {                     // optional; leave the field out when file order already reads well
    "ordering": "entry-point-first" | "definition-first" | "fix-first" | "data-first" | "other",
    "orderingNote": "One sentence, at most 140 characters: how the steps are ordered.",
    "flows": [                         // at least one; the main flow first
      {
        "id": "f1",                    // ids are unique across the whole walkthrough: f1.., s1.., g1..
        "title": "What this flow is, at most 60 characters.",
        "summary": "One or two sentences, at most 200 characters: where the flow starts and ends.",
        "steps": [                     // at least one, in the order to read them
          {
            "id": "s1",                // numbered in reading order across all flows
            "title": "A statement of what happens in this step. At most 110 characters.",
            "note": "One or two sentences, at most 240 characters: what to check here.",
            "layer": "Screen",         // optional; a short label, at most 20 characters
            "from": {                  // optional; how control or data reaches this step
              "step": "s1",            // an earlier step, not necessarily the previous one
              "text": "The submit handler calls",  // at most 80 characters; the UI shows it before the symbol
              "symbol": "computeTotals"            // an identifier that appears in a slice of both steps
            },
            "untested": "Optional, at most 200 characters: behaviour in this step that no test in the PR exercises.",
            "slices": [                // at least one, in the order to read them
              {
                "path": "src/.../file.ts",
                "side": "RIGHT", "startLine": 38, "endLine": 58,   // same convention as anchors
                "attention": "must-read" | "worth-a-look" | "skim-or-skip",
                "note": "Optional, at most 160 characters: why these lines are in this step.",
                "repeat": true         // optional; these lines are also shown, as part of a wider slice, in another step
              }
            ]
          }
        ]
      }
    ],
    "supporting": [                    // may be empty; changes with no behaviour of their own
      {
        "id": "g1",
        "title": "What the group holds, at most 60 characters.",
        "note": "One or two sentences, at most 240 characters: why it is safe to skim, and anything odd in it.",
        "slices": [ { "path": "locales/de.json", "side": "RIGHT", "startLine": 40, "endLine": 42 } ]   // no attention, no repeat
      }
    ]
  }
}
```

## Field notes

**Line numbers and `side`.** These follow GitHub's review-comment convention so Sift can place markers and post comments without translation. `RIGHT` means line numbers in the new version of the file; a RIGHT range may cover added lines and unchanged context lines shown in the diff. `LEFT` means line numbers in the old version and is for removed lines. `startLine` and `endLine` are inclusive and may be equal. Every line in a range must be visible in the diff's hunks for that file; the validator enforces this. A RIGHT range implicitly includes the removed lines it replaces: the UI shows the old lines interleaved in that range, so they need no anchor of their own.

**Anchors.** The first anchor of a decision is its primary anchor: the UI opens discussion threads there and jumps there when stepping through decisions. Within one decision, anchors in the same file and side must be more than 5 lines apart (merge closer ones into one range). No line may be anchored by two different decisions.

**Walkthrough.** A second way to lay out the same diff: by what the lines do, in the order a person would explain the change, instead of by file path. The reviewer switches between the two, so the walkthrough must show everything the Files view shows.

- **A slice is a line range, not a file or a git hunk.** One hunk can feed several steps, and a step usually draws on several files. A slice follows the anchor rules: `RIGHT` uses new-file numbers, every line in the range must be visible in the diff, and so a slice cannot bridge the gap between two hunks. For a file with no lines in the diff (binary, rename only) give `path` alone.
- **Removed lines travel with the new-side line that follows them.** A `RIGHT` slice covers each removed line whose next new-side line in the same hunk is inside the range (or the previous one, when the removal ends the hunk). The UI draws them there. Use a `LEFT` slice only where a hunk has no new-side lines at all, as in a deleted file.
- **Coverage.** Every added and every removed line of the diff is in exactly one slice that is not a repeat. Context lines may be in any number of slices or in none.
- **`repeat`.** When a line is needed in two steps, show it in full in one and mark the second showing `repeat: true`. A repeat must lie inside a single non-repeat slice that belongs to a different step. The UI labels it, and leaves it out of line counts and coverage.
- **Slice `attention`** is judged for those lines alone. A file's `attention` in `files` must equal the highest attention among its non-repeat slices in `flows`. Slices in `supporting` take no attention and are shown as Skim/skip, so a file whose slices are all in `supporting` must be `skim-or-skip`.
- **`from`** is a claim the validator checks: `symbol` must be a single identifier that appears, as a whole word, in the slices of this step and in the slices of the step it names. Leave `from` out where no such symbol exists.
- **Decisions.** Every decision anchor must lie inside one slice of a step, not of a supporting group. The UI shows the decision card in the narrowest slice that contains the anchor, so a repeat slice can bring a card into the step where the decision belongs.
- **`ordering`** names the principle; `orderingNote` says it for this PR in words the reviewer sees.

| value | steps run from | typical PR |
|---|---|---|
| `entry-point-first` | the user action or incoming request, through each layer, to the visible result | feature |
| `definition-first` | the changed definition or contract, then the places that use it | refactor, API change |
| `fix-first` | the fix itself, then what proves it, then anything adjusted around it | bug fix |
| `data-first` | the stored shape, then what writes it, then what reads it | migration, schema change |
| `other` | anything else; `orderingNote` has to carry it | |

**`impact`** is separate from `risk.tier`. `decisions` must be ordered high, then medium, then low.

**`attention`** is shown in the UI as "Must read", "Worth a look" and "Skim/skip".

**`category`** describes the kind of change in the file:

| value | use for |
|---|---|
| `logic` | application code whose behaviour changed |
| `data` | persistence, schema, migrations, stored preferences, security rules, API contracts |
| `ui` | layouts, views, styling, screens where the change is mainly presentational |
| `config` | build files, manifests, CI, dependency versions, feature flag definitions |
| `test` | automated tests and fixtures |
| `resource` | images, icons, drawables, fonts, other assets |
| `i18n` | translations and user-facing strings |
| `docs` | documentation and comments only |
| `generated` | lockfiles, generated code, snapshots |
| `mechanical` | renames, moves, formatting with no behavioural effect |

A file that mixes kinds takes the category of its most important hunk.

**`kind`** on a decision:

| value | use for |
|---|---|
| `product` | what users get: defaults, rollout, wording that commits the product |
| `behavior` | how an existing feature now behaves, including side effects |
| `data` | what is stored, where, in what shape; what is never rewritten |
| `scope` | what was deliberately left out or treated differently |
| `tradeoff` | an accepted cost: custom implementation, suppressed warning, known limitation |
| `security` | who can do or see what; trust boundaries |
| `architecture` | a pattern or structure others will copy |

## Example

Abridged output for a PR that adds free shipping above an order threshold in a web shop.

```json
{
  "schemaVersion": 1,
  "pr": { "repo": "acme/shop", "number": 88, "title": "Free shipping over $50", "headSha": "9f2c1ab4e0d7c3b1a5f6e8d9c0b1a2f3e4d5c6b7", "baseRef": "main" },
  "risk": {
    "tier": "high",
    "headline": "Changes how every order total is calculated; a wrong total charges customers the wrong amount.",
    "reasons": [
      { "text": "The shipping fee is now computed in the shared totals function that checkout, invoices and refunds all call.", "direction": "raises", "paths": ["src/orders/totals.ts"] },
      { "text": "Orders already placed are not recalculated, so a revert leaves a mix of orders priced under both rules.", "direction": "raises" },
      { "text": "The rule sits behind the free_shipping flag, which ships off.", "direction": "lowers", "paths": ["src/config/flags.ts"] }
    ],
    "sensitiveAreas": ["order totals", "payments"]
  },
  "files": [
    {
      "path": "src/orders/totals.ts",
      "attention": "must-read",
      "category": "logic",
      "reason": "Decides when shipping is free; check the comparison uses the pre-discount subtotal as the description says, and what happens at exactly $50.",
      "focus": [ { "side": "RIGHT", "startLine": 41, "endLine": 52, "note": "Threshold check and fee calculation" } ]
    },
    {
      "path": "src/config/flags.ts",
      "attention": "worth-a-look",
      "category": "config",
      "reason": "Adds the free_shipping flag; confirm the default is off in every environment."
    },
    {
      "path": "src/checkout/ShippingRow.tsx",
      "attention": "worth-a-look",
      "category": "ui",
      "reason": "Shows 'Free' instead of a price; easiest to judge from a screenshot."
    },
    {
      "path": "locales/de.json",
      "attention": "skim-or-skip",
      "category": "i18n",
      "reason": "One new string, same key as the other locales."
    },
    {
      "path": "src/orders/totals.test.ts",
      "attention": "skim-or-skip",
      "category": "test",
      "reason": "New cases only, nothing removed; they cover below, at and above the threshold."
    }
  ],
  "decisions": [
    {
      "id": "d1",
      "title": "The $50 threshold is compared against the subtotal before discounts.",
      "detail": "A $55 basket with a $10 coupon still ships free. Comparing after discounts would be stricter and cost less in shipping.",
      "kind": "product",
      "impact": "high",
      "source": "description",
      "askOf": "reviewer",
      "status": "open",
      "anchors": [ { "path": "src/orders/totals.ts", "side": "RIGHT", "startLine": 41, "endLine": 42 } ]
    },
    {
      "id": "d2",
      "title": "An order of exactly $50.00 does not qualify.",
      "detail": "Not mentioned in the description. The check is 'greater than', while the banner copy says 'orders of $50 or more'.",
      "kind": "product",
      "impact": "medium",
      "source": "code",
      "askOf": "author",
      "status": "open",
      "anchors": [ { "path": "src/orders/totals.ts", "side": "RIGHT", "startLine": 44, "endLine": 44 } ]
    }
  ],
  "walkthrough": {
    "ordering": "entry-point-first",
    "orderingNote": "Follows a basket from the checkout screen into the totals function, then the flag that gates the rule.",
    "flows": [
      {
        "id": "f1",
        "title": "Waiving the shipping fee",
        "summary": "From the shipping row a customer sees, down to the rule that decides the fee and the flag that switches it on.",
        "steps": [
          {
            "id": "s1",
            "title": "The shipping row shows Free when the fee is zero",
            "note": "Presentation only; the row reads the fee the totals function returns and decides nothing itself.",
            "layer": "Screen",
            "slices": [ { "path": "src/checkout/ShippingRow.tsx", "side": "RIGHT", "startLine": 18, "endLine": 31, "attention": "worth-a-look" } ]
          },
          {
            "id": "s2",
            "title": "The totals function waives the fee above the threshold",
            "note": "Check which subtotal is compared and what happens at exactly $50. Invoices and refunds call this function too.",
            "layer": "Domain",
            "from": { "step": "s1", "text": "The row reads", "symbol": "shippingFee" },
            "untested": "No case covers a basket that crosses the threshold only before its coupon is applied.",
            "slices": [
              { "path": "src/orders/totals.ts", "side": "RIGHT", "startLine": 38, "endLine": 58, "attention": "must-read" },
              { "path": "src/orders/totals.test.ts", "side": "RIGHT", "startLine": 12, "endLine": 60, "attention": "skim-or-skip", "note": "Below, at and above the threshold." }
            ]
          },
          {
            "id": "s3",
            "title": "The rule only runs while the free_shipping flag is on",
            "note": "Confirm the default is off in every environment.",
            "layer": "Config",
            "from": { "step": "s2", "text": "The fee calculation is gated by", "symbol": "free_shipping" },
            "slices": [ { "path": "src/config/flags.ts", "side": "RIGHT", "startLine": 12, "endLine": 16, "attention": "worth-a-look" } ]
          }
        ]
      }
    ],
    "supporting": [
      {
        "id": "g1",
        "title": "Imports and the Free label in German",
        "note": "One import line in the totals function and one new string, same key as the other locales.",
        "slices": [
          { "path": "src/orders/totals.ts", "side": "RIGHT", "startLine": 1, "endLine": 6 },
          { "path": "locales/de.json", "side": "RIGHT", "startLine": 40, "endLine": 42 }
        ]
      }
    ]
  }
}
```
