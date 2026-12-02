import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { nextThemeChoice, useTheme, type ThemeChoice } from "@/lib/theme";

const LABELS: Record<ThemeChoice, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

const ICONS = { system: Monitor, light: Sun, dark: Moon };

/** Steps through system, light and dark. */
export function ThemeToggle() {
  const { choice, setChoice } = useTheme();
  const Icon = ICONS[choice];
  const next = nextThemeChoice(choice);
  const label = `${LABELS[choice]}. Switch to ${LABELS[next].toLowerCase()}.`;

  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      data-theme-choice={choice}
      onClick={() => setChoice(next)}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
