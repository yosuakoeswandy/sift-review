import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LogOut, Settings } from "lucide-react";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api } from "@/lib/api";
import { sessionQuery } from "@/lib/queries";

/** The GitHub account Sift uses, in the header, with the account menu. */
export function Account() {
  const { data } = useQuery(sessionQuery);
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  if (!data) return null;
  const who = !data.viewer
    ? "Not signed in to GitHub"
    : data.sample
      ? `Sample data, shown as ${data.viewer.login} would see it`
      : data.tokenSource === "sign-in"
        ? `Signed in as ${data.viewer.login}`
        : `Signed in as ${data.viewer.login}, with ${
            data.tokenSource === "gh" ? "your gh login" : "the token in GITHUB_TOKEN"
          }`;
  const signOut = async () => {
    setLeaving(true);
    try {
      await api.signOut();
    } finally {
      window.location.assign("/");
    }
  };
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
          {data.installations && (
            <p className="m-0 px-2 pb-1.5 text-[12px] text-muted-foreground">
              {data.installations.length > 0
                ? `Private repositories of ${data.installations.map((one) => one.account).join(", ")}, through Sift's GitHub App.`
                : "Sift's GitHub App is installed nowhere you can read: only public repositories show."}{" "}
              {data.installUrl && (
                <a
                  href={data.installUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  Install on another account
                </a>
              )}
            </p>
          )}
          <Link
            to="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted"
          >
            <Settings aria-hidden="true" className="size-3.5 text-muted-foreground" />
            Settings
          </Link>
          {data.mode === "server" && (
            <button
              type="button"
              disabled={leaving}
              onClick={() => void signOut()}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted disabled:opacity-60"
            >
              <LogOut aria-hidden="true" className="size-3.5 text-muted-foreground" />
              Sign out
            </button>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
