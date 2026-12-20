import type { ReactNode } from "react";
import type { Citation } from "../shared/types";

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
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] };

/** Split ruling text into paragraphs, bullet lists, and numbered lists. */
export function tokenizeBlocks(text: string): BlockToken[] {
  const lines = text.split(/\r?\n/);
  const blocks: BlockToken[] = [];
  let para: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let listItems: string[] = [];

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
    if (ulMatch) {
      flushPara();
      if (listType !== "ul") flushList();
      listType = "ul";
      listItems.push(ulMatch[1]);
      continue;
    }
    const olMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (olMatch) {
      flushPara();
      if (listType !== "ol") flushList();
      listType = "ol";
      listItems.push(olMatch[1]);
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
        <code key={key} className="ruling__code">
          {tok.value}
        </code>
      );
    }
    if (tok.type === "cite" && tok.citeNumber !== undefined) {
      const citation = citations[tok.citeNumber - 1];
      if (citation) {
        return (
          <button
            key={key}
            type="button"
            className="inlinecite"
            onClick={() => onOpenCitation(citation, tok.citeNumber as number)}
            title={`Open citation [${tok.citeNumber}] — ${citation.documentTitle}`}
          >
            [{tok.citeNumber}]
          </button>
        );
      }
      return <span key={key}>{tok.value}</span>;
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
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onOpenCitation, `${key}-u${j}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={key} className="ruling-md__list">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onOpenCitation, `${key}-o${j}`)}</li>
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
