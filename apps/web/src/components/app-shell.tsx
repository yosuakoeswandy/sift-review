// The frame around every page: the header with the brand and the current page.

import { Link, Outlet } from "@tanstack/react-router";
import { Account } from "@/components/account";
import { ThemeToggle } from "@/components/theme-toggle";

function SiftMark() {
  return (
    <span className="grid size-[22px] place-items-center rounded-md bg-primary text-primary-foreground">
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-[13px] fill-none stroke-current"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 5h18l-7 8v6l-4-2v-4z" />
      </svg>
    </span>
  );
}

export function AppShell() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b">
        <div className="gutter flex h-14 items-center gap-5">
          <Link
            to="/"
            className="flex items-center gap-2 rounded-md text-[15px] font-semibold tracking-[-0.01em]"
          >
            <SiftMark />
            Sift
          </Link>
          <nav aria-label="Main">
            <Link
              to="/"
              className="rounded-md px-2.5 py-1.5 font-medium text-muted-foreground hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
              activeOptions={{ exact: true }}
            >
              Inbox
            </Link>
          </nav>
          <div className="flex-1" />
          <ThemeToggle />
          <Account />
        </div>
      </header>
      <main className="gutter flex-1 py-6">
        <Outlet />
      </main>
    </div>
  );
}
