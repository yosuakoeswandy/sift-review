import { DecisionResponses } from "../src/components/pull-request/decision-card";
import type { AnswerView } from "../src/lib/pr-view";
import type { DecisionHandlers } from "../src/lib/review-writes";

/** A reviewer who has not answered. */
const BOTH: AnswerView = {
  reviewer: { response: null },
  answered: false,
};

/** A decision's responses, with the handlers given and nothing else. */
export function ActionsForTest({
  handlers,
  error = null,
  busy = false,
}: {
  handlers: DecisionHandlers;
  error?: string | null;
  busy?: boolean;
}) {
  return (
    <DecisionResponses number={1} answer={BOTH} handlers={handlers} error={error} busy={busy} />
  );
}
