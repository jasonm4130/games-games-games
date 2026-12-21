import * as THREE from "three";

/**
 * Calibrated landmark positions in the Goblin mesh's normalized bbox space:
 * `pNorm = (vertex - bboxCenter) / bboxHalfMax` (aspect-preserving, centered at origin,
 * longest extent spans `[-1, +1]`). Front faces `+Z`.
 */
export const GOBLIN_LANDMARKS = {
  neckPivot: [0.0, -0.1, -0.02] as const,
  headRadius: 0.58,
  chestCenter: [0.0, -0.58, 0.24] as const,
  jawPivot: [0.0, 0.14, 0.3] as const,
  mouthCenter: [0.0, 0.12, 0.48] as const,
  eyeL: [-0.17, 0.41, 0.41] as const,
  eyeR: [0.17, 0.41, 0.46] as const,
  earBaseL: [-0.39, 0.34, 0.02] as const,
  earBaseR: [0.39, 0.34, 0.02] as const,
  earTipL: [-0.82, 0.5, -0.1] as const,
  earTipR: [0.83, 0.5, -0.13] as const,
  hatBase: [0.0, 0.64, 0.02] as const,
  hatTip: [0.38, 0.86, -0.12] as const,
};

export type GoblinLandmarks = typeof GOBLIN_LANDMARKS;

export interface GoblinRigUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uHeadRot: THREE.IUniform<THREE.Vector3>;
  uBreath: THREE.IUniform<number>;
  uJawOpen: THREE.IUniform<number>;
  uBlinkL: THREE.IUniform<number>;
  uBlinkR: THREE.IUniform<number>;
  uEarLift: THREE.IUniform<number>;
  uPokeSmile: THREE.IUniform<number>;
  uHatSway: THREE.IUniform<THREE.Vector2>;
  uNeckPivot: THREE.IUniform<THREE.Vector3>;
  uChestCenter: THREE.IUniform<THREE.Vector3>;
  uMouthCenter: THREE.IUniform<THREE.Vector3>;
  uEyeL: THREE.IUniform<THREE.Vector3>;
  uEyeR: THREE.IUniform<THREE.Vector3>;
  uEarBaseL: THREE.IUniform<THREE.Vector3>;
  uEarBaseR: THREE.IUniform<THREE.Vector3>;
  uHatBase: THREE.IUniform<THREE.Vector3>;
  uHatTip: THREE.IUniform<THREE.Vector3>;
  uLampDirWorld: THREE.IUniform<THREE.Vector3>;
  uCursorDirWorld: THREE.IUniform<THREE.Vector3>;
}

export function createGoblinRigUniforms(
  landmarks: GoblinLandmarks = GOBLIN_LANDMARKS,
): GoblinRigUniforms {
  return {
    uHeadRot: { value: new THREE.Vector3(0, 0, 0) },
    uBreath: { value: 0 },
    uJawOpen: { value: 0 },
    uBlinkL: { value: 0 },
    uBlinkR: { value: 0 },
    uEarLift: { value: 0 },
    uPokeSmile: { value: 0 },
    uHatSway: { value: new THREE.Vector2(0, 0) },
    uNeckPivot: { value: new THREE.Vector3(...landmarks.neckPivot) },
    uChestCenter: { value: new THREE.Vector3(...landmarks.chestCenter) },
    uMouthCenter: { value: new THREE.Vector3(...landmarks.mouthCenter) },
    uEyeL: { value: new THREE.Vector3(...landmarks.eyeL) },
    uEyeR: { value: new THREE.Vector3(...landmarks.eyeR) },
    uEarBaseL: { value: new THREE.Vector3(...landmarks.earBaseL) },
    uEarBaseR: { value: new THREE.Vector3(...landmarks.earBaseR) },
    uHatBase: { value: new THREE.Vector3(...landmarks.hatBase) },
    uHatTip: { value: new THREE.Vector3(...landmarks.hatTip) },
    uLampDirWorld: { value: new THREE.Vector3(-0.62, 0.54, 0.56).normalize() },
    uCursorDirWorld: { value: new THREE.Vector3(0.0, 0.22, 0.88).normalize() },
  };
}

const RIG_COMMON_GLSL = /* glsl */ `
uniform mat4 uGoblinToNorm;
uniform mat4 uGoblinFromNorm;
uniform vec3 uHeadRot;
uniform float uBreath;
uniform float uJawOpen;
uniform float uBlinkL;
uniform float uBlinkR;
uniform float uEarLift;
uniform float uPokeSmile;
uniform vec2 uHatSway;
uniform vec3 uNeckPivot;
uniform vec3 uChestCenter;
uniform vec3 uMouthCenter;
uniform vec3 uEyeL;
uniform vec3 uEyeR;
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

vec3 goblinDeformNorm(vec3 pNorm) {
  vec3 p = pNorm;

  // 1. Chest & shoulder breathing expansion (planted below neck)
  float chestDist = length((p - uChestCenter) * vec3(0.85, 1.0, 1.15));
  float chestW = (1.0 - smoothstep(0.0, 0.65, chestDist)) * smoothstep(-0.98, -0.78, p.y);
  p.xz += (p.xz - uChestCenter.xz) * (uBreath * 0.055 * chestW);
  p.y += uBreath * 0.022 * smoothstep(-0.96, -0.25, p.y) * (1.0 - smoothstep(0.0, 0.45, p.y));

  // 2. Audio-reactive jaw / lower-lip drop (front hemisphere around mouth)
  vec3 mouthDelta = p - uMouthCenter;
  float mouthDist = length(mouthDelta * vec3(1.65, 2.25, 1.8));
  float lowerMask = 1.0 - smoothstep(-0.09, 0.05, mouthDelta.y);
  float frontMask = smoothstep(0.08, 0.28, p.z);
  float jawW = (1.0 - smoothstep(0.0, 0.34, mouthDist)) * lowerMask * frontMask;
  p.y -= uJawOpen * 0.095 * jawW;
  p.z += uJawOpen * 0.026 * jawW;

  // 3. Eye-socket squash blink / wink
  float eyeDistL = length((p - uEyeL) * vec3(2.4, 3.6, 1.9));
  float eyeMaskL = (1.0 - smoothstep(0.0, 0.28, eyeDistL)) * frontMask;
  float eyeRelYL = p.y - uEyeL.y;
  p.y -= eyeRelYL * clamp(uBlinkL, 0.0, 1.0) * 0.72 * eyeMaskL;

  float eyeDistR = length((p - uEyeR) * vec3(2.4, 3.6, 1.9));
  float eyeMaskR = (1.0 - smoothstep(0.0, 0.28, eyeDistR)) * frontMask;
  float eyeRelYR = p.y - uEyeR.y;
  p.y -= eyeRelYR * clamp(uBlinkR, 0.0, 1.0) * 0.72 * eyeMaskR;

  // 3b. Cheek & brow lift when poked for a cheeky wink expression
  float browW = (1.0 - smoothstep(0.0, 0.34, length((p - vec3(0.0, uEyeL.y + 0.11, uEyeL.z)) * vec3(1.15, 2.2, 1.5)))) * frontMask;
  float cheekW = (1.0 - smoothstep(0.0, 0.3, length((vec2(abs(p.x), p.y) - vec2(0.24, uMouthCenter.y + 0.09))))) * frontMask;
  p.y += uPokeSmile * (0.026 * browW + 0.022 * cheekW);

  // 4. Expressive ear twitch & perk (outer ear tips rotate slightly upward)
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

  // 5. Secondary pendulum sway for the cap crown & floppy tail (strictly above ears)
  vec3 hatAxis = uHatTip - uHatBase;
  float hatLenSq = max(dot(hatAxis, hatAxis), 0.001);
  float hatProj = clamp(dot(p - uHatBase, hatAxis) / hatLenSq, 0.0, 1.4);
  float hatMask = smoothstep(0.08, 1.0, hatProj) * smoothstep(uHatBase.y - 0.06, uHatBase.y + 0.14, p.y);
  float hatFlex = hatMask * hatMask;
  p.x += uHatSway.x * 0.14 * hatFlex;
  p.z += uHatSway.y * 0.12 * hatFlex;
  p.y -= (abs(uHatSway.x) + abs(uHatSway.y)) * 0.024 * hatFlex;

  // 6. Independent neck/head rotation while shoulders stay planted on the plinth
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
vec3 goblinDeformedNorm = goblinDeformNorm(goblinPosNorm);
transformed = (uGoblinFromNorm * vec4(goblinDeformedNorm, 1.0)).xyz;
`;

const RIG_FRAG_COMMON_GLSL = /* glsl */ `
varying vec3 vGoblinNormPos;
uniform float uBlinkL;
uniform float uBlinkR;
uniform vec3 uEyeL;
uniform vec3 uEyeR;
uniform vec3 uLampDirWorld;
uniform vec3 uCursorDirWorld;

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
  vec3 cursorDirV = goblinFragSafeNorm((viewMatrix * vec4(uCursorDirWorld, 0.0)).xyz, vec3(0.15, 0.25, 0.95));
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

  // 2. Living skin warm terminator scatter band (rosy glow across light-to-shadow falloff)
  float skinMask = smoothstep(-0.16, 0.04, gp.y)
    * (1.0 - smoothstep(0.54, 0.66, gp.y))
    * smoothstep(-0.08, 0.24, gp.z)
    * gNonMetal;
  float gNdotL = dot(gN, lampDirV);
  float termBand = exp(-gNdotL * gNdotL * 6.5) * smoothstep(-0.35, 0.15, gNdotL);
  reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.75, 0.32, 0.14) * termBand * skinMask * 0.26;

  // 3. Crushed crimson velvet cap grazing sheen
  float hatMask = smoothstep(0.54, 0.68, gp.y);
  float velvetRim = pow(gFresnel, 2.6);
  reflectedLight.indirectSpecular += vec3(0.42, 0.09, 0.11) * velvetRim * hatMask * 0.55;

  // 4. Live wet corneal catchlights (fade cleanly during blinks & winks) + optical glass glaze
  float frontEyeMask = smoothstep(0.25, 0.38, gp.z);
  float dEyeL = length((gp.xy - uEyeL.xy) * vec2(1.0, 1.12));
  float dEyeR = length((gp.xy - uEyeR.xy) * vec2(1.0, 1.12));

  float corneaL = (1.0 - smoothstep(0.022, 0.048, dEyeL)) * frontEyeMask * (1.0 - clamp(uBlinkL, 0.0, 1.0));
  float corneaR = (1.0 - smoothstep(0.022, 0.048, dEyeR)) * frontEyeMask * (1.0 - clamp(uBlinkR, 0.0, 1.0));
  float corneaMask = clamp(corneaL + corneaR, 0.0, 1.0) * gNonMetal;

  vec3 halfLamp = goblinFragSafeNorm(lampDirV + gV, gV);
  vec3 halfCursor = goblinFragSafeNorm(cursorDirV + gV, gV);
  float eyeSpecLamp = pow(max(dot(gN, halfLamp), 0.0), 112.0);
  float eyeSpecCursor = pow(max(dot(gN, halfCursor), 0.0), 96.0);
  reflectedLight.directSpecular += vec3(1.0, 0.94, 0.78) * eyeSpecLamp * corneaMask * 1.15;
  reflectedLight.directSpecular += vec3(0.95, 0.9, 0.82) * eyeSpecCursor * corneaMask * 0.45;

  float lensL = (1.0 - smoothstep(0.088, 0.118, dEyeL)) * frontEyeMask;
  float lensR = (1.0 - smoothstep(0.088, 0.118, dEyeR)) * frontEyeMask;
  float lensMask = clamp(lensL + lensR, 0.0, 1.0);
  float lensSheen = pow(gFresnel, 3.6) * 0.05 + pow(max(dot(gN, halfLamp), 0.0), 36.0) * 0.04;
  reflectedLight.indirectSpecular += vec3(0.98, 0.9, 0.74) * lensSheen * lensMask;
}
`;

export interface GoblinRigHandle {
  uniforms: GoblinRigUniforms;
  setLandmarks: (landmarks: GoblinLandmarks) => void;
  dispose: () => void;
}

/**
 * Patches every mesh inside `root` with a GPU vertex-shader character rig (breathing chest,
 * independent neck/head tracking, audio-reactive jaw/mouth open, eye blink/wink, ear twitch,
 * and secondary hat-tail pendulum sway) plus matching `customDepthMaterial` so cast shadows
 * move in exact lockstep with the deformed silhouette.
 */
export function applyGoblinVertexRig(
  root: THREE.Object3D,
  landmarks: GoblinLandmarks = GOBLIN_LANDMARKS,
): GoblinRigHandle {
  const uniforms = createGoblinRigUniforms(landmarks);
  const createdMaterials: THREE.Material[] = [];

  root.updateMatrixWorld(true);
  const rootInverse = root.matrixWorld.clone().invert();
  const rootBox = new THREE.Box3();
  const tempBox = new THREE.Box3();
  const meshToRoot = new THREE.Matrix4();

  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshes.push(obj);
      obj.geometry.computeBoundingBox();
      if (obj.geometry.boundingBox) {
        meshToRoot.multiplyMatrices(rootInverse, obj.matrixWorld);
        tempBox.copy(obj.geometry.boundingBox).applyMatrix4(meshToRoot);
        rootBox.union(tempBox);
      }
    }
  });

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  rootBox.getCenter(center);
  rootBox.getSize(size);
  const halfMax = Math.max(size.x, size.y, size.z, 0.001) * 0.5;

  const rootToNorm = new THREE.Matrix4()
    .makeScale(1 / halfMax, 1 / halfMax, 1 / halfMax)
    .multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));

  const replacedOriginals = new Set<THREE.Material>();

  for (const mesh of meshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;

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

      if (shader.vertexShader.includes("#include <beginnormal_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <beginnormal_vertex>",
          `#include <beginnormal_vertex>\n${RIG_BEGIN_NORMAL_GLSL}`,
        );
      }

      shader.vertexShader = shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>\n${RIG_BEGIN_VERTEX_GLSL}${useCreatureFrag ? "\nvGoblinNormPos = goblinPosNorm;\n" : ""}`,
      );

      if (useCreatureFrag) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <common>",
          `#include <common>\n${RIG_FRAG_COMMON_GLSL}`,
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
      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.normalScale.set(
          1.25 * (Math.sign(mat.normalScale.x) || 1),
          1.25 * (Math.sign(mat.normalScale.y) || 1),
        );
      }
      mat.onBeforeCompile = (shader) => bindShader(shader, true);
      mat.customProgramCacheKey = () => "goblin-rig-lifelike-v2";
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
    depthMat.customProgramCacheKey = () => "goblin-rig-depth-v1";
    mesh.customDepthMaterial = depthMat;
    createdMaterials.push(depthMat);
  }

  for (const orig of replacedOriginals) {
    orig.dispose();
  }

  return {
    uniforms,
    setLandmarks: (next: GoblinLandmarks) => {
      uniforms.uNeckPivot.value.set(...next.neckPivot);
      uniforms.uChestCenter.value.set(...next.chestCenter);
      uniforms.uMouthCenter.value.set(...next.mouthCenter);
      uniforms.uEyeL.value.set(...next.eyeL);
      uniforms.uEyeR.value.set(...next.eyeR);
      uniforms.uEarBaseL.value.set(...next.earBaseL);
      uniforms.uEarBaseR.value.set(...next.earBaseR);
      uniforms.uHatBase.value.set(...next.hatBase);
      uniforms.uHatTip.value.set(...next.hatTip);
    },
    dispose: () => {
      for (const mat of createdMaterials) {
        mat.dispose();
      }
    },
  };
}
