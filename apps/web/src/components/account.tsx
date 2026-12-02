import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { sessionQuery } from "@/lib/queries";

/** The GitHub account Sift uses, in the header, with the account menu. */
export function Account() {
  const { data } = useQuery(sessionQuery);
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const who = !data.viewer
    ? "Not signed in to GitHub"
    : data.sample
      ? `Sample data, shown as ${data.viewer.login} would see it`
      : `Signed in as ${data.viewer.login}, with ${
          data.tokenSource === "gh" ? "your gh login" : "the token in GITHUB_TOKEN"
        }`;
  return (
    <>
      {data.sample && (
        <span className="rounded-full bg-warn-bg px-2.5 py-1 text-xs font-medium whitespace-nowrap text-warn">
          Sample data
        </span>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label="Account menu"
          className="cursor-pointer rounded-full text-[13px] text-muted-foreground hover:text-foreground"
        >
          {data.viewer ? (
            <Avatar user={data.viewer} label={who} className="size-8 border text-xs" />
          ) : (
            who
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(260px,calc(100vw-32px))]">
          <p className="m-0 px-2 py-1.5 text-[13px] text-muted-foreground">{who}</p>
          <Link
            to="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted"
          >
            <Settings aria-hidden="true" className="size-3.5 text-muted-foreground" />
            Settings
          </Link>
        </PopoverContent>
      </Popover>
    </>
  );
}
