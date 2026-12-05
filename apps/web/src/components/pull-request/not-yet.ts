/** What a control without a handler says: it is shown, disabled, rather than left out. */
export const NOT_YET = "Not available in Sift yet";

/**
 * Props of a button whose handler may be missing: without one it is disabled
 * and says why, which is "not yet" unless a reason is given.
 */
export function actionProps(handler: (() => void) | undefined, reason: string = NOT_YET) {
  return handler
    ? { onClick: handler }
    : {
        disabled: true,
        title: reason,
        // Button turns pointer events off when disabled, which would hide the title.
        className: "pointer-events-auto cursor-not-allowed",
      };
}
