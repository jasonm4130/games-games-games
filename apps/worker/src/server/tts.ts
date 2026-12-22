// ElevenLabs text-to-speech for the goblin voice. The API key is a Worker secret
// (ELEVENLABS_API_KEY) so it never reaches the browser. Access is gated by the RulesAgent `speak`
// @callable over the authenticated agent WebSocket, which mints a short-lived HMAC-signed token
// for `GET /api/tts/stream?token=...` (progressive HTTP streaming + R2 caching). See ADR 0006.

import { Buffer } from "node:buffer";

import type { SpeechTimings } from "../shared/types";
import { createJsonObjectSplitter, createTimingsMerger } from "./ttsAlignment";

export const TTS_VOICE_ID = "wXvR48IpOq9HACltTmt7";
export const TTS_MODEL_ID = "eleven_flash_v2_5"; // ~75ms model TTFB & 0.5 credits/char vs multilingual_v2
export const TTS_OUTPUT_FORMAT = "mp3_44100_64"; // 2x smaller than 128kbps with clear speech fidelity
export const TTS_MAX_CHARS = 3200; // 600 output tokens ≈ up to ~3000 chars; bounds per-call credit spend.
export const TTS_TOKEN_TTL_SECONDS = 60;

export interface SpeakTokenPayload {
  /** Session (Durable Object instance name). */
  s: string;
  /** Assistant message id within that session. */
  m: string;
  /** Unix epoch expiry in seconds. */
  exp: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Base64-encode an ArrayBuffer in chunks. Avoids `String.fromCharCode(...wholeArray)` (which
 * overflows the call stack on a multi-MB MP3) and `node:buffer` (keeps this portable across the
 * Worker runtime and the vitest-pool-workers test env). `btoa` is a Workers global.
 */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9\-_]+$/.test(encoded)) return null;
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const b64 = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function importTokenKey(secret: string): Promise<CryptoKey> {
  // Domain-separated digest of ELEVENLABS_API_KEY so no extra secret is required.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`goblin-tts-token-v1:${secret}`),
  );
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Deterministic R2 cache key scoped to voice, model, bitrate, and speakable text. */
export async function ttsCacheKey(text: string): Promise<string> {
  const input = `${TTS_VOICE_ID}:${TTS_MODEL_ID}:${TTS_OUTPUT_FORMAT}:${text}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(input)));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  return `tts-cache/${hex}.mp3`;
}

/** Mint a short-lived HMAC-SHA256 token authorizing one session message to stream TTS. */
export async function signSpeakToken(secret: string, payload: SpeakTokenPayload): Promise<string> {
  const key = await importTokenKey(secret);
  const body = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

/** Verify signature and expiry of a `signSpeakToken` token. Returns null when invalid/expired. */
export async function verifySpeakToken(
  secret: string,
  token: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<SpeakTokenPayload | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;
  const body = token.slice(0, dot);
  const sig = fromBase64Url(token.slice(dot + 1));
  if (!sig) return null;

  const key = await importTokenKey(secret);
  const valid = await crypto.subtle.verify("HMAC", key, sig, textEncoder.encode(body));
  if (!valid) return null;

  const decoded = fromBase64Url(body);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(decoded)) as Partial<SpeakTokenPayload>;
    if (
      typeof parsed.s !== "string" ||
      !parsed.s ||
      typeof parsed.m !== "string" ||
      !parsed.m ||
      typeof parsed.exp !== "number" ||
      parsed.exp < nowSec
    ) {
      return null;
    }
    return { s: parsed.s, m: parsed.m, exp: parsed.exp };
  } catch {
    return null;
  }
}

export interface SpeechStream {
  /** MP3 bytes, passed on as each upstream chunk arrives. */
  audio: ReadableStream<Uint8Array>;
  /** Character timings; complete once `audio` has been read to the end. */
  timings: () => SpeechTimings;
}

/** R2 key of the timing sidecar stored beside an MP3. */
export function ttsTimingsKey(cacheKey: string): string {
  return cacheKey.replace(/\.mp3$/, ".json");
}

/** Turns the upstream JSON-object stream into MP3 bytes, collecting timings on the way. */
function decodeTimestampedStream(body: ReadableStream<Uint8Array>): SpeechStream {
  const splitter = createJsonObjectSplitter();
  const merger = createTimingsMerger();
  const decoder = new TextDecoder();
  let audioBytes = 0;

  const audio = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        for (const chunk of splitter.push(decoder.decode(bytes, { stream: true }))) {
          if (chunk.error || chunk.detail) {
            throw new Error(`ElevenLabs TTS stream error: ${JSON.stringify(chunk).slice(0, 200)}`);
          }
          merger.add(chunk);
          if (typeof chunk.audio_base64 !== "string" || !chunk.audio_base64) continue;
          // Native decode: a byte loop over a long ruling costs three times the CPU.
          const mp3 = new Uint8Array(Buffer.from(chunk.audio_base64, "base64"));
          audioBytes += mp3.length;
          controller.enqueue(mp3);
        }
      },
      // Erroring here keeps a cut-off or unreadable response out of the cache.
      flush() {
        if (splitter.unfinished() || audioBytes === 0) {
          throw new Error("ElevenLabs TTS stream ended without complete audio");
        }
      },
    }),
  );

  return { audio, timings: merger.result };
}

/**
 * Stream speech from ElevenLabs Flash v2.5 `/stream/with-timestamps`. Throws on API error or empty
 * body.
 */
export async function streamSpeech(env: Env, text: string): Promise<SpeechStream> {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${TTS_VOICE_ID}/stream/with-timestamps?output_format=${TTS_OUTPUT_FORMAT}`;
  const upstream = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": env.ELEVENLABS_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      text,
      model_id: TTS_MODEL_ID,
      voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true },
    }),
  });

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    throw new Error(`ElevenLabs TTS ${upstream.status}: ${detail.slice(0, 200)}`);
  }
  if (!upstream.body) {
    throw new Error("ElevenLabs TTS returned an empty body");
  }
  return decodeTimestampedStream(upstream.body);
}

/** Synthesise speech for `text` and return the MP3 as a base64 string. Throws on API error. */
export async function synthesizeSpeech(env: Env, text: string): Promise<string> {
  const { audio } = await streamSpeech(env, text);
  return toBase64(await new Response(audio).arrayBuffer());
}
