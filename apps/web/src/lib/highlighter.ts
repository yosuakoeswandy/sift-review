// Shiki, loaded only when a diff is first highlighted. Its JavaScript regex engine
// needs no WebAssembly, which the page's content security policy does not allow.

import type { HighlighterCore, ThemedTokenWithVariants } from "shiki/core";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { bundledLanguages } from "shiki/langs";
import githubDark from "shiki/themes/github-dark.mjs";
import githubLight from "shiki/themes/github-light.mjs";
import type { CodeToken } from "@/lib/highlight";

/** File extensions that are not themselves a language's name or alias. */
const EXTENSIONS: Record<string, string> = {
  h: "c",
  hpp: "cpp",
  hh: "cpp",
  cc: "cpp",
  cxx: "cpp",
  ex: "elixir",
  exs: "elixir",
  ml: "ocaml",
  pl: "perl",
  svg: "xml",
  m: "objective-c",
  mm: "objective-cpp",
  env: "dotenv",
};

/** Files known by their whole name. */
const NAMES: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
};

/** The language a file is highlighted as, or null for none. */
export function languageOf(path: string): string | null {
  const name = (path.split("/").pop() ?? "").toLowerCase();
  if (Object.hasOwn(NAMES, name)) return NAMES[name] ?? null;
  if (name === ".env" || name.startsWith(".env.")) return "dotenv";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1);
  const language = EXTENSIONS[extension] ?? extension;
  return Object.hasOwn(bundledLanguages, language) ? language : null;
}

/** Lines longer than this are left plain: tokenizing them is slow and rarely useful. */
const MAX_LINE_LENGTH = 1000;

let highlighter: Promise<HighlighterCore> | null = null;
const loading = new Map<string, Promise<void>>();

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [githubLight, githubDark],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }).catch((error: unknown) => {
    // Not kept, so that a chunk that failed to load is fetched again next time.
    highlighter = null;
    throw error;
  });
  return highlighter;
}

async function load(core: HighlighterCore, language: string) {
  if (core.getLoadedLanguages().includes(language)) return;
  let promise = loading.get(language);
  if (!promise) {
    const input = bundledLanguages[language as keyof typeof bundledLanguages];
    promise = core.loadLanguage(input).catch((error: unknown) => {
      loading.delete(language);
      throw error;
    });
    loading.set(language, promise);
  }
  await promise;
}

/**
 * Tokens for each line of `code`, which is lines joined by "\n". A colour that is
 * the theme's own text colour is left out, so the line keeps the page's.
 */
export async function tokenize(code: string, language: string): Promise<CodeToken[][]> {
  const core = await getHighlighter();
  await load(core, language);
  const fg = {
    light: core.getTheme("github-light").fg.toLowerCase(),
    dark: core.getTheme("github-dark").fg.toLowerCase(),
  };
  const lines = core.codeToTokensWithThemes(code, {
    lang: language,
    themes: { light: "github-light", dark: "github-dark" },
    tokenizeMaxLineLength: MAX_LINE_LENGTH,
  });
  const colour = (token: ThemedTokenWithVariants, theme: "light" | "dark") => {
    const value = token.variants[theme]?.color?.toLowerCase();
    return value && value !== fg[theme] ? value : undefined;
  };
  return lines.map((line) =>
    line.map((token) => ({
      text: token.content,
      light: colour(token, "light"),
      dark: colour(token, "dark"),
    })),
  );
}
