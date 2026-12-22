// Parsing and merging for ElevenLabs `/stream/with-timestamps`: a stream of JSON objects, each with
// `audio_base64` plus character `alignment` / `normalized_alignment` for that stretch of speech.

import type { SpeechTimings } from "../shared/types";

interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export interface TtsChunk {
  audio_base64?: unknown;
  alignment?: unknown;
  normalized_alignment?: unknown;
  error?: unknown;
  detail?: unknown;
}

/** The run of a string up to its next quote or escape. Audio strings are far too long to walk by hand. */
const PLAIN_TEXT = /[^"\\]*/y;

/**
 * Splits a text stream into top-level JSON objects by brace depth, so it does not matter where the
 * network cuts it or whether objects are separated by newlines, commas or nothing.
 */
export function createJsonObjectSplitter() {
  let buffer = "";
  let scanned = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  return {
    push(text: string): TtsChunk[] {
      buffer += text;
      const out: TtsChunk[] = [];
      let start = 0;
      for (let i = scanned; i < buffer.length; i++) {
        if (inString && !escaped) {
          PLAIN_TEXT.lastIndex = i;
          PLAIN_TEXT.test(buffer);
          i = PLAIN_TEXT.lastIndex;
        }
        const ch = buffer[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inString = false;
        } else if (ch === '"') {
          inString = depth > 0;
        } else if (ch === "{") {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === "}" && depth > 0) {
          depth--;
          if (depth === 0) {
            out.push(JSON.parse(buffer.slice(start, i + 1)) as TtsChunk);
            start = i + 1;
          }
        }
      }
      // Keep only the unfinished object.
      buffer = depth > 0 ? buffer.slice(start) : "";
      scanned = buffer.length;
      return out;
    },
    /** True when the stream stopped in the middle of an object. */
    unfinished: () => depth > 0,
  };
}

function asAlignment(value: unknown): Alignment | null {
  const a = value as Partial<Alignment> | null | undefined;
  const n = a?.characters?.length;
  if (
    !n ||
    a.character_start_times_seconds?.length !== n ||
    a.character_end_times_seconds?.length !== n
  ) {
    return null;
  }
  return a as Alignment;
}

/**
 * Joins the chunks' alignments into one timeline. Their times count from the start of the speech, not
 * of the chunk (checked against the real endpoint on 2026-12-22, over a 5 min 45 s ruling).
 */
export function createTimingsMerger() {
  const merged: SpeechTimings = { chars: [], startsMs: [], endsMs: [] };
  return {
    add(chunk: TtsChunk): void {
      const a = asAlignment(chunk.normalized_alignment) ?? asAlignment(chunk.alignment);
      a?.characters.forEach((char, i) => {
        const start = a.character_start_times_seconds[i] ?? 0;
        const end = a.character_end_times_seconds[i] ?? start;
        merged.chars.push(char);
        merged.startsMs.push(Math.round(start * 1000));
        merged.endsMs.push(Math.round(end * 1000));
      });
    },
    result: (): SpeechTimings => merged,
  };
}
