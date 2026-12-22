import * as THREE from "three";

import { createGoblinHair, type GoblinHairHandle } from "./goblinHair";
import type { GoblinPose } from "./goblinPerformance";

/**
 * Calibrated landmark positions in the Goblin mesh's normalized bbox space:
 * `pNorm = (vertex - bboxCenter) / bboxHalfMax` (aspect-preserving, centered at origin,
 * longest extent spans `[-1, +1]`). Front faces `+Z`.
 */
const GOBLIN_LANDMARKS = {
  neckPivot: [0.0, -0.1, -0.02] as const,
  chestCenter: [0.0, -0.58, 0.24] as const,
  earBaseL: [-0.39, 0.34, 0.02] as const,
  earBaseR: [0.39, 0.34, 0.02] as const,
  hatBase: [0.0, 0.64, 0.02] as const,
  hatTip: [0.38, 0.86, -0.12] as const,
};

export interface GoblinRigUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uHeadRot: THREE.IUniform<THREE.Vector3>;
  uBreath: THREE.IUniform<number>;
  uEarLift: THREE.IUniform<number>;
  uHatSway: THREE.IUniform<THREE.Vector2>;
  uNeckPivot: THREE.IUniform<THREE.Vector3>;
  uChestCenter: THREE.IUniform<THREE.Vector3>;
  uEarBaseL: THREE.IUniform<THREE.Vector3>;
  uEarBaseR: THREE.IUniform<THREE.Vector3>;
  uHatBase: THREE.IUniform<THREE.Vector3>;
  uHatTip: THREE.IUniform<THREE.Vector3>;
  uLampDirWorld: THREE.IUniform<THREE.Vector3>;
}

const vec = (v: readonly [number, number, number]) => ({ value: new THREE.Vector3(...v) });

function createGoblinRigUniforms(): GoblinRigUniforms {
  return {
    uHeadRot: { value: new THREE.Vector3(0, 0, 0) },
    uBreath: { value: 0 },
    uEarLift: { value: 0 },
    uHatSway: { value: new THREE.Vector2(0, 0) },
    uNeckPivot: vec(GOBLIN_LANDMARKS.neckPivot),
    uChestCenter: vec(GOBLIN_LANDMARKS.chestCenter),
    uEarBaseL: vec(GOBLIN_LANDMARKS.earBaseL),
    uEarBaseR: vec(GOBLIN_LANDMARKS.earBaseR),
    uHatBase: vec(GOBLIN_LANDMARKS.hatBase),
    uHatTip: vec(GOBLIN_LANDMARKS.hatTip),
    uLampDirWorld: { value: new THREE.Vector3(-0.62, 0.54, 0.56).normalize() },
  };
}

export const RIG_COMMON_GLSL = /* glsl */ `
uniform mat4 uGoblinToNorm;
uniform mat4 uGoblinFromNorm;
uniform vec3 uHeadRot;
uniform float uBreath;
uniform float uEarLift;
uniform vec2 uHatSway;
uniform vec3 uNeckPivot;
uniform vec3 uChestCenter;
uniform vec3 uEarBaseL;
uniform vec3 uEarBaseR;
uniform vec3 uHatBase;
uniform vec3 uHatTip;

vec3 goblinSafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-8 ? v * inversesqrt(l2) : fb;
}

mat3 goblinEulerXYZ(vec3 r) {
  float cx = cos(r.x), sx = sin(r.x);
  float cy = cos(r.y), sy = sin(r.y);
  float cz = cos(r.z), sz = sin(r.z);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
  mat3 ry = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 rz = mat3(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0);
  return rz * ry * rx;
}

float goblinHeadWeight(vec3 pNorm) {
  return smoothstep(uNeckPivot.y - 0.16, uNeckPivot.y + 0.19, pNorm.y);
}

// p is the morphed position; pNorm is where the vertex rests, which decides what moves it.
vec3 goblinDeformNorm(vec3 p, vec3 pNorm) {

  // 1. Chest & shoulder breathing expansion (planted below neck)
  float chestDist = length((p - uChestCenter) * vec3(0.85, 1.0, 1.15));
  float chestW = (1.0 - smoothstep(0.0, 0.65, chestDist)) * smoothstep(-0.98, -0.78, p.y);
  p.xz += (p.xz - uChestCenter.xz) * (uBreath * 0.055 * chestW);
  p.y += uBreath * 0.022 * smoothstep(-0.96, -0.45, p.y) * (1.0 - smoothstep(-0.36, -0.12, p.y));

  // 2. Expressive ear twitch & perk (outer ear tips rotate slightly upward)
  float earSpanL = clamp((uEarBaseL.x - p.x) * 2.4, 0.0, 1.0);
  float earHeightL = 1.0 - smoothstep(0.0, 0.34, abs(p.y - uEarBaseL.y - 0.04));
  float earWL = earSpanL * earSpanL * earHeightL * (1.0 - smoothstep(0.18, 0.5, abs(p.z - uEarBaseL.z)));
  p.y += uEarLift * 0.075 * earWL;
  p.z += uEarLift * 0.025 * earWL;

  float earSpanR = clamp((p.x - uEarBaseR.x) * 2.4, 0.0, 1.0);
  float earHeightR = 1.0 - smoothstep(0.0, 0.34, abs(p.y - uEarBaseR.y - 0.04));
  float earWR = earSpanR * earSpanR * earHeightR * (1.0 - smoothstep(0.18, 0.5, abs(p.z - uEarBaseR.z)));
  p.y += uEarLift * 0.075 * earWR;
  p.z += uEarLift * 0.025 * earWR;

  // 3. Secondary pendulum sway for the cap crown & floppy tail (strictly above ears)
  vec3 hatAxis = uHatTip - uHatBase;
  float hatLenSq = max(dot(hatAxis, hatAxis), 0.001);
  float hatProj = clamp(dot(p - uHatBase, hatAxis) / hatLenSq, 0.0, 1.4);
  float hatMask = smoothstep(0.08, 1.0, hatProj) * smoothstep(uHatBase.y - 0.06, uHatBase.y + 0.14, p.y);
  float hatFlex = hatMask * hatMask;
  p.x += uHatSway.x * 0.14 * hatFlex;
  p.z += uHatSway.y * 0.12 * hatFlex;
  p.y -= (abs(uHatSway.x) + abs(uHatSway.y)) * 0.024 * hatFlex;

  // 4. Independent neck/head rotation while shoulders stay planted on the plinth
  float hW = goblinHeadWeight(pNorm);
  mat3 headMat = goblinEulerXYZ(uHeadRot * hW);
  p = uNeckPivot + headMat * (p - uNeckPivot);

  return p;
}
`;

const RIG_BEGIN_NORMAL_GLSL = /* glsl */ `
vec3 goblinNormPosN = (uGoblinToNorm * vec4(position, 1.0)).xyz;
float goblinHW = goblinHeadWeight(goblinNormPosN);
mat3 goblinHeadRotN = goblinEulerXYZ(uHeadRot * goblinHW);
vec3 goblinBaseN = goblinSafeNorm(objectNormal, vec3(0.0, 0.0, 1.0));
objectNormal = goblinSafeNorm(
  transpose(mat3(uGoblinToNorm)) * (goblinHeadRotN * (transpose(mat3(uGoblinFromNorm)) * goblinBaseN)),
  vec3(0.0, 0.0, 1.0)
);
#ifdef USE_TANGENT
  vec3 goblinBaseT = goblinSafeNorm(objectTangent, vec3(1.0, 0.0, 0.0));
  objectTangent = goblinSafeNorm(
    mat3(uGoblinFromNorm) * (goblinHeadRotN * (mat3(uGoblinToNorm) * goblinBaseT)),
    vec3(1.0, 0.0, 0.0)
  );
#endif
`;

const RIG_BEGIN_VERTEX_GLSL = /* glsl */ `
vec3 goblinPosNorm = (uGoblinToNorm * vec4(position, 1.0)).xyz;
vec3 goblinDeformedNorm = goblinDeformNorm((uGoblinToNorm * vec4(transformed, 1.0)).xyz, goblinPosNorm);
transformed = (uGoblinFromNorm * vec4(goblinDeformedNorm, 1.0)).xyz;
`;

const RIG_FRAG_COMMON_GLSL = /* glsl */ `
varying vec3 vGoblinNormPos;
uniform vec3 uLampDirWorld;
/** Set once per fragment: how much this is skin, and the surface normal without its fine wrinkles. */
float goblinSkin;
vec3 goblinSoftNormal;

vec3 goblinFragSafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-8 ? v * inversesqrt(l2) : fb;
}
`;

const RIG_FRAG_LIGHTS_END_GLSL = /* glsl */ `
{
  vec3 gp = vGoblinNormPos;
  vec3 gN = goblinFragSafeNorm(geometryNormal, vec3(0.0, 0.0, 1.0));
  vec3 gV = goblinFragSafeNorm(geometryViewDir, vec3(0.0, 0.0, 1.0));
  vec3 lampDirV = goblinFragSafeNorm((viewMatrix * vec4(uLampDirWorld, 0.0)).xyz, vec3(-0.5, 0.5, 0.7));
  float gNdotV = clamp(dot(gN, gV), 0.0, 1.0);
  float gFresnel = 1.0 - gNdotV;
#ifdef STANDARD
  float gNonMetal = clamp(1.0 - metalnessFactor, 0.0, 1.0);
#else
  float gNonMetal = 1.0;
#endif

  // 1. Warm translucent ear subsurface scattering (back/wrap light from banker's lamp)
  float earMask = smoothstep(0.35, 0.52, abs(gp.x))
    * (1.0 - smoothstep(0.18, 0.32, abs(gp.y - 0.41)))
    * smoothstep(-0.26, 0.14, gp.z + 0.12)
    * gNonMetal;
  float earWrap = pow(clamp(dot(-gN, lampDirV) * 0.55 + 0.45, 0.0, 1.0), 2.0)
    * (0.45 + 0.55 * pow(gFresnel, 1.8));
  reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.05, 0.44, 0.16) * earWrap * earMask * 0.42;

  // 2. Crushed velvet and wool catch light at grazing angles
  float red = diffuseColor.r / max(diffuseColor.g, 1e-3);
  float velvet = smoothstep(3.0, 6.0, red) * (1.0 - goblinSkin) * gNonMetal;
  reflectedLight.indirectSpecular += vec3(0.42, 0.09, 0.11) * pow(gFresnel, 2.6) * velvet * 0.55;
}
`;

const SKIN_SETUP_GLSL = /* glsl */ `
#ifdef USE_ROUGHNESSMAP
  goblinSkin = texelRoughness.r;
#else
  goblinSkin = 0.0;
#endif
  goblinSoftNormal = nonPerturbedNormal;
`;

/**
 * Light entering skin comes out again nearby, red furthest of all: each colour gets its own blur of
 * the surface and its own reach past the shadow line. The shine stays sharp, in an oily and a dry layer.
 */
const SKIN_LIGHT_GLSL = /* glsl */ `
void RE_Direct_Goblin(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  if (goblinSkin < 0.99) {
    IncidentLight clothLight = directLight;
    clothLight.color *= 1.0 - goblinSkin;
    RE_Direct_Physical(clothLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  }
  if (goblinSkin < 0.01) return;
  vec3 light = directLight.color * goblinSkin;
  vec3 l = directLight.direction;
  vec3 facing = vec3(
    dot(normalize(mix(geometryNormal, goblinSoftNormal, 0.75)), l),
    dot(normalize(mix(geometryNormal, goblinSoftNormal, 0.35)), l),
    dot(normalize(mix(geometryNormal, goblinSoftNormal, 0.15)), l)
  );
  const vec3 reach = vec3(0.3, 0.12, 0.05);
  vec3 lit = saturate((facing + reach) / (1.0 + reach));
  reflectedLight.directDiffuse += light * lit / (1.0 + 0.5 * reach) * BRDF_Lambert(material.diffuseColor);

  PhysicalMaterial oil = material;
  oil.roughness = material.roughness * 0.72;
  PhysicalMaterial dry = material;
  dry.roughness = min(material.roughness * 1.3, 1.0);
  reflectedLight.directSpecular += light * saturate(dot(geometryNormal, l)) * (
    0.3 * BRDF_GGX(l, geometryViewDir, geometryNormal, oil)
    + 0.7 * BRDF_GGX(l, geometryViewDir, geometryNormal, dry)
  );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Goblin
`;

const EYE_MAP_GLSL = /* glsl */ `
{
  // Look through the clear cornea to an iris lying flat behind it.
  vec3 at = vEyePosition / uEyeRadius;
  float r = length(at.xy);
  vec3 inward = refract(-normalize(vEyeView), normalize(at), 1.0 / 1.336);
  vec2 iris = at.xy + inward.xy * ((0.84 - at.z) / min(inward.z, -0.2));
  vec2 seen = mix(iris, at.xy, smoothstep(0.34, 0.46, r));
  vec4 eyeColor = texture2D(map, vec2(0.5 + seen.x * 0.5, 0.5 - seen.y * 0.5));
  // The upper lid and lashes shade the top of the ball.
  eyeColor.rgb *= mix(0.42, 1.0, smoothstep(0.42, 0.12, at.y));
  diffuseColor *= eyeColor;
}
`;

function bindEyeShader(material: THREE.Material, radius: number): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uEyeRadius"] = { value: radius };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vEyePosition;\nvarying vec3 vEyeView;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vEyePosition = position;
vEyeView = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vEyePosition;\nvarying vec3 vEyeView;\nuniform float uEyeRadius;",
      )
      .replace("#include <map_fragment>", EYE_MAP_GLSL)
      // A pin-sharp glint can fill one pixel with a huge value, which bloom smears over the pupil.
      .replace(
        "#include <opaque_fragment>",
        "outgoingLight = min(outgoingLight, vec3(1.2));\n#include <opaque_fragment>",
      );
  };
  material.customProgramCacheKey = () => "goblin-eye-v2";
}

export interface GoblinRigHandle {
  uniforms: GoblinRigUniforms;
  /** Rest-pose extent of the bust in the root's own space. */
  bounds: THREE.Box3;
  applyPose: (pose: GoblinPose) => void;
  dispose: () => void;
}

/** Full jaw swing in radians; matches `JAW_ANGLE` in `tools/goblin-rig/shape.py`. */
const JAW_SWING_RAD = 0.2;
/** How far the tongue tilts up from the jaw for "th" and "l". */
const TONGUE_LIFT_RAD = 0.16;
/** How far "th", the strongest lift, brings the tip out between the teeth. */
const TONGUE_OUT = 0.075;

/**
 * Rigs the Goblin. Skin (`Head`, `Face`) gets a GPU vertex-shader body rig (breathing, neck/head
 * rotation, ear twitch, cap-tail sway) layered over the facial morph targets, with a matching
 * `customDepthMaterial` so cast shadows move in lockstep. Eyes, teeth, tongue and spectacles are
 * rigid nodes under `HeadRigid`, turned by the same head rotation.
 */
export function applyGoblinRig(root: THREE.Object3D): GoblinRigHandle {
  const uniforms = createGoblinRigUniforms();
  const createdMaterials: THREE.Material[] = [];

  root.updateMatrixWorld(true);
  const rootInverse = root.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  const meshToRoot = new THREE.Matrix4();

  const skins: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = obj.name !== "SpecLens";
    obj.receiveShadow = obj.name !== "SpecLens";
    if (obj.name !== "Head" && obj.name !== "Face") return;
    skins.push(obj);
    // Measured from rest positions: `geometry.boundingBox` also covers every morph at full reach.
    meshToRoot.multiplyMatrices(rootInverse, obj.matrixWorld);
    const position = obj.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i += 1) {
      bounds.expandByPoint(point.fromBufferAttribute(position, i).applyMatrix4(meshToRoot));
    }
  });

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  bounds.getCenter(center);
  bounds.getSize(size);
  const halfMax = Math.max(size.x, size.y, size.z, 0.001) * 0.5;

  const rootToNorm = new THREE.Matrix4()
    .makeScale(1 / halfMax, 1 / halfMax, 1 / halfMax)
    .multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));

  const replacedOriginals = new Set<THREE.Material>();

  for (const mesh of skins) {
    const toNorm = new THREE.Matrix4()
      .copy(rootToNorm)
      .multiply(new THREE.Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld));
    const fromNorm = toNorm.clone().invert();

    const bindShader = (
      shader: THREE.WebGLProgramParametersWithUniforms,
      enableCreatureFrag: boolean,
    ) => {
      Object.assign(shader.uniforms, uniforms);
      shader.uniforms["uGoblinToNorm"] = { value: toNorm };
      shader.uniforms["uGoblinFromNorm"] = { value: fromNorm };

      const useCreatureFrag =
        enableCreatureFrag && shader.fragmentShader.includes("#include <lights_fragment_end>");

      shader.vertexShader = shader.vertexShader.replace(
        "#include <common>",
        `#include <common>\n${RIG_COMMON_GLSL}${useCreatureFrag ? "\nvarying vec3 vGoblinNormPos;\n" : ""}`,
      );

      if (shader.vertexShader.includes("#include <morphnormal_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <morphnormal_vertex>",
          `#include <morphnormal_vertex>\n${RIG_BEGIN_NORMAL_GLSL}`,
        );
      }

      shader.vertexShader = shader.vertexShader.replace(
        "#include <morphtarget_vertex>",
        `#include <morphtarget_vertex>\n${RIG_BEGIN_VERTEX_GLSL}${useCreatureFrag ? "\nvGoblinNormPos = goblinPosNorm;\n" : ""}`,
      );

      if (useCreatureFrag) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <common>",
          `#include <common>\n${RIG_FRAG_COMMON_GLSL}`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <lights_physical_pars_fragment>",
          `#include <lights_physical_pars_fragment>\n${SKIN_LIGHT_GLSL}`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>\n${SKIN_SETUP_GLSL}`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>\n${RIG_FRAG_LIGHTS_END_GLSL}`,
        );
      }
    };

    const origMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const nextMats = origMats.map((orig) => {
      replacedOriginals.add(orig);
      const mat = orig.clone();
      if (mat.transparent) {
        // The face fades into the forehead and throat at its rim, and is solid everywhere else.
        mat.depthWrite = true;
        mat.forceSinglePass = true;
        mesh.renderOrder = -1;
      }
      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.normalScale.set(
          1.25 * (Math.sign(mat.normalScale.x) || 1),
          1.25 * (Math.sign(mat.normalScale.y) || 1),
        );
      }
      mat.onBeforeCompile = (shader) => bindShader(shader, true);
      mat.customProgramCacheKey = () => "goblin-rig-lifelike-v4";
      createdMaterials.push(mat);
      return mat;
    });

    const firstNext = nextMats[0];
    if (Array.isArray(mesh.material)) {
      mesh.material = nextMats;
    } else if (firstNext) {
      mesh.material = firstNext;
    }

    // Synchronized depth material so Banker's lamp shadows deform with the Goblin
    const depthMat = new THREE.MeshDepthMaterial();
    depthMat.onBeforeCompile = (shader) => bindShader(shader, false);
    depthMat.customProgramCacheKey = () => "goblin-rig-depth-v2";
    mesh.customDepthMaterial = depthMat;
    createdMaterials.push(depthMat);
  }

  for (const orig of replacedOriginals) {
    orig.dispose();
  }

  let hair: GoblinHairHandle | null = null;
  const strands = root.getObjectByName("Hair");
  if (strands instanceof THREE.Points && strands.parent) {
    const toNorm = rootToNorm
      .clone()
      .multiply(new THREE.Matrix4().multiplyMatrices(rootInverse, strands.matrixWorld));
    hair = createGoblinHair(strands, uniforms, toNorm);
    hair.mesh.applyMatrix4(strands.matrix);
    strands.parent.add(hair.mesh);
    strands.removeFromParent();
    strands.geometry.dispose();
  }

  const headRigid = root.getObjectByName("HeadRigid");
  const jaw = root.getObjectByName("Jaw");
  const tongue = root.getObjectByName("Tongue");
  const tongueZ = tongue?.position.z ?? 0;
  const eyes = ["EyeL", "EyeR"].map((name) => root.getObjectByName(name));

  const eye = eyes[0];
  if (eye instanceof THREE.Mesh && eye.material instanceof THREE.Material) {
    eye.geometry.computeBoundingBox();
    bindEyeShader(eye.material, eye.geometry.boundingBox?.max.x ?? 1);
    if (eyes[1] instanceof THREE.Mesh) eyes[1].material = eye.material;
  }

  return {
    uniforms,
    bounds,
    applyPose: ({
      morphs,
      headPitch,
      headYaw,
      headRoll,
      eyePitch,
      eyeYaw,
      earLift,
      tongueLift,
    }) => {
      uniforms.uHeadRot.value.set(headPitch, headYaw, headRoll);
      uniforms.uEarLift.value = earLift;
      headRigid?.rotation.set(headPitch, headYaw, headRoll, "ZYX");
      jaw?.rotation.set(morphs.jawOpen * JAW_SWING_RAD, 0, 0);
      tongue?.rotation.set(-tongueLift * TONGUE_LIFT_RAD, 0, 0);
      if (tongue) tongue.position.z = tongueZ + Math.max(0, tongueLift - 0.8) * 5 * TONGUE_OUT;
      hair?.setBrows(morphs.browUpL, morphs.browUpR, morphs.browDown);
      for (const ball of eyes) ball?.rotation.set(eyePitch, eyeYaw, 0, "YXZ");
      for (const { morphTargetDictionary, morphTargetInfluences } of skins) {
        if (!morphTargetDictionary || !morphTargetInfluences) continue;
        for (const [name, value] of Object.entries(morphs)) {
          const index = morphTargetDictionary[name];
          if (index !== undefined) morphTargetInfluences[index] = value;
        }
      }
    },
    dispose: () => {
      hair?.dispose();
      for (const mat of createdMaterials) {
        mat.dispose();
      }
    },
  };
}
