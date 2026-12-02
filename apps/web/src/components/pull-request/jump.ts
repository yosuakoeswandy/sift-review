// Going to a place in Files changed, which may have to be opened and drawn first.

import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/** Something to scroll to once it is there. */
export interface Jump {
  /** The first of these that exists. */
  ids: string[];
  block: "start" | "center";
  /** What the keyboard goes on from. */
  focus: string;
}

/** Scrolls after the next drawing, when what was closed is there. */
export function useJump(): (jump: Jump) => void {
  const [jump, setJump] = useState<Jump | null>(null);
  useEffect(() => {
    if (!jump) return;
    for (const id of jump.ids) {
      const element = document.getElementById(id);
      if (!element) continue;
      element.scrollIntoView({ block: jump.block });
      break;
    }
    document.getElementById(jump.focus)?.focus({ preventScroll: true });
  }, [jump]);
  return setJump;
}

/**
 * Calls back every time the person comes to a place that the address names,
 * also when it is the same one again. Called while drawing, so it may only set
 * state of the component that uses it.
 * @returns the fragment of the address
 */
export function useArrival(onArrive: (hash: string) => void): string {
  const hash = useLocation({ select: (location) => location.hash });
  const visit = useLocation({ select: ({ state }) => state.__TSR_key });
  const place = `${visit} ${hash}`;
  const [seen, setSeen] = useState<string | null>(null);
  if (seen !== place) {
    setSeen(place);
    onArrive(hash);
  }
  return hash;
}
