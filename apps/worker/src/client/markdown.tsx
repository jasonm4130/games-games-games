import { Tooltip } from "radix-ui";
import type { ReactNode } from "react";

import type { Citation } from "../shared/types";
import { playParchmentRustle } from "./foley";
import { sourceLabel } from "./theme";

export interface InlineToken {
  type: "text" | "bold" | "italic" | "code" | "cite";
  value: string;
  citeNumber?: number;
}

/**
 * Tokenize a single line into safe inline spans: **bold**, *italic*, `code`, and `[N]` citations.
 * Zero HTML injection — React renders every token as plain text or a button element.
 */
export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[(\d+)\])/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > last) tokens.push({ type: "text", value: text.slice(last, idx) });
    const raw = match[0];
    if (match[2] !== undefined) {
      const n = Number(match[2]);
      if (n >= 1) {
        tokens.push({ type: "cite", value: raw, citeNumber: n });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    } else if (raw.startsWith("**")) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*")) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    } else if (raw.startsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    }
    last = idx + raw.length;
  }
  if (last < text.length) tokens.push({ type: "text", value: text.slice(last) });
  return tokens;
}

export type BlockToken =
  | { type: "p"; text: string }
  | { type: "ul"; items: Array<{ id: string; text: string }> }
  | { type: "ol"; items: Array<{ id: string; text: string }> };

/** Split ruling text into paragraphs, bullet lists, and numbered lists. */
export function tokenizeBlocks(text: string): BlockToken[] {
  const lines = text.split(/\r?\n/);
  const blocks: BlockToken[] = [];
  let para: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let listItems: Array<{ id: string; text: string }> = [];
  let itemSeq = 0;

  const flushPara = () => {
    if (para.length > 0) {
      blocks.push({ type: "p", text: para.join(" ").trim() });
      para = [];
    }
  };
  const flushList = () => {
    if (listType && listItems.length > 0) {
      blocks.push({ type: listType, items: listItems });
      listType = null;
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const ulMatch = line.match(/^[-*•]\s+(.*)$/);
    if (ulMatch?.[1] !== undefined) {
      flushPara();
      if (listType !== "ul") flushList();
      listType = "ul";
      itemSeq += 1;
      listItems.push({ id: `u-${itemSeq}`, text: ulMatch[1] });
      continue;
    }
    const olMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (olMatch?.[1] !== undefined) {
      flushPara();
      if (listType !== "ol") flushList();
      listType = "ol";
      itemSeq += 1;
      listItems.push({ id: `o-${itemSeq}`, text: olMatch[1] });
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks;
}

function renderInline(
  text: string,
  citations: Citation[],
  onOpenCitation: (citation: Citation, n: number) => void,
  keyPrefix: string,
): ReactNode[] {
  return tokenizeInline(text).map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    if (tok.type === "bold") return <strong key={key}>{tok.value}</strong>;
    if (tok.type === "italic") return <em key={key}>{tok.value}</em>;
    if (tok.type === "code") {
      return (
        <code
          key={key}
          className="rounded border border-brass-700/20 bg-espresso-950/8 px-1.5 py-0.5 font-mono text-[0.83em] text-espresso-900"
        >
          {tok.value}
        </code>
      );
    }
    if (tok.type === "cite" && tok.citeNumber !== undefined) {
      const citeNum = tok.citeNumber;
      const citation = citations[citeNum - 1];
      if (!citation) {
        return <span key={key}>{tok.value}</span>;
      }
      const meta = sourceLabel(citation);
      return (
        <Tooltip.Root key={key}>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={() => {
                playParchmentRustle();
                onOpenCitation(citation, citeNum);
              }}
              aria-label={`Open citation ${citeNum}: ${citation.documentTitle}${meta ? `, ${meta}` : ""}`}
              className="mx-0.5 inline-flex h-[18px] min-w-[18px] cursor-pointer items-center justify-center rounded-full bg-wax-600 px-1 align-super font-mono text-[9.5px] leading-none font-bold text-parchment-50 shadow-[0_1px_2px_rgba(35,10,10,0.38),inset_0_1px_0_rgba(255,235,220,0.35)] transition-all hover:-translate-y-px hover:bg-wax-700"
            >
              {citeNum}
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="top"
              sideOffset={6}
              className="surface-walnut z-[70] max-w-[260px] rounded-lg border border-brass-400/45 px-2.5 py-1.5 text-left shadow-[0_10px_28px_rgba(4,2,1,0.58)]"
            >
              <div className="font-sans text-[12px] leading-snug font-semibold text-parchment-50">
                [{citeNum}] {citation.documentTitle}
              </div>
              {meta ? (
                <div className="mt-0.5 font-mono text-[10px] text-brass-200/85">{meta}</div>
              ) : null}
              <Tooltip.Arrow className="fill-walnut-900" />
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      );
    }
    return <span key={key}>{tok.value}</span>;
  });
}

export function RulingText({
  text,
  citations,
  onOpenCitation,
}: {
  text: string;
  citations: Citation[];
  onOpenCitation: (citation: Citation, n: number) => void;
}) {
  const blocks = tokenizeBlocks(text);
  return (
    <div className="ruling-md">
      {blocks.map((block, i) => {
        const key = `b-${i}`;
        if (block.type === "ul") {
          return (
            <ul key={key} className="ruling-md__list">
              {block.items.map((item) => (
                <li key={item.id}>
                  {renderInline(item.text, citations, onOpenCitation, `${key}-${item.id}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={key} className="ruling-md__list">
              {block.items.map((item) => (
                <li key={item.id}>
                  {renderInline(item.text, citations, onOpenCitation, `${key}-${item.id}`)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={key} className="ruling-md__p">
            {renderInline(block.text, citations, onOpenCitation, key)}
          </p>
        );
      })}
    </div>
  );
}
