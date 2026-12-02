// Markdown that other people wrote on GitHub, with the HTML in it limited to
// HTML_ALLOWED. Links open in a new tab, and images are links: the page makes
// no request to any host but the local server, which also says so in its
// Content-Security-Policy.

import { createContext, useContext, type ComponentProps } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { type Options as Schema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];

/**
 * The HTML that GitHub Markdown may carry and that the page draws. An element
 * not listed is dropped and its text kept; `script` and `style` go with their
 * content. No attribute that loads anything survives: an image keeps its
 * address, and `ImageLink` turns it into a link. Comments are dropped.
 */
export const HTML_ALLOWED: Schema = {
  tagNames: [
    "details",
    "summary",
    "br",
    "kbd",
    "sub",
    "sup",
    "del",
    "ins",
    "b",
    "i",
    "strong",
    "em",
    "code",
    "pre",
    "blockquote",
    "p",
    "div",
    "span",
    ...HEADINGS,
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "hr",
    "a",
    "img",
    // The checkboxes of a GitHub task list.
    "input",
  ],
  attributes: {
    a: ["href"],
    img: ["src", "alt"],
    details: ["open"],
    ol: ["start"],
    th: ["colSpan", "rowSpan"],
    td: ["colSpan", "rowSpan"],
    input: [["type", "checkbox"], "checked", "disabled"],
    // Tells a task list apart; the list is drawn with classes of its own.
    ul: [["className", "contains-task-list"]],
  },
  required: { input: { type: "checkbox", disabled: true } },
  protocols: { href: ["http", "https", "mailto"], src: ["http", "https"] },
  strip: ["script", "style"],
  allowComments: false,
  allowDoctypes: false,
};

/** A web or mail address; null for anything else, such as "javascript:" or a place on this page. */
function safeUrl(url: string | undefined, base: string): string | null {
  if (!url || url.startsWith("#")) return null;
  try {
    const { protocol, href } = new URL(url, base);
    return ["http:", "https:", "mailto:"].includes(protocol) ? href : null;
  } catch {
    return null;
  }
}

const Base = createContext("https://github.com/");
/** True inside a link, where an image cannot be a link of its own. */
const InLink = createContext(false);

const LINK = "font-medium text-info underline underline-offset-[3px]";

function Anchor({ href, children }: ComponentProps<"a">) {
  const url = safeUrl(href, useContext(Base));
  if (!url) return <span>{children}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className={LINK}>
      <InLink value={true}>{children}</InLink>
    </a>
  );
}

function ImageLink({ src, alt }: ComponentProps<"img">) {
  const url = safeUrl(typeof src === "string" ? src : undefined, useContext(Base));
  const text = alt?.trim() ? alt : "Image";
  if (useContext(InLink) || !url) return <span>{text}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className={LINK}>
      {text}
    </a>
  );
}

const CODE = "font-mono text-[12.5px]";

const components: Components = {
  a: Anchor,
  img: ImageLink,
  // One level below the page's own headings.
  h1: ({ children }) => <h3 className="m-0 mt-1 text-base font-semibold">{children}</h3>,
  h2: ({ children }) => <h3 className="m-0 mt-1 text-base font-semibold">{children}</h3>,
  h3: ({ children }) => <h4 className="m-0 text-sm font-semibold">{children}</h4>,
  h4: ({ children }) => <h5 className="m-0 text-sm font-semibold">{children}</h5>,
  h5: ({ children }) => <h6 className="m-0 text-sm font-semibold">{children}</h6>,
  h6: ({ children }) => <h6 className="m-0 text-sm font-semibold">{children}</h6>,
  p: ({ children }) => <p className="m-0">{children}</p>,
  ul: ({ children, className }) => (
    <ul
      className={cn(
        "m-0 flex flex-col gap-1",
        className?.includes("contains-task-list") ? "list-none pl-0" : "list-disc pl-5",
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="m-0 flex list-decimal flex-col gap-1 pl-5">
      {children}
    </ol>
  ),
  input: ({ checked }) => (
    <input
      type="checkbox"
      disabled
      checked={checked ?? false}
      readOnly
      aria-label={checked ? "Done" : "Not done"}
      className="mr-2 size-3.5 align-[-2px]"
    />
  ),
  blockquote: ({ children }) => (
    <blockquote className="m-0 flex flex-col gap-2 border-l-2 pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  code: ({ children }) => (
    <code className={cn(CODE, "rounded bg-muted px-[5px] py-px")}>{children}</code>
  ),
  pre: ({ children }) => (
    <pre
      tabIndex={0}
      className={cn(
        CODE,
        "m-0 overflow-x-auto rounded-md bg-muted p-3 [overflow-wrap:normal] [&_code]:p-0",
      )}
    >
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div tabIndex={0} role="region" aria-label="Table" className="overflow-x-auto">
      <table className="border-collapse text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children, colSpan, rowSpan }) => (
    <th colSpan={colSpan} rowSpan={rowSpan} className="border px-2.5 py-1 text-left font-medium">
      {children}
    </th>
  ),
  td: ({ children, colSpan, rowSpan }) => (
    <td colSpan={colSpan} rowSpan={rowSpan} className="border px-2.5 py-1">
      {children}
    </td>
  ),
  details: ({ children, open }) => (
    <details open={open} className="flex flex-col gap-2 rounded-md border px-3 py-2">
      {children}
    </details>
  ),
  summary: ({ children }) => <summary className="cursor-pointer font-medium">{children}</summary>,
  kbd: ({ children }) => (
    <kbd className={cn(CODE, "rounded border bg-muted px-1 py-px text-xs")}>{children}</kbd>
  ),
  // Only what the page itself gives them.
  div: ({ children }) => <div>{children}</div>,
  span: ({ children }) => <span>{children}</span>,
  hr: () => <hr className="m-0 w-full border-t" />,
};

export function Markdown({
  text,
  base = "https://github.com/",
  className,
}: {
  text: string;
  /** The address relative links are relative to. */
  base?: string;
  className?: string;
}) {
  return (
    <Base value={base}>
      <div className={cn("flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere]", className)}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeRaw, [rehypeSanitize, HTML_ALLOWED]]}
          components={components}
          // Anchor and ImageLink decide what is an address.
          urlTransform={(url) => url}
        >
          {text}
        </ReactMarkdown>
      </div>
    </Base>
  );
}
