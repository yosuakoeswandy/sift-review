// Settings: what config.json or the environment says about triage, what
// pays for the agent, whether the agent tool can run, and the runs in the
// queue, all read only; on a shared Sift also the person's own settings.

import type { ProviderCheck, SettingsResponse } from "@sift/api-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Problem, WriteError } from "@/components/problem";
import { ProviderState } from "@/components/provider-state";
import { CopyButton } from "@/components/pull-request/copy-button";
import { RunProgress } from "@/components/pull-request/triage-control";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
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
          <Item name="Agent tool" setting={settings.names.provider}>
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
        </dl>
      </Section>

      <Section title="Agent tool check">
        {settings.triageDisabled ? (
          <p className="m-0 text-muted-foreground">{settings.triageDisabled}</p>
        ) : (
          settings.check && <Check label={settings.providerLabel} check={settings.check} />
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (autoTriage === null) {
    return (
      <p className="m-0 text-muted-foreground">
        Nothing to set: this Sift triages a pull request when someone opens it or asks.
      </p>
    );
  }
  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.savePersonalSettings({ autoTriage: next });
      await queryClient.invalidateQueries({ queryKey: settingsQuery.queryKey });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          className="mt-1"
          checked={autoTriage}
          disabled={busy}
          onChange={(event) => void change(event.target.checked)}
        />
        <span>
          Triage the pull requests that request my review
          <span className="block text-[13px] text-muted-foreground">
            Each refresh of your inbox starts a run for them, paid for by this deployment. Off: Sift
            triages a pull request when you open it or ask.
          </span>
        </span>
      </label>
      {error && <WriteError>The setting was not saved. {error}</WriteError>}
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
        {setting && <code className="block font-mono text-[11.5px]">{setting}</code>}
      </dt>
      <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

function Check({ label, check }: { label: string; check: ProviderCheck }) {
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
      <ProviderState label={label} check={check} />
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
