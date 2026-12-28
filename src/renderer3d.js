import { BACKDROP_THEMES } from './presets.js?v=20261228-25';
import { computeLightRig, MAX_LIGHT_ELEVATION } from './renderer.js?v=20261228-25';

export const DEFAULT_3D_POSE = Object.freeze({
  rotX: 0.42,
  rotY: -0.34,
  rotZ: 0,
  lightAzimuth: 0,
  lightElevation: 0,
});

const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform sampler2D uSurfaceTex;
uniform float uTexel;
uniform mat3 uRot;
uniform mat3 uInvRot;

uniform float uBgMode;
uniform vec3 uBgInner;
uniform vec3 uBgMid;
uniform vec3 uBgOuter;
uniform vec3 uHaloColor;
uniform float uHaloStrength;

uniform vec3 uIceBase;
uniform vec3 uIceMid;
uniform vec3 uIceBright;
uniform vec3 uDarkRefractTint;
uniform vec3 uGrooveShadow;
uniform float uRefractStrength;
uniform float uBevelShadowStrength;

uniform vec3 uL1;
uniform vec3 uH1;
uniform vec3 uL2;
uniform vec3 uH2;
uniform vec2 uEnvKey;
uniform vec2 uEnvFill;
uniform float uEnvShift;

const float HALF_THICK = 0.135;
const float MASK_CUT = 0.34;
const float XY_SCALE = 0.14;
const float BEVEL_K = 0.015;

float hashGrain(vec2 p) {
  float h = fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  return (h - 0.5) * (2.2 / 255.0);
}

vec3 evalBackdrop(vec2 screenUv) {
  float nx = screenUv.x;
  float ny = -screenUv.y;
  vec3 col;

  if (uBgMode > 0.5) {
    float rawT = clamp(0.56 + (-nx * 0.32 + ny * 0.88) * 0.56, 0.0, 1.0);
    float t = smoothstep(0.0, 1.0, rawT);
    if (t < 0.48) {
      col = mix(uBgInner, uBgMid, t / 0.48);
    } else {
      col = mix(uBgMid, uBgOuter, (t - 0.48) / 0.52);
    }
  } else {
    float r = clamp(length(vec2(nx, ny)) * 0.96, 0.0, 1.0);
    float t = smoothstep(0.0, 1.0, r);
    col = mix(uBgInner, uBgOuter, t);
  }

  if (uHaloStrength > 0.0001) {
    float dist = length(screenUv);
    float halo = pow(max(0.0, 1.0 - dist * 0.85), 2.2) * uHaloStrength;
    col = min(vec3(1.0), col + uHaloColor * halo);
  }
  return col;
}

vec2 intersectBox(vec3 ro, vec3 rd, vec3 bMin, vec3 bMax) {
  vec3 safeRd = vec3(
    abs(rd.x) < 1e-4 ? (rd.x < 0.0 ? -1e-4 : 1e-4) : rd.x,
    abs(rd.y) < 1e-4 ? (rd.y < 0.0 ? -1e-4 : 1e-4) : rd.y,
    abs(rd.z) < 1e-4 ? (rd.z < 0.0 ? -1e-4 : 1e-4) : rd.z
  );
  vec3 invD = 1.0 / safeRd;
  vec3 t0 = (bMin - ro) * invD;
  vec3 t1 = (bMax - ro) * invD;
  vec3 tSmall = min(t0, t1);
  vec3 tBig = max(t0, t1);
  float tNear = max(max(tSmall.x, tSmall.y), tSmall.z);
  float tFar = min(min(tBig.x, tBig.y), tBig.z);
  return vec2(tNear, tFar);
}

vec3 sampleSurface(vec2 xy) {
  if (abs(xy.x) > 1.0 || abs(xy.y) > 1.0) {
    return vec3(0.0);
  }
  vec2 uv = xy * 0.5 + 0.5;
  return texture2D(uSurfaceTex, uv).rgb;
}

float sMax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return max(a, b) + h * h * k * 0.25;
}

float evalHalfHeight(vec3 surf) {
  float rim = smoothstep(0.28, 0.64, surf.g);
  float baseThick = mix(0.24, 0.34, rim);
  float relief = surf.r * 0.66 * rim;
  return HALF_THICK * (baseThick + relief);
}

float evalSlabSdf(vec3 p, out vec3 surf, out float halfH, out float sideWeight) {
  surf = sampleSurface(p.xy);
  halfH = evalHalfHeight(surf);
  float dXY = (MASK_CUT - surf.g) * XY_SCALE;
  float dZ = abs(p.z) - halfH;
  sideWeight = 0.5 + 0.5 * clamp((dXY - dZ) / BEVEL_K, -1.0, 1.0);
  return sMax(dXY, dZ, BEVEL_K);
}

vec3 computeLocalNormal(vec3 hitP, float sideWeight) {
  float stepFine = uTexel * 1.45;
  float stepMed = uTexel * 3.1;

  vec3 sL = sampleSurface(hitP.xy - vec2(stepFine, 0.0));
  vec3 sR = sampleSurface(hitP.xy + vec2(stepFine, 0.0));
  vec3 sD = sampleSurface(hitP.xy - vec2(0.0, stepFine));
  vec3 sU = sampleSurface(hitP.xy + vec2(0.0, stepFine));

  vec3 mL = sampleSurface(hitP.xy - vec2(stepMed, 0.0));
  vec3 mR = sampleSurface(hitP.xy + vec2(stepMed, 0.0));
  vec3 mD = sampleSurface(hitP.xy - vec2(0.0, stepMed));
  vec3 mU = sampleSurface(hitP.xy + vec2(0.0, stepMed));

  float dhdx =
    ((evalHalfHeight(sR) - evalHalfHeight(sL)) / (2.0 * stepFine)) * 0.68 +
    ((evalHalfHeight(mR) - evalHalfHeight(mL)) / (2.0 * stepMed)) * 0.32;
  float dhdy =
    ((evalHalfHeight(sU) - evalHalfHeight(sD)) / (2.0 * stepFine)) * 0.68 +
    ((evalHalfHeight(mU) - evalHalfHeight(mD)) / (2.0 * stepMed)) * 0.32;

  float dmdx =
    ((sR.g - sL.g) / (2.0 * stepFine)) * 0.55 +
    ((mR.g - mL.g) / (2.0 * stepMed)) * 0.45;
  float dmdy =
    ((sU.g - sD.g) / (2.0 * stepFine)) * 0.55 +
    ((mU.g - mD.g) / (2.0 * stepMed)) * 0.45;

  float smoothSignZ = clamp(hitP.z / 0.008, -1.0, 1.0);
  vec3 faceRaw = vec3(-dhdx * 1.55, -dhdy * 1.55, smoothSignZ);
  float faceLen = length(faceRaw);
  vec3 nFace = faceLen > 1e-4 ? (faceRaw / faceLen) : vec3(0.0, 0.0, hitP.z >= 0.0 ? 1.0 : -1.0);

  vec2 sideXY = vec2(-dmdx, -dmdy);
  float sideLen = length(sideXY);
  vec3 nSide = sideLen > 1e-4 ? vec3(sideXY / sideLen, 0.0) : nFace;

  vec3 blended = mix(nFace, nSide, sideWeight);
  float bLen = length(blended);
  return bLen > 1e-4 ? (blended / bLen) : nFace;
}

void main() {
  vec3 bgBase = evalBackdrop(vUv);
  float grain = hashGrain(gl_FragCoord.xy);

  vec3 ro = vec3(0.0, 0.0, 2.72);
  vec3 rd = normalize(vec3(vUv * 1.04, -2.18));

  vec3 lro = uInvRot * ro;
  vec3 lrd = uInvRot * rd;

  vec2 boxHit = intersectBox(
    lro,
    lrd,
    vec3(-1.01, -1.01, -HALF_THICK - 0.005),
    vec3(1.01, 1.01, HALF_THICK + 0.005)
  );

  if (boxHit.x > boxHit.y || boxHit.y < 0.0) {
    gl_FragColor = vec4(clamp(bgBase + grain, 0.0, 1.0), 1.0);
    return;
  }

  float tStart = max(0.0, boxHit.x);
  float tEnd = boxHit.y;
  float span = max(0.0001, tEnd - tStart);

  const int MARCH_STEPS = 112;
  float dt = span / float(MARCH_STEPS);

  bool hit = false;
  float tPrev = tStart;
  float tCurr = tStart;
  vec3 surfHit = vec3(0.0);
  float halfHHit = 0.0;
  float sideWeightHit = 0.0;

  for (int i = 0; i < MARCH_STEPS; i++) {
    tCurr = tStart + (float(i) + 0.5) * dt;
    vec3 p = lro + lrd * tCurr;
    vec3 s;
    float hh;
    float sw;
    float d = evalSlabSdf(p, s, hh, sw);
    if (d <= 0.0) {
      hit = true;
      surfHit = s;
      halfHHit = hh;
      sideWeightHit = sw;
      break;
    }
    tPrev = tCurr;
  }

  if (!hit) {
    gl_FragColor = vec4(clamp(bgBase + grain, 0.0, 1.0), 1.0);
    return;
  }

  // 二分探索で切子面・側面エッジの正確な交点を精密化
  float lo = tPrev;
  float hi = tCurr;
  for (int j = 0; j < 6; j++) {
    float mid = 0.5 * (lo + hi);
    vec3 pm = lro + lrd * mid;
    vec3 sm;
    float hhm;
    float swm;
    float dm = evalSlabSdf(pm, sm, hhm, swm);
    if (dm <= 0.0) {
      hi = mid;
      surfHit = sm;
      halfHHit = hhm;
      sideWeightHit = swm;
    } else {
      lo = mid;
    }
  }

  vec3 hitP = lro + lrd * hi;
  float hVal = surfHit.r;
  float mVal = surfHit.g;
  float freshVal = surfHit.b;
  float ageClear = 1.0 - freshVal;

  vec3 nLocal = computeLocalNormal(hitP, sideWeightHit);
  vec3 N = normalize(uRot * nLocal);
  vec3 V = -rd;
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  float NoV = clamp(dot(N, V), 0.0, 1.0);
  float NoL1 = clamp(dot(N, uL1), 0.0, 1.0);
  float NoL2 = clamp(dot(N, uL2), 0.0, 1.0);
  float spec1 = pow(clamp(dot(N, uH1), 0.0, 1.0), 84.0);
  float sheen1 = pow(clamp(dot(N, uH1), 0.0, 1.0), 16.0);
  float spec2 = pow(clamp(dot(N, uH2), 0.0, 1.0), 40.0);

  float localThick = clamp(halfHHit / HALF_THICK, 0.0, 1.0);
  float slopeMag = clamp(length(nLocal.xy), 0.0, 1.0);
  float faceSlope = slopeMag * (1.0 - sideWeightHit);
  float sideRim = max(sideWeightHit, 1.0 - smoothstep(0.32, 0.72, mVal));
  float edgeFacet = max(faceSlope, sideRim);

  // 背景屈折＋微細プリズム色分散（氷の屈折率 n=1.31 ベース）
  vec2 refractShift = N.xy * (0.075 * uRefractStrength) * (0.45 + 0.55 * localThick);
  vec3 refractedBg;
  refractedBg.r = evalBackdrop(clamp(vUv - refractShift * 1.07, vec2(-1.0), vec2(1.0))).r;
  refractedBg.g = evalBackdrop(clamp(vUv - refractShift, vec2(-1.0), vec2(1.0))).g;
  refractedBg.b = evalBackdrop(clamp(vUv - refractShift * 0.93, vec2(-1.0), vec2(1.0))).b;

  // 透明な氷の奥に反対側の切子面がうっすら透ける内部反射
  vec3 nLocalFace = dot(nLocal, -lrd) < 0.0 ? -nLocal : nLocal;
  vec3 lRefract = refract(lrd, nLocalFace, 1.0 / 1.31);
  vec2 backSampleXY = hitP.xy + lRefract.xy * (halfHHit * 1.25);
  vec3 backSurf = sampleSurface(backSampleXY);
  float internalFacet = clamp(abs(backSurf.r - hVal) * 2.1, 0.0, 1.0) * backSurf.g;

  // 切子面の屈折影（斜光テーマでは白飛び防止のため輪郭コントラストを強化）
  float shadowMask =
    smoothstep(0.14, 0.82, edgeFacet) *
    (1.0 - NoL1 * 0.72) *
    (1.0 - 0.32 * sideWeightHit * NoV);
  float shadowMix = clamp(shadowMask * uBevelShadowStrength * (0.72 + 0.38 * uBgMode), 0.0, 0.88);
  vec3 iceCol = mix(refractedBg, uDarkRefractTint, shadowMix);

  // 内部の繊細な溝・年輪陰影（垂直側面には不要な筋を出さない）
  float groove = clamp(faceSlope * (1.0 - localThick * 0.35), 0.0, 1.0) * (0.24 + 0.46 * freshVal);
  iceCol = mix(iceCol, uGrooveShadow, groove * 0.26);

  // 氷本体の透明な青白ボディ（古い内側は透けて澄み、縁や段差はくっきり光る）
  float bodyOpacity = clamp(
    0.09 + localThick * 0.14 + edgeFacet * 0.24 + (1.0 - NoV) * 0.22 - ageClear * 0.06,
    0.06,
    0.66
  );
  vec3 bodyTint = mix(uIceBase, uIceMid, clamp(0.32 + NoL1 * 0.45 + internalFacet * 0.35, 0.0, 1.0));
  iceCol = mix(iceCol, bodyTint, bodyOpacity);

  // フレネル反射＋スタジオ環境映り込み
  float fresnel = 0.03 + 0.97 * pow(1.0 - NoV, 3.8);
  vec3 reflDir = reflect(-V, N);
  float envBand = clamp(
    0.5 + dot(reflDir.xy, uEnvKey) * 0.42 + reflDir.z * 0.22 + uEnvShift,
    0.0,
    1.0
  );
  float envFillBand = clamp(0.5 + dot(reflDir.xy, uEnvFill) * 0.35, 0.0, 1.0);
  vec3 envColor = mix(uIceBase, uIceBright, smoothstep(0.18, 0.92, envBand));
  envColor = mix(envColor, uIceMid, envFillBand * 0.28);

  if (uBgMode > 0.5) {
    // 斜光テーマでは縁の暗い屈折輪郭で結晶の立体形状をくっきり際立たせる
    float prismEdge = max(sideRim * (1.0 - 0.55 * sideWeightHit * NoV), 1.0 - NoV);
    float prismContour = smoothstep(0.24, 0.82, prismEdge) * (1.0 - spec1 * 0.85);
    iceCol = mix(iceCol, uDarkRefractTint, prismContour * 0.42);
  }

  iceCol = mix(iceCol, envColor, clamp(fresnel * (0.62 - 0.14 * uBgMode), 0.0, 0.78));

  // 側面エッジのきらめき＆鋭利な点ハイライト
  float sideGlow = sideRim * (0.22 + 0.58 * NoL1 + 0.36 * NoL2);
  float facetRim = smoothstep(0.35, 0.92, edgeFacet) * (0.28 * NoL1 + 0.18 * NoL2);
  vec3 highlight =
    uIceBright * (spec1 * 1.15 + sheen1 * 0.24 + sideGlow * 0.48 + internalFacet * 0.14) +
    uIceMid * (spec2 * 0.55 + facetRim * 0.45);

  iceCol = min(vec3(1.0), iceCol + highlight);

  // 外周シルエットのみを滑らかに背景へ馴染ませ、真横の垂直側面は透過させない
  float alpha = clamp(max(smoothstep(0.32, 0.52, mVal), smoothstep(0.04, 0.26, NoV)), 0.0, 1.0);
  vec3 finalCol = mix(bgBase, iceCol, alpha) + grain;
  gl_FragColor = vec4(clamp(finalCol, 0.0, 1.0), 1.0);
}
`;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function hexToRgb01(hex) {
  const clean = String(hex || '#000000').replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function rgb255To01(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return [0, 0, 0];
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
}

export function quatNormalize(q) {
  if (!Array.isArray(q) || q.length < 4) return [0, 0, 0, 1];
  const x = finiteOr(q[0], 0);
  const y = finiteOr(q[1], 0);
  const z = finiteOr(q[2], 0);
  const w = finiteOr(q[3], 1);
  const len = Math.hypot(x, y, z, w);
  if (len < 1e-8) return [0, 0, 0, 1];
  return [x / len, y / len, z / len, w / len];
}

export function quatMultiply(a, b) {
  const ax = a[0];
  const ay = a[1];
  const az = a[2];
  const aw = a[3];
  const bx = b[0];
  const by = b[1];
  const bz = b[2];
  const bw = b[3];
  return quatNormalize([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function quatFromAxisAngle(ax, ay, az, angle) {
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-8 || !Number.isFinite(angle)) return [0, 0, 0, 1];
  const half = angle * 0.5;
  const s = Math.sin(half) / len;
  return quatNormalize([ax * s, ay * s, az * s, Math.cos(half)]);
}

export function quatFromEuler(rotX = 0, rotY = 0, rotZ = 0) {
  const qx = quatFromAxisAngle(1, 0, 0, finiteOr(rotX, 0));
  const qy = quatFromAxisAngle(0, 1, 0, finiteOr(rotY, 0));
  const qz = quatFromAxisAngle(0, 0, 1, finiteOr(rotZ, 0));
  return quatMultiply(qz, quatMultiply(qy, qx));
}

/**
 * 単位クォータニオンから WebGL uniformMatrix3fv 用の列優先3×3回転行列を生成する。
 */
export function quatToMat3(q) {
  const [x, y, z, w] = quatNormalize(q);
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;

  return new Float32Array([
    1 - 2 * (yy + zz),
    2 * (xy + wz),
    2 * (xz - wy),
    2 * (xy - wz),
    1 - 2 * (xx + zz),
    2 * (yz + wx),
    2 * (xz + wy),
    2 * (yz - wx),
    1 - 2 * (xx + yy),
  ]);
}

export function mat3Transpose(m) {
  return new Float32Array([
    m[0],
    m[3],
    m[6],
    m[1],
    m[4],
    m[7],
    m[2],
    m[5],
    m[8],
  ]);
}

export function computeSafeExportSize(requestedSize = 1400, limits = {}) {
  const req = Math.max(256, Math.floor(finiteOr(requestedSize, 1400)));
  const maxTex = finiteOr(limits.maxTextureSize, 4096);
  const maxVp = finiteOr(limits.maxViewportDim, 4096);
  const maxRb = finiteOr(limits.maxRenderbufferSize, 4096);
  const cap = Math.max(256, Math.min(2048, maxTex, maxVp, maxRb));
  return Math.min(req, Math.floor(cap));
}

export function isWebGLSupported() {
  if (typeof document === 'undefined') return false;
  try {
    const testCanvas = document.createElement('canvas');
    const gl =
      testCanvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      testCanvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) return false;
    const loseExt = gl.getExtension && gl.getExtension('WEBGL_lose_context');
    if (loseExt && typeof loseExt.loseContext === 'function') {
      loseExt.loseContext();
    }
    return true;
  } catch {
    return false;
  }
}

function compileShader(gl, type, source) {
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

export class SnowCrystalRenderer3D {
  constructor({ onContextLost } = {}) {
    this.onContextLost = typeof onContextLost === 'function' ? onContextLost : null;
    this.glCanvas = null;
    this.gl = null;
    this.program = null;
    this.quadBuffer = null;
    this.surfaceTex = null;
    this.posAttrib = -1;
    this.uniforms = null;
    this.uploadedVersion = -1;
    this.uploadedSize = 0;
    this.isContextLost = false;

    this.quat = quatFromEuler(DEFAULT_3D_POSE.rotX, DEFAULT_3D_POSE.rotY, DEFAULT_3D_POSE.rotZ);
    this.lightAzimuth = DEFAULT_3D_POSE.lightAzimuth;
    this.lightElevation = DEFAULT_3D_POSE.lightElevation;
    this.spinYaw = DEFAULT_3D_POSE.rotY;

    this.boundContextLost = (e) => {
      if (e && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
      this.isContextLost = true;
      this.uploadedVersion = -1;
      if (this.onContextLost) {
        this.onContextLost();
      }
    };

    this.boundContextRestored = () => {
      this.isContextLost = false;
      this.uploadedVersion = -1;
      this.disposeGlResources();
    };
  }

  resetPose() {
    this.quat = quatFromEuler(DEFAULT_3D_POSE.rotX, DEFAULT_3D_POSE.rotY, DEFAULT_3D_POSE.rotZ);
    this.lightAzimuth = DEFAULT_3D_POSE.lightAzimuth;
    this.lightElevation = DEFAULT_3D_POSE.lightElevation;
    this.spinYaw = DEFAULT_3D_POSE.rotY;
  }

  getPose() {
    return {
      quat: [...this.quat],
      lightAzimuth: this.lightAzimuth,
      lightElevation: this.lightElevation,
      spinYaw: this.spinYaw,
    };
  }

  setEulerPose(rotX, rotY, rotZ = 0, lightAzimuth = this.lightAzimuth, lightElevation = this.lightElevation) {
    this.quat = quatFromEuler(rotX, rotY, rotZ);
    this.spinYaw = finiteOr(rotY, this.spinYaw);
    this.lightAzimuth = finiteOr(lightAzimuth, this.lightAzimuth);
    this.lightElevation = clamp(
      finiteOr(lightElevation, this.lightElevation),
      -MAX_LIGHT_ELEVATION,
      MAX_LIGHT_ELEVATION
    );
  }

  applyScreenDrag(dx, dy, sensitivity = 0.011) {
    const qYaw = quatFromAxisAngle(0, 1, 0, dx * sensitivity);
    const qPitch = quatFromAxisAngle(1, 0, 0, dy * sensitivity);
    this.quat = quatMultiply(qPitch, quatMultiply(qYaw, this.quat));
    this.lightAzimuth += dx * sensitivity * 0.45;
    this.lightElevation = clamp(
      this.lightElevation - dy * sensitivity * 0.25,
      -MAX_LIGHT_ELEVATION,
      MAX_LIGHT_ELEVATION
    );
  }

  ensureContext() {
    if (this.gl && this.program && !this.isContextLost && !this.gl.isContextLost()) {
      return true;
    }

    if (typeof document === 'undefined') return false;

    if (!this.glCanvas) {
      this.glCanvas = document.createElement('canvas');
      this.glCanvas.width = 520;
      this.glCanvas.height = 520;
      this.glCanvas.addEventListener('webglcontextlost', this.boundContextLost, false);
      this.glCanvas.addEventListener('webglcontextrestored', this.boundContextRestored, false);
    }

    const opts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    };
    const gl =
      this.gl ||
      this.glCanvas.getContext('webgl2', opts) ||
      this.glCanvas.getContext('webgl', opts);
    if (!gl || gl.isContextLost()) {
      this.gl = null;
      return false;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    const surfaceTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, surfaceTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uniformNames = [
      'uSurfaceTex',
      'uTexel',
      'uRot',
      'uInvRot',
      'uBgMode',
      'uBgInner',
      'uBgMid',
      'uBgOuter',
      'uHaloColor',
      'uHaloStrength',
      'uIceBase',
      'uIceMid',
      'uIceBright',
      'uDarkRefractTint',
      'uGrooveShadow',
      'uRefractStrength',
      'uBevelShadowStrength',
      'uL1',
      'uH1',
      'uL2',
      'uH2',
      'uEnvKey',
      'uEnvFill',
      'uEnvShift',
    ];
    const uniforms = {};
    for (const name of uniformNames) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }

    this.gl = gl;
    this.program = program;
    this.quadBuffer = quadBuffer;
    this.surfaceTex = surfaceTex;
    this.posAttrib = gl.getAttribLocation(program, 'aPos');
    this.uniforms = uniforms;
    this.uploadedVersion = -1;
    this.uploadedSize = 0;
    this.isContextLost = false;
    return true;
  }

  disposeGlResources() {
    if (!this.gl) return;
    const gl = this.gl;
    if (this.surfaceTex) gl.deleteTexture(this.surfaceTex);
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
    if (this.program) gl.deleteProgram(this.program);
    this.surfaceTex = null;
    this.quadBuffer = null;
    this.program = null;
    this.posAttrib = -1;
    this.uniforms = null;
  }

  getDeviceLimits() {
    if (!this.gl) return {};
    const gl = this.gl;
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxViewportDim = Array.isArray(vp) || ArrayBuffer.isView(vp) ? Math.min(vp[0], vp[1]) : 4096;
    return {
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096,
      maxViewportDim,
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096,
    };
  }

  uploadSurfaceTexture(surfaceData) {
    const gl = this.gl;
    if (!gl || !surfaceData || !surfaceData.data) return false;
    const { data, size, version } = surfaceData;
    if (version === this.uploadedVersion && size === this.uploadedSize) {
      return true;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.surfaceTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);

    if (size === this.uploadedSize) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.uploadedSize = size;
    }
    this.uploadedVersion = version;
    return true;
  }

  drawInternal(size, surfaceData, theme, poseSnapshot = null) {
    if (!this.ensureContext()) return false;
    const gl = this.gl;
    const safeSize = computeSafeExportSize(size, this.getDeviceLimits());

    if (this.glCanvas.width !== safeSize || this.glCanvas.height !== safeSize) {
      this.glCanvas.width = safeSize;
      this.glCanvas.height = safeSize;
    }

    if (!this.uploadSurfaceTexture(surfaceData)) return false;

    const activeTheme = theme || BACKDROP_THEMES[0];
    const quat = poseSnapshot?.quat || this.quat;
    const lightAzimuth = finiteOr(poseSnapshot?.lightAzimuth, this.lightAzimuth);
    const lightElevation = finiteOr(poseSnapshot?.lightElevation, this.lightElevation);

    const rot = quatToMat3(quat);
    const invRot = mat3Transpose(rot);
    const lightRig = computeLightRig(lightAzimuth, lightElevation);

    const bgInner = hexToRgb01(activeTheme.bgInner);
    const bgMid = hexToRgb01(activeTheme.bgMid || activeTheme.bgOuter);
    const bgOuter = hexToRgb01(activeTheme.bgOuter);
    const haloColor = rgb255To01(activeTheme.haloColor);
    const iceBase = rgb255To01(activeTheme.iceBase);
    const iceMid = rgb255To01(activeTheme.iceMid);
    const iceBright = rgb255To01(activeTheme.iceBright);
    const darkRefractTint = rgb255To01(activeTheme.darkRefractTint);
    const grooveShadow = rgb255To01(activeTheme.grooveShadow);

    gl.viewport(0, 0, safeSize, safeSize);
    gl.useProgram(this.program);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(this.posAttrib);
    gl.vertexAttribPointer(this.posAttrib, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.surfaceTex);

    const u = this.uniforms;
    gl.uniform1i(u.uSurfaceTex, 0);
    gl.uniform1f(u.uTexel, 2.0 / Math.max(64, surfaceData.size));
    gl.uniformMatrix3fv(u.uRot, false, rot);
    gl.uniformMatrix3fv(u.uInvRot, false, invRot);

    gl.uniform1f(u.uBgMode, activeTheme.bgMode === 'diagonal' ? 1.0 : 0.0);
    gl.uniform3fv(u.uBgInner, bgInner);
    gl.uniform3fv(u.uBgMid, bgMid);
    gl.uniform3fv(u.uBgOuter, bgOuter);
    gl.uniform3fv(u.uHaloColor, haloColor);
    gl.uniform1f(u.uHaloStrength, finiteOr(activeTheme.haloStrength, 0.05));

    gl.uniform3fv(u.uIceBase, iceBase);
    gl.uniform3fv(u.uIceMid, iceMid);
    gl.uniform3fv(u.uIceBright, iceBright);
    gl.uniform3fv(u.uDarkRefractTint, darkRefractTint);
    gl.uniform3fv(u.uGrooveShadow, grooveShadow);
    gl.uniform1f(u.uRefractStrength, finiteOr(activeTheme.refractStrength, 1.0));
    gl.uniform1f(u.uBevelShadowStrength, finiteOr(activeTheme.bevelShadowStrength, 0.6));

    // WebGLの+Yは上向き、2Dレンダラーの+Yは下向きなのでY成分を反転して光の向きを統一
    gl.uniform3f(u.uL1, lightRig.l1x, -lightRig.l1y, lightRig.l1z);
    gl.uniform3f(u.uH1, lightRig.h1x, -lightRig.h1y, lightRig.h1z);
    gl.uniform3f(u.uL2, lightRig.l2x, -lightRig.l2y, lightRig.l2z);
    gl.uniform3f(u.uH2, lightRig.h2x, -lightRig.h2y, lightRig.h2z);
    gl.uniform2f(u.uEnvKey, lightRig.envKeyX, -lightRig.envKeyY);
    gl.uniform2f(u.uEnvFill, lightRig.envFillX, -lightRig.envFillY);
    gl.uniform1f(u.uEnvShift, lightRig.envShift);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return !gl.isContextLost();
  }

  renderToCanvas(targetCanvas, surfaceData, theme) {
    if (!targetCanvas) return false;
    const cw = Math.max(1, targetCanvas.width || 520);
    const ch = Math.max(1, targetCanvas.height || 520);
    const renderSize = clamp(Math.max(cw, ch), 256, 720);
    if (!this.drawInternal(renderSize, surfaceData, theme)) {
      return false;
    }
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return false;
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.glCanvas, 0, 0, cw, ch);
    return true;
  }

  captureThumbnail(surfaceData, theme) {
    if (!this.drawInternal(280, surfaceData, theme)) {
      return null;
    }
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 280;
    thumbCanvas.height = 280;
    const tCtx = thumbCanvas.getContext('2d');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(this.glCanvas, 0, 0, 280, 280);
    return thumbCanvas.toDataURL('image/jpeg', 0.84);
  }

  exportHighResPngBlob(surfaceData, theme, requestedSize = 1400, poseSnapshot = null) {
    if (!this.ensureContext()) {
      return Promise.reject(new Error('3D描画コンテキストを初期化できませんでした'));
    }
    const prevW = this.glCanvas.width;
    const prevH = this.glCanvas.height;
    const safeSize = computeSafeExportSize(requestedSize, this.getDeviceLimits());

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = safeSize;
    exportCanvas.height = safeSize;
    const cleanup = () => {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    };

    try {
      const ok = this.drawInternal(safeSize, surfaceData, theme, poseSnapshot);
      if (!ok) {
        throw new Error('3Dフレームの描画に失敗しました');
      }
      const eCtx = exportCanvas.getContext('2d');
      eCtx.drawImage(this.glCanvas, 0, 0, safeSize, safeSize);
    } catch (err) {
      cleanup();
      return Promise.reject(err);
    } finally {
      if (this.glCanvas && (this.glCanvas.width !== prevW || this.glCanvas.height !== prevH)) {
        this.glCanvas.width = prevW;
        this.glCanvas.height = prevH;
      }
    }

    return new Promise((resolve, reject) => {
      if (typeof exportCanvas.toBlob === 'function') {
        exportCanvas.toBlob((blob) => {
          cleanup();
          if (blob) {
            resolve({ blob, size: safeSize });
          } else {
            reject(new Error('PNGデータの生成に失敗しました'));
          }
        }, 'image/png');
        return;
      }
      try {
        const dataUrl = exportCanvas.toDataURL('image/png');
        cleanup();
        resolve({ dataUrl, size: safeSize });
      } catch (err) {
        cleanup();
        reject(err);
      }
    });
  }
}
