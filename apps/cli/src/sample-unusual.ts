// The sample pull request with what its diff does not have: files without
// lines, a deleted file, and anchors on removed lines. Made up, like the rest.

import type { Triage } from "@sift/api-types";

export const UNUSUAL_HEAD = "c2e8a4f1705b9d36e7a1c08f4b6d2395e0f7a816";

const FILES: { before: string; text: string }[] = [
  {
    before: "docs/pricing.md",
    text: `diff --git a/docs/free-shipping.png b/docs/free-shipping.png
new file mode 100644
index 0000000..5d3f1c2
Binary files /dev/null and b/docs/free-shipping.png differ
`,
  },
  {
    before: "locales/de.json",
    text: `diff --git a/docs/refunds.md b/docs/returns.md
similarity index 100%
rename from docs/refunds.md
rename to docs/returns.md
`,
  },
  {
    before: "src/checkout/CheckoutPage.tsx",
    text: `diff --git a/scripts/release.sh b/scripts/release.sh
old mode 100644
new mode 100755
`,
  },
  {
    before: "src/checkout/ShippingRow.tsx",
    text: `diff --git a/src/checkout/ShippingNotice.tsx b/src/checkout/ShippingNotice.tsx
deleted file mode 100644
index 3b1f0d7..0000000
--- a/src/checkout/ShippingNotice.tsx
+++ /dev/null
@@ -1,10 +0,0 @@
-import { useTranslation } from "../i18n/useTranslation";
-
-export function ShippingNotice() {
-  const { t } = useTranslation();
-  return (
-    <p className="notice">
-      {t("checkout.shippingNotice")}
-    </p>
-  );
-}
`,
  },
];

/** The sample's diff with more files in it. */
export function unusualDiff(diff: string): string {
  let text = diff;
  for (const { before, text: added } of FILES) {
    const header = `diff --git a/${before} b/${before}\n`;
    if (text.split(header).length !== 2) throw new Error(`The sample diff has no single ${before}`);
    text = text.replace(header, () => added + header);
  }
  return text;
}

/** The sample's triage, for that diff. */
export function unusualTriage(triage: Triage): Triage {
  const file = (path: string, category: Triage["files"][number]["category"], reason: string) => ({
    path,
    attention: "skim-or-skip" as const,
    category,
    reason,
  });
  return {
    ...triage,
    pr: { ...triage.pr, number: 94, headSha: UNUSUAL_HEAD },
    files: [
      ...triage.files,
      file("docs/free-shipping.png", "resource", "A picture of the banner, for the pricing page."),
      file("docs/returns.md", "mechanical", "Renamed from refunds.md without a change."),
      file("scripts/release.sh", "config", "Made executable; its contents did not change."),
      {
        ...file(
          "src/checkout/ShippingNotice.tsx",
          "ui",
          "The old notice about the flat fee is deleted; check that nothing still renders it.",
        ),
        attention: "worth-a-look",
        focus: [{ side: "LEFT", startLine: 6, endLine: 8, note: "What customers no longer see" }],
      },
    ],
    decisions: [
      ...triage.decisions,
      {
        id: "d7",
        title:
          "The notice about the flat fee is removed, and the fee is no longer decided in one line.",
        detail:
          "Not mentioned in the description. Customers below the threshold are not told the fee.",
        kind: "scope",
        impact: "low",
        source: "code",
        askOf: "author",
        status: "open",
        anchors: [
          {
            path: "src/checkout/ShippingNotice.tsx",
            side: "LEFT",
            startLine: 6,
            endLine: 8,
          },
          { path: "src/orders/totals.ts", side: "LEFT", startLine: 37, endLine: 37 },
        ],
      },
    ],
    walkthrough: triage.walkthrough && {
      ...triage.walkthrough,
      flows: [
        ...triage.walkthrough.flows,
        {
          id: "f3",
          title: "The old notice",
          summary: "What the banner takes the place of.",
          steps: [
            {
              id: "s8",
              title: "The notice about the flat fee is deleted",
              note: "Deleted whole. Check that nothing still renders it.",
              layer: "Screen",
              slices: [
                {
                  path: "src/checkout/ShippingNotice.tsx",
                  side: "LEFT",
                  startLine: 1,
                  endLine: 10,
                  attention: "worth-a-look",
                },
              ],
            },
          ],
        },
      ],
      supporting: [
        ...triage.walkthrough.supporting,
        {
          id: "g4",
          title: "Files without lines",
          note: "A picture, a renamed page and a script that can now be run.",
          slices: [
            { path: "docs/free-shipping.png" },
            { path: "docs/returns.md" },
            { path: "scripts/release.sh" },
          ],
        },
      ],
    },
  };
}
