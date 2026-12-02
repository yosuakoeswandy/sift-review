// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { HTML_ALLOWED, Markdown } from "../src/components/markdown";

afterEach(cleanup);

/**
 * What the allowlist lets through, before the page's own components draw it.
 * Tested on its own, so that it holds even if a component passes on more.
 */
function sanitized(text: string): HTMLElement {
  const html = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, HTML_ALLOWED)
    .use(rehypeStringify)
    .processSync(text)
    .toString();
  const element = document.createElement("div");
  // Parsed only; jsdom loads nothing.
  element.innerHTML = html;
  return element;
}

const show = (text: string) =>
  render(<Markdown text={text} base="https://github.com/acme/shop/pull/88" />).container;

describe("Markdown from GitHub", () => {
  it("renders the GitHub flavour", () => {
    const page = show(
      "# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] not\n\n~~old~~ **new** `code`",
    );
    expect(screen.getByRole("heading", { name: "Title" })).toBeTruthy();
    expect(screen.getAllByRole("cell")).toHaveLength(2);
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
    expect(page.querySelector("del")?.textContent).toBe("old");
  });

  it("draws the HTML that GitHub allows", () => {
    const page = show(
      "<details open><summary>Release notes</summary>\n\nPress <kbd>Ctrl</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <ins>new</ins> <del>old</del>, <b>b</b> <i>i</i>\n\n</details>\n\n" +
        '<table><tr><th colspan="2">Both</th></tr><tr><td rowspan="2">a</td><td>b</td></tr></table>\n\n' +
        '<ol start="3"><li>three</li></ol>\n\n<p>Para<br>graph</p><hr>',
    );
    const details = page.querySelector("details");
    expect(details?.open).toBe(true);
    expect(details?.querySelector("summary")?.textContent).toBe("Release notes");
    for (const tag of ["kbd", "sub", "sup", "ins", "del", "b", "i", "br", "hr"]) {
      expect(page.querySelector(tag), tag).not.toBeNull();
    }
    expect(page.querySelector("th")?.colSpan).toBe(2);
    expect(page.querySelector("td")?.rowSpan).toBe(2);
    expect(page.querySelector("ol")?.start).toBe(3);
  });

  it("drops other elements and keeps their text, but not that of script and style", () => {
    const page = show(
      '<form action="https://x.example"><button>Press</button><marquee>moving</marquee></form>\n\n' +
        "<script>alert(1)</script><style>body { display: none }</style>\n\n<custom-thing>inside</custom-thing>",
    );
    expect(page.querySelector("form, button, marquee, script, style, custom-thing")).toBeNull();
    expect(page.textContent).toContain("Press");
    expect(page.textContent).toContain("moving");
    expect(page.textContent).toContain("inside");
    expect(page.textContent).not.toContain("alert");
    expect(page.textContent).not.toContain("display");
  });

  it("drops every attribute that is not listed", () => {
    const html =
      '<div style="color: red" class="x" id="y" name="z" onclick="alert(1)" title="t" data-x="1">' +
      '<span style="position: fixed" class="x" id="y2">text</span></div>\n\n' +
      '<p align="center" dir="rtl">p</p><a href="https://example.com" id="a" name="b" target="_self" onmouseover="alert(1)">a</a>';
    for (const element of sanitized(html).querySelectorAll("*")) {
      for (const { name } of element.attributes) {
        expect(["href"], `${element.tagName} ${name}`).toContain(name);
      }
    }
    for (const element of show(html).querySelectorAll("*")) {
      for (const { name } of element.attributes) {
        expect(["class", "href", "target", "rel"], `${element.tagName} ${name}`).toContain(name);
      }
    }
    expect(screen.getByRole("link", { name: "a" }).getAttribute("target")).toBe("_blank");
  });

  it("makes no request, whatever the HTML asks for", () => {
    const html = [
      '<img src="https://x.example/1.png" srcset="https://x.example/2.png 2x" alt="Shot" onerror="alert(1)">',
      '<picture><source srcset="https://x.example/3.webp"><img src="https://x.example/4.png"></picture>',
      '<video src="https://x.example/5.mp4" poster="https://x.example/6.png"><source src="https://x.example/7.mp4"><track src="https://x.example/8.vtt"></video>',
      '<audio src="https://x.example/9.mp3"></audio>',
      '<iframe src="https://x.example/frame"></iframe>',
      '<object data="https://x.example/obj"></object><embed src="https://x.example/embed">',
      '<svg><image href="https://x.example/10.png" xlink:href="https://x.example/11.png"></image><use href="https://x.example/s.svg#a"></use></svg>',
      '<math><mi xlink:href="https://x.example/m">m</mi></math>',
      '<style>p { background: url("https://x.example/12.png") }</style>',
      '<div style="background-image: url(https://x.example/13.png)">styled</div>',
      '<table background="https://x.example/14.png"><tr><td background="https://x.example/15.png">cell</td></tr></table>',
      '<body background="https://x.example/16.png">',
      '<link rel="stylesheet" href="https://x.example/s.css"><link rel="prefetch" href="https://x.example/p">',
      '<meta http-equiv="refresh" content="0; url=https://x.example/r"><base href="https://x.example/">',
      '<input type="image" src="https://x.example/17.png">',
      '<a href="https://x.example/ok" ping="https://x.example/ping">link</a>',
    ].join("\n\n");
    const page = show(html);
    const loads = ["src", "srcset", "style", "background", "poster", "data", "ping", "xlink:href"];
    for (const element of page.querySelectorAll("*")) {
      for (const attribute of loads) {
        expect(element.hasAttribute(attribute), `${element.tagName} ${attribute}`).toBe(false);
      }
      if (element.tagName !== "A") {
        expect(element.hasAttribute("href"), `${element.tagName} href`).toBe(false);
      }
    }
    expect(
      page.querySelector(
        "img, picture, source, video, audio, track, iframe, object, embed, svg, image, use, math, style, link, meta, base",
      ),
    ).toBeNull();
    expect(page.querySelector('input:not([type="checkbox"])')).toBeNull();
    // What the allowlist lets through: only an image's address, which the page makes a link.
    const allowed = sanitized(html);
    expect(allowed.querySelectorAll("[src]")).toHaveLength(2);
    for (const element of allowed.querySelectorAll("*")) {
      const names = [...element.attributes].map((attribute) => attribute.name);
      if (element.tagName === "IMG") expect(names.filter((n) => n !== "alt")).toEqual(["src"]);
      else if (element.tagName === "A") expect(names).toEqual(["href"]);
      // A task-list checkbox is the only input there can be.
      else if (element.tagName === "INPUT") expect(names).toEqual(["type", "disabled"]);
      else expect(names, element.tagName).toEqual([]);
    }
    expect(
      allowed.querySelector(
        "picture, source, video, audio, track, iframe, object, embed, svg, image, use, math, style, link, meta, base",
      ),
    ).toBeNull();
    // The image is still there, as a link.
    expect(screen.getByRole("link", { name: "Shot" }).getAttribute("href")).toBe(
      "https://x.example/1.png",
    );
    expect(page.textContent).toContain("styled");
    expect(page.textContent).toContain("cell");
  });

  it("leaves out HTML comments, as GitHub does", () => {
    const text = "<!-- Describe your change -->\n\nText <!-- here --> too";
    expect(sanitized(text).innerHTML).not.toContain("<!--");
    const page = show(text);
    expect(page.textContent?.trim()).toMatch(/^Text\s+too$/);
    expect(page.innerHTML).not.toContain("<!--");
  });

  it("does not make links of addresses that are not web or mail addresses, in HTML either", () => {
    const html =
      '<a href="javascript:alert(1)">one</a> <a href="data:text/html,x">two</a> <img src="javascript:alert(1)" alt="three">';
    const page = show(html);
    expect(page.querySelector("a, img")).toBeNull();
    expect(page.textContent).toBe("one two three");
    expect(sanitized(html).querySelectorAll("[href], [src]")).toHaveLength(0);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html,hi",
    "vbscript:x",
    "file:///etc/passwd",
    "#place",
  ])("does not make a link of %s", (href) => {
    const page = show(`[text](${href})`);
    expect(page.querySelector("a")).toBeNull();
    expect(page.textContent).toBe("text");
  });

  it("opens links in a new tab, without telling them where the person came from", () => {
    show("[text](https://example.com/a) and https://example.com/b");
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toContain("noreferrer");
    }
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("takes a relative link as relative to GitHub", () => {
    show("[issue](../issues/3) [other](/acme/web)");
    expect(screen.getAllByRole<HTMLAnchorElement>("link").map((link) => link.href)).toEqual([
      "https://github.com/acme/shop/issues/3",
      "https://github.com/acme/web",
    ]);
  });

  it("shows an image as a link, and loads nothing", () => {
    const page = show("![A shot](https://example.com/a.png) ![](https://example.com/b.png)");
    expect(page.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "A shot" }).getAttribute("href")).toBe(
      "https://example.com/a.png",
    );
    expect(screen.getByRole("link", { name: "Image" })).toBeTruthy();
  });

  it("does not put a link in a link for an image that is one", () => {
    const page = show("[![Badge](https://example.com/a.svg)](https://example.com/run)");
    expect(page.querySelectorAll("a")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Badge" }).getAttribute("href")).toBe(
      "https://example.com/run",
    );
  });

  it("does not make a link of an image whose address is not one", () => {
    expect(show("![A shot](javascript:alert(1))").querySelector("a, img")).toBeNull();
  });
});
