import { type MotionValue, useMotionValue } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { SpeakResult } from "../shared/types";
import { getSharedAudioContext, unlockSharedAudioContext } from "./audio";
import { createMouthTracker, MOUTH_REST, type MouthShape } from "./goblinSpeech";

export interface GoblinVoice {
  /** id of the message currently playing, or null */
  speakingId: string | null;
  /** id of the message whose audio is being fetched, or null */
  loadingId: string | null;
  /** id of the message whose last speak attempt failed, or null (cleared on the next toggle) */
  errorId: string | null;
  /** Live normalized voice amplitude [0..1] updated at 60fps via MotionValue (zero React re-renders). */
  amplitude: MotionValue<number>;
  /** Live mouth shape at 60fps, closed once playback stops, or null when it cannot be analysed. */
  mouth: MotionValue<MouthShape | null>;
  /** Hysteresis-debounced peak flag for mouth pose transitions (>0.22 on, <0.14 off). */
  voicePeak: boolean;
  /** True while live audio energy is active (>=0.04), held for 550ms after the last non-silent sample. */
  hasLiveAudio: boolean;
  /** Start reading a message aloud, or stop it if it is already the active one. */
  toggle: (id: string) => void;
  /** Stop any playback immediately. */
  stop: () => void;
}

const STREAM_URL_CACHE_MS = 50_000; // slightly under the server's 60s signed token TTL
/** Newest samples used for loudness; short enough (~3ms) that syllables still make it jump. */
const LOUDNESS_SAMPLES = 128;
const AMPLITUDE_FLOOR = 0.008;
const VOICE_PEAK_ON_THRESHOLD = 0.22;
const VOICE_PEAK_OFF_THRESHOLD = 0.14;
const LIVE_AUDIO_THRESHOLD = 0.04;
const LIVE_AUDIO_HOLD_MS = 550;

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

interface ActiveAudio {
  element: HTMLAudioElement;
  onEnded: () => void;
  onError: () => void;
}

function releaseActiveAudio(active: ActiveAudio): void {
  active.element.removeEventListener("ended", active.onEnded);
  active.element.removeEventListener("error", active.onError);
  active.element.pause();
  active.element.removeAttribute("src");
  active.element.load();
}

/**
 * Owns a single <audio> element and plays a goblin ruling via the RulesAgent `speak` RPC.
 * Uses progressive HTTP streaming (`GET /api/tts/stream?token=...`) for fast time-to-first-audio,
 * samples live voice amplitude via the shared Web Audio context ONLY when unlocked inside the
 * user gesture (avoiding Safari silent hijack), and caches active signed URLs.
 */
export function useGoblinVoice(speak: (messageId: string) => Promise<SpeakResult>): GoblinVoice {
  const speakRef = useRef(speak);
  useEffect(() => {
    speakRef.current = speak; // keep the latest stub without re-creating `toggle`
  }, [speak]);

  const activeAudioRef = useRef<ActiveAudio | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const liveHoldTimerRef = useRef<number | null>(null);
  const ampSmoothRef = useRef(0);
  const voicePeakRef = useRef(false);
  const hasLiveAudioRef = useRef(false);
  const cacheRef = useRef<Map<string, CachedSource>>(new Map());
  const blobUrlsRef = useRef<string[]>([]);
  const genRef = useRef(0); // bumped on every stop()/toggle; stale in-flight requests no-op

  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);
  const [voicePeak, setVoicePeak] = useState(false);
  const [hasLiveAudio, setHasLiveAudio] = useState(false);
  const amplitude = useMotionValue(0);
  const mouth = useMotionValue<MouthShape | null>(null);

  const clearLiveHoldTimer = useCallback(() => {
    if (liveHoldTimerRef.current !== null) {
      window.clearTimeout(liveHoldTimerRef.current);
      liveHoldTimerRef.current = null;
    }
  }, []);

  const stopMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    clearLiveHoldTimer();
    ampSmoothRef.current = 0;
    amplitude.set(0);
    // Not null: that means "unanalysable" and would flash made-up syllables as playback ends.
    mouth.set({ ...MOUTH_REST, closed: 1 });
    if (voicePeakRef.current) {
      voicePeakRef.current = false;
      setVoicePeak(false);
    }
    if (hasLiveAudioRef.current) {
      hasLiveAudioRef.current = false;
      setHasLiveAudio(false);
    }
  }, [amplitude, mouth, clearLiveHoldTimer]);

  const attachAnalyserIfRunning = useCallback((audio: HTMLAudioElement): boolean => {
    const ctx = getSharedAudioContext();
    if (!ctx || ctx.state !== "running") return false;
    try {
      const analyser = analyserRef.current ?? ctx.createAnalyser();
      analyser.fftSize = 1024; // ~21ms window, ~47Hz bins: enough to separate vowel formants
      analyser.smoothingTimeConstant = 0.35;
      analyserRef.current = analyser;
      const source = ctx.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(ctx.destination);
      sourceNodeRef.current = source;
      return true;
    } catch {
      return false;
    }
  }, []);

  const startMeter = useCallback(() => {
    stopMeter();
    const analyser = analyserRef.current;
    if (!analyser) return;
    const bins = new Uint8Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const trackMouth = createMouthTracker();
    const tick = () => {
      analyser.getByteTimeDomainData(bins);
      let sumSq = 0;
      for (let i = bins.length - LOUDNESS_SAMPLES; i < bins.length; i++) {
        const sample = bins[i] ?? 128;
        const norm = (sample - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / LOUDNESS_SAMPLES);
      const target = Math.min(1, rms * 4.2);
      const next = ampSmoothRef.current * 0.62 + target * 0.38;
      ampSmoothRef.current = next;
      amplitude.set(next < AMPLITUDE_FLOOR ? 0 : next);
      analyser.getFloatFrequencyData(spectrum);
      mouth.set(trackMouth(spectrum, analyser.context.sampleRate));

      if (!voicePeakRef.current && next > VOICE_PEAK_ON_THRESHOLD) {
        voicePeakRef.current = true;
        setVoicePeak(true);
      } else if (voicePeakRef.current && next < VOICE_PEAK_OFF_THRESHOLD) {
        voicePeakRef.current = false;
        setVoicePeak(false);
      }

      if (next >= LIVE_AUDIO_THRESHOLD) {
        if (!hasLiveAudioRef.current) {
          hasLiveAudioRef.current = true;
          setHasLiveAudio(true);
        }
        clearLiveHoldTimer();
        liveHoldTimerRef.current = window.setTimeout(() => {
          liveHoldTimerRef.current = null;
          if (hasLiveAudioRef.current) {
            hasLiveAudioRef.current = false;
            setHasLiveAudio(false);
          }
        }, LIVE_AUDIO_HOLD_MS);
      }

      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [amplitude, mouth, clearLiveHoldTimer, stopMeter]);

  const releaseNodes = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        /* ignore already disconnected node */
      }
      sourceNodeRef.current = null;
    }
    if (activeAudioRef.current) {
      releaseActiveAudio(activeAudioRef.current);
      activeAudioRef.current = null;
    }
  }, []);

  const teardown = useCallback(() => {
    stopMeter();
    releaseNodes();
  }, [stopMeter, releaseNodes]);

  const stop = useCallback(() => {
    genRef.current += 1; // invalidate any in-flight speak request
    teardown();
    setSpeakingId(null);
    setLoadingId(null);
  }, [teardown]);

  const playSource = useCallback(
    async (id: string, src: string, gen: number) => {
      const element = new Audio(src);
      const onEnded = () => {
        if (gen === genRef.current) stop();
      };
      const onError = () => {
        if (gen === genRef.current) stop();
      };
      element.addEventListener("ended", onEnded);
      element.addEventListener("error", onError);
      const active: ActiveAudio = { element, onEnded, onError };
      activeAudioRef.current = active;
      const metered = attachAnalyserIfRunning(element);
      try {
        await element.play();
      } catch (err) {
        if (activeAudioRef.current === active) releaseNodes();
        throw err;
      }
      if (gen !== genRef.current) {
        releaseActiveAudio(active);
        return;
      }
      if (metered) startMeter();
      else mouth.set(null);
      setLoadingId(null);
      setSpeakingId(id);
    },
    [stop, mouth, releaseNodes, attachAnalyserIfRunning, startMeter],
  );

  const toggle = useCallback(
    (id: string) => {
      if (speakingId === id || loadingId === id) {
        stop();
        return;
      }
      // Unlock the shared Web Audio context synchronously inside the click gesture before RPC.
      unlockSharedAudioContext();
      stop(); // tear down current playback and bump the generation
      setErrorId(null);

      const gen = genRef.current; // this request's generation; a newer stop()/toggle supersedes it
      setLoadingId(id);

      const cached = cacheRef.current.get(id);
      if (cached && (!cached.expiresAt || cached.expiresAt > Date.now())) {
        const playCached = async () => {
          try {
            await playSource(id, cached.src, gen);
          } catch {
            if (gen !== genRef.current) return;
            cacheRef.current.delete(id);
            setLoadingId(null);
            setErrorId(id);
          }
        };
        void playCached();
        return;
      }

      const fetchAndPlay = async () => {
        try {
          const result = await speakRef.current(id);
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
        } catch {
          if (gen !== genRef.current) return; // ignore superseded requests
          setLoadingId(null);
          setErrorId(id);
        }
      };

      void fetchAndPlay();
    },
    [speakingId, loadingId, stop, playSource],
  );

  useEffect(() => {
    const blobUrls = blobUrlsRef.current;
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      clearLiveHoldTimer();
      releaseNodes();
      for (const url of blobUrls) URL.revokeObjectURL(url);
      blobUrls.length = 0;
      analyserRef.current = null;
    };
  }, [clearLiveHoldTimer, releaseNodes]);

  return {
    speakingId,
    loadingId,
    errorId,
    amplitude,
    mouth,
    voicePeak,
    hasLiveAudio,
    toggle,
    stop,
  };
}
