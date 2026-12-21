import { describe, expect, it } from "vitest";

import { tokenizeBlocks, tokenizeInline } from "./markdown";

describe("tokenizeInline", () => {
  it("parses bold, italic, code, and [N] citation markers safely", () => {
    const out = tokenizeInline("Draw **2 cards** and *stay* with `x2` [1] or [0].");
    expect(out).toEqual([
      { type: "text", value: "Draw " },
      { type: "bold", value: "2 cards" },
      { type: "text", value: " and " },
      { type: "italic", value: "stay" },
      { type: "text", value: " with " },
      { type: "code", value: "x2" },
      { type: "text", value: " " },
      { type: "cite", value: "[1]", citeNumber: 1 },
      { type: "text", value: " or " },
      { type: "text", value: "[0]" },
      { type: "text", value: "." },
    ]);
  });

  it("leaves plain HTML tags as literal text tokens", () => {
    const out = tokenizeInline("<script>alert(1)</script> [2]");
    expect(out[0]).toEqual({ type: "text", value: "<script>alert(1)</script> " });
    expect(out[1]).toEqual({ type: "cite", value: "[2]", citeNumber: 2 });
  });
});

describe("tokenizeBlocks", () => {
  it("groups paragraphs, bullet lists, and numbered lists", () => {
    const out = tokenizeBlocks("Intro line.\n\n- Alpha\n- Beta\n\n1. First\n2. Second");
    expect(out).toEqual([
      { type: "p", text: "Intro line." },
      {
        type: "ul",
        items: [
          { id: "u-1", text: "Alpha" },
          { id: "u-2", text: "Beta" },
        ],
      },
      {
        type: "ol",
        items: [
          { id: "o-3", text: "First" },
          { id: "o-4", text: "Second" },
        ],
      },
    ]);
  });
});
