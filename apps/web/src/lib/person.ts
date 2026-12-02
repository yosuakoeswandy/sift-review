/** "mira-k" is MK, "dnovak" is DN, "acme/web" is AW. */
export function initials(login: string): string {
  const parts = login.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const [first = "?", second] = parts;
  const letters = second ? `${[...first][0]}${[...second][0]}` : [...first].slice(0, 2).join("");
  return letters.toUpperCase();
}

/** Dark enough for white text in both themes. */
const COLORS = [
  "#7c3aed",
  "#0f766e",
  "#b45309",
  "#475569",
  "#be185d",
  "#1d4ed8",
  "#15803d",
  "#b91c1c",
];

/** Always the same colour for the same person. Never the only way to tell people apart. */
export function personColor(login: string): string {
  let hash = 0;
  for (const ch of login.toLowerCase()) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return COLORS[hash % COLORS.length] ?? "#475569";
}
