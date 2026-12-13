// The syntax colours of the dark theme: few, saturated colours on a nearly
// black surface, close to those of JetBrains Fleet. The light theme is GitHub's.

import type { ThemeRegistration } from "shiki/core";

/** The text colour of code. A token in it keeps the page's own text colour. */
const PLAIN = "#d6d6dd";

const COLOURS = {
  comment: "#7d7d7d",
  keyword: "#83d6c5",
  string: "#e394dc",
  /** Numbers, escapes and other literal values. */
  value: "#ebc88d",
  function: "#efb080",
  /** Types, classes, and the tags of markup. */
  type: "#87c3ff",
  /** Properties, fields and keys. */
  property: "#aa9bf5",
  attribute: "#aaa0fa",
  decorator: "#a8cc7c",
  invalid: "#f14c4c",
};

const rule = (foreground: string, scope: string[]) => ({ scope, settings: { foreground } });

export const SIFT_DARK = "sift-dark";

export const siftDark: ThemeRegistration = {
  name: SIFT_DARK,
  type: "dark",
  fg: PLAIN,
  bg: "#0c0c0c",
  colors: { "editor.foreground": PLAIN, "editor.background": "#0c0c0c" },
  tokenColors: [
    rule(COLOURS.comment, ["comment", "punctuation.definition.comment", "string.comment"]),
    rule(COLOURS.keyword, [
      "keyword",
      "storage",
      "storage.type",
      "storage.modifier",
      "variable.language",
      "constant.language",
      "punctuation.definition.list.begin.markdown",
    ]),
    // Signs such as = and => read as punctuation; words such as typeof stay keywords.
    rule(PLAIN, [
      "keyword.operator",
      "storage.type.function.arrow",
      "punctuation",
      "meta.brace",
      "variable",
      "variable.other.constant",
      "variable.parameter",
      "meta.template.expression",
      "string punctuation.section.embedded source",
      "string meta.embedded",
    ]),
    rule(COLOURS.keyword, [
      "keyword.operator.new",
      "keyword.operator.expression",
      "keyword.operator.wordlike",
      "keyword.operator.word",
      "keyword.operator.logical.python",
      "variable.language.this",
      "variable.language.super",
    ]),
    rule(COLOURS.string, [
      "string",
      "punctuation.definition.string",
      "string.regexp",
      "markup.inline.raw",
      "markup.fenced_code.block",
    ]),
    rule(COLOURS.value, [
      "constant",
      "constant.numeric",
      "constant.character.escape",
      "keyword.other.unit",
      "entity.name.constant",
      "variable.other.enummember",
      "support.constant",
    ]),
    rule(COLOURS.function, [
      "entity.name.function",
      "support.function",
      "meta.function-call entity.name.function",
      "variable.function",
      "meta.diff.range",
    ]),
    rule(COLOURS.type, [
      "entity.name.type",
      "entity.name.class",
      "entity.name.namespace",
      "entity.other.inherited-class",
      "support.type",
      "support.class",
      "entity.name.tag",
      "markup.heading",
      "markup.heading entity.name",
      "markup.underline.link",
      "string.other.link",
      "constant.other.reference.link",
    ]),
    rule(COLOURS.property, [
      "variable.other.property",
      "variable.other.object.property",
      "variable.other.member",
      "meta.object-literal.key",
      "meta.property-name",
      "support.type.property-name",
      "entity.name.tag.yaml",
      "meta.diff.header",
    ]),
    rule(COLOURS.attribute, ["entity.other.attribute-name"]),
    rule(COLOURS.decorator, [
      "meta.decorator",
      "meta.decorator variable.other.readwrite",
      "meta.decorator entity.name.function",
      "punctuation.decorator",
      "entity.name.function.decorator",
      "storage.type.annotation",
      "markup.inserted",
      "punctuation.definition.inserted",
    ]),
    rule(COLOURS.comment, ["markup.quote"]),
    rule(COLOURS.invalid, [
      "invalid",
      "message.error",
      "markup.deleted",
      "punctuation.definition.deleted",
    ]),
  ],
};
