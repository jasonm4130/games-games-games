import { type MotionValue, useMotionValue } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { SpeakResult } from "../shared/types";
import { getSharedAudioContext, unlockSharedAudioContext } from "./audio";
import { createMouthTracker, MOUTH_REST, type MouthShape } from "./goblinSpeech";
import { fetchSpeechTimings, timingsUrlFor } from "./speechTimings";
import { buildVisemeTimeline, mixMouth, sampleVisemes, type VisemeTimeline } from "./visemes";

export interface GoblinVoice {
  /** id of the message currently playing, or null */
  speakingId: string | null;
  /** id of the message whose audio is being fetched, or null */
  loadingId: string | null;
  /** id of the message whose last speak attempt failed, or null (cleared on the next toggle) */
  errorId: string | null;
  /** Live normalized voice amplitude [0..1] updated at 60fps via MotionValue (zero React re-renders). */
  amplitude: MotionValue<number>;
  /**
   * Live mouth shape at 60fps, closed once playback stops, or null while it can be neither analysed
   * nor read from the speech timings.
   */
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
/** Cross-fade from the spectral shape to the timed one when timings arrive mid-sentence. */
const HANDOVER_MS = 200;
/** Floor for the recent loudness peak, so near-silence does not read as full voice. */
const MIN_LOUDNESS_PEAK = 0.1;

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
  const timelineRef = useRef<VisemeTimeline | null>(null);
  const timingsAbortRef = useRef<AbortController | null>(null);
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

  const startMeter = useCallback(
    (element: HTMLAudioElement, metered: boolean) => {
      stopMeter();
      const analyser = metered ? analyserRef.current : null;
      const bins = new Uint8Array(analyser?.fftSize ?? 0);
      const spectrum = new Float32Array(analyser?.frequencyBinCount ?? 0);
      const trackMouth = createMouthTracker();
      let loudnessPeak = MIN_LOUDNESS_PEAK;
      let handoverFrom: number | null = null;
      // Without analysis the mouth stays null until there are timings to read it from.
      if (!analyser) mouth.set(null);

      /** Updates the loudness meters and returns the shape heard in the spectrum. */
      const listen = (node: AnalyserNode): MouthShape => {
        node.getByteTimeDomainData(bins);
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
        node.getFloatFrequencyData(spectrum);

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
        return trackMouth(spectrum, node.context.sampleRate);
      };

      const tick = (now: number) => {
        const heard = analyser ? listen(analyser) : null;
        const timeline = timelineRef.current;
        if (timeline) {
          let loudness: number | undefined;
          if (heard) {
            const level = ampSmoothRef.current;
            loudnessPeak = Math.max(level, loudnessPeak * 0.995, MIN_LOUDNESS_PEAK);
            loudness = level / loudnessPeak;
          }
          const timed = sampleVisemes(timeline, element.currentTime, loudness);
          handoverFrom ??= now;
          const weight = Math.min(1, Math.max(0, (now - handoverFrom) / HANDOVER_MS));
          const from = heard ?? { ...MOUTH_REST, closed: 1 };
          mouth.set(weight < 1 ? mixMouth(from, timed, weight) : timed);
        } else if (heard) {
          mouth.set(heard);
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [amplitude, mouth, clearLiveHoldTimer, stopMeter],
  );

  const loadTimings = useCallback(async (src: string, gen: number) => {
    const url = timingsUrlFor(src);
    if (!url) return;
    const abort = new AbortController();
    timingsAbortRef.current = abort;
    const timings = await fetchSpeechTimings(url, abort.signal);
    if (timings && !abort.signal.aborted && gen === genRef.current) {
      timelineRef.current = buildVisemeTimeline(timings);
    }
  }, []);

  const releaseNodes = useCallback(() => {
    timingsAbortRef.current?.abort();
    timingsAbortRef.current = null;
    timelineRef.current = null;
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
      startMeter(element, metered);
      void loadTimings(src, gen);
      setLoadingId(null);
      setSpeakingId(id);
    },
    [stop, releaseNodes, attachAnalyserIfRunning, startMeter, loadTimings],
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
