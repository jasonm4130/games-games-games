import type { MotionValue } from "motion/react";
import { type RefObject, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { cn } from "./cn";
import { applyGoblinRig, type GoblinRigHandle } from "./goblin3dRig";
import { createParlourDiorama, createParlourEnvironment } from "./goblin3dScene";
import { createGoblinPerformer, restPose } from "./goblinPerformance";
import type { MouthShape } from "./goblinSpeech";
import type { GoblinFrameId, GoblinState } from "./useGoblinAnimation";

const MODEL_URL = "/art/goblin-3d-v3.glb";
const POKE_RECOIL_MS = 650;
const DRAG_THRESHOLD_PX = 6;
const MAX_ORBIT_YAW_RAD = 0.55;
const MAX_ORBIT_PITCH_RAD = 0.22;
const BASE_CAMERA_RADIUS = 3.2;
const BASE_CAMERA_PITCH = 0.115;
const CAMERA_LOOK_TARGET = new THREE.Vector3(0, -0.14, -0.02);
// While he speaks the camera eases in towards his face so the lips and eyes can be read.
const SPEAKING_CAMERA_RADIUS = 2.55;
const SPEAKING_LOOK_LIFT = 0.17;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function disposeObjectTree(root: THREE.Object3D): void {
  const seenGeoms = new Set<THREE.BufferGeometry>();
  const seenMaterials = new Set<THREE.Material>();
  const seenTextures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry && !seenGeoms.has(obj.geometry)) {
        seenGeoms.add(obj.geometry);
        obj.geometry.dispose();
      }
      if (obj.customDepthMaterial && !seenMaterials.has(obj.customDepthMaterial)) {
        seenMaterials.add(obj.customDepthMaterial);
        obj.customDepthMaterial.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || seenMaterials.has(mat)) continue;
        seenMaterials.add(mat);
        for (const value of Object.values(mat)) {
          if (value instanceof THREE.Texture && !seenTextures.has(value)) {
            seenTextures.add(value);
            if (typeof ImageBitmap !== "undefined" && value.image instanceof ImageBitmap) {
              value.image.close();
            }
            value.dispose();
          }
        }
        mat.dispose();
      }
    }
  });
}

/** Resolves on the next frame, or at once in a background tab, where frames never come. */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (document.hidden) setTimeout(resolve, 0);
    else requestAnimationFrame(() => resolve());
  });

/**
 * Gets the graphics chip ready before the canvas is shown. A first draw compiles every shader and
 * uploads every texture at once, which locks up the page; here each gets a frame of its own.
 * `target` must be what the scene is drawn into, as it decides which shader variants are needed.
 */
async function warmUp(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: THREE.WebGLRenderTarget | null,
  bloom: UnrealBloomPass | null,
  draw: () => void,
  cancelled: () => boolean,
): Promise<void> {
  // The bloom pass keeps its shaders to itself; borrow them on stand-in meshes.
  const effects = new THREE.Scene();
  // Their own quad has no normals, and having them would make a different shader.
  const quad = new THREE.PlaneGeometry().deleteAttribute("normal");
  for (const value of Object.values(bloom ?? {}).flat()) {
    if (value instanceof THREE.Material) {
      effects.add(new THREE.Mesh(quad, value));
    }
  }
  renderer.setRenderTarget(target);
  const compiled = Promise.all([
    renderer.compileAsync(scene, camera),
    renderer.compileAsync(effects, camera),
  ]);
  renderer.setRenderTarget(null);

  const meshes: THREE.Mesh[] = [];
  const textures = new Set<THREE.Texture>();
  scene.traverseVisible((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshes.push(obj);
    for (const material of [obj.material].flat()) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });

  /* oxlint-disable no-await-in-loop -- one step per frame is the point */
  for (const texture of textures) {
    await nextFrame();
    if (cancelled()) return;
    renderer.initTexture(texture);
  }
  await compiled;

  const drawn = new Set<THREE.Material | THREE.Material[]>();
  for (const mesh of meshes) mesh.visible = false;
  try {
    for (const mesh of meshes) {
      mesh.visible = true;
      if (drawn.has(mesh.material)) continue;
      drawn.add(mesh.material);
      await nextFrame();
      if (cancelled()) return;
      draw();
    }
  } finally {
    for (const mesh of meshes) mesh.visible = true;
  }
  /* oxlint-enable no-await-in-loop */
}

interface RendererSizeCache {
  width: number;
  height: number;
  dpr: number;
}

function syncRendererSize(
  canvas: HTMLCanvasElement,
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  composer: EffectComposer | null,
  cache: RendererSizeCache,
): boolean {
  const rect = canvas.getBoundingClientRect();
  const width = Math.floor(rect.width);
  const height = Math.floor(rect.height);
  if (width < 2 || height < 2) return false;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (width === cache.width && height === cache.height && dpr === cache.dpr) {
    return true;
  }
  if (dpr !== cache.dpr) {
    renderer.setPixelRatio(dpr);
    composer?.setPixelRatio(dpr);
  }
  renderer.setSize(width, height, false);
  composer?.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  cache.width = width;
  cache.height = height;
  cache.dpr = dpr;
  return true;
}

export interface Goblin3DCanvasProps {
  state: GoblinState;
  activeFrame?: GoblinFrameId;
  lampFx: boolean;
  reducedMotion: boolean;
  pointerX: MotionValue<number>;
  pointerY: MotionValue<number>;
  amplitude?: MotionValue<number>;
  mouth?: MotionValue<MouthShape | null>;
  pokeBurstKey: number;
  dragSuppressClickRef?: RefObject<boolean>;
}

/**
 * Lazy-loaded Three.js renderer seating the high-detail Hunyuan3D 2.1 MLX Goblin bust inside
 * a museum-grade 3D parlour diorama with selective MSAA bloom, volumetric lamp cone, animated
 * turning rulebook page, gold-pip dice & coins with poke hops, drifting dust motes, and an
 * articulated GPU vertex-shader rig driven at 60fps with zero React re-renders per frame.
 */
export function Goblin3DCanvas({
  state,
  activeFrame = state,
  lampFx,
  reducedMotion,
  pointerX,
  pointerY,
  amplitude,
  mouth,
  pokeBurstKey,
  dragSuppressClickRef,
}: Goblin3DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [interacted, setInteracted] = useState(false);

  const stateRef = useRef(state);
  const activeFrameRef = useRef<GoblinFrameId>(activeFrame);
  const lampFxRef = useRef(lampFx);
  const reducedMotionRef = useRef(reducedMotion);
  const pointerXRef = useRef(pointerX);
  const pointerYRef = useRef(pointerY);
  const amplitudeRef = useRef(amplitude);
  const mouthRef = useRef(mouth);
  const dragSuppressRef = useRef(dragSuppressClickRef);
  const interactedRef = useRef(false);
  const pokeBurstKeyRef = useRef(pokeBurstKey);
  const pokeStartRef = useRef<number | null>(null);
  const triggerDioramaPokeRef = useRef<(() => void) | null>(null);
  const requestRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    stateRef.current = state;
    requestRenderRef.current?.();
  }, [state]);

  useEffect(() => {
    activeFrameRef.current = activeFrame;
    requestRenderRef.current?.();
  }, [activeFrame]);

  useEffect(() => {
    lampFxRef.current = lampFx;
    requestRenderRef.current?.();
  }, [lampFx]);

  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
    requestRenderRef.current?.();
  }, [reducedMotion]);

  useEffect(() => {
    pointerXRef.current = pointerX;
    pointerYRef.current = pointerY;
  }, [pointerX, pointerY]);

  useEffect(() => {
    amplitudeRef.current = amplitude;
    mouthRef.current = mouth;
  }, [amplitude, mouth]);

  useEffect(() => {
    dragSuppressRef.current = dragSuppressClickRef;
  }, [dragSuppressClickRef]);

  useEffect(() => {
    if (pokeBurstKey === pokeBurstKeyRef.current) return;
    pokeBurstKeyRef.current = pokeBurstKey;
    if (pokeBurstKey > 0) {
      if (!interactedRef.current) {
        interactedRef.current = true;
        queueMicrotask(() => setInteracted(true));
      }
      if (!reducedMotionRef.current) {
        pokeStartRef.current = performance.now();
        triggerDioramaPokeRef.current?.();
        requestRenderRef.current?.();
      }
    }
  }, [pokeBurstKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      queueMicrotask(() => setStatus("error"));
      return undefined;
    }

    // Reading each shader's log waits for its compile, which freezes the page for a moment.
    renderer.debug.checkShaderErrors = import.meta.env.DEV;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0b1d15");
    scene.fog = new THREE.FogExp2("#0c2017", 0.115);

    const env = createParlourEnvironment(renderer);
    scene.environment = env.envMap;
    scene.environmentIntensity = 0.85;

    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 24);
    camera.position.set(0, 0.22, BASE_CAMERA_RADIUS);
    camera.lookAt(CAMERA_LOOK_TARGET);

    const diorama = createParlourDiorama();
    scene.add(diorama.group);
    triggerDioramaPokeRef.current = diorama.triggerPoke;

    // Optional selective MSAA bloom post-processing (falls back cleanly to direct render)
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let outputPass: OutputPass | null = null;
    let composerRT: THREE.WebGLRenderTarget | null = null;
    try {
      composerRT = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        samples: renderer.capabilities.isWebGL2 ? 4 : 0,
      });
      composer = new EffectComposer(renderer, composerRT);
      composer.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.16, 0.44, 0.96);
      composer.addPass(bloomPass);
      outputPass = new OutputPass();
      composer.addPass(outputPass);
    } catch {
      composerRT?.dispose();
      bloomPass?.dispose();
      outputPass?.dispose();
      composer?.dispose();
      composerRT = null;
      bloomPass = null;
      outputPass = null;
      composer = null;
    }

    const bustGroup = new THREE.Group();
    scene.add(bustGroup);

    let disposed = false;
    let modelLoaded = false;
    let modelRoot: THREE.Object3D | null = null;
    let rigHandle: GoblinRigHandle | null = null;
    let rafId: number | null = null;
    let lastMs = performance.now();
    const originMs = lastMs;
    const sizeCache: RendererSizeCache = { width: 0, height: 0, dpr: 0 };
    let canvasVisible = syncRendererSize(canvas, renderer, camera, composer, sizeCache);

    // Damped 60fps animation state (zero React re-renders)
    let currPx = 0;
    let currPy = 0;
    let prevHeadYaw = 0;
    let prevHeadPitch = 0;
    let smoothAmp = 0;
    let smoothThinking = 0;
    let smoothSpeaking = 0;
    let cameraFocus = 0;
    const lookTarget = new THREE.Vector3();
    const perform = createGoblinPerformer();

    // 2nd-order spring pendulum for cap tail & bell
    let hatX = 0;
    let hatY = 0;
    let hatVx = 0;
    let hatVy = 0;

    // Drag-to-orbit camera state
    let activePointerId: number | null = null;
    let dragActive = false;
    let dragMoved = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let suppressResetTimer: number | null = null;
    let orbitYaw = 0;
    let orbitPitch = 0;
    let targetOrbitYaw = 0;
    let targetOrbitPitch = 0;

    const drawFrame = () => {
      if (composer) composer.render();
      else renderer.render(scene, camera);
    };

    const renderScene = (nowMs: number, staticMode: boolean) => {
      if (disposed || !canvasVisible) return;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      const elapsedSec = (nowMs - originMs) / 1000;

      const targetPx = staticMode ? 0 : clamp(pointerXRef.current.get(), -1, 1);
      const targetPy = staticMode ? 0 : clamp(pointerYRef.current.get(), -1, 1);
      const targetAmp = staticMode ? 0 : clamp(amplitudeRef.current?.get() ?? 0, 0, 1);
      const currState = stateRef.current;
      const targetThinking = currState === "thinking" ? 1 : 0;
      const targetSpeaking = currState === "speaking" ? 1 : 0;

      let pokeImpulse = 0;
      if (!staticMode && pokeStartRef.current !== null) {
        const age = nowMs - pokeStartRef.current;
        if (age >= POKE_RECOIL_MS) {
          pokeStartRef.current = null;
        } else {
          const t = age / POKE_RECOIL_MS;
          const decay = (1 - t) * (1 - t);
          pokeImpulse = Math.sin(t * Math.PI * 3.0) * decay;
        }
      }

      if (staticMode) {
        currPx = 0;
        currPy = 0;
        smoothAmp = 0;
        smoothThinking = targetThinking;
        smoothSpeaking = targetSpeaking;
        cameraFocus = 0;
        hatX = 0;
        hatY = 0;
        hatVx = 0;
        hatVy = 0;
        orbitYaw = 0;
        orbitPitch = 0;
        targetOrbitYaw = 0;
        targetOrbitPitch = 0;
      } else {
        const ptrDamp = 1 - Math.exp(-dt * 6.8);
        currPx += (targetPx - currPx) * ptrDamp;
        currPy += (targetPy - currPy) * ptrDamp;

        const ampRate = targetAmp > smoothAmp ? 20 : 10;
        smoothAmp += (targetAmp - smoothAmp) * (1 - Math.exp(-dt * ampRate));

        const stateDamp = 1 - Math.exp(-dt * 5.6);
        smoothThinking += (targetThinking - smoothThinking) * stateDamp;
        smoothSpeaking += (targetSpeaking - smoothSpeaking) * stateDamp;
        cameraFocus += (smoothSpeaking - cameraFocus) * (1 - Math.exp(-dt * 1.7));

        const orbitDamp = dragActive ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 4.5);
        if (!dragActive) {
          targetOrbitYaw = 0;
          targetOrbitPitch = 0;
        }
        orbitYaw += (targetOrbitYaw - orbitYaw) * orbitDamp;
        orbitPitch += (targetOrbitPitch - orbitPitch) * orbitDamp;
      }

      const pose = staticMode
        ? restPose(currState)
        : perform({
            dt,
            state: currState,
            winking: activeFrameRef.current === "wink",
            mouth: mouthRef.current?.get() ?? null,
            amplitude: targetAmp,
            pointerX: currPx,
            pointerY: currPy,
            pokeImpulse,
          });
      const { headPitch, headYaw } = pose;

      // Feed head angular velocity into the 2nd-order cap-tail spring pendulum
      if (!staticMode) {
        const dYaw = (headYaw - prevHeadYaw) / dt;
        const dPitch = (headPitch - prevHeadPitch) / dt;
        prevHeadYaw = headYaw;
        prevHeadPitch = headPitch;

        const targetHatX =
          clamp(-dYaw * 0.18 + Math.sin(elapsedSec * 1.45) * 0.16, -1.2, 1.2) + pokeImpulse * 0.5;
        const targetHatY = clamp(-dPitch * 0.16 + Math.cos(elapsedSec * 1.1) * 0.08, -1.0, 1.0);
        const ax = (targetHatX - hatX) * 34 - hatVx * 4.8;
        const ay = (targetHatY - hatY) * 34 - hatVy * 4.8;
        hatVx += ax * dt;
        hatVy += ay * dt;
        hatX += hatVx * dt;
        hatY += hatVy * dt;
      } else {
        prevHeadYaw = headYaw;
        prevHeadPitch = headPitch;
      }

      if (rigHandle) {
        const u = rigHandle.uniforms;
        u.uBreath.value = staticMode ? 0 : Math.sin(elapsedSec * 1.35) * 0.5 + 0.5;
        u.uHatSway.value.set(hatX, hatY);
        rigHandle.applyPose(pose);
      }

      bustGroup.position.set(0, 0, -Math.abs(pokeImpulse) * 0.02);
      bustGroup.rotation.set(0, currPx * 0.06, pokeImpulse * 0.015);

      const camYaw = orbitYaw + currPx * 0.08;
      const camPitch = clamp(BASE_CAMERA_PITCH + orbitPitch - currPy * 0.04, -0.05, 0.34);
      const radius = THREE.MathUtils.lerp(BASE_CAMERA_RADIUS, SPEAKING_CAMERA_RADIUS, cameraFocus);
      lookTarget.copy(CAMERA_LOOK_TARGET);
      lookTarget.y += SPEAKING_LOOK_LIFT * cameraFocus;
      camera.position.set(
        Math.sin(camYaw) * Math.cos(camPitch) * radius,
        lookTarget.y + Math.sin(camPitch) * radius,
        lookTarget.z + Math.cos(camYaw) * Math.cos(camPitch) * radius,
      );
      camera.lookAt(lookTarget);

      diorama.update({
        dt,
        elapsedSec,
        staticMode,
        state: currState,
        lampFx: lampFxRef.current,
        pointerX: currPx,
        pointerY: currPy,
        smoothAmp,
        smoothThinking,
        smoothSpeaking,
        pokeImpulse,
      });

      if (bloomPass) {
        bloomPass.strength = lampFxRef.current ? 0.1 + smoothThinking * 0.03 : 0.05;
      }

      drawFrame();
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (disposed || !canvasVisible || document.hidden || reducedMotionRef.current) return;
      renderScene(nowMs, false);
      rafId = requestAnimationFrame(tick);
    };

    const startLoopIfActive = () => {
      if (disposed || !modelLoaded || !canvasVisible) return;
      if (reducedMotionRef.current) {
        stopLoop();
        renderScene(performance.now(), true);
        return;
      }
      if (!document.hidden && rafId === null) {
        lastMs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    requestRenderRef.current = () => {
      if (disposed || !modelLoaded || !canvasVisible) return;
      if (reducedMotionRef.current) {
        stopLoop();
        renderScene(performance.now(), true);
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

    const clearSuppressTimer = () => {
      if (suppressResetTimer !== null) {
        window.clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || activePointerId !== null) return;
      clearSuppressTimer();
      activePointerId = event.pointerId;
      dragActive = true;
      dragMoved = false;
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      if (dragSuppressRef.current) {
        dragSuppressRef.current.current = false;
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!dragActive || event.pointerId !== activePointerId) return;
      const dx = event.clientX - dragStartX;
      const dy = event.clientY - dragStartY;
      if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
        dragMoved = true;
        if (!interactedRef.current) {
          interactedRef.current = true;
          setInteracted(true);
        }
        if (dragSuppressRef.current) {
          dragSuppressRef.current.current = true;
        }
      }
      if (reducedMotionRef.current) return;
      if (dragMoved) {
        targetOrbitYaw = clamp(-dx * 0.0085, -MAX_ORBIT_YAW_RAD, MAX_ORBIT_YAW_RAD);
        targetOrbitPitch = clamp(dy * 0.0045, -MAX_ORBIT_PITCH_RAD, MAX_ORBIT_PITCH_RAD);
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== activePointerId) return;
      const didDrag = dragMoved;
      activePointerId = null;
      dragActive = false;
      dragMoved = false;
      if (didDrag && dragSuppressRef.current) {
        clearSuppressTimer();
        suppressResetTimer = window.setTimeout(() => {
          suppressResetTimer = null;
          if (dragSuppressRef.current) {
            dragSuppressRef.current.current = false;
          }
        }, 0);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerId !== activePointerId) return;
      clearSuppressTimer();
      activePointerId = null;
      dragActive = false;
      dragMoved = false;
      if (dragSuppressRef.current) {
        dragSuppressRef.current.current = false;
      }
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      stopLoop();
      setStatus("error");
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (disposed) return;
            const prevW = sizeCache.width;
            const prevH = sizeCache.height;
            const nextVisible = syncRendererSize(canvas, renderer, camera, composer, sizeCache);
            const resized = sizeCache.width !== prevW || sizeCache.height !== prevH;
            if (nextVisible === canvasVisible) {
              if (nextVisible && modelLoaded && !document.hidden && resized) {
                renderScene(performance.now(), reducedMotionRef.current);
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

    const loader = new GLTFLoader();
    loader.load(
      MODEL_URL,
      (gltf) => {
        if (disposed) {
          disposeObjectTree(gltf.scene);
          return;
        }
        const root = gltf.scene;
        rigHandle = applyGoblinRig(root);

        const box = rigHandle.bounds;
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = 1.44 / maxDim;
        root.scale.setScalar(scale);
        // Tuck waist slightly into the sculpted pedestal crown for grounded contact
        root.position.set(
          -center.x * scale,
          diorama.bustAnchorY - box.min.y * scale - 0.032,
          -center.z * scale - 0.05,
        );

        bustGroup.add(root);
        modelRoot = root;
        const show = () => {
          // A lost context already shows the fallback picture; leave it up.
          if (disposed || renderer.getContext().isContextLost()) return;
          modelLoaded = true;
          setStatus("ready");
          renderScene(performance.now(), reducedMotionRef.current);
          startLoopIfActive();
        };
        // If warming up fails, the first render does the same work, only less smoothly.
        warmUp(renderer, scene, camera, composerRT, bloomPass, drawFrame, () => disposed).then(
          show,
          show,
        );
      },
      undefined,
      () => {
        if (!disposed) setStatus("error");
      },
    );

    return () => {
      disposed = true;
      requestRenderRef.current = null;
      triggerDioramaPokeRef.current = null;
      stopLoop();
      clearSuppressTimer();
      resizeObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      if (rigHandle) {
        rigHandle.dispose();
        rigHandle = null;
      }
      if (modelRoot) {
        bustGroup.remove(modelRoot);
        disposeObjectTree(modelRoot);
      }
      diorama.dispose();
      env.dispose();
      bloomPass?.materialHighPassFilter.dispose();
      bloomPass?.dispose();
      outputPass?.dispose();
      composer?.dispose();
      composerRT?.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div
      className={cn(
        "relative h-full w-full",
        "bg-[radial-gradient(ellipse_78%_74%_at_36%_24%,#1d4a36_0%,#0e281d_56%,#090e0b_100%)]",
      )}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={cn(
          "relative z-[1] block h-full w-full touch-pan-y transition-opacity duration-300",
          !reducedMotion && "cursor-grab active:cursor-grabbing",
          status === "ready" ? "opacity-100" : "opacity-0",
        )}
      />

      {status === "ready" && !reducedMotion ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-2.5 right-2.5 z-[3] rounded-full border border-brass-400/25 bg-walnut-950/60 px-2.5 py-0.5 font-mono text-[8.5px] tracking-[0.12em] text-brass-200/80 uppercase backdrop-blur-[4px] transition-opacity duration-500",
            interacted ? "opacity-0" : "opacity-100",
          )}
        >
          Drag to orbit · Click to poke
        </span>
      ) : null}

      {status === "loading" ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2.5"
        >
          <span className="h-7 w-7 animate-spin rounded-full border-2 border-brass-400/25 border-t-brass-200" />
          <span className="font-mono text-[10px] tracking-[0.14em] text-brass-200/80 uppercase">
            Lighting the parlour…
          </span>
        </div>
      ) : null}

      {status === "error" ? (
        <img
          src="/art/goblin-idle.webp"
          alt=""
          decoding="async"
          draggable={false}
          className="pointer-events-none absolute inset-0 z-[2] block h-full w-full object-cover select-none"
        />
      ) : null}
    </div>
  );
}
