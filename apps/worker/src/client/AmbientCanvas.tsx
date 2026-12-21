import { useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";

import { cn } from "./cn";

type MotePlane = "background" | "foreground";

interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  glowMult: number;
  coreBoost: number;
  depth: number;
  plane: MotePlane;
  phase: number;
  twinkleFreq: number;
  swayFreq: number;
  swayAmp: number;
  baseAlpha: number;
  colorIndex: number;
}

interface LanternRipple {
  x: number;
  y: number;
  startTime: number;
}

const BACKGROUND_MOTE_COUNT = 26;
const FOREGROUND_MOTE_COUNT = 12;
const MOTE_PALETTE = ["255, 242, 204", "247, 221, 148", "244, 190, 95"] as const;
const MAX_RIPPLES = 4;
const RIPPLE_DURATION_MS = 650;
const GLOW_SPRITE_SIZE = 64;
const CORE_SPRITE_SIZE = 24;

function createGlowSprite(rgb: string): HTMLCanvasElement {
  const sprite = document.createElement("canvas");
  sprite.width = GLOW_SPRITE_SIZE;
  sprite.height = GLOW_SPRITE_SIZE;
  const spriteCtx = sprite.getContext("2d");
  if (!spriteCtx) return sprite;

  const half = GLOW_SPRITE_SIZE / 2;
  const grad = spriteCtx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${rgb}, 1)`);
  grad.addColorStop(0.35, `rgba(${rgb}, 0.42)`);
  grad.addColorStop(0.7, `rgba(${rgb}, 0.1)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);

  spriteCtx.fillStyle = grad;
  spriteCtx.fillRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  return sprite;
}

function createCoreSprite(): HTMLCanvasElement {
  const sprite = document.createElement("canvas");
  sprite.width = CORE_SPRITE_SIZE;
  sprite.height = CORE_SPRITE_SIZE;
  const spriteCtx = sprite.getContext("2d");
  if (!spriteCtx) return sprite;

  const half = CORE_SPRITE_SIZE / 2;
  const grad = spriteCtx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255, 250, 232, 1)");
  grad.addColorStop(0.5, "rgba(255, 246, 214, 0.72)");
  grad.addColorStop(1, "rgba(255, 242, 204, 0)");

  spriteCtx.fillStyle = grad;
  spriteCtx.fillRect(0, 0, CORE_SPRITE_SIZE, CORE_SPRITE_SIZE);
  return sprite;
}

function createMotes(width: number, height: number): DustMote[] {
  const motes: DustMote[] = [];

  // Crisp, fine sunlit background specks
  for (let i = 0; i < BACKGROUND_MOTE_COUNT; i++) {
    const fx = (i * 0.61803398875 + 0.11) % 1;
    const fy = (i * 0.38196601125 + 0.23) % 1;
    const depth = 0.24 + ((i * 7) % 11) / 28;
    motes.push({
      x: fx * width,
      y: fy * height,
      vx: (2.8 + ((i * 5) % 9) * 0.75) * (i % 3 === 0 ? -0.65 : 1) * depth,
      vy: -(4.2 + ((i * 3) % 7) * 1.0) * depth,
      radius: 0.85 + depth * 1.1,
      glowMult: 3.1,
      coreBoost: 1.25,
      depth,
      plane: "background",
      phase: i * 1.37,
      twinkleFreq: 0.001 + (i % 6) * 0.00025,
      swayFreq: 0.00048 + (i % 5) * 0.00016,
      swayAmp: 4.5 + (i % 4) * 3.2,
      baseAlpha: 0.22 + depth * 0.34,
      colorIndex: i % MOTE_PALETTE.length,
    });
  }

  // Soft, larger foreground bokeh motes
  for (let i = 0; i < FOREGROUND_MOTE_COUNT; i++) {
    const seed = i + BACKGROUND_MOTE_COUNT;
    const fx = (seed * 0.61803398875 + 0.31) % 1;
    const fy = (seed * 0.38196601125 + 0.17) % 1;
    const depth = 0.78 + ((i * 5) % 7) / 20;
    motes.push({
      x: fx * width,
      y: fy * height,
      vx: (4.4 + ((i * 3) % 7) * 0.95) * (i % 2 === 0 ? -0.6 : 1) * depth,
      vy: -(5.8 + ((i * 5) % 6) * 1.2) * depth,
      radius: 2.3 + depth * 1.9,
      glowMult: 4.2,
      coreBoost: 0.62,
      depth,
      plane: "foreground",
      phase: seed * 1.73,
      twinkleFreq: 0.00072 + (i % 5) * 0.00018,
      swayFreq: 0.00038 + (i % 4) * 0.00014,
      swayAmp: 9 + (i % 3) * 5.5,
      baseAlpha: 0.11 + depth * 0.16,
      colorIndex: i % MOTE_PALETTE.length,
    });
  }

  return motes;
}

/**
 * Full-viewport 2D Canvas atmospheric lighting layer: renders a softly lerped cursor-following
 * banker's-lamp amber spotlight, double-harmonic tabletop candle flicker, subtle click lantern
 * ripples, and 38 pre-baked volumetric golden dust motes across two parallax depth planes.
 * Pauses when hidden or when reduced motion is set.
 */
export function AmbientCanvas({ enabled }: { enabled: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = Boolean(useReducedMotion());

  const active = enabled && !reducedMotion;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    if (!active) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return undefined;
    }

    // Pre-bake radial-glow mote sprites once per effect setup (zero per-frame gradient allocations)
    const glowSprites = MOTE_PALETTE.map((rgb) => createGlowSprite(rgb));
    const coreSprite = createCoreSprite();

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const motes = createMotes(width, height);
    const ripples: LanternRipple[] = [];
    let spotX = width * 0.18;
    let spotY = height * 0.16;
    let targetX = spotX;
    let targetY = spotY;
    let hasPointer = false;

    const resize = () => {
      const nextWidth = window.innerWidth;
      const nextHeight = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(nextWidth * dpr));
      canvas.height = Math.max(1, Math.floor(nextHeight * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (width > 0 && height > 0) {
        const sx = nextWidth / width;
        const sy = nextHeight / height;
        for (const mote of motes) {
          mote.x *= sx;
          mote.y *= sy;
        }
        for (const ripple of ripples) {
          ripple.x *= sx;
          ripple.y *= sy;
        }
        spotX *= sx;
        spotY *= sy;
        targetX *= sx;
        targetY *= sy;
      }
      width = nextWidth;
      height = nextHeight;
    };

    resize();

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      hasPointer = true;
      targetX = event.clientX;
      targetY = event.clientY;
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.button !== 0) return;
      if (ripples.length >= MAX_RIPPLES) {
        ripples.shift();
      }
      ripples.push({
        x: event.clientX,
        y: event.clientY,
        startTime: performance.now(),
      });
    };

    const handlePointerLeave = () => {
      hasPointer = false;
      targetX = width * 0.18;
      targetY = height * 0.16;
    };

    let rafId: number | null = null;
    let lastTime = 0;

    const renderFrame = (now: number) => {
      rafId = null;
      if (document.hidden) return;

      const dt = lastTime === 0 ? 0.016 : Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      // Gentle resting drift near the banker's lamp before pointer enters
      if (!hasPointer) {
        targetX = width * (0.18 + Math.sin(now * 0.00028) * 0.035);
        targetY = height * (0.16 + Math.cos(now * 0.00022) * 0.025);
      }

      const lerpFactor = 1 - Math.exp(-dt * 4.4);
      spotX += (targetX - spotX) * lerpFactor;
      spotY += (targetY - spotY) * lerpFactor;

      ctx.clearRect(0, 0, width, height);

      // 1. Cursor-following banker's-lamp amber spotlight (~0.10–0.13 alpha)
      const spotRadius = Math.max(270, Math.min(width, height) * 0.44);
      const lampAlpha = 0.118 + Math.sin(now * 0.0014) * 0.01 + Math.sin(now * 0.0031) * 0.005;

      const spotGrad = ctx.createRadialGradient(spotX, spotY, 0, spotX, spotY, spotRadius);
      spotGrad.addColorStop(0, `rgba(248, 208, 122, ${lampAlpha.toFixed(4)})`);
      spotGrad.addColorStop(0.36, `rgba(244, 186, 88, ${(lampAlpha * 0.48).toFixed(4)})`);
      spotGrad.addColorStop(0.7, `rgba(214, 146, 52, ${(lampAlpha * 0.14).toFixed(4)})`);
      spotGrad.addColorStop(1, "rgba(214, 146, 52, 0)");

      ctx.fillStyle = spotGrad;
      ctx.fillRect(0, 0, width, height);

      // 2. Organic double-harmonic flicker over the upper-right tabletop candle
      const candleHarmonic =
        Math.sin(now * 0.0037 + 1.2) * 0.65 + Math.sin(now * 0.0093 + 2.7) * 0.35;
      const candleX = width * 0.72 + Math.sin(now * 0.0029 + 0.5) * 2.5;
      const candleY = height * 0.16 + Math.sin(now * 0.0051 + 1.9) * 1.8;
      const candleRadius =
        Math.max(124, Math.min(width, height) * 0.23) * (1 + candleHarmonic * 0.065);
      const candleAlpha = 0.048 + candleHarmonic * 0.011;
      const candleGrad = ctx.createRadialGradient(
        candleX,
        candleY,
        0,
        candleX,
        candleY,
        candleRadius,
      );
      candleGrad.addColorStop(0, `rgba(255, 214, 126, ${candleAlpha.toFixed(4)})`);
      candleGrad.addColorStop(0.48, `rgba(244, 184, 86, ${(candleAlpha * 0.36).toFixed(4)})`);
      candleGrad.addColorStop(1, "rgba(244, 184, 86, 0)");

      ctx.fillStyle = candleGrad;
      ctx.fillRect(
        candleX - candleRadius,
        candleY - candleRadius,
        candleRadius * 2,
        candleRadius * 2,
      );

      // 3. Expanding warm golden lantern ripples from pointer clicks
      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i];
        if (!ripple) continue;

        const elapsed = Math.max(0, now - ripple.startTime);
        if (elapsed >= RIPPLE_DURATION_MS) {
          ripples.splice(i, 1);
          continue;
        }

        const progress = elapsed / RIPPLE_DURATION_MS;
        const eased = 1 - (1 - progress) ** 3;
        const ringRadius = 10 + eased * 108;
        const envelope = Math.sin(progress ** 0.48 * Math.PI);
        const alpha = 0.12 * envelope;

        // Soft diffused warm wash inside the expanding lantern ring
        const washGrad = ctx.createRadialGradient(
          ripple.x,
          ripple.y,
          ringRadius * 0.15,
          ripple.x,
          ripple.y,
          ringRadius * 1.15,
        );
        washGrad.addColorStop(0, "rgba(248, 210, 124, 0)");
        washGrad.addColorStop(0.72, `rgba(244, 190, 95, ${(alpha * 0.32).toFixed(4)})`);
        washGrad.addColorStop(0.88, `rgba(255, 232, 168, ${(alpha * 0.92).toFixed(4)})`);
        washGrad.addColorStop(1, "rgba(244, 190, 95, 0)");

        ctx.fillStyle = washGrad;
        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, ringRadius * 1.15, 0, Math.PI * 2);
        ctx.fill();

        // Crisp subtle brass-gold ripple crest
        ctx.strokeStyle = `rgba(255, 234, 174, ${(alpha * 0.9).toFixed(4)})`;
        ctx.lineWidth = Math.max(0.6, 2 * (1 - progress * 0.7));
        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, ringRadius, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 4. 38 volumetric golden dust motes across 2 depth planes drawn from pre-baked sprites
      const normX = width > 0 ? spotX / width - 0.5 : 0;
      const normY = height > 0 ? spotY / height - 0.5 : 0;
      const margin = 28;

      for (const mote of motes) {
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt;

        if (mote.x < -margin) mote.x = width + margin;
        else if (mote.x > width + margin) mote.x = -margin;
        if (mote.y < -margin) mote.y = height + margin;
        else if (mote.y > height + margin) mote.y = -margin;

        const swayX = Math.sin(now * mote.swayFreq + mote.phase) * mote.swayAmp;
        const parallaxScale = mote.plane === "foreground" ? 34 : 18;
        const drawX = mote.x + swayX + normX * parallaxScale * mote.depth;
        const drawY = mote.y + normY * (parallaxScale * 0.74) * mote.depth;

        const spotDist = Math.hypot(drawX - spotX, drawY - spotY);
        let lampBoost = 1;
        if (spotDist < spotRadius) {
          const t = 1 - spotDist / spotRadius;
          lampBoost += t * t * (3 - 2 * t) * 0.72;
        }

        const candleDist = Math.hypot(drawX - candleX, drawY - candleY);
        if (candleDist < candleRadius) {
          const t = 1 - candleDist / candleRadius;
          lampBoost += t * t * 0.28;
        }

        const twinkle = 0.54 + 0.46 * Math.sin(now * mote.twinkleFreq + mote.phase);
        const alpha = Math.min(
          mote.plane === "foreground" ? 0.56 : 0.82,
          mote.baseAlpha * twinkle * lampBoost,
        );

        const glowSprite = glowSprites[mote.colorIndex];
        if (!glowSprite) continue;

        const glowRadius = mote.radius * mote.glowMult;
        ctx.globalAlpha = alpha;
        ctx.drawImage(
          glowSprite,
          drawX - glowRadius,
          drawY - glowRadius,
          glowRadius * 2,
          glowRadius * 2,
        );

        const coreRadius = mote.radius * (mote.plane === "foreground" ? 0.95 : 1.15);
        ctx.globalAlpha = Math.min(0.92, alpha * mote.coreBoost);
        ctx.drawImage(
          coreSprite,
          drawX - coreRadius,
          drawY - coreRadius,
          coreRadius * 2,
          coreRadius * 2,
        );
      }

      ctx.globalAlpha = 1;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startLoop = () => {
      if (rafId !== null || document.hidden) return;
      lastTime = 0;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    document.documentElement.addEventListener("pointerleave", handlePointerLeave);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    startLoop();

    return () => {
      stopLoop();
      ripples.length = 0;
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
      document.documentElement.removeEventListener("pointerleave", handlePointerLeave);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn(
        "pointer-events-none fixed inset-0 z-[1] h-full w-full transition-opacity duration-500",
        active ? "opacity-100" : "opacity-0",
      )}
    />
  );
}
