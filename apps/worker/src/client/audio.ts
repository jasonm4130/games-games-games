/**
 * Single shared Web Audio context for both tactile foley and live voice-amplitude metering.
 * Lazily created on the first user gesture and never closed by individual hook unmounts.
 */

let sharedCtx: AudioContext | null = null;

function getAudioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

export function getSharedAudioContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedCtx;
}

/**
 * Unlock/resume the shared AudioContext synchronously inside a user gesture handler so Safari
 * does not leave the context suspended and hijack connected media elements.
 */
export function unlockSharedAudioContext(): AudioContext | null {
  const ctx = getSharedAudioContext();
  if (!ctx) return null;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  return ctx;
}

/** Test-only helper to clear the cached AudioContext between isolated test cases. */
export function resetSharedAudioContextForTests(): void {
  sharedCtx = null;
}
