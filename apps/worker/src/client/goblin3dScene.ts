import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import type { GoblinState } from "./useGoblinAnimation";

export const TABLE_TOP_Y = -0.82;
export const PEDESTAL_HEIGHT = 0.14;
export const PLINTH_TOP_Y = TABLE_TOP_Y + PEDESTAL_HEIGHT;

export interface ParlourEnvironmentHandle {
  envMap: THREE.Texture;
  dispose: () => void;
}

export interface ParlourUpdateParams {
  dt: number;
  elapsedSec: number;
  staticMode: boolean;
  state: GoblinState;
  lampFx: boolean;
  pointerX: number;
  pointerY: number;
  smoothAmp: number;
  smoothThinking: number;
  smoothSpeaking: number;
  pokeImpulse: number;
}

export interface ParlourDioramaHandle {
  group: THREE.Group;
  bustAnchorY: number;
  triggerPoke: () => void;
  update: (params: ParlourUpdateParams) => void;
  dispose: () => void;
}

function disposeMaterialTextures(mat: THREE.Material, seen: Set<THREE.Texture>): void {
  for (const value of Object.values(mat)) {
    if (value instanceof THREE.Texture && !seen.has(value)) {
      seen.add(value);
      value.dispose();
    }
  }
}

function disposeTree(root: THREE.Object3D): void {
  const seenGeoms = new Set<THREE.BufferGeometry>();
  const seenMats = new Set<THREE.Material>();
  const seenTex = new Set<THREE.Texture>();

  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.InstancedMesh
    ) {
      if (obj.geometry && !seenGeoms.has(obj.geometry)) {
        seenGeoms.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || seenMats.has(mat)) continue;
        seenMats.add(mat);
        disposeMaterialTextures(mat, seenTex);
        mat.dispose();
      }
      if (obj instanceof THREE.InstancedMesh) {
        obj.dispose();
      }
    } else if (obj instanceof THREE.Sprite) {
      const mat = obj.material;
      if (!seenMats.has(mat)) {
        seenMats.add(mat);
        disposeMaterialTextures(mat, seenTex);
        mat.dispose();
      }
    }
  });
}

function makeCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  opts?: { repeatX?: number; repeatY?: number; srgb?: boolean; wrap?: THREE.Wrapping },
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  const wrap = opts?.wrap ?? THREE.RepeatWrapping;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  if (opts?.repeatX || opts?.repeatY) {
    tex.repeat.set(opts.repeatX ?? 1, opts.repeatY ?? 1);
  }
  tex.colorSpace = opts?.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createWalnutTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = "#2b1a10";
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 2) {
        const wave = Math.sin(y * 0.08) * 6 + Math.sin(y * 0.23 + 1.4) * 2.5;
        const shade = Math.round(30 + Math.sin((y + wave) * 0.14) * 12 + Math.sin(y * 0.45) * 4);
        ctx.fillStyle = `rgb(${shade + 20}, ${shade + 1}, ${Math.max(8, shade - 9)})`;
        ctx.fillRect(0, y, w, 2);
      }
      ctx.fillStyle = "rgba(10, 5, 2, 0.28)";
      for (let i = 0; i < 420; i += 1) {
        const px = (i * 73) % w;
        const py = (i * 37) % h;
        const len = 8 + ((i * 19) % 24);
        ctx.fillRect(px, py, len, 1);
      }
    },
    { repeatX: 2, repeatY: 1, srgb: true },
  );
}

function createBaizeTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    256,
    256,
    (ctx, w, h) => {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 16, w * 0.5, h * 0.5, w * 0.72);
      grad.addColorStop(0, "#1d583c");
      grad.addColorStop(0.68, "#133b28");
      grad.addColorStop(1, "#0b2418");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      let seed = 1337;
      const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return (seed - 1) / 2147483646;
      };
      for (let i = 0; i < 4200; i += 1) {
        const x = Math.floor(rand() * w);
        const y = Math.floor(rand() * h);
        const bright = rand() > 0.5;
        ctx.fillStyle = bright ? "rgba(130, 200, 155, 0.065)" : "rgba(4, 14, 9, 0.16)";
        ctx.fillRect(x, y, 2, 1);
      }
    },
    { repeatX: 1, repeatY: 1, srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

function createWallWashTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    512,
    256,
    (ctx, w, h) => {
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, "#10281d");
      bg.addColorStop(0.58, "#163d2c");
      bg.addColorStop(1, "#0d2218");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Warm candlelit sconce halo behind the Goblin silhouette
      const glow = ctx.createRadialGradient(w * 0.5, h * 0.52, 14, w * 0.5, h * 0.52, w * 0.34);
      glow.addColorStop(0, "rgba(235, 168, 72, 0.34)");
      glow.addColorStop(0.45, "rgba(136, 118, 56, 0.16)");
      glow.addColorStop(1, "rgba(16, 42, 30, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Subtle damask/vertical library wallpaper stripes
      ctx.fillStyle = "rgba(255, 232, 178, 0.025)";
      for (let x = 0; x < w; x += 16) {
        ctx.fillRect(x, 0, 4, h);
      }
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

function createContactAoTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    128,
    128,
    (ctx, w, h) => {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 4, w * 0.5, h * 0.5, w * 0.5);
      grad.addColorStop(0, "rgba(3, 2, 1, 0.72)");
      grad.addColorStop(0.45, "rgba(4, 2, 1, 0.38)");
      grad.addColorStop(0.78, "rgba(4, 2, 1, 0.1)");
      grad.addColorStop(1, "rgba(4, 2, 1, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

function createBulbHaloTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    128,
    128,
    (ctx, w, h) => {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 2, w * 0.5, h * 0.5, w * 0.5);
      grad.addColorStop(0, "rgba(255, 248, 220, 1)");
      grad.addColorStop(0.22, "rgba(255, 214, 128, 0.85)");
      grad.addColorStop(0.54, "rgba(244, 174, 68, 0.28)");
      grad.addColorStop(1, "rgba(244, 174, 68, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

function createDustSpriteTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(
    64,
    64,
    (ctx, w, h) => {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, w * 0.5);
      grad.addColorStop(0, "rgba(255, 244, 200, 1)");
      grad.addColorStop(0.28, "rgba(246, 198, 102, 0.78)");
      grad.addColorStop(0.7, "rgba(218, 148, 48, 0.14)");
      grad.addColorStop(1, "rgba(218, 148, 48, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

function createPageSpreadTexture(side: "left" | "right"): THREE.CanvasTexture {
  return makeCanvasTexture(
    512,
    512,
    (ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      if (side === "left") {
        grad.addColorStop(0, "#d8be90");
        grad.addColorStop(0.16, "#f4e6c7");
        grad.addColorStop(0.84, "#efe0bd");
        grad.addColorStop(1, "#aa895a");
      } else {
        grad.addColorStop(0, "#aa895a");
        grad.addColorStop(0.16, "#efe0bd");
        grad.addColorStop(0.84, "#f4e6c7");
        grad.addColorStop(1, "#d8be90");
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle parchment edge vignette
      const vGrad = ctx.createLinearGradient(0, 0, 0, h);
      vGrad.addColorStop(0, "rgba(130, 92, 46, 0.16)");
      vGrad.addColorStop(0.12, "rgba(130, 92, 46, 0)");
      vGrad.addColorStop(0.88, "rgba(130, 92, 46, 0)");
      vGrad.addColorStop(1, "rgba(110, 74, 34, 0.2)");
      ctx.fillStyle = vGrad;
      ctx.fillRect(0, 0, w, h);

      // Ornamental double border
      ctx.strokeStyle = "rgba(132, 86, 32, 0.35)";
      ctx.lineWidth = 3;
      ctx.strokeRect(34, 32, w - 68, h - 64);
      ctx.strokeStyle = "rgba(132, 86, 32, 0.18)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(42, 40, w - 84, h - 80);

      // Running chapter header
      ctx.fillStyle = "rgba(74, 46, 22, 0.56)";
      ctx.fillRect(62, 56, side === "left" ? 190 : 165, 10);
      ctx.fillStyle = "rgba(162, 114, 38, 0.55)";
      ctx.fillRect(62, 74, w - 124, 2);

      if (side === "left") {
        // Illuminated crimson & gold drop-cap box
        ctx.fillStyle = "#8a2224";
        ctx.fillRect(62, 92, 86, 86);
        ctx.strokeStyle = "#e0b357";
        ctx.lineWidth = 4;
        ctx.strokeRect(66, 96, 78, 78);
        ctx.fillStyle = "#f4cf75";
        ctx.font = "bold 56px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("R", 105, 138);

        for (let y = 100; y < h - 64; y += 16) {
          const sx = y < 190 ? 164 : 62;
          const lw = (w - sx - 64) * (0.78 + ((y * 17) % 22) / 100);
          ctx.fillStyle = "rgba(62, 40, 22, 0.34)";
          ctx.fillRect(sx, y, lw, 4);
        }
      } else {
        // Miniature illustrated hex-board diagram on the right page
        const cx = w * 0.5;
        const cy = 176;
        const hexR = 32;
        const offsets = [
          [0, 0],
          [hexR * 1.72, 0],
          [-hexR * 1.72, 0],
          [hexR * 0.86, hexR * 1.48],
          [-hexR * 0.86, hexR * 1.48],
          [hexR * 0.86, -hexR * 1.48],
          [-hexR * 0.86, -hexR * 1.48],
        ] as const;
        for (let idx = 0; idx < offsets.length; idx += 1) {
          const off = offsets[idx];
          if (!off) continue;
          const hx = cx + off[0];
          const hy = cy + off[1];
          ctx.beginPath();
          for (let k = 0; k < 6; k += 1) {
            const a = (Math.PI / 3) * k + Math.PI / 6;
            const px = hx + Math.cos(a) * (hexR - 2);
            const py = hy + Math.sin(a) * (hexR - 2);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle =
            idx === 0
              ? "rgba(218, 168, 70, 0.42)"
              : idx % 2 === 0
                ? "rgba(38, 108, 72, 0.32)"
                : "rgba(148, 52, 44, 0.25)";
          ctx.fill();
          ctx.strokeStyle = "rgba(88, 58, 28, 0.45)";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        for (let y = 278; y < h - 64; y += 16) {
          const lw = (w - 126) * (0.74 + ((y * 19) % 26) / 100);
          ctx.fillStyle = "rgba(62, 40, 22, 0.34)";
          ctx.fillRect(62, y, lw, 4);
        }
      }
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

const PIP_LAYOUTS: Record<number, readonly (readonly [number, number])[]> = {
  1: [[0.5, 0.5]],
  2: [
    [0.27, 0.27],
    [0.73, 0.73],
  ],
  3: [
    [0.25, 0.25],
    [0.5, 0.5],
    [0.75, 0.75],
  ],
  4: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  5: [
    [0.26, 0.26],
    [0.74, 0.26],
    [0.5, 0.5],
    [0.26, 0.74],
    [0.74, 0.74],
  ],
  6: [
    [0.27, 0.22],
    [0.73, 0.22],
    [0.27, 0.5],
    [0.73, 0.5],
    [0.27, 0.78],
    [0.73, 0.78],
  ],
};

function createDiePipTexture(pips: number): THREE.CanvasTexture {
  return makeCanvasTexture(
    128,
    128,
    (ctx, w, h) => {
      const grad = ctx.createRadialGradient(w * 0.4, h * 0.35, 8, w * 0.5, h * 0.5, w * 0.74);
      grad.addColorStop(0, "#7c3012");
      grad.addColorStop(0.6, "#4d1b0a");
      grad.addColorStop(1, "#2f1005");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle gold hairline border on die face
      ctx.strokeStyle = "rgba(232, 186, 94, 0.28)";
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, w - 16, h - 16);

      const layout = PIP_LAYOUTS[pips] ?? PIP_LAYOUTS[1] ?? [];
      for (const pos of layout) {
        const px = pos[0] * w;
        const py = pos[1] * h;
        // Recessed shadow rim
        ctx.beginPath();
        ctx.arc(px, py + 1.5, 11.5, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(18, 6, 2, 0.65)";
        ctx.fill();

        // Carved metallic-gold pip
        const pg = ctx.createRadialGradient(px - 3, py - 3, 1.5, px, py, 10.5);
        pg.addColorStop(0, "#fff4c9");
        pg.addColorStop(0.55, "#e6b655");
        pg.addColorStop(1, "#9b6a1e");
        ctx.beginPath();
        ctx.arc(px, py, 10, 0, Math.PI * 2);
        ctx.fillStyle = pg;
        ctx.fill();
      }
    },
    { srgb: true, wrap: THREE.ClampToEdgeWrapping },
  );
}

/**
 * Generates a lightweight procedural PMREM light-room environment map tailored to the warm
 * amber banker's lamp + deep emerald parlour so brass, glass, amber dice, and goblin skin
 * pick up coherent specular reflections.
 */
export function createParlourEnvironment(renderer: THREE.WebGLRenderer): ParlourEnvironmentHandle {
  const pmrem = new THREE.PMREMGenerator(renderer);

  const room = new THREE.Scene();
  room.background = new THREE.Color("#0e1f17");

  const shellGeo = new THREE.BoxGeometry(10, 8, 10);
  const shellMat = new THREE.MeshBasicMaterial({ color: "#13291f", side: THREE.BackSide });
  room.add(new THREE.Mesh(shellGeo, shellMat));

  const lampCard = new THREE.Mesh(
    new THREE.PlaneGeometry(3.8, 2.8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffcf78").multiplyScalar(3.6) }),
  );
  lampCard.position.set(-3.2, 2.6, 2.0);
  lampCard.lookAt(0, 0, 0);
  room.add(lampCard);

  const floorCard = new THREE.Mesh(
    new THREE.PlaneGeometry(5.5, 4.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#a87230").multiplyScalar(1.4) }),
  );
  floorCard.position.set(0, -3.5, 1.0);
  floorCard.rotation.x = -Math.PI / 2;
  room.add(floorCard);

  const fillCard = new THREE.Mesh(
    new THREE.PlaneGeometry(3.6, 4.2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#2b9163").multiplyScalar(1.9) }),
  );
  fillCard.position.set(4.2, 0.4, 1.2);
  fillCard.lookAt(0, 0, 0);
  room.add(fillCard);

  const rimCard = new THREE.Mesh(
    new THREE.PlaneGeometry(4.8, 1.4),
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffd990").multiplyScalar(2.8) }),
  );
  rimCard.position.set(0.3, 1.8, -4.4);
  rimCard.lookAt(0, 0, 0);
  room.add(rimCard);

  const envRT = pmrem.fromScene(room, 0.04);
  disposeTree(room);
  pmrem.dispose();

  return {
    envMap: envRT.texture,
    dispose: () => envRT.dispose(),
  };
}

function createMeepleGeometry(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.042, 0);
  s.lineTo(-0.02, 0.046);
  s.lineTo(-0.044, 0.068);
  s.lineTo(-0.036, 0.084);
  s.lineTo(-0.014, 0.072);
  s.quadraticCurveTo(-0.022, 0.106, 0, 0.108);
  s.quadraticCurveTo(0.022, 0.106, 0.014, 0.072);
  s.lineTo(0.036, 0.084);
  s.lineTo(0.044, 0.068);
  s.lineTo(0.02, 0.046);
  s.lineTo(0.042, 0);
  s.lineTo(0.014, 0);
  s.lineTo(0, 0.022);
  s.lineTo(-0.014, 0);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.026,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.004,
    bevelThickness: 0.004,
  });
  geo.center();
  return geo;
}

function createCurvedPageBlockGeometry(
  side: "left" | "right",
  width: number,
  depth: number,
  thickness: number,
): THREE.ExtrudeGeometry {
  const sign = side === "left" ? -1 : 1;
  const s = new THREE.Shape();
  // Cross-section in X-Y plane, extruded along Z then centered
  s.moveTo(0, 0);
  s.lineTo(sign * width, 0);
  s.lineTo(sign * width, thickness * 0.86);
  // Graceful Bezier arch from outer edge down into the central binding gutter
  s.bezierCurveTo(
    sign * width * 0.65,
    thickness * 1.55,
    sign * width * 0.24,
    thickness * 1.38,
    0,
    thickness * 0.35,
  );
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 1,
    bevelSize: 0.003,
    bevelThickness: 0.002,
  });
  geo.translate(0, 0, -depth * 0.5);
  return geo;
}

function createCurvedPageSurfaceGeometry(
  side: "left" | "right",
  width: number,
  depth: number,
  thickness: number,
): THREE.BufferGeometry {
  const segX = 14;
  const geo = new THREE.PlaneGeometry(width, depth, segX, 1);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
  const sign = side === "left" ? -1 : 1;

  for (let i = 0; i < pos.count; i += 1) {
    const localX = pos.getX(i); // [-width/2, +width/2]
    // t = 0 at gutter (inner spine), t = 1 at outer page edge
    const t = side === "right" ? (localX + width * 0.5) / width : (width * 0.5 - localX) / width;
    const x = sign * t * width;
    // Cubic Bezier height matching createCurvedPageBlockGeometry top contour
    const archY =
      thickness * 0.35 + Math.sin(t * Math.PI * 0.92) * thickness * 1.02 + t * thickness * 0.52;
    pos.setX(i, x);
    pos.setY(i, archY + 0.004);
    if (side === "left") {
      uv.setX(i, 1 - t);
    } else {
      uv.setX(i, t);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

const VOLUMETRIC_CONE_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;

void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPos;
}
`;

const VOLUMETRIC_CONE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform vec3 uColor;

varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;

void main() {
  vec3 N = normalize(vNormalView);
  vec3 V = normalize(vViewPos);
  float fresnel = pow(clamp(abs(dot(N, V)), 0.0, 1.0), 1.75);

  // ConeGeometry uv.y = 1.0 at apex (shade mouth), 0.0 at base (tabletop)
  float vertFade = smoothstep(0.0, 0.42, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
  float shimmer = 0.92 + 0.08 * sin(vUv.x * 18.84955 + uTime * 0.75) * (1.0 - vUv.y * 0.5);

  float alpha = fresnel * vertFade * shimmer * uIntensity;
  gl_FragColor = vec4(uColor, alpha);
}
`;

interface HopProp {
  mesh: THREE.Object3D;
  baseY: number;
  baseRot: THREE.Euler;
  velY: number;
  offsetY: number;
  spinSpeed: THREE.Vector3;
  spinAmt: number;
  delay: number;
  pendingDelay: number;
  shadowMesh?: THREE.Mesh;
}

/**
 * Builds the museum-grade miniature 3D parlour diorama: walnut desk with emerald baize & brass
 * rail, sculpted Victorian walnut pedestal, double-layer emerald cased-glass banker's lamp with
 * beaded pull-chain and volumetric god-ray cone, curved illuminated rulebook tome with animated
 * turning page, gold-pip rounded d6 & wireframe-inlaid gemstone d20/d8, coins, wax seal,
 * candlelit study library backdrop with hourglass, baked contact AO decals, and drifting dust motes.
 */
export function createParlourDiorama(): ParlourDioramaHandle {
  const group = new THREE.Group();

  const walnutTex = createWalnutTexture();
  const baizeTex = createBaizeTexture();
  const wallTex = createWallWashTexture();
  const aoTex = createContactAoTexture();
  const bulbHaloTex = createBulbHaloTexture();
  const pageLeftTex = createPageSpreadTexture("left");
  const pageRightTex = createPageSpreadTexture("right");
  const dustTex = createDustSpriteTexture();
  const pipTextures = [1, 2, 3, 4, 5, 6].map((n) => createDiePipTexture(n));

  const contactAoMat = new THREE.MeshBasicMaterial({
    map: aoTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const addContactAo = (
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    sx: number,
    sz: number,
    opacityScale = 1,
  ): THREE.Mesh => {
    const mat =
      opacityScale === 1
        ? contactAoMat
        : (() => {
            const m = contactAoMat.clone();
            m.opacity = 0.78 * opacityScale;
            return m;
          })();
    const decal = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), mat);
    decal.rotation.x = -Math.PI / 2;
    decal.position.set(x, y + 0.002, z);
    parent.add(decal);
    return decal;
  };

  const brassMat = new THREE.MeshStandardMaterial({
    color: "#ddb056",
    metalness: 0.9,
    roughness: 0.22,
  });

  const darkBrassMat = new THREE.MeshStandardMaterial({
    color: "#916922",
    metalness: 0.84,
    roughness: 0.34,
  });

  const walnutMat = new THREE.MeshStandardMaterial({
    map: walnutTex,
    color: "#ba9474",
    roughness: 0.5,
    metalness: 0.06,
  });

  const darkWalnutMat = new THREE.MeshStandardMaterial({
    map: walnutTex,
    color: "#6e4e38",
    roughness: 0.58,
    metalness: 0.05,
  });

  const velvetMat = new THREE.MeshStandardMaterial({
    color: "#112f21",
    roughness: 0.96,
    metalness: 0.02,
  });

  const baizeMat = new THREE.MeshStandardMaterial({
    map: baizeTex,
    roughness: 0.94,
    metalness: 0.02,
  });

  // --- 1. Walnut tabletop + emerald baize inlay + brass border rail ---
  const tableMesh = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.24, 4.0), walnutMat);
  tableMesh.position.set(0, TABLE_TOP_Y - 0.12, -0.15);
  tableMesh.receiveShadow = true;
  group.add(tableMesh);

  const baizeMesh = new THREE.Mesh(new THREE.BoxGeometry(4.7, 0.012, 2.6), baizeMat);
  baizeMesh.position.set(0, TABLE_TOP_Y + 0.006, 0.02);
  baizeMesh.receiveShadow = true;
  group.add(baizeMesh);

  const frontRail = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 4.78, 12), brassMat);
  frontRail.rotation.z = Math.PI / 2;
  frontRail.position.set(0, TABLE_TOP_Y + 0.018, 1.32);
  frontRail.castShadow = true;
  frontRail.receiveShadow = true;
  group.add(frontRail);

  const leftRail = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 2.64, 10), darkBrassMat);
  leftRail.rotation.x = Math.PI / 2;
  leftRail.position.set(-2.36, TABLE_TOP_Y + 0.015, 0.02);
  group.add(leftRail);

  const rightRail = leftRail.clone();
  rightRail.position.x = 2.36;
  group.add(rightRail);

  // --- 2. Sculpted Victorian walnut & brass bust pedestal ---
  const pedestalGroup = new THREE.Group();
  pedestalGroup.position.set(0, TABLE_TOP_Y, -0.05);
  group.add(pedestalGroup);

  const pedestalProfile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.52, 0.0),
    new THREE.Vector2(0.52, 0.022),
    new THREE.Vector2(0.495, 0.036),
    new THREE.Vector2(0.48, 0.048),
    new THREE.Vector2(0.425, 0.072),
    new THREE.Vector2(0.41, 0.09),
    new THREE.Vector2(0.435, 0.112),
    new THREE.Vector2(0.452, 0.126),
    new THREE.Vector2(0.445, PEDESTAL_HEIGHT),
    new THREE.Vector2(0.0, PEDESTAL_HEIGHT),
  ];
  const pedestalMesh = new THREE.Mesh(new THREE.LatheGeometry(pedestalProfile, 44), darkWalnutMat);
  pedestalMesh.castShadow = true;
  pedestalMesh.receiveShadow = true;
  pedestalGroup.add(pedestalMesh);

  const footCollar = new THREE.Mesh(new THREE.TorusGeometry(0.496, 0.009, 10, 48), brassMat);
  footCollar.rotation.x = Math.PI / 2;
  footCollar.position.set(0, 0.036, 0);
  pedestalGroup.add(footCollar);

  const crownCollar = new THREE.Mesh(new THREE.TorusGeometry(0.454, 0.01, 12, 48), brassMat);
  crownCollar.rotation.x = Math.PI / 2;
  crownCollar.position.set(0, 0.126, 0);
  pedestalGroup.add(crownCollar);

  const velvetCap = new THREE.Mesh(new THREE.CylinderGeometry(0.435, 0.435, 0.008, 44), velvetMat);
  velvetCap.position.set(0, PEDESTAL_HEIGHT + 0.001, 0);
  velvetCap.receiveShadow = true;
  pedestalGroup.add(velvetCap);

  // Baked contact AO under pedestal base AND directly under the Goblin bust waist
  addContactAo(group, 0, TABLE_TOP_Y + 0.012, -0.05, 1.38, 1.38, 1.0);
  addContactAo(pedestalGroup, 0, PEDESTAL_HEIGHT + 0.005, 0, 0.9, 0.78, 0.92);

  // --- 3. Candlelit emerald wainscoting & warm walnut library backdrop ---
  const backdrop = new THREE.Group();
  backdrop.position.set(0, 0, -1.72);
  group.add(backdrop);

  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTex,
    roughness: 0.88,
    metalness: 0.04,
  });
  const wallMesh = new THREE.Mesh(new THREE.PlaneGeometry(12.4, 5.4), wallMat);
  wallMesh.position.set(0, 1.35, -0.14);
  wallMesh.receiveShadow = true;
  backdrop.add(wallMesh);

  // Recessed walnut wainscoting moulding panels flanking center
  for (const px of [-0.58, 0.58]) {
    const panelFrame = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.56, 0.03), darkWalnutMat);
    panelFrame.position.set(px, 0.76, -0.125);
    backdrop.add(panelFrame);

    const panelInset = new THREE.Mesh(
      new THREE.BoxGeometry(0.78, 1.42, 0.038),
      new THREE.MeshStandardMaterial({ color: "#123424", roughness: 0.9, metalness: 0.03 }),
    );
    panelInset.position.set(px, 0.76, -0.122);
    backdrop.add(panelInset);
  }

  const dadoRail = new THREE.Mesh(new THREE.BoxGeometry(12.0, 0.085, 0.14), darkWalnutMat);
  dadoRail.position.set(0, -0.12, -0.04);
  dadoRail.receiveShadow = true;
  backdrop.add(dadoRail);

  const trimLine = new THREE.Mesh(new THREE.BoxGeometry(12.0, 0.016, 0.16), brassMat);
  trimLine.position.set(0, -0.074, -0.04);
  backdrop.add(trimLine);

  const pilasterGeo = new THREE.BoxGeometry(0.14, 3.8, 0.18);
  for (const x of [-2.45, -1.16, 1.16, 2.45]) {
    const pilaster = new THREE.Mesh(pilasterGeo, darkWalnutMat);
    pilaster.position.set(x, 1.1, 0.0);
    pilaster.receiveShadow = true;
    backdrop.add(pilaster);

    const brassCap = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.032, 0.2), darkBrassMat);
    brassCap.position.set(x, -0.035, 0.0);
    backdrop.add(brassCap);
  }

  // Bookcase shelves behind the Goblin with leaning leather-bound tomes & miniature hourglass
  const shelfYs = [0.16, 0.78, 1.42];
  const shelfGeo = new THREE.BoxGeometry(1.18, 0.055, 0.26);
  const bookPalette = ["#641f1f", "#184632", "#1e3254", "#7a5320", "#4f253d", "#453328"];
  const fallbackBookMat = new THREE.MeshStandardMaterial({
    color: "#3a2d24",
    roughness: 0.74,
    metalness: 0.08,
  });
  const bookMats = bookPalette.map(
    (col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0.08 }),
  );
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (const bayX of [-1.81, 1.81]) {
    for (let sIdx = 0; sIdx < shelfYs.length; sIdx += 1) {
      const sy = shelfYs[sIdx] ?? 0.16;
      const shelf = new THREE.Mesh(shelfGeo, darkWalnutMat);
      shelf.position.set(bayX, sy, 0.02);
      shelf.receiveShadow = true;
      backdrop.add(shelf);

      // Leave space on the middle-right shelf for the brass hourglass
      const maxCursor = bayX > 0 && sIdx === 1 ? bayX + 0.12 : bayX + 0.44;
      let cursorX = bayX - 0.5;
      while (cursorX < maxCursor) {
        const bw = 0.052 + rand() * 0.052;
        const bh = 0.3 + rand() * 0.17;
        const matIdx = Math.floor(rand() * bookMats.length);
        const bookMat = bookMats[matIdx] ?? fallbackBookMat;
        const book = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.17), bookMat);
        book.position.set(cursorX + bw * 0.5, sy + 0.027 + bh * 0.5, 0.03);
        const lean = rand() > 0.8 ? (rand() - 0.5) * 0.22 : (rand() - 0.5) * 0.04;
        book.rotation.z = lean;
        backdrop.add(book);

        const spineBandTop = new THREE.Mesh(
          new THREE.BoxGeometry(bw + 0.002, 0.014, 0.174),
          darkBrassMat,
        );
        spineBandTop.position.set(book.position.x, book.position.y + bh * 0.28, 0.03);
        spineBandTop.rotation.z = lean;
        backdrop.add(spineBandTop);

        const spineBandBot = spineBandTop.clone();
        spineBandBot.position.y = book.position.y - bh * 0.28;
        backdrop.add(spineBandBot);

        cursorX += bw + 0.012 + rand() * 0.016;
      }
    }
  }

  // Miniature brass hourglass on the right shelf
  const hourglass = new THREE.Group();
  hourglass.position.set(1.52, 0.808, 0.06);
  backdrop.add(hourglass);
  const hgCapGeo = new THREE.CylinderGeometry(0.062, 0.066, 0.018, 16);
  const hgBot = new THREE.Mesh(hgCapGeo, brassMat);
  hourglass.add(hgBot);
  const hgTop = new THREE.Mesh(hgCapGeo, brassMat);
  hgTop.position.y = 0.22;
  hourglass.add(hgTop);
  const hgGlassMat = new THREE.MeshPhysicalMaterial({
    color: "#f7ecd2",
    roughness: 0.1,
    transmission: 0.65,
    transparent: true,
    opacity: 0.58,
  });
  const hgProfile = [
    new THREE.Vector2(0.046, 0.009),
    new THREE.Vector2(0.044, 0.06),
    new THREE.Vector2(0.011, 0.11),
    new THREE.Vector2(0.044, 0.16),
    new THREE.Vector2(0.046, 0.211),
  ];
  hourglass.add(new THREE.Mesh(new THREE.LatheGeometry(hgProfile, 16), hgGlassMat));
  const hgSand = new THREE.Mesh(
    new THREE.ConeGeometry(0.032, 0.042, 12),
    new THREE.MeshStandardMaterial({ color: "#d8a852", roughness: 0.88 }),
  );
  hgSand.position.y = 0.03;
  hourglass.add(hgSand);
  for (const ang of [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3]) {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.22, 6), brassMat);
    rod.position.set(Math.cos(ang) * 0.056, 0.11, Math.sin(ang) * 0.056);
    hourglass.add(rod);
  }

  // --- 4. Handcrafted emerald cased-glass banker's lamp + beaded pull-chain + volumetric cone ---
  const lampGroup = new THREE.Group();
  lampGroup.position.set(-1.04, TABLE_TOP_Y, -0.24);
  lampGroup.rotation.y = 0.58;
  group.add(lampGroup);
  addContactAo(group, -1.04, TABLE_TOP_Y + 0.012, -0.24, 0.72, 0.72, 0.92);

  const baseProfile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.22, 0.0),
    new THREE.Vector2(0.22, 0.03),
    new THREE.Vector2(0.18, 0.055),
    new THREE.Vector2(0.125, 0.082),
    new THREE.Vector2(0.072, 0.115),
    new THREE.Vector2(0.034, 0.145),
    new THREE.Vector2(0.025, 0.18),
  ];
  const lampBase = new THREE.Mesh(new THREE.LatheGeometry(baseProfile, 30), brassMat);
  lampBase.castShadow = true;
  lampBase.receiveShadow = true;
  lampGroup.add(lampBase);

  const stemCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.16, 0),
    new THREE.Vector3(0, 0.78, 0),
    new THREE.Vector3(0.02, 1.32, 0.04),
    new THREE.Vector3(0.16, 1.54, 0.12),
  ]);
  const lampStem = new THREE.Mesh(
    new THREE.TubeGeometry(stemCurve, 24, 0.019, 10, false),
    brassMat,
  );
  lampStem.castShadow = true;
  lampGroup.add(lampStem);

  // Brass side yoke arms gripping the cased-glass shade
  const shadeGroup = new THREE.Group();
  shadeGroup.position.set(0.2, 1.48, 0.15);
  shadeGroup.rotation.set(0.24, 0.18, -0.22);
  lampGroup.add(shadeGroup);

  const emeraldOuterMat = new THREE.MeshPhysicalMaterial({
    color: "#0d7443",
    emissive: "#083d23",
    emissiveIntensity: 0.65,
    roughness: 0.12,
    metalness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    side: THREE.FrontSide,
  });
  const shadeOuter = new THREE.Mesh(
    new THREE.CylinderGeometry(0.165, 0.22, 0.42, 24, 1, true, 0, Math.PI * 1.15),
    emeraldOuterMat,
  );
  shadeOuter.rotation.z = Math.PI / 2;
  shadeOuter.rotation.x = Math.PI * 0.42;
  shadeGroup.add(shadeOuter);

  const milkGlassInnerMat = new THREE.MeshStandardMaterial({
    color: "#fff3d1",
    emissive: "#ffcf73",
    emissiveIntensity: 1.35,
    roughness: 0.35,
    metalness: 0.0,
    side: THREE.BackSide,
  });
  const shadeInner = new THREE.Mesh(
    new THREE.CylinderGeometry(0.158, 0.212, 0.414, 24, 1, true, 0, Math.PI * 1.15),
    milkGlassInnerMat,
  );
  shadeInner.rotation.z = Math.PI / 2;
  shadeInner.rotation.x = Math.PI * 0.42;
  shadeGroup.add(shadeInner);

  // Brass side caps & decorative finials
  const capRod = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.45, 12), brassMat);
  capRod.rotation.z = Math.PI / 2;
  capRod.position.set(0, 0.045, 0);
  shadeGroup.add(capRod);

  const finialGeo = new THREE.SphereGeometry(0.032, 12, 10);
  for (const fx of [-0.23, 0.23]) {
    const fin = new THREE.Mesh(finialGeo, brassMat);
    fin.position.set(fx, 0.045, 0);
    shadeGroup.add(fin);
  }

  // Soft radial golden bulb glow sprite (replaces harsh flat white sphere)
  const bulbHaloMat = new THREE.SpriteMaterial({
    map: bulbHaloTex,
    color: "#ffe4a0",
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const bulbHalo = new THREE.Sprite(bulbHaloMat);
  bulbHalo.position.set(0, -0.04, 0.02);
  bulbHalo.scale.set(0.36, 0.26, 1);
  shadeGroup.add(bulbHalo);

  // Instanced brass-bead pull-chain (14 spheres) + lathe-turned acorn finial
  const pullChainPivot = new THREE.Group();
  pullChainPivot.position.set(0.16, 1.4, 0.11);
  lampGroup.add(pullChainPivot);

  const beadCount = 14;
  const beadGeo = new THREE.SphereGeometry(0.0085, 8, 8);
  const beads = new THREE.InstancedMesh(beadGeo, brassMat, beadCount);
  const beadMatrix = new THREE.Matrix4();
  for (let i = 0; i < beadCount; i += 1) {
    beadMatrix.makeTranslation(0, -0.02 - i * 0.0215, 0);
    beads.setMatrixAt(i, beadMatrix);
  }
  beads.instanceMatrix.needsUpdate = true;
  pullChainPivot.add(beads);

  const acornProfile = [
    new THREE.Vector2(0.0, -0.032),
    new THREE.Vector2(0.012, -0.02),
    new THREE.Vector2(0.018, 0.0),
    new THREE.Vector2(0.019, 0.014),
    new THREE.Vector2(0.011, 0.024),
    new THREE.Vector2(0.0, 0.026),
  ];
  const acornFinial = new THREE.Mesh(new THREE.LatheGeometry(acornProfile, 12), brassMat);
  acornFinial.position.set(0, -0.33, 0);
  pullChainPivot.add(acornFinial);

  // Custom GLSL volumetric god-ray light cone descending from lamp hood (subtle, crisp contrast)
  const coneUniforms = {
    uTime: { value: 0 },
    uIntensity: { value: 0.018 },
    uColor: { value: new THREE.Color("#ffd078") },
  };
  const volumetricMat = new THREE.ShaderMaterial({
    vertexShader: VOLUMETRIC_CONE_VERT,
    fragmentShader: VOLUMETRIC_CONE_FRAG,
    uniforms: coneUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const coneGeo = new THREE.ConeGeometry(0.76, 2.1, 32, 1, true);
  // Shift geometry so the apex starts at (0,0,0) and opens down along -Y
  coneGeo.translate(0, -1.05, 0);
  const volumetricCone = new THREE.Mesh(coneGeo, volumetricMat);
  const coneOrigin = new THREE.Vector3(-0.88, 0.62, -0.1);
  const coneTarget = new THREE.Vector3(-0.44, -0.64, 0.1);
  volumetricCone.position.copy(coneOrigin);
  volumetricCone.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, -1, 0),
    coneTarget.clone().sub(coneOrigin).normalize(),
  );
  group.add(volumetricCone);

  // --- 5. Curved illuminated rulebook tome + animated turning page ---
  const tomeGroup = new THREE.Group();
  tomeGroup.position.set(-0.45, TABLE_TOP_Y + 0.022, 0.66);
  tomeGroup.rotation.set(0.06, 0.38, 0);
  group.add(tomeGroup);
  addContactAo(group, -0.45, TABLE_TOP_Y + 0.012, 0.66, 0.96, 0.72, 0.9);

  const leatherMat = new THREE.MeshStandardMaterial({
    color: "#4a1b14",
    roughness: 0.66,
    metalness: 0.08,
  });
  const coverMesh = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.03, 0.52), leatherMat);
  coverMesh.castShadow = true;
  coverMesh.receiveShadow = true;
  tomeGroup.add(coverMesh);

  // Brass corner guards on leather cover
  const cornerGeo = new THREE.BoxGeometry(0.055, 0.036, 0.055);
  for (const cx of [-0.36, 0.36]) {
    for (const cz of [-0.235, 0.235]) {
      const guard = new THREE.Mesh(cornerGeo, brassMat);
      guard.position.set(cx, 0, cz);
      tomeGroup.add(guard);
    }
  }

  // Spine with raised antique leather ribs
  const spineMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.53, 12), leatherMat);
  spineMesh.rotation.x = Math.PI / 2;
  spineMesh.position.set(0, 0.002, 0);
  tomeGroup.add(spineMesh);

  const ribGeo = new THREE.TorusGeometry(0.026, 0.005, 6, 12, Math.PI);
  for (const rz of [-0.18, -0.06, 0.06, 0.18]) {
    const rib = new THREE.Mesh(ribGeo, darkBrassMat);
    rib.position.set(0, 0.002, rz);
    tomeGroup.add(rib);
  }

  // Curved page blocks with metallic gold-leaf edges
  const goldLeafMat = new THREE.MeshStandardMaterial({
    color: "#c89b44",
    metalness: 0.68,
    roughness: 0.36,
  });
  const leftBlock = new THREE.Mesh(createCurvedPageBlockGeometry("left", 0.34, 0.46, 0.034), [
    goldLeafMat,
    goldLeafMat,
  ]);
  leftBlock.position.set(0, 0.014, 0);
  leftBlock.castShadow = true;
  leftBlock.receiveShadow = true;
  tomeGroup.add(leftBlock);

  const rightBlock = new THREE.Mesh(createCurvedPageBlockGeometry("right", 0.34, 0.46, 0.034), [
    goldLeafMat,
    goldLeafMat,
  ]);
  rightBlock.position.set(0, 0.014, 0);
  rightBlock.castShadow = true;
  rightBlock.receiveShadow = true;
  tomeGroup.add(rightBlock);

  const leftPageMat = new THREE.MeshStandardMaterial({
    map: pageLeftTex,
    color: "#f4e6c7",
    emissive: "#f5be5b",
    emissiveIntensity: 0.06,
    roughness: 0.86,
    metalness: 0.0,
  });
  const rightPageMat = new THREE.MeshStandardMaterial({
    map: pageRightTex,
    color: "#f4e6c7",
    emissive: "#f5be5b",
    emissiveIntensity: 0.06,
    roughness: 0.86,
    metalness: 0.0,
  });
  const leftPageTop = new THREE.Mesh(
    createCurvedPageSurfaceGeometry("left", 0.34, 0.46, 0.034),
    leftPageMat,
  );
  leftPageTop.position.set(0, 0.014, 0);
  leftPageTop.receiveShadow = true;
  tomeGroup.add(leftPageTop);

  const rightPageTop = new THREE.Mesh(
    createCurvedPageSurfaceGeometry("right", 0.34, 0.46, 0.034),
    rightPageMat,
  );
  rightPageTop.position.set(0, 0.014, 0);
  rightPageTop.receiveShadow = true;
  tomeGroup.add(rightPageTop);

  // Animated turning page anchored at the spine (subtle breeze idle, continuous turn when thinking)
  const turnPageWidth = 0.33;
  const turnPageDepth = 0.45;
  const turnPageGeo = new THREE.PlaneGeometry(turnPageWidth, turnPageDepth, 14, 1);
  turnPageGeo.rotateX(-Math.PI / 2);
  turnPageGeo.translate(turnPageWidth * 0.5, 0, 0);
  const turnPageRestX = new Float32Array(turnPageGeo.getAttribute("position").count);
  const turnPosAttr = turnPageGeo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < turnPosAttr.count; i += 1) {
    turnPageRestX[i] = turnPosAttr.getX(i);
  }
  const turnPageMat = new THREE.MeshStandardMaterial({
    map: pageRightTex,
    color: "#f7ecd2",
    emissive: "#f5be5b",
    emissiveIntensity: 0.08,
    roughness: 0.82,
    side: THREE.DoubleSide,
  });
  const turningPage = new THREE.Mesh(turnPageGeo, turnPageMat);
  turningPage.position.set(0, 0.032, 0);
  turningPage.castShadow = true;
  tomeGroup.add(turningPage);

  // Crimson silk bookmark ribbon trailing onto the baize
  const ribbonCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.044, -0.02),
    new THREE.Vector3(0.03, 0.044, 0.22),
    new THREE.Vector3(0.05, 0.015, 0.34),
    new THREE.Vector3(0.09, -0.006, 0.46),
  ]);
  const ribbonMat = new THREE.MeshStandardMaterial({
    color: "#9a1d24",
    roughness: 0.58,
    metalness: 0.1,
  });
  const ribbonMesh = new THREE.Mesh(
    new THREE.TubeGeometry(ribbonCurve, 14, 0.011, 6, false),
    ribbonMat,
  );
  ribbonMesh.scale.set(1.6, 0.38, 1);
  tomeGroup.add(ribbonMesh);

  // --- 6. Artisanal tabletop props: gold-pip rounded d6, gemstone d20/d8, meeples, coins, wax seal ---
  const d6Mats = pipTextures.map(
    (tex) =>
      new THREE.MeshPhysicalMaterial({
        map: tex,
        emissive: "#521d08",
        emissiveIntensity: 0.18,
        roughness: 0.16,
        metalness: 0.14,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      }),
  );
  const d6 = new THREE.Mesh(new RoundedBoxGeometry(0.098, 0.098, 0.098, 4, 0.016), d6Mats);
  d6.position.set(0.5, TABLE_TOP_Y + 0.061, 0.78);
  d6.rotation.set(0, 0.52, 0);
  d6.castShadow = true;
  d6.receiveShadow = true;
  group.add(d6);
  const d6Shadow = addContactAo(group, 0.5, TABLE_TOP_Y + 0.012, 0.78, 0.22, 0.22, 0.85);

  const amberGemMat = new THREE.MeshPhysicalMaterial({
    color: "#d4751c",
    emissive: "#6b2b06",
    emissiveIntensity: 0.34,
    roughness: 0.12,
    metalness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.88,
  });
  const rubyGemMat = new THREE.MeshPhysicalMaterial({
    color: "#b82e24",
    emissive: "#59100a",
    emissiveIntensity: 0.32,
    roughness: 0.12,
    metalness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.88,
  });
  const goldEdgeMat = new THREE.LineBasicMaterial({
    color: "#f2cc74",
    transparent: true,
    opacity: 0.36,
  });

  const d20Geo = new THREE.IcosahedronGeometry(0.088, 0);
  const d20 = new THREE.Mesh(d20Geo, amberGemMat);
  d20.add(new THREE.LineSegments(new THREE.EdgesGeometry(d20Geo), goldEdgeMat));
  d20.position.set(0.68, TABLE_TOP_Y + 0.092, 0.56);
  d20.rotation.set(0.4, 0.6, 0.2);
  d20.castShadow = true;
  d20.receiveShadow = true;
  group.add(d20);
  const d20Shadow = addContactAo(group, 0.68, TABLE_TOP_Y + 0.012, 0.56, 0.24, 0.24, 0.85);

  const d8Geo = new THREE.OctahedronGeometry(0.072, 0);
  const d8 = new THREE.Mesh(d8Geo, rubyGemMat);
  d8.add(new THREE.LineSegments(new THREE.EdgesGeometry(d8Geo), goldEdgeMat));
  d8.position.set(0.92, TABLE_TOP_Y + 0.068, 0.42);
  d8.rotation.set(0.7, 0.35, 0.5);
  d8.castShadow = true;
  d8.receiveShadow = true;
  group.add(d8);
  const d8Shadow = addContactAo(group, 0.92, TABLE_TOP_Y + 0.012, 0.42, 0.19, 0.19, 0.82);

  const meepleGeo = createMeepleGeometry();
  const redMeepleMat = new THREE.MeshStandardMaterial({
    color: "#b0312a",
    roughness: 0.46,
    metalness: 0.1,
  });
  const greenMeepleMat = new THREE.MeshStandardMaterial({
    color: "#2b7a52",
    roughness: 0.46,
    metalness: 0.1,
  });

  const meeple1 = new THREE.Mesh(meepleGeo, redMeepleMat);
  meeple1.position.set(0.84, TABLE_TOP_Y + 0.068, 0.72);
  meeple1.rotation.set(0, -0.45, 0);
  meeple1.castShadow = true;
  meeple1.receiveShadow = true;
  group.add(meeple1);
  const meeple1Shadow = addContactAo(group, 0.84, TABLE_TOP_Y + 0.012, 0.72, 0.16, 0.16, 0.78);

  const meeple2 = new THREE.Mesh(meepleGeo, greenMeepleMat);
  meeple2.position.set(-0.96, TABLE_TOP_Y + 0.068, 0.54);
  meeple2.rotation.set(0, 0.62, 0);
  meeple2.castShadow = true;
  meeple2.receiveShadow = true;
  group.add(meeple2);
  const meeple2Shadow = addContactAo(group, -0.96, TABLE_TOP_Y + 0.012, 0.54, 0.16, 0.16, 0.78);

  // Stack of 3 staggered antique-brass coins (top coin hops on poke)
  const coinGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.011, 22);
  const coin1 = new THREE.Mesh(coinGeo, brassMat);
  coin1.position.set(0.32, TABLE_TOP_Y + 0.018, 0.86);
  coin1.castShadow = true;
  coin1.receiveShadow = true;
  group.add(coin1);
  const coin2 = new THREE.Mesh(coinGeo, darkBrassMat);
  coin2.position.set(0.328, TABLE_TOP_Y + 0.029, 0.854);
  coin2.castShadow = true;
  group.add(coin2);
  const coinTop = new THREE.Mesh(coinGeo, brassMat);
  coinTop.position.set(0.322, TABLE_TOP_Y + 0.04, 0.862);
  coinTop.castShadow = true;
  group.add(coinTop);
  addContactAo(group, 0.324, TABLE_TOP_Y + 0.012, 0.858, 0.18, 0.18, 0.82);

  // Turned walnut & crimson wax seal stamp
  const sealGroup = new THREE.Group();
  sealGroup.position.set(1.06, TABLE_TOP_Y + 0.012, 0.62);
  group.add(sealGroup);
  addContactAo(group, 1.06, TABLE_TOP_Y + 0.012, 0.62, 0.18, 0.18, 0.85);
  const sealStampBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.044, 0.018, 18),
    darkBrassMat,
  );
  sealStampBase.position.y = 0.009;
  sealStampBase.castShadow = true;
  sealGroup.add(sealStampBase);
  const sealHandleProfile = [
    new THREE.Vector2(0.0, 0.018),
    new THREE.Vector2(0.036, 0.018),
    new THREE.Vector2(0.018, 0.042),
    new THREE.Vector2(0.022, 0.072),
    new THREE.Vector2(0.03, 0.105),
    new THREE.Vector2(0.024, 0.132),
    new THREE.Vector2(0.0, 0.142),
  ];
  const sealHandle = new THREE.Mesh(new THREE.LatheGeometry(sealHandleProfile, 16), leatherMat);
  sealHandle.castShadow = true;
  sealGroup.add(sealHandle);
  const waxDisk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.052, 0.055, 0.009, 18),
    new THREE.MeshStandardMaterial({ color: "#9c1e24", roughness: 0.42, metalness: 0.08 }),
  );
  waxDisk.position.set(-0.08, 0.004, 0.07);
  sealGroup.add(waxDisk);

  const hopProps: HopProp[] = [
    {
      mesh: d20,
      baseY: d20.position.y,
      baseRot: d20.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(3.2, 4.1, 1.8),
      spinAmt: 0,
      delay: 0,
      pendingDelay: -1,
      shadowMesh: d20Shadow,
    },
    {
      mesh: d8,
      baseY: d8.position.y,
      baseRot: d8.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(-2.8, 3.4, 2.2),
      spinAmt: 0,
      delay: 0.05,
      pendingDelay: -1,
      shadowMesh: d8Shadow,
    },
    {
      mesh: d6,
      baseY: d6.position.y,
      baseRot: d6.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(2.4, -3.1, 1.4),
      spinAmt: 0,
      delay: 0.09,
      pendingDelay: -1,
      shadowMesh: d6Shadow,
    },
    {
      mesh: meeple1,
      baseY: meeple1.position.y,
      baseRot: meeple1.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(0, 2.8, 0.9),
      spinAmt: 0,
      delay: 0.12,
      pendingDelay: -1,
      shadowMesh: meeple1Shadow,
    },
    {
      mesh: meeple2,
      baseY: meeple2.position.y,
      baseRot: meeple2.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(0, -2.5, -0.8),
      spinAmt: 0,
      delay: 0.04,
      pendingDelay: -1,
      shadowMesh: meeple2Shadow,
    },
    {
      mesh: coinTop,
      baseY: coinTop.position.y,
      baseRot: coinTop.rotation.clone(),
      velY: 0,
      offsetY: 0,
      spinSpeed: new THREE.Vector3(4.2, 1.6, 2.8),
      spinAmt: 0,
      delay: 0.07,
      pendingDelay: -1,
    },
  ];

  // --- 7. Drifting golden dust motes inside the banker's lamp cone ---
  const dustCount = 52;
  const dustPositions = new Float32Array(dustCount * 3);
  const dustSeeds = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i += 1) {
    dustPositions[i * 3 + 0] = (rand() - 0.5) * 2.6;
    dustPositions[i * 3 + 1] = TABLE_TOP_Y + 0.15 + rand() * 1.95;
    dustPositions[i * 3 + 2] = -0.85 + rand() * 1.9;
    dustSeeds[i * 3 + 0] = rand() * Math.PI * 2;
    dustSeeds[i * 3 + 1] = 0.055 + rand() * 0.095;
    dustSeeds[i * 3 + 2] = 0.025 + rand() * 0.04;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPositions, 3));
  const dustMat = new THREE.PointsMaterial({
    map: dustTex,
    color: "#ffde94",
    size: 0.052,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  group.add(dustPoints);

  // --- 8. Parlour lighting rig + warm wall-sconce library backlight ---
  const ambient = new THREE.AmbientLight("#cbb892", 0.36);
  group.add(ambient);

  const hemi = new THREE.HemisphereLight("#386b52", "#2b190d", 0.52);
  group.add(hemi);

  const lampSpot = new THREE.SpotLight("#ffd27f", 14.5, 6.5, Math.PI * 0.42, 0.72, 1.55);
  lampSpot.position.set(-0.84, 0.68, 0.18);
  lampSpot.target.position.set(0.05, -0.06, -0.05);
  lampSpot.castShadow = true;
  lampSpot.shadow.mapSize.set(1024, 1024);
  lampSpot.shadow.focus = 0.82;
  lampSpot.shadow.radius = 2;
  lampSpot.shadow.bias = -0.0005;
  lampSpot.shadow.normalBias = 0.024;
  lampSpot.shadow.camera.near = 0.4;
  group.add(lampSpot);
  group.add(lampSpot.target);

  const lampGlow = new THREE.PointLight("#ffd68a", 1.9, 3.4, 1.75);
  lampGlow.position.set(-0.84, 0.52, -0.06);
  group.add(lampGlow);

  const wallSconceLight = new THREE.PointLight("#ffb85c", 2.6, 5.2, 1.5);
  wallSconceLight.position.set(0.0, 0.72, -1.28);
  group.add(wallSconceLight);

  const cursorKey = new THREE.PointLight("#ffe9c8", 2.5, 7.5, 1.65);
  cursorKey.position.set(0.3, 0.5, 2.3);
  group.add(cursorKey);

  const emeraldFill = new THREE.DirectionalLight("#268058", 0.82);
  emeraldFill.position.set(2.4, 0.2, 1.5);
  group.add(emeraldFill);

  const rimLight = new THREE.DirectionalLight("#f5be5b", 1.4);
  rimLight.position.set(0.55, 1.55, -2.35);
  group.add(rimLight);

  const tomeBounce = new THREE.PointLight("#f8bf54", 0.16, 3.6, 1.75);
  tomeBounce.position.set(-0.42, -0.58, 0.68);
  group.add(tomeBounce);

  let chainAngle = 0;
  let chainVel = 0;
  let pageTurnPhase = 0;

  const triggerPoke = () => {
    chainVel = Math.min(chainVel + 2.2, 4.2);
    for (const p of hopProps) {
      if (p.offsetY < 0.01 && p.velY <= 0) {
        p.pendingDelay = p.delay;
      }
    }
  };

  const update = (params: ParlourUpdateParams) => {
    const {
      dt,
      elapsedSec,
      staticMode,
      lampFx,
      pointerX,
      pointerY,
      smoothAmp,
      smoothThinking,
      smoothSpeaking,
      pokeImpulse,
    } = params;

    const flicker = lampFx
      ? staticMode
        ? 0.92
        : 0.92 + 0.05 * Math.sin(elapsedSec * 1.6) + 0.03 * Math.sin(elapsedSec * 3.85 + 0.9)
      : 0.58;
    lampSpot.intensity = 6.2 * flicker + Math.abs(pokeImpulse) * 3.4;
    lampGlow.intensity = 0.75 * flicker;
    wallSconceLight.intensity = lampFx ? 2.6 * (0.94 + 0.06 * flicker) : 1.5;
    emeraldOuterMat.emissiveIntensity = 0.58 * flicker;
    milkGlassInnerMat.emissiveIntensity = lampFx ? 1.35 * flicker : 0.65;
    bulbHaloMat.opacity = lampFx ? 0.88 * flicker : 0.42;

    // Volumetric god-ray light cone shimmer (delicate shaft hugging lamp & tome)
    coneUniforms.uTime.value = staticMode ? 0 : elapsedSec;
    coneUniforms.uIntensity.value = lampFx ? 0.018 * flicker : 0.006;

    // Cursor tracking amber key light
    cursorKey.position.set(pointerX * 1.55, -pointerY * 0.95 + 0.38, 2.25);
    cursorKey.intensity = lampFx ? 2.5 : 1.5;

    // Speaking rim glow + thinking tome uplight
    rimLight.intensity = 1.25 + smoothSpeaking * (0.45 + smoothAmp * 1.45);
    const tomePulse = staticMode ? 0 : Math.sin(elapsedSec * 2.8) * 0.25;
    const tomeEmissive = 0.06 + smoothThinking * (0.26 + tomePulse * 0.2);
    tomeBounce.intensity = 0.12 + smoothThinking * (0.75 + tomePulse * 0.4);
    leftPageMat.emissiveIntensity = tomeEmissive;
    rightPageMat.emissiveIntensity = tomeEmissive;
    turnPageMat.emissiveIntensity = tomeEmissive + 0.02;

    // Animated turning page on the rulebook (frozen cleanly above right page in staticMode)
    if (staticMode) {
      pageTurnPhase = 0;
      for (let i = 0; i < turnPosAttr.count; i += 1) {
        const restX = turnPageRestX[i] ?? 0;
        const t = restX / turnPageWidth;
        turnPosAttr.setXYZ(
          i,
          restX,
          0.014 + Math.sin(t * Math.PI * 0.92) * 0.036 + t * 0.016,
          turnPosAttr.getZ(i),
        );
      }
      turnPosAttr.needsUpdate = true;
      turnPageGeo.computeVertexNormals();
    } else {
      if (smoothThinking < 0.005) {
        pageTurnPhase = 0;
      } else {
        const turnSpeed = 0.06 + smoothThinking * 1.15;
        pageTurnPhase = (pageTurnPhase + dt * turnSpeed) % 1.0;
      }
      const idleLift = Math.sin(elapsedSec * 1.4) * 0.025 + 0.028;
      // Blend continuously between subtle idle edge flutter and smooth page-flip arc across spine
      const activeArc = pageTurnPhase * Math.PI;
      const baseAngle = idleLift + (activeArc - idleLift) * smoothThinking;
      const flatBlend = 1 - Math.sin(baseAngle);
      for (let i = 0; i < turnPosAttr.count; i += 1) {
        const restX = turnPageRestX[i] ?? 0;
        const t = restX / turnPageWidth;
        const curl = Math.sin(baseAngle) * Math.sin(t * Math.PI) * 0.065;
        const ang = baseAngle + curl * 0.8;
        const px = Math.cos(ang) * restX;
        const py =
          Math.sin(ang) * restX + (Math.sin(t * Math.PI * 0.9) * 0.028 + t * 0.016) * flatBlend;
        turnPosAttr.setXYZ(i, px, py + 0.018, turnPosAttr.getZ(i));
      }
      turnPosAttr.needsUpdate = true;
      turnPageGeo.computeVertexNormals();
    }

    // Pull-chain 2nd-order pendulum sway
    if (staticMode) {
      chainAngle = 0;
      chainVel = 0;
      pullChainPivot.rotation.z = 0;
      pullChainPivot.rotation.x = 0;
    } else {
      const targetSwing = Math.sin(elapsedSec * 1.15) * 0.045 + pointerX * 0.03;
      const springAcc = (targetSwing - chainAngle) * 18 - chainVel * 3.2;
      chainVel += springAcc * dt;
      chainAngle += chainVel * dt;
      pullChainPivot.rotation.z = chainAngle;
      pullChainPivot.rotation.x = Math.sin(elapsedSec * 0.85) * 0.02;
    }

    // Dice, meeples & top coin poke-hop physics + soft shadow scaling
    for (const p of hopProps) {
      if (staticMode) {
        p.pendingDelay = -1;
        p.velY = 0;
        p.offsetY = 0;
        p.spinAmt = 0;
        p.mesh.position.y = p.baseY;
        p.mesh.rotation.copy(p.baseRot);
        if (p.shadowMesh) p.shadowMesh.scale.setScalar(1);
        continue;
      }

      if (p.pendingDelay >= 0) {
        p.pendingDelay -= dt;
        if (p.pendingDelay <= 0) {
          p.pendingDelay = -1;
          p.velY = 1.05 + p.delay * 2.2;
          p.spinAmt = 1.0;
        }
      }

      if (p.offsetY > 0 || p.velY > 0) {
        p.velY -= 6.8 * dt;
        p.offsetY += p.velY * dt;
        if (p.offsetY <= 0) {
          p.offsetY = 0;
          if (Math.abs(p.velY) > 0.28) {
            p.velY = -p.velY * 0.34;
            p.spinAmt *= 0.45;
          } else {
            p.velY = 0;
            p.spinAmt = 0;
          }
        }
        p.mesh.position.y = p.baseY + p.offsetY;
        const s = p.spinAmt * Math.min(1, p.offsetY * 8);
        p.mesh.rotation.set(
          p.baseRot.x + s * p.spinSpeed.x * 0.16,
          p.baseRot.y + s * p.spinSpeed.y * 0.16,
          p.baseRot.z + s * p.spinSpeed.z * 0.16,
        );
        if (p.shadowMesh) {
          const shrink = Math.max(0.48, 1 - p.offsetY * 1.4);
          p.shadowMesh.scale.setScalar(shrink);
        }
      } else if (Math.abs(p.mesh.position.y - p.baseY) > 0.0001) {
        p.mesh.position.y = p.baseY;
        p.mesh.rotation.copy(p.baseRot);
        if (p.shadowMesh) p.shadowMesh.scale.setScalar(1);
      }
    }

    // Drifting golden dust motes
    const posAttr = dustGeo.getAttribute("position") as THREE.BufferAttribute;
    if (!staticMode) {
      for (let i = 0; i < dustCount; i += 1) {
        const phase = dustSeeds[i * 3 + 0] ?? 0;
        const rise = dustSeeds[i * 3 + 1] ?? 0.08;
        const sway = dustSeeds[i * 3 + 2] ?? 0.03;
        let x = posAttr.getX(i);
        let y = posAttr.getY(i);
        y += rise * dt;
        x += Math.sin(elapsedSec * 0.7 + phase) * sway * dt;
        if (y > 1.25) {
          y = TABLE_TOP_Y + 0.12;
          x = Math.sin(phase * 13.3 + elapsedSec) * 1.15;
        }
        posAttr.setXYZ(i, x, y, posAttr.getZ(i));
      }
      posAttr.needsUpdate = true;
    }
    dustMat.opacity = lampFx ? 0.68 : 0.24;
  };

  return {
    group,
    bustAnchorY: PLINTH_TOP_Y,
    triggerPoke,
    update,
    dispose: () => {
      lampSpot.shadow.map?.depthTexture?.dispose();
      lampSpot.dispose();
      contactAoMat.dispose();
      fallbackBookMat.dispose();
      for (const mat of bookMats) mat.dispose();
      disposeTree(group);
    },
  };
}
