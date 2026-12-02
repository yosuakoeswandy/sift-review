import { DecisionResponses } from "../src/components/pull-request/decision-card";
import type { DecisionView } from "../src/lib/pr-view";
import { decisionViews } from "../src/lib/pr-view";
import { prOf } from "./pr-fixture";

/** A decision's responses with handlers attached. */
export function ActionsForTest({ onCall }: { onCall: (name: string) => void }) {
  const [view] = decisionViews(prOf(), "dnovak");
  if (!view) return null;
  const both: DecisionView = { ...view, author: { kind: "unconfirmed" } };
  return (
    <DecisionResponses
      view={both}
      handlers={{
        onAgree: () => onCall("agree"),
        onDiscuss: () => onCall("discuss"),
        onConfirm: () => onCall("confirm"),
      }}
    />
  );
}
