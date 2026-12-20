import { useCallback, useEffect, useRef, useState } from "react";
import type { SpeakResult } from "../shared/types";

export interface GoblinVoice {
  /** id of the message currently playing, or null */
  speakingId: string | null;
  /** id of the message whose audio is being fetched, or null */
  loadingId: string | null;
  /** id of the message whose last speak attempt failed, or null (cleared on the next toggle) */
  errorId: string | null;
  /** Start reading a message aloud, or stop it if it is already the active one. */
  toggle: (id: string) => void;
  /** Stop any playback immediately. */
  stop: () => void;
}

const STREAM_URL_CACHE_MS = 50_000; // slightly under the server's 60s signed token TTL

interface CachedSource {
  src: string;
  /** Epoch ms when a signed streaming URL expires; undefined for persistent blob URLs. */
  expiresAt?: number;
}

/** Decode a base64 MP3 (legacy fallback) into a Blob for playback. */
function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/**
 * Owns a single <audio> element and plays a goblin ruling via the RulesAgent `speak` RPC.
 * Uses progressive HTTP streaming (`GET /api/tts/stream?token=...`) for fast time-to-first-audio,
 * caches active signed URLs in-session for instant replays within the token window (after which
 * `speak` hits the server R2 cache at 0 credits), and falls back to base64 if provided.
 */
export function useGoblinVoice(speak: (messageId: string) => Promise<SpeakResult>): GoblinVoice {
  const speakRef = useRef(speak);
  useEffect(() => {
    speakRef.current = speak; // keep the latest stub without re-creating `toggle`
  }, [speak]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cacheRef = useRef<Map<string, CachedSource>>(new Map());
  const blobUrlsRef = useRef<string[]>([]);
  const genRef = useRef(0); // bumped on every stop()/toggle; stale in-flight requests no-op
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);

  const teardown = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    genRef.current += 1; // invalidate any in-flight speak request
    teardown();
    setSpeakingId(null);
    setLoadingId(null);
  }, [teardown]);

  const playSource = useCallback(
    async (id: string, src: string, gen: number) => {
      const audio = new Audio(src);
      audio.onended = stop;
      audio.onerror = stop;
      audioRef.current = audio;
      await audio.play();
      if (gen !== genRef.current) {
        audio.pause();
        audio.src = "";
        return;
      }
      setLoadingId(null);
      setSpeakingId(id);
    },
    [stop],
  );

  const toggle = useCallback(
    (id: string) => {
      if (speakingId === id || loadingId === id) {
        stop();
        return;
      }
      stop(); // tear down current playback and bump the generation
      setErrorId(null);

      const gen = genRef.current; // this request's generation; a newer stop()/toggle supersedes it
      setLoadingId(id);

      const cached = cacheRef.current.get(id);
      if (cached && (!cached.expiresAt || cached.expiresAt > Date.now())) {
        playSource(id, cached.src, gen).catch(() => {
          if (gen !== genRef.current) return;
          cacheRef.current.delete(id);
          setLoadingId(null);
          setErrorId(id);
        });
        return;
      }

      speakRef
        .current(id)
        .then(async (result) => {
          if (gen !== genRef.current) return; // superseded while fetching — drop it
          if (!result.ok) {
            setLoadingId(null);
            setErrorId(id);
            return;
          }
          let src: string;
          if (result.url) {
            src = result.url;
            cacheRef.current.set(id, { src, expiresAt: Date.now() + STREAM_URL_CACHE_MS });
          } else if (result.audio) {
            src = URL.createObjectURL(base64ToBlob(result.audio, "audio/mpeg"));
            blobUrlsRef.current.push(src);
            cacheRef.current.set(id, { src });
          } else {
            setLoadingId(null);
            setErrorId(id);
            return;
          }
          await playSource(id, src, gen);
        })
        .catch(() => {
          if (gen !== genRef.current) return; // ignore superseded requests
          setLoadingId(null);
          setErrorId(id);
        });
    },
    [speakingId, loadingId, stop, playSource],
  );

  useEffect(() => {
    const blobUrls = blobUrlsRef.current;
    return () => {
      teardown();
      for (const url of blobUrls) URL.revokeObjectURL(url);
      blobUrls.length = 0;
    };
  }, [teardown]);

  return { speakingId, loadingId, errorId, toggle, stop };
}
