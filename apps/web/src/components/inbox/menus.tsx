// The filter, sort and group menus above the inbox list.

import { Ban, Check, ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const ITEM =
  "flex w-full cursor-pointer items-center gap-3 rounded-[5px] px-2 py-[7px] text-left text-[13px] hover:bg-muted";

function MenuButton({ children, active = false }: { children: ReactNode; active?: boolean }) {
  return (
    <PopoverTrigger asChild>
      <Button variant="outline" className={cn(active && "border-ring")}>
        {children}
        <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </Button>
    </PopoverTrigger>
  );
}

export interface FilterOption {
  value: string;
  label: string;
}

/** Any number of values. With `onToggleExcluded`, each value can also be ruled out. */
export function FilterMenu({
  label,
  options,
  selected,
  onToggle,
  excluded = [],
  onToggleExcluded,
}: {
  label: string;
  options: FilterOption[];
  selected: string[];
  onToggle: (value: string) => void;
  excluded?: string[];
  onToggleExcluded?: (value: string) => void;
}) {
  const [search, setSearch] = useState("");
  const shown = options.filter((option) =>
    option.label.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const count = selected.length + excluded.length;
  return (
    <Popover onOpenChange={() => setSearch("")}>
      <MenuButton active={count > 0}>
        {label}
        {count > 0 && <span className="text-muted-foreground tabular-nums">{count}</span>}
      </MenuButton>
      <PopoverContent aria-label={`Filter by ${label.toLowerCase()}`}>
        {options.length > 8 && (
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search"
            aria-label={`Search ${label.toLowerCase()}`}
            className="mb-1 h-8 w-full rounded-md border border-input bg-background px-2 text-[13px]"
          />
        )}
        <div className="max-h-72 overflow-auto">
          {shown.length === 0 && (
            <p className="m-0 px-2 py-1.5 text-[13px] text-muted-foreground">Nothing to choose</p>
          )}
          {shown.map(({ value, label: text }) => {
            const on = selected.includes(value);
            const off = excluded.includes(value);
            return (
              <div key={value} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-pressed={on}
                  className={cn(ITEM, "min-w-0 flex-1")}
                  onClick={() => onToggle(value)}
                >
                  <span
                    className={cn(
                      "min-w-0 flex-1 [overflow-wrap:anywhere]",
                      off && "text-muted-foreground line-through",
                    )}
                  >
                    {text}
                  </span>
                  {on && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
                </button>
                {onToggleExcluded && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn("size-7", off && "bg-muted text-foreground")}
                    aria-pressed={off}
                    aria-label={`Hide pull requests by ${text}`}
                    title={`Hide pull requests by ${text}`}
                    onClick={() => onToggleExcluded(value)}
                  >
                    <Ban aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Exactly one value; choosing closes the menu. */
export function ChoiceMenu<T extends string>({
  label,
  showValue = false,
  labels,
  value,
  onChange,
}: {
  label: string;
  /** Show the chosen value on the button. */
  showValue?: boolean;
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <Popover>
      <MenuButton>
        {showValue ? (
          <>
            <span className="text-[13px] font-normal text-muted-foreground">{label}</span>
            {labels[value]}
          </>
        ) : (
          label
        )}
      </MenuButton>
      <PopoverContent align="end" className="w-max min-w-44" aria-label={label}>
        {(Object.keys(labels) as T[]).map((option) => (
          <PopoverClose key={option} asChild>
            <button
              type="button"
              aria-pressed={option === value}
              className={ITEM}
              onClick={() => onChange(option)}
            >
              <span className="flex-1">{labels[option]}</span>
              <Check
                aria-hidden="true"
                className={cn("size-3.5", option !== value && "invisible")}
              />
            </button>
          </PopoverClose>
        ))}
      </PopoverContent>
    </Popover>
  );
}
