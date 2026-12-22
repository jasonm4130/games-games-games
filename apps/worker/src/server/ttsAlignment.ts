// Parsing and merging for ElevenLabs `/stream/with-timestamps`: a stream of JSON objects, each with
// `audio_base64` plus character `alignment` / `normalized_alignment` for that stretch of speech.

import type { SpeechTimings } from "../shared/types";

/** MP3 is constant bitrate (`mp3_44100_64`), so the byte count gives the audio clock. */
const BYTES_PER_SECOND = 64_000 / 8;
const EPSILON_S = 0.01;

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
 * Joins per-chunk alignments into one absolute timeline. ElevenLabs does not document whether the
 * times of this endpoint run on across chunks or restart in each one, so both are handled: times
 * that step backwards, or sit at zero after audio has already played, are chunk-relative and are
 * shifted by the duration of the audio received before that chunk.
 */
export function createTimingsMerger() {
  const merged: SpeechTimings = { chars: [], startsMs: [], endsMs: [] };
  let relative = false;
  let lastRawStart: number | null = null;
  return {
    /** `audioBytesBefore` counts the MP3 bytes of all earlier chunks. */
    add(chunk: TtsChunk, audioBytesBefore: number): void {
      const a = asAlignment(chunk.normalized_alignment) ?? asAlignment(chunk.alignment);
      if (!a) return;
      const clock = audioBytesBefore / BYTES_PER_SECOND;
      const first = a.character_start_times_seconds[0] ?? 0;
      if (
        clock > 0.1 &&
        (first <= 0.05 || (lastRawStart !== null && first < lastRawStart - EPSILON_S))
      ) {
        relative = true;
      }
      lastRawStart = a.character_start_times_seconds.at(-1) ?? first;
      const offset = relative ? clock : 0;
      a.characters.forEach((char, i) => {
        const start = a.character_start_times_seconds[i] ?? 0;
        const end = a.character_end_times_seconds[i] ?? start;
        merged.chars.push(char);
        merged.startsMs.push(Math.round((offset + start) * 1000));
        merged.endsMs.push(Math.round((offset + end) * 1000));
      });
    },
    result: (): SpeechTimings => merged,
  };
}
