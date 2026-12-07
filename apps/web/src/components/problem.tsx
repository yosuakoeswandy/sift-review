import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ApiRequestError } from "@/lib/api";

const TITLES: Partial<Record<string, string>> = {
  "signed-out": "Your sign-in to Sift has ended",
  "github-auth": "Sift is not signed in to GitHub",
  "github-forbidden": "GitHub does not let your token read this",
  "github-not-found": "Not found on GitHub",
  "github-rate-limited": "GitHub is limiting requests",
  "github-unavailable": "GitHub did not answer",
};

/** A page that could not be loaded, and why. */
export function Problem({ error, retry }: { error: Error; retry?: () => void }) {
  const code = error instanceof ApiRequestError ? error.code : null;
  return (
    <div role="alert" className="flex max-w-xl flex-col items-start gap-3">
      <h1 className="text-lg font-semibold tracking-[-0.01em]">
        {(code && TITLES[code]) ?? "This page could not be loaded"}
      </h1>
      <p className="text-muted-foreground">{error.message}</p>
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A problem that leaves the page usable. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg bg-warn-bg px-3 py-2 text-[13px] text-warn"
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Why a change next to it was not made, under the control that made it. */
export function WriteError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="m-0 w-full text-[13px] text-bad [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}
