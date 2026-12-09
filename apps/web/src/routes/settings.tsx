// Settings: what config.json or the environment says about triage, what
// pays for the agent, what keeps a run in its folders, whether the agent tool
// can run, and the runs in the queue, all read only; on a shared Sift also the
// person's own settings, and what its runs cost and who caused them.

import type { ProviderCheck, SettingsResponse, Spending } from "@sift/api-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Problem, WriteError } from "@/components/problem";
import { ProviderState } from "@/components/provider-state";
import { CopyButton } from "@/components/pull-request/copy-button";
import { RunProgress } from "@/components/pull-request/triage-control";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { plural, relativeTime } from "@/lib/format";
import { settingsQuery, triageQueueQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function SettingsPage() {
  const settings = useQuery(settingsQuery);
  if (settings.data) return <Settings settings={settings.data} />;
  if (settings.isError) {
    return <Problem error={settings.error} retry={() => void settings.refetch()} />;
  }
  return <p className="text-[13px] text-muted-foreground">Loading…</p>;
}

function Settings({ settings }: { settings: SettingsResponse }) {
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
      <header className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">Settings</h1>
        {settings.configFile === null ? (
          <p className="m-0 text-muted-foreground">
            Sift reads these from its environment when it starts. To change one, change the variable
            and start Sift again.
          </p>
        ) : (
          <>
            <p className="m-0 text-muted-foreground">
              Sift reads these from its settings file when it starts. To change one, edit the file
              and start Sift again.
            </p>
            <p className="m-0 flex min-w-0 items-center gap-1 text-[13px]">
              <code className="min-w-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[12.5px] [overflow-wrap:anywhere]">
                {settings.configFile}
              </code>
              <CopyButton text={settings.configFile} label="Copy the path of config.json" />
            </p>
          </>
        )}
      </header>

      {settings.personal && (
        <Section title="Your settings">
          <Personal autoTriage={settings.personal.autoTriage} />
        </Section>
      )}

      <Section title={settings.personal ? "Set by this deployment" : "Triage"}>
        <dl className="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-6 gap-y-3">
          <Item
            name={settings.boundary.name === "no-tool" ? "Agent" : "Agent tool"}
            setting={settings.names.provider}
          >
            {settings.providerLabel}
            {!settings.providerTested && (
              <span className="mt-0.5 block text-[13px] text-warn">
                Untested: Sift has never run this provider against the real tool. Expect it to fail;
                Sift's README says how to help test it.
              </span>
            )}
          </Item>
          {!settings.triageDisabled && (
            <Item
              name="Paid by"
              setting={settings.credential === "api-key" ? "ANTHROPIC_API_KEY" : null}
            >
              {settings.credential === "organization" ? (
                <>
                  The organization of each repository, through Sift's GitHub App
                  <span className="block text-[13px] text-muted-foreground">
                    Its Copilot pays for the run. The App must be installed on the organization with
                    Copilot Requests: read.
                  </span>
                </>
              ) : settings.provider === "claude-api" ? (
                <>
                  The Anthropic API key in Sift's environment
                  <span className="block text-[13px] text-muted-foreground">
                    Every run is charged to it. The key stays in Sift's own process.
                  </span>
                </>
              ) : settings.credential === "api-key" ? (
                <>
                  The API key of this deployment
                  <span className="block text-[13px] text-muted-foreground">
                    Every run is charged to it. The agent tool never sees the key.
                  </span>
                </>
              ) : (
                <>
                  Your own sign-in to {settings.providerLabel}
                  <span className="block text-[13px] text-muted-foreground">
                    Runs use your subscription.
                  </span>
                </>
              )}
            </Item>
          )}
          <Item name="Model" setting={settings.names.model}>
            <code className="font-mono text-[13px]">{settings.model}</code>
            {settings.modelIsDefault && (
              <span className="block text-[13px] text-muted-foreground">
                Sift's default for this provider; the setting names none.
              </span>
            )}
          </Item>
          <Item name="Automatic triage" setting={settings.names.autoTriage}>
            {settings.autoTriage ? "On" : "Off"}
            <span className="block text-[13px] text-muted-foreground">
              {settings.autoTriage
                ? `Each inbox refresh triages the pull requests that request your review. Runs spend ${settings.credential === "login" ? "your agent subscription" : "the deployment's money"}.`
                : "Sift triages a pull request when you open it or ask. Turn this on to triage every pull request that requests your review."}
            </span>
          </Item>
          <Item name="Time limit" setting={settings.names.timeoutMinutes}>
            {settings.timeoutMinutes} minutes per run
          </Item>
          {!settings.triageDisabled && (
            <Item
              name="Around a run"
              setting={
                settings.source === "environment" && settings.boundary.name !== "no-tool"
                  ? "SIFT_RUN_BOUNDARY"
                  : null
              }
            >
              <Boundary settings={settings} />
            </Item>
          )}
        </dl>
      </Section>

      {settings.spending && (
        <Section title="Runs and what they cost">
          <SpendingView spending={settings.spending} />
        </Section>
      )}

      <Section title={settings.boundary.name === "no-tool" ? "Agent check" : "Agent tool check"}>
        {settings.triageDisabled ? (
          <p className="m-0 text-muted-foreground">{settings.triageDisabled}</p>
        ) : (
          settings.check && (
            <Check
              label={settings.providerLabel}
              check={settings.check}
              tool={settings.boundary.name !== "no-tool"}
            />
          )
        )}
      </Section>

      {!settings.triageDisabled && (
        <Section title="Queue">
          <Queue />
        </Section>
      )}
    </div>
  );
}

function Personal({ autoTriage }: { autoTriage: boolean | null }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: api.savePersonalSettings,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQuery.queryKey }),
  });
  if (autoTriage === null) {
    return (
      <p className="m-0 text-muted-foreground">
        Nothing to set: this Sift triages a pull request when someone opens it or asks.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          className="mt-1"
          checked={autoTriage}
          disabled={save.isPending}
          onChange={(event) => save.mutate({ autoTriage: event.target.checked })}
        />
        <span>
          Triage the pull requests that request my review
          <span className="block text-[13px] text-muted-foreground">
            Each refresh of your inbox starts a run for them, paid for by this deployment. Off: Sift
            triages a pull request when you open it or ask.
          </span>
        </span>
      </label>
      {save.error && <WriteError>The setting was not saved. {save.error.message}</WriteError>}
    </div>
  );
}

/** What keeps a run's agent to its folders, besides the tool's own rules and Sift's checks. */
function Boundary({ settings }: { settings: SettingsResponse }) {
  const { boundary } = settings;
  if (boundary.name === "no-tool") {
    return (
      <>
        No agent tool is started
        <span className="block text-[13px] text-muted-foreground">
          Sift calls the model over its API, and all the model can do is call Sift's own functions:
          read the repository at the pull request's commit, and hand in the triage. No process
          exists that could open another file or reach the network for it.
        </span>
      </>
    );
  }
  if (boundary.name === "none") {
    return settings.source === "environment" ? (
      <>
        <span className="text-warn">No boundary of the operating system</span>
        <span className="block text-[13px] text-muted-foreground">
          The agent tool runs with Sift's own rights; only its own rules and Sift's checks keep a
          run in its folders. For trying Sift on one machine, not for other people.
        </span>
      </>
    ) : (
      <>
        The agent tool's own rules and Sift's checks
        <span className="block text-[13px] text-muted-foreground">
          The agent has no shell and may read only the run's folders. It runs with your own rights;
          no boundary of the operating system surrounds it.
        </span>
      </>
    );
  }
  if (!boundary.ok) {
    return (
      <>
        <span className="text-bad">The boundary cannot be set up, so runs will not start</span>
        {boundary.detail && <span className="block text-[13px]">{boundary.detail}</span>}
      </>
    );
  }
  return (
    <>
      A boundary of the operating system{boundary.detail ? `: ${boundary.detail}` : ""}
      <span className="block text-[13px] text-muted-foreground">
        The agent tool reaches the run's folders and nothing else on this machine
        {settings.credential === "organization"
          ? ", and the network"
          : ", and on the network only the port numbers of Sift's tools and the key proxy"}
        , even if a pull request talks it into trying.
      </span>
    </>
  );
}

/** Dollars: cents from a dollar up, tenths of a cent below. */
function usd(amount: number): string {
  return `$${amount.toFixed(amount >= 1 || amount === 0 ? 2 : 3)}`;
}

const runs = (count: number) => plural(count, "run");

/** What the deployment's runs cost today and this month, its limits, and who caused the runs. */
function SpendingView({ spending }: { spending: Spending }) {
  const { today, month, limits, limitNames, people } = spending;
  const ends = new Date(spending.dayEnds).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const share = Math.round(spending.automaticShare * 100);
  const unreported = month.runsWithoutCost;
  return (
    <div className="flex flex-col gap-4">
      <dl className="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-6 gap-y-3">
        <Item name="Today" setting={null}>
          {runs(today.runs)}, {usd(today.costUsd)}
          <span className="block text-[13px] text-muted-foreground">
            The day ends at {ends} (midnight in UTC).
          </span>
        </Item>
        <Item name="This month" setting={null}>
          {runs(month.runs)}, {usd(month.costUsd)}
        </Item>
        <Item name="Runs a day" setting={limitNames.runsPerDay}>
          {limits.runsPerDay === null ? "No limit" : `At most ${limits.runsPerDay}, for everybody`}
        </Item>
        <Item name="Runs a day, one person" setting={limitNames.runsPerPersonPerDay}>
          {limits.runsPerPersonPerDay === null
            ? "No limit"
            : `At most ${limits.runsPerPersonPerDay}`}
        </Item>
        <Item name="Money a day" setting={limitNames.usdPerDay}>
          {limits.usdPerDay === null ? "No limit" : `At most ${usd(limits.usdPerDay)}`}
        </Item>
      </dl>
      <p className="m-0 text-[13px] text-muted-foreground">
        At a limit Sift starts no more runs until the day ends, and says so when you ask for one.
        Automatic runs stop earlier, at {share}% of a limit. A run that has started is not stopped.
        Costs are what the agent tool reported for each run, at list prices; the bill is the API
        key's.
        {unreported > 0 &&
          ` ${runs(unreported)} this month ended without a reported cost, because ${unreported === 1 ? "it was" : "they were"} stopped or failed mid-way; ${unreported === 1 ? "its" : "their"} cost is not in these sums.`}
      </p>
      {people.length === 0 ? (
        <p className="m-0 text-muted-foreground">Nobody has caused a run this month.</p>
      ) : (
        <table className="w-full border-collapse text-left text-[13px] tabular-nums">
          <caption className="sr-only">Who caused the runs of this month</caption>
          <thead>
            <tr className="text-muted-foreground">
              <th scope="col" className="py-1 pr-4 font-normal">
                Caused by
              </th>
              <th scope="col" className="py-1 pr-4 text-right font-normal">
                Today
              </th>
              <th scope="col" className="py-1 pr-4 text-right font-normal">
                This month
              </th>
              <th scope="col" className="py-1 pr-4 text-right font-normal">
                Of those, automatic
              </th>
              <th scope="col" className="py-1 text-right font-normal">
                Cost this month
              </th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.login} className="border-t">
                <th scope="row" className="py-1.5 pr-4 font-medium [overflow-wrap:anywhere]">
                  {person.login}
                </th>
                <td className="py-1.5 pr-4 text-right">{person.runsToday}</td>
                <td className="py-1.5 pr-4 text-right">{person.runsThisMonth}</td>
                <td className="py-1.5 pr-4 text-right">{person.automaticThisMonth}</td>
                <td className="py-1.5 text-right">{usd(person.costUsdThisMonth)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-lg border bg-card">
      <h2 className="m-0 border-b px-4 py-2.5 text-[15px] font-semibold">{title}</h2>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Item({
  name,
  setting,
  children,
}: {
  name: string;
  setting: string | null;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">
        {name}
        {setting && (
          <code className="block font-mono text-[11.5px] [overflow-wrap:anywhere]">{setting}</code>
        )}
      </dt>
      <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

function Check({ label, check, tool }: { label: string; check: ProviderCheck; tool: boolean }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try {
      queryClient.setQueryData(settingsQuery.queryKey, await api.settings(true));
    } catch {
      await queryClient.invalidateQueries({ queryKey: settingsQuery.queryKey });
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <ProviderState label={label} check={check} tool={tool} />
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground">
        <span>Checked {relativeTime(check.checkedAt)}</span>
        <Button variant="outline" size="sm" className="h-7" disabled={busy} onClick={again}>
          <RefreshCw
            aria-hidden="true"
            className={cn("size-3.5", busy && "motion-safe:animate-spin")}
          />
          Check again
        </Button>
      </div>
    </div>
  );
}

function Queue() {
  const { data } = useQuery(triageQueueQuery);
  if (!data) return null;
  if (data.runs.length === 0) {
    return <p className="m-0 text-muted-foreground">No run is waiting or running.</p>;
  }
  return (
    <ol aria-label="Runs" className="m-0 flex list-none flex-col gap-2 p-0">
      {data.runs.map(({ repo, number, title, run }) => (
        <li key={run.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {repo === null || number === null ? (
            <span className="min-w-0 flex-1 text-muted-foreground">
              Another run, of a repository you cannot read
            </span>
          ) : (
            <Link
              to="/$owner/$repo/pull/$number"
              params={{ owner: repo.owner, repo: repo.name, number: String(number) }}
              className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere] underline-offset-[3px] hover:underline"
            >
              {title}{" "}
              <span className="font-normal text-muted-foreground">
                {repo.owner}/{repo.name} #{number}
              </span>
            </Link>
          )}
          <RunProgress run={run} className="text-muted-foreground" />
          {run.trigger === "automatic" && (
            <span className="text-xs text-muted-foreground">automatic</span>
          )}
        </li>
      ))}
    </ol>
  );
}
