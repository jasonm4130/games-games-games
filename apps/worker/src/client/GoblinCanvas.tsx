import type { MotionValue } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { cn } from "./cn";
import type { GoblinFrameId, GoblinState } from "./useGoblinAnimation";

export interface GoblinCanvasProps {
  activeFrame: GoblinFrameId;
  state: GoblinState;
  lampFx: boolean;
  reducedMotion: boolean;
  pointerX: MotionValue<number>;
  pointerY: MotionValue<number>;
  amplitude?: MotionValue<number>;
  pokeBurstKey: number;
}

type DepthGroup = "idle" | "thinking" | "speaking";

const FRAME_URLS: Record<GoblinFrameId, string> = {
  idle: "/art/goblin-idle.webp",
  blink: "/art/goblin-blink.webp",
  wink: "/art/goblin-wink.webp",
  thinking: "/art/goblin-thinking.webp",
  "thinking-2": "/art/goblin-thinking-2.webp",
  speaking: "/art/goblin-speaking.webp",
  "speaking-2": "/art/goblin-speaking-2.webp",
};

const DEPTH_URLS: Record<DepthGroup, string> = {
  idle: "/art/goblin-depth-idle.webp",
  thinking: "/art/goblin-depth-thinking.webp",
  speaking: "/art/goblin-depth-speaking.webp",
};

const FRAME_DEPTH_GROUP: Record<GoblinFrameId, DepthGroup> = {
  idle: "idle",
  blink: "idle",
  wink: "idle",
  thinking: "thinking",
  "thinking-2": "thinking",
  speaking: "speaking",
  "speaking-2": "speaking",
};

const TRANSITION_DURATION_MS: Record<GoblinFrameId, number> = {
  idle: 220,
  blink: 65,
  wink: 140,
  thinking: 420,
  "thinking-2": 420,
  speaking: 85,
  "speaking-2": 85,
};

const FRAME_IDS: readonly GoblinFrameId[] = [
  "idle",
  "blink",
  "wink",
  "thinking",
  "thinking-2",
  "speaking",
  "speaking-2",
];

const DEPTH_GROUPS: readonly DepthGroup[] = ["idle", "thinking", "speaking"];
const POKE_FLASH_DURATION_MS = 650;
const MAX_PARALLAX_SHIFT = 0.026;
const BREATH_PERIOD_RAD_PER_SEC = (Math.PI * 2) / 4.6;

const VERTEX_SHADER_SOURCE = `
attribute vec2 aPos;
varying vec2 vUv;

void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform sampler2D uPrevTex;
uniform sampler2D uCurrTex;
uniform sampler2D uPrevDepth;
uniform sampler2D uCurrDepth;

uniform float uMix;
uniform vec2 uParallax;
uniform vec2 uBreath;
uniform vec2 uLightPos;
uniform float uTime;
uniform float uLampFx;
uniform float uThinking;
uniform float uSpeaking;
uniform float uAmp;
uniform float uPokeFlash;

vec2 solvePomPrev(vec2 uv, vec2 shift) {
  vec2 cur = uv;
  for (int i = 0; i < 6; i++) {
    float d = texture2D(uPrevDepth, cur).r;
    vec2 target = uv - shift * (d - 0.48);
    cur = mix(cur, target, 0.62);
  }
  return clamp(cur, vec2(0.002), vec2(0.998));
}

vec2 solvePomCurr(vec2 uv, vec2 shift) {
  vec2 cur = uv;
  for (int i = 0; i < 6; i++) {
    float d = texture2D(uCurrDepth, cur).r;
    vec2 target = uv - shift * (d - 0.48);
    cur = mix(cur, target, 0.62);
  }
  return clamp(cur, vec2(0.002), vec2(0.998));
}

float sampleBlendedDepth(vec2 prevUv, vec2 currUv, float m) {
  float dp = texture2D(uPrevDepth, clamp(prevUv, vec2(0.002), vec2(0.998))).r;
  float dc = texture2D(uCurrDepth, clamp(currUv, vec2(0.002), vec2(0.998))).r;
  return mix(dp, dc, m);
}

void main() {
  // 3.5% inward UV margin so parallax never clamps or stretches portrait edges.
  vec2 baseUv = vUv * 0.93 + 0.035;
  vec2 shift = uParallax + uBreath;
  float mixAmt = smoothstep(0.0, 1.0, clamp(uMix, 0.0, 1.0));

  // Independent 6-step POM per pose prevents silhouette tearing across crossfades.
  vec2 prevUv = solvePomPrev(baseUv, shift);
  vec2 currUv = solvePomCurr(baseUv, shift);

  vec4 prevCol = texture2D(uPrevTex, prevUv);
  vec4 currCol = texture2D(uCurrTex, currUv);
  vec3 color = mix(prevCol.rgb, currCol.rgb, mixAmt);
  float depth = sampleBlendedDepth(prevUv, currUv, mixAmt);

  // Sobel 3x3 surface normal from the blended depth map (macro step matches 3px blur).
  float stepPx = 2.0 / 512.0;
  float tl = sampleBlendedDepth(prevUv + vec2(-stepPx,  stepPx), currUv + vec2(-stepPx,  stepPx), mixAmt);
  float  t = sampleBlendedDepth(prevUv + vec2(   0.0,  stepPx), currUv + vec2(   0.0,  stepPx), mixAmt);
  float tr = sampleBlendedDepth(prevUv + vec2( stepPx,  stepPx), currUv + vec2( stepPx,  stepPx), mixAmt);
  float  l = sampleBlendedDepth(prevUv + vec2(-stepPx,    0.0), currUv + vec2(-stepPx,    0.0), mixAmt);
  float  r = sampleBlendedDepth(prevUv + vec2( stepPx,    0.0), currUv + vec2( stepPx,    0.0), mixAmt);
  float bl = sampleBlendedDepth(prevUv + vec2(-stepPx, -stepPx), currUv + vec2(-stepPx, -stepPx), mixAmt);
  float  b = sampleBlendedDepth(prevUv + vec2(   0.0, -stepPx), currUv + vec2(   0.0, -stepPx), mixAmt);
  float br = sampleBlendedDepth(prevUv + vec2( stepPx, -stepPx), currUv + vec2( stepPx, -stepPx), mixAmt);

  float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
  float dy = (tl + 2.0 * t + tr) - (bl + 2.0 * b + br);
  vec3 normal = normalize(vec3(-dx * 3.8, -dy * 3.8, 1.0));

  // 1. Cursor-following warm amber point light + restrained Blinn-Phong specular sheen.
  vec3 lightPos = vec3(uLightPos, 0.78);
  vec3 fragPos = vec3(baseUv, depth * 0.55);
  vec3 lightVec = normalize(lightPos - fragPos);
  vec3 halfVec = normalize(lightVec + vec3(0.0, 0.0, 1.0));
  float lightDist = length(lightPos.xy - baseUv);
  float atten = 1.0 / (1.0 + lightDist * lightDist * 3.8);
  float diff = max(dot(normal, lightVec), 0.0);
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  float gloss = smoothstep(0.18, 0.74, luma) * smoothstep(0.18, 0.54, depth);
  float spec = pow(max(dot(normal, halfVec), 0.0), 34.0) * gloss;
  color += vec3(1.0, 0.81, 0.46) * (diff * atten * 0.07 + spec * atten * 0.24);

  // 2. Breathing left-side green banker's-lamp warmth (upper-left bulb at GL UV ~0.18, 0.79).
  float flicker = 0.78 + 0.13 * sin(uTime * 1.15) + 0.09 * sin(uTime * 2.65 + 0.8);
  vec2 lampDelta = (baseUv - vec2(0.18, 0.79)) * vec2(0.92, 1.14);
  float lampGlow = exp(-dot(lampDelta, lampDelta) * 5.2) * flicker * uLampFx;
  vec2 bulbDelta = (baseUv - vec2(0.175, 0.825)) * vec2(1.15, 1.45);
  float bulbBloom = exp(-dot(bulbDelta, bulbDelta) * 38.0) * flicker * uLampFx;
  color += vec3(1.0, 0.82, 0.44) * lampGlow * 0.115;
  color += vec3(1.0, 0.91, 0.68) * bulbBloom * 0.16;

  // 3. Warm golden page-bounce uplight from the open tome (GL UV ~0.45, 0.22) while thinking.
  if (uThinking > 0.002) {
    float pagePulse = 0.72 + 0.28 * sin(uTime * 2.85);
    vec2 tomeDelta = (baseUv - vec2(0.45, 0.22)) * vec2(0.86, 1.25);
    float tomeRadial = exp(-dot(tomeDelta, tomeDelta) * 4.4);
    float upCatch = (1.0 - smoothstep(-0.35, 0.42, normal.y)) * 0.55 + 0.45;
    float pageGlow = tomeRadial * upCatch * pagePulse * uThinking;
    color += vec3(1.0, 0.78, 0.36) * pageGlow * 0.24;
  }

  // 4. Lively golden rim-light wash scaled by speaking cadence and live voice amplitude.
  if (uSpeaking > 0.002) {
    float rimIntensity = uSpeaking * (0.3 + uAmp * 0.9);
    float rimEdge = pow(clamp(1.0 - normal.z, 0.0, 1.0), 1.75);
    vec2 frameEdge = abs(vUv - 0.5) * 2.0;
    float vignetteRim = smoothstep(0.58, 1.0, max(frameEdge.x, frameEdge.y));
    color += vec3(1.0, 0.82, 0.44) * (rimEdge * 0.22 + vignetteRim * 0.075) * rimIntensity;
  }

  // 5. Brief sweeping golden shimmer flash on poke.
  if (uPokeFlash > 0.002) {
    float diag = baseUv.x + baseUv.y * 0.55;
    float sweepCenter = 1.38 - (1.0 - uPokeFlash) * 1.15;
    float sweepDelta = diag - sweepCenter;
    float sweep = exp(-sweepDelta * sweepDelta * 18.0);
    color += vec3(1.0, 0.90, 0.62) * (uPokeFlash * 0.07 + sweep * uPokeFlash * 0.2);
  }

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

interface UniformLocations {
  uPrevTex: WebGLUniformLocation | null;
  uCurrTex: WebGLUniformLocation | null;
  uPrevDepth: WebGLUniformLocation | null;
  uCurrDepth: WebGLUniformLocation | null;
  uMix: WebGLUniformLocation | null;
  uParallax: WebGLUniformLocation | null;
  uBreath: WebGLUniformLocation | null;
  uLightPos: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uLampFx: WebGLUniformLocation | null;
  uThinking: WebGLUniformLocation | null;
  uSpeaking: WebGLUniformLocation | null;
  uAmp: WebGLUniformLocation | null;
  uPokeFlash: WebGLUniformLocation | null;
}

interface TransitionState {
  prevFrame: GoblinFrameId;
  currFrame: GoblinFrameId;
  startMs: number;
  durationMs: number;
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createPlaceholderTexture(gl: WebGLRenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([19, 11, 6, 255]),
  );
  return tex;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    const finalize = async () => {
      if (typeof img.decode === "function") {
        try {
          await img.decode();
        } catch {
          /* decode may reject on already-decoded or unsupported images */
        }
      }
      resolve(img);
    };
    const onLoad = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      if (img.naturalWidth === 0) {
        reject(new Error(`Empty image: ${url}`));
        return;
      }
      void finalize();
    };
    const onError = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      reject(new Error(`Failed to load image: ${url}`));
    };
    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);
    img.src = url;
  });
}

function uploadTexture(gl: WebGLRenderingContext, image: HTMLImageElement): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  return tex;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function syncCanvasSize(canvas: HTMLCanvasElement, gl: WebGLRenderingContext): boolean {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetWidth = Math.max(1, Math.round(rect.width * dpr));
  const targetHeight = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    gl.viewport(0, 0, targetWidth, targetHeight);
  }
  return true;
}

/**
 * Pure WebGL2/WebGL1 2.5D depth-parallax & dynamic relighting portrait canvas for the Rules
 * Goblin. Preloads all 7 portrait frames and 3 depth maps once, crossfades poses on the GPU with
 * independent 6-step POM per pose, computes Sobel normals for cursor-tracking lamp lighting, and
 * falls back cleanly to a crisp static <img> when WebGL is unavailable or context is lost.
 */
export function GoblinCanvas({
  activeFrame,
  state,
  lampFx,
  reducedMotion,
  pointerX,
  pointerY,
  amplitude,
  pokeBurstKey,
}: GoblinCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [fallbackActive, setFallbackActive] = useState(false);
  const [contextEpoch, setContextEpoch] = useState(0);

  // Sync volatile props & MotionValues through refs so the GL context/loop never rebuilds.
  const pointerXRef = useRef(pointerX);
  const pointerYRef = useRef(pointerY);
  const amplitudeRef = useRef(amplitude);
  const lampFxRef = useRef(lampFx);
  const stateRef = useRef(state);
  const reducedMotionRef = useRef(reducedMotion);
  const transitionRef = useRef<TransitionState>({
    prevFrame: activeFrame,
    currFrame: activeFrame,
    startMs: 0,
    durationMs: 1,
  });
  const pokeFlashStartRef = useRef<number | null>(null);
  const lastPokeKeyRef = useRef(pokeBurstKey);
  const requestStaticRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    pointerXRef.current = pointerX;
    pointerYRef.current = pointerY;
    amplitudeRef.current = amplitude;
  }, [pointerX, pointerY, amplitude]);

  useEffect(() => {
    lampFxRef.current = lampFx;
    stateRef.current = state;
    reducedMotionRef.current = reducedMotion;
    requestStaticRenderRef.current?.();
  }, [lampFx, state, reducedMotion]);

  useEffect(() => {
    const tr = transitionRef.current;
    if (activeFrame === tr.currFrame) return;
    if (reducedMotionRef.current) {
      tr.prevFrame = activeFrame;
      tr.currFrame = activeFrame;
      tr.startMs = performance.now();
      tr.durationMs = 1;
      requestStaticRenderRef.current?.();
      return;
    }
    tr.prevFrame = tr.currFrame;
    tr.currFrame = activeFrame;
    tr.startMs = performance.now();
    tr.durationMs = TRANSITION_DURATION_MS[activeFrame];
  }, [activeFrame]);

  useEffect(() => {
    if (pokeBurstKey === lastPokeKeyRef.current) return;
    lastPokeKeyRef.current = pokeBurstKey;
    if (pokeBurstKey > 0 && !reducedMotionRef.current) {
      pokeFlashStartRef.current = performance.now();
    }
  }, [pokeBurstKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const contextOptions: WebGLContextAttributes = {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    };

    let disposed = false;
    const scheduleFallback = () => {
      queueMicrotask(() => {
        if (!disposed) setFallbackActive(true);
      });
    };

    const gl: WebGLRenderingContext | null =
      canvas.getContext("webgl2", contextOptions) ?? canvas.getContext("webgl", contextOptions);

    if (!gl) {
      scheduleFallback();
      return () => {
        disposed = true;
      };
    }

    let contextLost = false;
    let allLoaded = false;
    let rafId: number | null = null;
    let lastFrameMs = performance.now();
    const startOriginMs = lastFrameMs;

    const frameTextures = new Map<GoblinFrameId, WebGLTexture>();
    const depthTextures = new Map<DepthGroup, WebGLTexture>();
    let placeholderTex: WebGLTexture | null = null;
    let program: WebGLProgram | null = null;
    let vertShader: WebGLShader | null = null;
    let fragShader: WebGLShader | null = null;
    let quadBuffer: WebGLBuffer | null = null;

    // Smoothed dynamic lighting & motion state driven inside rAF.
    let currPx = 0;
    let currPy = 0;
    let smoothAmp = 0;
    let smoothThinking = stateRef.current === "thinking" ? 1 : 0;
    let smoothSpeaking = stateRef.current === "speaking" ? 1 : 0;

    vertShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    fragShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    if (!vertShader || !fragShader) {
      if (vertShader) gl.deleteShader(vertShader);
      if (fragShader) gl.deleteShader(fragShader);
      scheduleFallback();
      return () => {
        disposed = true;
      };
    }

    program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertShader);
      gl.deleteShader(fragShader);
      scheduleFallback();
      return () => {
        disposed = true;
      };
    }

    gl.attachShader(program, vertShader);
    gl.attachShader(program, fragShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vertShader);
      gl.deleteShader(fragShader);
      scheduleFallback();
      return () => {
        disposed = true;
      };
    }

    // oxlint-disable-next-line react/hooks -- WebGLRenderingContext.useProgram is not a React hook.
    gl.useProgram(program);

    const aPos = gl.getAttribLocation(program, "aPos");
    quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uniforms: UniformLocations = {
      uPrevTex: gl.getUniformLocation(program, "uPrevTex"),
      uCurrTex: gl.getUniformLocation(program, "uCurrTex"),
      uPrevDepth: gl.getUniformLocation(program, "uPrevDepth"),
      uCurrDepth: gl.getUniformLocation(program, "uCurrDepth"),
      uMix: gl.getUniformLocation(program, "uMix"),
      uParallax: gl.getUniformLocation(program, "uParallax"),
      uBreath: gl.getUniformLocation(program, "uBreath"),
      uLightPos: gl.getUniformLocation(program, "uLightPos"),
      uTime: gl.getUniformLocation(program, "uTime"),
      uLampFx: gl.getUniformLocation(program, "uLampFx"),
      uThinking: gl.getUniformLocation(program, "uThinking"),
      uSpeaking: gl.getUniformLocation(program, "uSpeaking"),
      uAmp: gl.getUniformLocation(program, "uAmp"),
      uPokeFlash: gl.getUniformLocation(program, "uPokeFlash"),
    };

    gl.uniform1i(uniforms.uPrevTex, 0);
    gl.uniform1i(uniforms.uCurrTex, 1);
    gl.uniform1i(uniforms.uPrevDepth, 2);
    gl.uniform1i(uniforms.uCurrDepth, 3);

    placeholderTex = createPlaceholderTexture(gl);
    let canvasVisible = syncCanvasSize(canvas, gl);

    const drawFrame = (nowMs: number, staticMode: boolean) => {
      if (disposed || contextLost || !allLoaded || !program || !placeholderTex) return;

      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      const elapsedSec = (nowMs - startOriginMs) / 1000;

      const targetPx = staticMode ? 0 : clamp(pointerXRef.current.get(), -1, 1);
      const targetPy = staticMode ? 0 : clamp(pointerYRef.current.get(), -1, 1);
      const targetAmp = staticMode ? 0 : clamp(amplitudeRef.current?.get() ?? 0, 0, 1);
      const targetThinking = stateRef.current === "thinking" ? 1 : 0;
      const targetSpeaking = stateRef.current === "speaking" ? 1 : 0;

      if (staticMode) {
        currPx = 0;
        currPy = 0;
        smoothAmp = 0;
        smoothThinking = targetThinking;
        smoothSpeaking = targetSpeaking;
      } else {
        const dampPtr = 1 - Math.exp(-dt * 7.5);
        currPx += (targetPx - currPx) * dampPtr;
        currPy += (targetPy - currPy) * dampPtr;

        const ampRate = targetAmp > smoothAmp ? 18 : 9;
        smoothAmp += (targetAmp - smoothAmp) * (1 - Math.exp(-dt * ampRate));

        const stateDamp = 1 - Math.exp(-dt * 6.5);
        smoothThinking += (targetThinking - smoothThinking) * stateDamp;
        smoothSpeaking += (targetSpeaking - smoothSpeaking) * stateDamp;
      }

      const tr = transitionRef.current;
      const rawMix = staticMode
        ? 1
        : tr.durationMs > 0
          ? clamp((nowMs - tr.startMs) / tr.durationMs, 0, 1)
          : 1;

      const prevTex =
        frameTextures.get(tr.prevFrame) ?? frameTextures.get("idle") ?? placeholderTex;
      const currTex =
        frameTextures.get(tr.currFrame) ?? frameTextures.get("idle") ?? placeholderTex;
      const prevDepth =
        depthTextures.get(FRAME_DEPTH_GROUP[tr.prevFrame]) ??
        depthTextures.get("idle") ??
        placeholderTex;
      const currDepth =
        depthTextures.get(FRAME_DEPTH_GROUP[tr.currFrame]) ??
        depthTextures.get("idle") ??
        placeholderTex;

      // Foreground-weighted breathing shift + subtle speaking cadence nod (GL UV: +Y is up).
      const breathX = staticMode
        ? 0
        : Math.sin(elapsedSec * 0.85) * 0.0018 +
          smoothSpeaking * Math.sin(elapsedSec * 3.1) * (0.0014 + smoothAmp * 0.0022);
      const breathY = staticMode
        ? 0
        : Math.sin(elapsedSec * BREATH_PERIOD_RAD_PER_SEC) * 0.0052 + smoothAmp * 0.0085;

      // Cursor-following warm amber light anchored near the banker's lamp side and pulled gently by cursor.
      const lightX = staticMode ? 0.24 : 0.34 + currPx * 0.32;
      const lightY = staticMode ? 0.72 : 0.68 - currPy * 0.24;

      let pokeFlash = 0;
      if (!staticMode && pokeFlashStartRef.current !== null) {
        const age = nowMs - pokeFlashStartRef.current;
        if (age >= POKE_FLASH_DURATION_MS) {
          pokeFlashStartRef.current = null;
        } else {
          pokeFlash = 1 - clamp(age / POKE_FLASH_DURATION_MS, 0, 1);
          pokeFlash = pokeFlash * pokeFlash;
        }
      }

      // oxlint-disable-next-line react/hooks -- WebGLRenderingContext.useProgram is not a React hook.
      gl.useProgram(program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, currTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, prevDepth);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, currDepth);

      gl.uniform1f(uniforms.uMix, rawMix);
      // Invert Y because DOM pointerY is +down while GL texture UV is +up.
      gl.uniform2f(uniforms.uParallax, currPx * MAX_PARALLAX_SHIFT, -currPy * MAX_PARALLAX_SHIFT);
      gl.uniform2f(uniforms.uBreath, breathX, breathY);
      gl.uniform2f(uniforms.uLightPos, lightX, lightY);
      gl.uniform1f(uniforms.uTime, staticMode ? 0 : elapsedSec);
      gl.uniform1f(uniforms.uLampFx, lampFxRef.current ? 1 : 0);
      gl.uniform1f(uniforms.uThinking, smoothThinking);
      gl.uniform1f(uniforms.uSpeaking, smoothSpeaking);
      gl.uniform1f(uniforms.uAmp, smoothAmp);
      gl.uniform1f(uniforms.uPokeFlash, pokeFlash);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (disposed || contextLost || !canvasVisible || document.hidden || reducedMotionRef.current)
        return;
      drawFrame(nowMs, false);
      rafId = requestAnimationFrame(tick);
    };

    const startLoopIfActive = () => {
      if (disposed || contextLost || !allLoaded || !canvasVisible) return;
      if (reducedMotionRef.current) {
        stopLoop();
        drawFrame(performance.now(), true);
        return;
      }
      if (!document.hidden && rafId === null) {
        lastFrameMs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    requestStaticRenderRef.current = () => {
      if (disposed || contextLost || !allLoaded || !canvasVisible) return;
      if (reducedMotionRef.current) {
        stopLoop();
        drawFrame(performance.now(), true);
      } else {
        startLoopIfActive();
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoopIfActive();
      }
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      stopLoop();
      setReady(false);
      setFallbackActive(true);
    };

    const onContextRestored = () => {
      setFallbackActive(false);
      setContextEpoch((prev) => prev + 1);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (disposed || contextLost) return;
            const nextVisible = syncCanvasSize(canvas, gl);
            if (nextVisible === canvasVisible) {
              if (nextVisible && allLoaded && reducedMotionRef.current) {
                drawFrame(performance.now(), true);
              }
              return;
            }
            canvasVisible = nextVisible;
            if (!nextVisible) {
              stopLoop();
            } else {
              startLoopIfActive();
            }
          })
        : null;
    resizeObserver?.observe(canvas);

    // Preload all 7 portrait frames and 3 depth maps concurrently.
    const loadAssets = async () => {
      try {
        const frameLoads = FRAME_IDS.map(async (id) => {
          const img = await loadImage(FRAME_URLS[id]);
          return { id, img };
        });
        const depthLoads = DEPTH_GROUPS.map(async (group) => {
          const img = await loadImage(DEPTH_URLS[group]);
          return { group, img };
        });

        const [frames, depths] = await Promise.all([
          Promise.all(frameLoads),
          Promise.all(depthLoads),
        ]);

        if (disposed || contextLost) return;

        for (const { id, img } of frames) {
          const tex = uploadTexture(gl, img);
          if (tex) frameTextures.set(id, tex);
        }
        for (const { group, img } of depths) {
          const tex = uploadTexture(gl, img);
          if (tex) depthTextures.set(group, tex);
        }

        if (frameTextures.size < FRAME_IDS.length || depthTextures.size < DEPTH_GROUPS.length) {
          setFallbackActive(true);
          return;
        }

        allLoaded = true;
        setFallbackActive(false);
        setReady(true);
        drawFrame(performance.now(), reducedMotionRef.current);
        startLoopIfActive();
      } catch {
        if (!disposed) {
          setFallbackActive(true);
        }
      }
    };

    void loadAssets();

    return () => {
      disposed = true;
      requestStaticRenderRef.current = null;
      stopLoop();
      resizeObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);

      for (const tex of frameTextures.values()) gl.deleteTexture(tex);
      for (const tex of depthTextures.values()) gl.deleteTexture(tex);
      if (placeholderTex) gl.deleteTexture(placeholderTex);
      if (quadBuffer) gl.deleteBuffer(quadBuffer);
      if (program) gl.deleteProgram(program);
      if (vertShader) gl.deleteShader(vertShader);
      if (fragShader) gl.deleteShader(fragShader);
      frameTextures.clear();
      depthTextures.clear();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- contextEpoch intentionally forces WebGL re-init after context restore.
  }, [contextEpoch]);

  return (
    <div className="relative h-full w-full">
      {/* Opaque portrait fallback while textures load, when WebGL is unavailable, or after context loss */}
      <img
        src={fallbackActive ? FRAME_URLS[activeFrame] : "/art/goblin-idle.webp"}
        alt=""
        decoding="async"
        loading="eager"
        draggable={false}
        className={cn(
          "pointer-events-none absolute inset-0 block h-full w-full object-cover select-none",
          !fallbackActive && "scale-[1.075]",
        )}
      />
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={cn(
          "pointer-events-none relative z-[1] block h-full w-full transition-opacity duration-300 ease-out",
          ready && !fallbackActive ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}
