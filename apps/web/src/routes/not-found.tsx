import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function NotFoundPage() {
  return (
    <div className="flex max-w-xl flex-col items-start gap-3">
      <h1 className="text-lg font-semibold tracking-[-0.01em]">Page not found</h1>
      <p className="text-muted-foreground">
        Sift has no page at this address. A pull request lives at /owner/repo/pull/number, the same
        path as on GitHub.
      </p>
      <Button asChild variant="outline" size="sm">
        <Link to="/">Go to the inbox</Link>
      </Button>
    </div>
  );
}
