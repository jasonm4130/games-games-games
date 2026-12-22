import * as THREE from "three";

import { RIG_COMMON_GLSL, type GoblinRigUniforms } from "./goblin3dRig";

/** Ribbon segments along each strand. */
const SEGMENTS = 6;
/** Below this drawing-buffer height the strands are thinned out and the rest drawn wider. */
const FULL_DENSITY_HEIGHT_PX = 900;

const HAIR_COMMON_GLSL = /* glsl */ `
attribute vec3 strandRoot;
attribute vec3 strandMid;
attribute vec3 strandTip;
attribute vec3 strandNormal;
attribute vec2 strandLook;
attribute vec3 strandLift;
attribute vec3 strandKnit;
uniform vec3 uHairBrows;
uniform float uHairPixel;
uniform float uHairWiden;
varying vec3 vHairTangent;
varying vec3 vHairLook;

vec3 goblinHairPoint(float t) {
  vec3 rootNorm = (uGoblinToNorm * vec4(strandRoot, 1.0)).xyz;
  vec3 p = strandRoot
    + strandLift * (rootNorm.x < 0.0 ? uHairBrows.x : uHairBrows.y)
    + strandKnit * uHairBrows.z
    + 2.0 * t * (1.0 - t) * strandMid + t * t * strandTip;
  vec3 pNorm = (uGoblinToNorm * vec4(p, 1.0)).xyz;
  pNorm.xz += uHatSway * 0.12 * t * t * length(strandTip) * uGoblinToNorm[0].x;
  return (uGoblinFromNorm * vec4(goblinDeformNorm(pNorm, rootNorm), 1.0)).xyz;
}
`;

const HAIR_NORMAL_GLSL = /* glsl */ `
vec3 strandRootNorm = (uGoblinToNorm * vec4(strandRoot, 1.0)).xyz;
vec3 objectNormal = normalize(
  mat3(uGoblinFromNorm) *
    (goblinEulerXYZ(uHeadRot * goblinHeadWeight(strandRootNorm)) * (mat3(uGoblinToNorm) * strandNormal))
);
`;

const HAIR_POSITION_GLSL = /* glsl */ `
float strandT = position.y;
vec3 transformed = goblinHairPoint(strandT);
vec3 strandDir = goblinHairPoint(strandT + 0.04) - goblinHairPoint(strandT - 0.04);
`;

const hairProjectGlsl = (shadow: boolean) => /* glsl */ `
vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
vHairTangent = goblinSafeNorm(mat3(modelViewMatrix) * strandDir, vec3(0.0, -1.0, 0.0));
float strandWidth = strandLook.x * uHairWiden * length(modelViewMatrix[0].xyz)
  * (1.0 - 0.8 * strandT * strandT);
float strandPixel = ${shadow ? "strandWidth" : "-mvPosition.z * uHairPixel"};
// Never thinner than a pixel: what a strand lacks in width it gives up in coverage instead.
vHairLook = vec3(strandT, strandLook.y, clamp(strandWidth / max(strandPixel, 1e-6), 0.0, 1.0));
mvPosition.xyz += normalize(cross(vHairTangent, mvPosition.xyz)) * position.x * 0.5 * max(strandWidth, strandPixel);
gl_Position = projectionMatrix * mvPosition;
`;

/** Kajiya-Kay: a strand shines in a ring around itself, once white off its surface and once tinted from within. */
const HAIR_LIGHT_GLSL = /* glsl */ `
float goblinHairLobe(vec3 t, vec3 h, float power) {
  float th = dot(t, h);
  return pow(sqrt(max(1.0 - th * th, 0.0)), power) * smoothstep(-1.0, 0.0, th);
}

void RE_Direct_Hair(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  vec3 t = normalize(vHairTangent);
  vec3 h = normalize(directLight.direction + geometryViewDir);
  float tl = dot(t, directLight.direction);
  float around = sqrt(max(1.0 - tl * tl, 0.0));
  // Light seeps round the mass of hair, and through it from behind.
  float wrap = saturate((dot(geometryNormal, directLight.direction) + 0.45) / 1.45);
  float through = pow(saturate(dot(-directLight.direction, geometryViewDir)), 3.0) * vHairLook.x;
  float jitter = (vHairLook.y - 0.6) * 0.25;
  reflectedLight.directDiffuse += directLight.color * material.diffuseColor * RECIPROCAL_PI
    * (around * wrap + 0.5 * through);
  reflectedLight.directSpecular += directLight.color * wrap * (
    0.07 * goblinHairLobe(normalize(t + geometryNormal * (0.08 + jitter)), h, 80.0)
    + 0.16 * material.diffuseColor * goblinHairLobe(normalize(t - geometryNormal * (0.12 - jitter)), h, 14.0)
  );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Hair
`;

const HAIR_COLOR_GLSL = /* glsl */ `
diffuseColor.rgb *= mix(vec3(0.1, 0.075, 0.05), vec3(0.66, 0.61, 0.52), vHairLook.y);
// Roots sit deep in the mass, where little light reaches.
diffuseColor.rgb *= mix(0.2, 1.0, smoothstep(0.0, 0.8, vHairLook.x));
diffuseColor.a = vHairLook.z;
`;

export interface GoblinHairHandle {
  mesh: THREE.Mesh;
  setBrows: (upL: number, upR: number, down: number) => void;
  dispose: () => void;
}

function instanced(source: THREE.BufferGeometry, name: string): THREE.InstancedBufferAttribute {
  const attribute = source.getAttribute(name);
  return new THREE.InstancedBufferAttribute(attribute.array, attribute.itemSize);
}

/**
 * Turns the model's `Hair` points (one per strand) into camera-facing ribbons that ride the same
 * head rig as the skin beneath them.
 */
export function createGoblinHair(
  points: THREE.Points,
  rig: GoblinRigUniforms,
  toNorm: THREE.Matrix4,
): GoblinHairHandle {
  const source = points.geometry;
  const geometry = new THREE.InstancedBufferGeometry();
  const ribbon: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= SEGMENTS; i += 1) {
    ribbon.push(-1, i / SEGMENTS, 0, 1, i / SEGMENTS, 0);
    if (i > 0) {
      const a = i * 2 - 2;
      index.push(a, a + 3, a + 1, a, a + 2, a + 3);
    }
  }
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(ribbon, 3));
  geometry.setIndex(index);
  geometry.setAttribute("strandRoot", instanced(source, "position"));
  geometry.setAttribute("strandNormal", instanced(source, "normal"));
  geometry.setAttribute("strandMid", instanced(source, "_mid"));
  geometry.setAttribute("strandTip", instanced(source, "_tip"));
  geometry.setAttribute("strandLook", instanced(source, "_look"));
  geometry.setAttribute("strandLift", instanced(source, "_lift"));
  geometry.setAttribute("strandKnit", instanced(source, "_knit"));
  const strandCount = source.getAttribute("position").count;
  geometry.instanceCount = strandCount;

  const uniforms = {
    ...rig,
    uGoblinToNorm: { value: toNorm },
    uGoblinFromNorm: { value: toNorm.clone().invert() },
    uHairBrows: { value: new THREE.Vector3() },
    uHairPixel: { value: 0.001 },
    uHairWiden: { value: 1 },
  };

  const bindVertex = (shader: THREE.WebGLProgramParametersWithUniforms, shadow: boolean) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${RIG_COMMON_GLSL}\n${HAIR_COMMON_GLSL}`)
      .replace("#include <beginnormal_vertex>", HAIR_NORMAL_GLSL)
      .replace("#include <begin_vertex>", HAIR_POSITION_GLSL)
      .replace("#include <project_vertex>", hairProjectGlsl(shadow));
  };

  const material = new THREE.MeshStandardMaterial({
    roughness: 0.75,
    envMapIntensity: 0.7,
    alphaToCoverage: true,
  });
  material.onBeforeCompile = (shader) => {
    bindVertex(shader, false);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vHairTangent;\nvarying vec3 vHairLook;",
      )
      .replace(
        "#include <lights_physical_pars_fragment>",
        `#include <lights_physical_pars_fragment>\n${HAIR_LIGHT_GLSL}`,
      )
      .replace("#include <color_fragment>", HAIR_COLOR_GLSL);
  };
  material.customProgramCacheKey = () => "goblin-hair-v1";

  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => bindVertex(shader, true);
  depth.customProgramCacheKey = () => "goblin-hair-depth-v1";

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "HairStrands";
  mesh.customDepthMaterial = depth;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const buffer = new THREE.Vector2();
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return;
    renderer.getDrawingBufferSize(buffer);
    const height = Math.max(buffer.y, 1);
    const density = THREE.MathUtils.clamp(height / FULL_DENSITY_HEIGHT_PX, 0.4, 1);
    uniforms.uHairPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / height;
    uniforms.uHairWiden.value = 1 / density;
    geometry.instanceCount = Math.round(strandCount * density);
  };

  return {
    mesh,
    setBrows: (upL, upR, down) => uniforms.uHairBrows.value.set(upL, upR, down),
    dispose: () => {
      geometry.dispose();
      material.dispose();
      depth.dispose();
    },
  };
}
