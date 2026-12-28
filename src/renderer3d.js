import { BACKDROP_THEMES } from './presets.js?v=20261228-42';
import { computeLightRig, MAX_LIGHT_ELEVATION } from './renderer.js?v=20261228-42';
import {
  BAKE_SURFACE_FRAGMENT_SHADER_SRC,
  FRAGMENT_SHADER_2D_SRC,
  compute2DGpuQualityConfig,
  STILL_2D_GPU_QUALITY_CONFIG,
} from './gpu-shaders.js?v=20261228-42';

export { compute2DGpuQualityConfig, STILL_2D_GPU_QUALITY_CONFIG };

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

uniform float uHalfThick;
uniform float uBaseRatio;
uniform float uTerraceStrength;
uniform float uBevelK;
uniform float uMarchSteps;
uniform float uActiveRadius;
uniform float uAirDistScale;

const float MASK_CUT = 0.34;
const float XY_SCALE = 0.14;
const float TERRACE_FREQ = 25.13274; // 4段の底面テラス（4 * 2π）
const float MIN_HALF_THICK = 0.012;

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
    float haloBase = 1.0 - dist * 0.85;
    if (haloBase > 0.0) {
      float halo = pow(haloBase, 2.2) * uHaloStrength;
      col = min(vec3(1.0), col + uHaloColor * halo);
    }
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

vec4 sampleSurface4(vec2 xy) {
  if (abs(xy.x) > 1.0 || abs(xy.y) > 1.0) {
    return vec4(0.0);
  }
  vec2 uv = xy * 0.5 + 0.5;
  return texture2D(uSurfaceTex, uv);
}

vec3 sampleSurface(vec2 xy) {
  return sampleSurface4(xy).rgb;
}

float sMax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return max(a, b) + h * h * k * 0.25;
}

float evalHalfHeight(vec3 surf) {
  float rim = smoothstep(0.28, 0.64, surf.g);
  float baseThick = mix(uBaseRatio * 0.86, uBaseRatio, rim);
  float rawH = clamp((surf.r - 0.08) / 0.92, 0.0, 1.0);
  float sculptedH = rawH * mix(0.80, 1.0, rawH);
  // 結晶の底面テラス（分子層の段差）を滑らかで微分可能な波形で付与
  float terracedH = sculptedH - (sin(sculptedH * TERRACE_FREQ) / TERRACE_FREQ) * uTerraceStrength;
  float relief = clamp(terracedH, 0.0, 1.0) * (1.0 - uBaseRatio) * rim;
  return uHalfThick * (baseThick + relief);
}

float evalSlabSdf(vec3 p, out vec3 surf, out float halfH, out float sideWeight, out float airDistNorm) {
  vec4 raw = sampleSurface4(p.xy);
  surf = raw.rgb;
  airDistNorm = raw.a;
  halfH = evalHalfHeight(surf);
  float dXY = (MASK_CUT - surf.g) * XY_SCALE;
  float dZ = abs(p.z) - halfH;
  sideWeight = 0.5 + 0.5 * clamp((dXY - dZ) / uBevelK, -1.0, 1.0);
  return sMax(dXY, dZ, uBevelK);
}

vec3 computeLocalNormal(
  vec3 hitP,
  float halfHHit,
  float sideWeight,
  out float cavity,
  out float ridge
) {
  float stepFine = uTexel * 1.18;
  float stepMed = uTexel * 2.65;

  vec3 sL = sampleSurface(hitP.xy - vec2(stepFine, 0.0));
  vec3 sR = sampleSurface(hitP.xy + vec2(stepFine, 0.0));
  vec3 sD = sampleSurface(hitP.xy - vec2(0.0, stepFine));
  vec3 sU = sampleSurface(hitP.xy + vec2(0.0, stepFine));

  vec3 mL = sampleSurface(hitP.xy - vec2(stepMed, 0.0));
  vec3 mR = sampleSurface(hitP.xy + vec2(stepMed, 0.0));
  vec3 mD = sampleSurface(hitP.xy - vec2(0.0, stepMed));
  vec3 mU = sampleSurface(hitP.xy + vec2(0.0, stepMed));

  float hL = evalHalfHeight(sL);
  float hR = evalHalfHeight(sR);
  float hD = evalHalfHeight(sD);
  float hU = evalHalfHeight(sU);

  float mhL = evalHalfHeight(mL);
  float mhR = evalHalfHeight(mR);
  float mhD = evalHalfHeight(mD);
  float mhU = evalHalfHeight(mU);

  float inv2Fine = 0.5 / stepFine;
  float inv2Med = 0.5 / stepMed;
  float dhdx = ((hR - hL) * inv2Fine) * 0.66 + ((mhR - mhL) * inv2Med) * 0.34;
  float dhdy = ((hU - hD) * inv2Fine) * 0.66 + ((mhU - mhD) * inv2Med) * 0.34;

  float avgFine = 0.25 * (hL + hR + hD + hU);
  float avgMed = 0.25 * (mhL + mhR + mhD + mhU);
  float lap = (halfHHit - avgFine) * 0.58 + (halfHHit - avgMed) * 0.42;
  float normScale = 1.0 / max(MIN_HALF_THICK, uHalfThick);
  float faceWeight = 1.0 - sideWeight;
  cavity = clamp(-lap * normScale * 7.8, 0.0, 1.0) * faceWeight;
  ridge = clamp(lap * normScale * 8.6, 0.0, 1.0) * faceWeight;

  float dmdx = ((sR.g - sL.g) * inv2Fine) * 0.55 + ((mR.g - mL.g) * inv2Med) * 0.45;
  float dmdy = ((sU.g - sD.g) * inv2Fine) * 0.55 + ((mU.g - mD.g) * inv2Med) * 0.45;

  float smoothSignZ = clamp(hitP.z / 0.0025, -1.0, 1.0);
  vec3 faceRaw = vec3(-dhdx * 8.4, -dhdy * 8.4, smoothSignZ);
  float faceLen = length(faceRaw);
  vec3 nFace = faceLen > 1e-4 ? (faceRaw / faceLen) : vec3(0.0, 0.0, hitP.z >= 0.0 ? 1.0 : -1.0);

  vec2 sideXY = vec2(-dmdx, -dmdy);
  float sideLen = length(sideXY);
  vec3 nSide = sideLen > 1e-4 ? vec3(sideXY / sideLen, 0.0) : nFace;

  vec3 blended = mix(nFace, nSide, sideWeight);
  float bLen = length(blended);
  return bLen > 1e-4 ? (blended / bLen) : nFace;
}

float evalReliefShadow(vec3 hitP, vec3 lLight, float sideWeight) {
  float faceSign = hitP.z >= 0.0 ? 1.0 : -1.0;
  float sameSide = smoothstep(0.04, 0.28, lLight.z * faceSign);
  if (sameSide <= 0.001 || sideWeight >= 0.92) {
    return 0.0;
  }

  float occ = 0.0;
  for (int k = 1; k <= 4; k++) {
    float fk = float(k);
    float dist = fk * fk * 0.0045 + fk * 0.0065;
    vec3 sp = hitP + lLight * dist;
    vec3 ss = sampleSurface(sp.xy);
    if (ss.g <= MASK_CUT) {
      continue;
    }
    float excess = evalHalfHeight(ss) - abs(sp.z);
    if (excess > 0.0) {
      occ = max(occ, clamp(excess / (uHalfThick * 0.24), 0.0, 1.0) * (1.12 - fk * 0.16));
    }
  }
  return clamp(occ, 0.0, 1.0) * sameSide * (1.0 - sideWeight);
}

void main() {
  vec3 bgBase = evalBackdrop(vUv);
  float grain = hashGrain(gl_FragCoord.xy);

  // 自然な3D遠近感を強めつつ、正面視の見かけサイズ(z=0)は維持
  vec3 ro = vec3(0.0, 0.0, 2.16);
  vec3 rd = normalize(vec3(vUv * 1.04, -1.73));

  vec3 lro = uInvRot * ro;
  vec3 lrd = uInvRot * rd;

  float boxXY = clamp(uActiveRadius, 0.12, 1.01);
  float boxZ = uHalfThick + 0.003;
  vec2 boxHit = intersectBox(
    lro,
    lrd,
    vec3(-boxXY, -boxXY, -boxZ),
    vec3(boxXY, boxXY, boxZ)
  );

  if (boxHit.x > boxHit.y || boxHit.y < 0.0) {
    gl_FragColor = vec4(clamp(bgBase + grain, 0.0, 1.0), 1.0);
    return;
  }

  float tStart = max(0.0, boxHit.x);
  float tEnd = boxHit.y;
  float span = max(0.0001, tEnd - tStart);

  const int MAX_MARCH_STEPS = 144;
  float marchSteps = clamp(uMarchSteps, 40.0, float(MAX_MARCH_STEPS));
  float fineDt = max(span / marchSteps, min(uHalfThick * 0.16, 0.005));

  bool hit = false;
  float tPrev = tStart;
  float tCurr = tStart + min(0.5 * fineDt, span * 0.5);
  vec3 surfHit = vec3(0.0);
  float halfHHit = 0.0;
  float sideWeightHit = 0.0;

  for (int i = 0; i < MAX_MARCH_STEPS; i++) {
    if (float(i) >= marchSteps) break;
    vec3 p = lro + lrd * tCurr;
    vec3 s;
    float hh;
    float sw;
    float airNorm;
    float d = evalSlabSdf(p, s, hh, sw, airNorm);
    if (d <= 0.0) {
      hit = true;
      surfHit = s;
      halfHHit = hh;
      sideWeightHit = sw;
      break;
    }
    if (tCurr >= tEnd) break;
    tPrev = tCurr;
    float stepDt = max(fineDt, airNorm * uAirDistScale);
    tCurr = min(tEnd, tCurr + stepDt);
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
    float airm;
    float dm = evalSlabSdf(pm, sm, hhm, swm, airm);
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

  float cavity = 0.0;
  float ridge = 0.0;
  vec3 nLocal = computeLocalNormal(hitP, halfHHit, sideWeightHit, cavity, ridge);
  vec3 N = normalize(uRot * nLocal);
  vec3 V = -rd;
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  float NoV = clamp(dot(N, V), 0.0, 1.0);
  float NoL1 = clamp(dot(N, uL1), 0.0, 1.0);
  float NoL2 = clamp(dot(N, uL2), 0.0, 1.0);
  float NoH1 = clamp(dot(N, uH1), 1e-4, 1.0);
  float NoH2 = clamp(dot(N, uH2), 1e-4, 1.0);
  float spec1 = pow(NoH1, 92.0);
  float sheen1 = pow(NoH1, 16.0);
  float spec2 = pow(NoH2, 42.0);

  vec3 lLight1 = normalize(uInvRot * uL1);
  float reliefShadow = evalReliefShadow(hitP, lLight1, sideWeightHit);

  float localThick = clamp(halfHHit / max(MIN_HALF_THICK, uHalfThick), 0.0, 1.0);
  float slopeMag = clamp(length(nLocal.xy), 0.0, 1.0);
  float faceSlope = slopeMag * (1.0 - sideWeightHit);
  float sideRim = max(sideWeightHit, 1.0 - smoothstep(0.32, 0.72, mVal));
  float edgeFacet = max(faceSlope, sideRim);

  // 透明な氷の奥へ屈折した光線を進め、反対側の面・縁のズレ（3D視差）と通過距離を計算
  vec3 nLocalFace = dot(nLocal, -lrd) < 0.0 ? -nLocal : nLocal;
  vec3 lRefract = refract(lrd, nLocalFace, 1.0 / 1.31);
  float faceCross = (abs(hitP.z) + halfHHit) / max(0.36, abs(lRefract.z));
  float sideCross = uHalfThick * 2.5;
  float travelDist = clamp(mix(faceCross, sideCross, sideWeightHit), 0.015, 0.24);

  vec3 backP = hitP + lRefract * travelDist;
  vec3 backSurf = sampleSurface(backP.xy);
  float backStep = uTexel * 2.2;
  vec3 backSurfX = sampleSurface(backP.xy + vec2(backStep, 0.0));
  vec3 backSurfY = sampleSurface(backP.xy + vec2(0.0, backStep));
  vec2 backGradH = vec2(backSurfX.r - backSurf.r, backSurfY.r - backSurf.r);
  vec2 backGradM = vec2(backSurfX.g - backSurf.g, backSurfY.g - backSurf.g);
  float backSlope = clamp(length(backGradH) * 5.8, 0.0, 1.0) * backSurf.g;
  float backEdge = clamp(length(backGradM) * 3.4, 0.0, 1.0);
  float internalFacet = clamp(
    max(abs(backSurf.r - hVal) * 2.35 * backSurf.g, backSlope * 0.85),
    0.0,
    1.0
  );
  float backRimGlint = backEdge * (0.45 + 0.55 * (1.0 - NoV));

  // 前面＋裏面の二重屈折とプリズム色分散（氷の屈折率 n=1.31 ベース）
  vec3 backBendWorld = uRot * vec3(backGradH * 0.9 + backGradM * 0.45, 0.0);
  vec2 backBend = clamp(backBendWorld.xy * 0.14, vec2(-0.04), vec2(0.04));
  vec2 refractShift =
    N.xy * (0.088 * uRefractStrength) * (0.42 + 0.58 * localThick) +
    backBend * (0.65 + 0.35 * uRefractStrength);
  vec3 refractedBg;
  refractedBg.r = evalBackdrop(clamp(vUv - refractShift * 1.09, vec2(-1.0), vec2(1.0))).r;
  refractedBg.g = evalBackdrop(clamp(vUv - refractShift, vec2(-1.0), vec2(1.0))).g;
  refractedBg.b = evalBackdrop(clamp(vUv - refractShift * 0.91, vec2(-1.0), vec2(1.0))).b;

  // ビール・ランバート則による氷の厚み吸収（厚い中心や角板ほど澄んだ氷青の奥行きが出る）
  float optDepth = clamp(travelDist * (1.45 + 1.15 * backSurf.g) * (0.95 + 3.8 * uHalfThick), 0.0, 0.48);
  vec3 absorption = exp(-optDepth * vec3(1.18, 0.52, 0.14) * (1.0 - 0.38 * uBgMode));
  vec3 iceCol = refractedBg * absorption;

  // 切子面の屈折影＋高い稜線が低い溝へ落とす3Dセルフシャドウ
  float shadowMask =
    smoothstep(0.12, 0.80, edgeFacet) *
    (1.0 - NoL1 * 0.72) *
    (1.0 - 0.32 * sideWeightHit * NoV);
  float shadowMix = clamp(
    (shadowMask * uBevelShadowStrength + reliefShadow * 0.46) * (0.74 + 0.34 * uBgMode),
    0.0,
    0.88
  );
  iceCol = mix(iceCol, uDarkRefractTint, shadowMix);

  // 内部の繊細な溝・凹みAO・年輪陰影（垂直側面には不要な筋を出さない）
  float groove = clamp(
    faceSlope * (1.0 - localThick * 0.32) * (0.28 + 0.46 * freshVal) + cavity * 0.82,
    0.0,
    1.0
  );
  iceCol = mix(iceCol, uGrooveShadow, groove * 0.32);

  // 氷本体の透明な青白ボディ（厚い結晶・奥行き方向ほど立体的な氷の量感が出る）
  float bodyOpacity = clamp(
    0.08 + localThick * 0.14 + optDepth * 0.24 + edgeFacet * 0.22 + (1.0 - NoV) * 0.20 - ageClear * 0.06,
    0.06,
    0.68
  );
  vec3 bodyTint = mix(
    uIceBase,
    uIceMid,
    clamp(0.30 + NoL1 * 0.44 + internalFacet * 0.38 + backRimGlint * 0.24, 0.0, 1.0)
  );
  iceCol = mix(iceCol, bodyTint, bodyOpacity);

  // フレネル反射＋スタジオ環境映り込み
  float fresnel = 0.03 + 0.97 * pow(max(1.0 - NoV, 1e-4), 3.6);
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

  iceCol = mix(iceCol, envColor, clamp(fresnel * (0.64 - 0.14 * uBgMode), 0.0, 0.78));

  // 側面エッジ・稜線クレスト・裏面透過プリズムのきらめき
  float litMask = 1.0 - reliefShadow * 0.65;
  float sideGlow = sideRim * (0.24 + 0.58 * NoL1 + 0.36 * NoL2);
  float facetRim = smoothstep(0.32, 0.90, edgeFacet) * (0.30 * NoL1 + 0.18 * NoL2) * litMask;
  float crestGlow = ridge * (0.20 + 0.52 * NoL1 + 0.28 * NoL2) * litMask;
  float backSparkle = (internalFacet * 0.26 + backRimGlint * 0.30) * (0.45 + 0.55 * NoL2);
  vec3 highlight =
    uIceBright * (spec1 * 1.22 * litMask + sheen1 * 0.24 + sideGlow * 0.50 + crestGlow * 0.36 + backSparkle * 0.52) +
    uIceMid * (spec2 * 0.58 + facetRim * 0.46 + backRimGlint * 0.22);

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

export function computeCrystal3DProfile(temperature = -14.5, humidity = 76) {
  const t = clamp(finiteOr(temperature, -14.5), -26, 0);
  const h = clamp(finiteOr(humidity, 76), 25, 100);

  const dryness = clamp((92 - h) / 60, 0, 1);
  const warmPlate = clamp((t + 6.5) / 5.0, 0, 1);
  const coldPlate = clamp((-18.0 - t) / 5.5, 0, 1);
  const needleBand = Math.exp(-Math.pow((t + 7.5) / 2.6, 2));

  const halfThick = clamp(
    0.026 + dryness * 0.018 + warmPlate * 0.008 + coldPlate * 0.011 + needleBand * 0.006,
    0.025,
    0.055
  );
  const plateFactor = clamp(dryness * 0.55 + warmPlate * 0.35 + coldPlate * 0.45, 0, 1);
  const baseRatio = clamp(0.24 + plateFactor * 0.14, 0.22, 0.4);
  const terraceStrength = clamp(0.1 + plateFactor * 0.22, 0.1, 0.32);
  const bevelK = clamp(halfThick * 0.115, 0.003, 0.0065);

  return {
    halfThick,
    baseRatio,
    terraceStrength,
    bevelK,
  };
}

export function computeSafeExportSize(requestedSize = 1400, limits = {}) {
  const req = Math.max(256, Math.floor(finiteOr(requestedSize, 1400)));
  const maxTex = finiteOr(limits.maxTextureSize, 4096);
  const maxVp = finiteOr(limits.maxViewportDim, 4096);
  const maxRb = finiteOr(limits.maxRenderbufferSize, 4096);
  const cap = Math.max(256, Math.min(2048, maxTex, maxVp, maxRb));
  return Math.min(req, Math.floor(cap));
}

const QUALITY_3D_CONFIGS = Object.freeze([
  Object.freeze({ maxRenderSize: 720, marchSteps: 144, smoothingQuality: 'high' }),
  Object.freeze({ maxRenderSize: 480, marchSteps: 84, smoothingQuality: 'medium' }),
  Object.freeze({ maxRenderSize: 360, marchSteps: 56, smoothingQuality: 'low' }),
]);

export const STILL_3D_QUALITY_CONFIG = Object.freeze({
  maxRenderSize: 1024,
  marchSteps: 144,
  smoothingQuality: 'high',
});

export function compute3DQualityConfig(tier = 0) {
  const safeTier = clamp(Math.round(finiteOr(tier, 0)), 0, QUALITY_3D_CONFIGS.length - 1);
  return { ...QUALITY_3D_CONFIGS[safeTier] };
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

function linkProgram(gl, vsSrc, fsSrc, uniformNames) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const uniforms = {};
  for (const name of uniformNames) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return {
    program,
    posAttrib: gl.getAttribLocation(program, 'aPos'),
    uniforms,
  };
}

const UNIFORMS_3D = [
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
  'uHalfThick',
  'uBaseRatio',
  'uTerraceStrength',
  'uBevelK',
  'uMarchSteps',
  'uActiveRadius',
  'uAirDistScale',
];

const UNIFORMS_2D = [
  'uHexTex',
  'uInvHexTexSize',
  'uMaxCoord',
  'uSpanHex',
  'uActiveHexR',
  'uInvHaloHex',
  'uCosC',
  'uSinC',
  'uShadowOffset',
  'uBgMode',
  'uBgInner',
  'uBgMid',
  'uBgOuter',
  'uHaloColor',
  'uHaloStrength',
  'uVaporTint',
  'uIceBase',
  'uIceMid',
  'uIceBright',
  'uDarkRefractTint',
  'uGrooveShadow',
  'uGlassBaseOpacity',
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

const UNIFORMS_BAKE = [
  'uHexTex',
  'uInvHexTexSize',
  'uMaxCoord',
  'uSpanHex',
  'uActiveHexR',
  'uMaxFrozenRadius',
];

export class SnowCrystalRenderer3D {
  constructor({ onContextLost, onContextRestored, canvas = null } = {}) {
    this.onContextLost = typeof onContextLost === 'function' ? onContextLost : null;
    this.onContextRestored = typeof onContextRestored === 'function' ? onContextRestored : null;
    this.displayCanvas = canvas || null;
    this.isDirectCanvas = Boolean(this.displayCanvas);
    this.glCanvas = null;
    this.gl = null;
    this.program = null;
    this.program2d = null;
    this.programBake = null;
    this.quadBuffer = null;
    this.surfaceTex = null;
    this.hexTex = null;
    this.surfaceFbo = null;
    this.surfaceFboTex = null;
    this.posAttrib = -1;
    this.posAttrib2d = -1;
    this.posAttribBake = -1;
    this.uniforms = null;
    this.uniforms2d = null;
    this.uniformsBake = null;
    this.uploadedVersion = -1;
    this.uploadedSize = 0;
    this.uploadedHexVersion = -1;
    this.uploadedHexTexSize = 0;
    this.bakedSurfaceSize = 0;
    this.bakedSurfaceVersion = -1;
    this.fboSupported = true;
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
      this.uploadedHexVersion = -1;
      this.bakedSurfaceVersion = -1;
      if (this.onContextLost) {
        this.onContextLost();
      }
    };

    this.boundContextRestored = () => {
      this.isContextLost = false;
      this.disposeGlResources();
      if (this.onContextRestored) {
        this.onContextRestored();
      }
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
      this.glCanvas = this.displayCanvas || document.createElement('canvas');
      if (!this.displayCanvas) {
        this.glCanvas.width = 520;
        this.glCanvas.height = 520;
      }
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

    const prog3d = linkProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC, UNIFORMS_3D);
    if (!prog3d) {
      return false;
    }
    const prog2d = linkProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_2D_SRC, UNIFORMS_2D);
    const progBake = linkProgram(gl, VERTEX_SHADER_SRC, BAKE_SURFACE_FRAGMENT_SHADER_SRC, UNIFORMS_BAKE);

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

    const hexTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, hexTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this.gl = gl;
    this.program = prog3d.program;
    this.posAttrib = prog3d.posAttrib;
    this.uniforms = prog3d.uniforms;
    this.program2d = prog2d ? prog2d.program : null;
    this.posAttrib2d = prog2d ? prog2d.posAttrib : -1;
    this.uniforms2d = prog2d ? prog2d.uniforms : null;
    this.programBake = progBake ? progBake.program : null;
    this.posAttribBake = progBake ? progBake.posAttrib : -1;
    this.uniformsBake = progBake ? progBake.uniforms : null;
    this.quadBuffer = quadBuffer;
    this.surfaceTex = surfaceTex;
    this.hexTex = hexTex;
    this.surfaceFbo = null;
    this.surfaceFboTex = null;
    this.uploadedVersion = -1;
    this.uploadedSize = 0;
    this.uploadedHexVersion = -1;
    this.uploadedHexTexSize = 0;
    this.bakedSurfaceSize = 0;
    this.bakedSurfaceVersion = -1;
    this.fboSupported = Boolean(this.programBake);
    this.isContextLost = false;
    return true;
  }

  supports2DGpu() {
    return Boolean(this.ensureContext() && this.program2d && this.hexTex);
  }

  supportsHexBake() {
    return Boolean(this.ensureContext() && this.fboSupported && this.programBake && this.hexTex);
  }

  disposeGlResources() {
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (this.surfaceTex) gl.deleteTexture(this.surfaceTex);
      if (this.hexTex) gl.deleteTexture(this.hexTex);
      if (this.surfaceFboTex) gl.deleteTexture(this.surfaceFboTex);
      if (this.surfaceFbo) gl.deleteFramebuffer(this.surfaceFbo);
      if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
      if (this.program) gl.deleteProgram(this.program);
      if (this.program2d) gl.deleteProgram(this.program2d);
      if (this.programBake) gl.deleteProgram(this.programBake);
    }
    this.surfaceTex = null;
    this.hexTex = null;
    this.surfaceFboTex = null;
    this.surfaceFbo = null;
    this.quadBuffer = null;
    this.program = null;
    this.program2d = null;
    this.programBake = null;
    this.posAttrib = -1;
    this.posAttrib2d = -1;
    this.posAttribBake = -1;
    this.uniforms = null;
    this.uniforms2d = null;
    this.uniformsBake = null;
    this.uploadedVersion = -1;
    this.uploadedSize = 0;
    this.uploadedHexVersion = -1;
    this.uploadedHexTexSize = 0;
    this.bakedSurfaceSize = 0;
    this.bakedSurfaceVersion = -1;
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

  uploadHexTexture(hexData) {
    const gl = this.gl;
    if (!gl || !this.hexTex || !hexData || !hexData.data) return false;
    const { data, texSize, stride, version } = hexData;
    if (version === this.uploadedHexVersion && texSize === this.uploadedHexTexSize) {
      return true;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hexTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

    if (texSize === this.uploadedHexTexSize && stride > 0 && stride <= texSize) {
      const subView = data.subarray(0, texSize * stride * 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texSize, stride, gl.RGBA, gl.UNSIGNED_BYTE, subView);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, texSize, texSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.uploadedHexTexSize = texSize;
    }
    this.uploadedHexVersion = version;
    return true;
  }

  ensureSurfaceFbo(bakeSize) {
    const gl = this.gl;
    if (!gl || !this.fboSupported || !this.programBake) return false;
    if (this.surfaceFbo && this.surfaceFboTex && this.bakedSurfaceSize === bakeSize) {
      return true;
    }

    if (!this.surfaceFbo) {
      this.surfaceFbo = gl.createFramebuffer();
    }
    if (!this.surfaceFboTex) {
      this.surfaceFboTex = gl.createTexture();
    }
    if (!this.surfaceFbo || !this.surfaceFboTex) {
      this.fboSupported = false;
      return false;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.surfaceFboTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, bakeSize, bakeSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.surfaceFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.surfaceFboTex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(this.surfaceFbo);
      gl.deleteTexture(this.surfaceFboTex);
      this.surfaceFbo = null;
      this.surfaceFboTex = null;
      this.bakedSurfaceSize = 0;
      this.fboSupported = false;
      return false;
    }

    this.bakedSurfaceSize = bakeSize;
    this.bakedSurfaceVersion = -1;
    return true;
  }

  bindQuadAndTexture(program, posAttrib, texture) {
    const gl = this.gl;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(posAttrib);
    gl.vertexAttribPointer(posAttrib, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  applyThemeAndLightUniforms(u, activeTheme, lightRig, ySign) {
    const gl = this.gl;
    gl.uniform1f(u.uBgMode, activeTheme.bgMode === 'diagonal' ? 1.0 : 0.0);
    gl.uniform3fv(u.uBgInner, hexToRgb01(activeTheme.bgInner));
    gl.uniform3fv(u.uBgMid, hexToRgb01(activeTheme.bgMid || activeTheme.bgOuter));
    gl.uniform3fv(u.uBgOuter, hexToRgb01(activeTheme.bgOuter));
    gl.uniform3fv(u.uHaloColor, rgb255To01(activeTheme.haloColor));
    gl.uniform1f(u.uHaloStrength, finiteOr(activeTheme.haloStrength, 0.05));

    gl.uniform3fv(u.uIceBase, rgb255To01(activeTheme.iceBase));
    gl.uniform3fv(u.uIceMid, rgb255To01(activeTheme.iceMid));
    gl.uniform3fv(u.uIceBright, rgb255To01(activeTheme.iceBright));
    gl.uniform3fv(u.uDarkRefractTint, rgb255To01(activeTheme.darkRefractTint || [5, 14, 48]));
    gl.uniform3fv(u.uGrooveShadow, rgb255To01(activeTheme.grooveShadow));
    gl.uniform1f(u.uRefractStrength, finiteOr(activeTheme.refractStrength, 1.0));
    gl.uniform1f(u.uBevelShadowStrength, finiteOr(activeTheme.bevelShadowStrength, 0.6));

    // 3D(ySign=-1)はWebGLの+Y上向きへ反転、2D(ySign=+1)はCPU版と同じ+Y下向き座標系を維持
    gl.uniform3f(u.uL1, lightRig.l1x, ySign * lightRig.l1y, lightRig.l1z);
    gl.uniform3f(u.uH1, lightRig.h1x, ySign * lightRig.h1y, lightRig.h1z);
    gl.uniform3f(u.uL2, lightRig.l2x, ySign * lightRig.l2y, lightRig.l2z);
    gl.uniform3f(u.uH2, lightRig.h2x, ySign * lightRig.h2y, lightRig.h2z);
    gl.uniform2f(u.uEnvKey, lightRig.envKeyX, ySign * lightRig.envKeyY);
    gl.uniform2f(u.uEnvFill, lightRig.envFillX, ySign * lightRig.envFillY);
    gl.uniform1f(u.uEnvShift, lightRig.envShift);
  }

  prepareGlCanvasSize(requestedSize) {
    const safeSize = computeSafeExportSize(requestedSize, this.getDeviceLimits());
    if (this.glCanvas.width !== safeSize || this.glCanvas.height !== safeSize) {
      this.glCanvas.width = safeSize;
      this.glCanvas.height = safeSize;
    }
    return safeSize;
  }

  presentToCanvas(targetCanvas, cw, ch, smoothingQuality = 'high') {
    if (this.isDirectCanvas && this.glCanvas === this.displayCanvas) {
      return true;
    }
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return false;
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = smoothingQuality;
    ctx.drawImage(this.glCanvas, 0, 0, cw, ch);
    return true;
  }

  captureGlThumbnail(drawFn) {
    const thumbRenderSize =
      this.isDirectCanvas && this.glCanvas && this.glCanvas.width >= 280
        ? this.glCanvas.width
        : 280;
    if (!drawFn(thumbRenderSize)) {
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

  exportGlCanvasAsPngBlob(requestedSize, drawFn, frameErrorMessage) {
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
      if (!drawFn(safeSize)) {
        throw new Error(frameErrorMessage);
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
        const shouldRedrawPreview =
          this.isDirectCanvas &&
          this.glCanvas === this.displayCanvas &&
          prevW > 0 &&
          prevH > 0 &&
          this.gl &&
          !this.gl.isContextLost();
        if (shouldRedrawPreview) {
          drawFn(prevW);
        }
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

  bakeSurfaceFromHex(hexData, requestedBakeSize = 512) {
    if (!this.ensureContext() || !this.fboSupported || !this.programBake) return null;
    const limits = this.getDeviceLimits();
    const maxTex = Math.min(limits.maxTextureSize || 4096, limits.maxViewportDim || 4096);
    const bakeSize = requestedBakeSize >= 1024 && maxTex >= 1024 ? 1024 : 512;

    if (!this.uploadHexTexture(hexData)) return null;
    if (!this.ensureSurfaceFbo(bakeSize)) return null;

    if (this.bakedSurfaceVersion !== hexData.version) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.surfaceFbo);
      gl.viewport(0, 0, bakeSize, bakeSize);
      this.bindQuadAndTexture(this.programBake, this.posAttribBake, this.hexTex);

      const u = this.uniformsBake;
      gl.uniform1i(u.uHexTex, 0);
      gl.uniform1f(u.uInvHexTexSize, 1.0 / hexData.texSize);
      gl.uniform1f(u.uMaxCoord, Math.max(1, hexData.stride - 1));
      gl.uniform1f(u.uSpanHex, hexData.spanHex);
      gl.uniform1f(u.uActiveHexR, hexData.activeHexR);
      gl.uniform1f(u.uMaxFrozenRadius, hexData.maxFrozenRadius);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (gl.isContextLost()) return null;
      this.bakedSurfaceVersion = hexData.version;
    }

    return {
      bakedTex: this.surfaceFboTex,
      size: bakeSize,
      version: hexData.version,
      temperature: hexData.temperature,
      humidity: hexData.humidity,
      activeRadius: hexData.activeRadius,
      airDistScale: hexData.airDistScale,
    };
  }

  drawInternal(size, surfaceData, theme, poseSnapshot = null, renderOpts = null) {
    if (!this.ensureContext()) return false;
    const gl = this.gl;
    const safeSize = this.prepareGlCanvasSize(size);

    const activeSurfaceTex = surfaceData?.bakedTex || this.surfaceTex;
    if (!surfaceData?.bakedTex && !this.uploadSurfaceTexture(surfaceData)) {
      return false;
    }

    const activeTheme = theme || BACKDROP_THEMES[0];
    const quat = poseSnapshot?.quat || this.quat;
    const lightAzimuth = finiteOr(poseSnapshot?.lightAzimuth, this.lightAzimuth);
    const lightElevation = finiteOr(poseSnapshot?.lightElevation, this.lightElevation);

    const rot = quatToMat3(quat);
    const invRot = mat3Transpose(rot);
    const lightRig = computeLightRig(lightAzimuth, lightElevation);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, safeSize, safeSize);
    this.bindQuadAndTexture(this.program, this.posAttrib, activeSurfaceTex);

    const u = this.uniforms;
    gl.uniform1i(u.uSurfaceTex, 0);
    gl.uniform1f(u.uTexel, 2.0 / clamp(surfaceData.size, 64, 520));
    gl.uniformMatrix3fv(u.uRot, false, rot);
    gl.uniformMatrix3fv(u.uInvRot, false, invRot);
    this.applyThemeAndLightUniforms(u, activeTheme, lightRig, -1);

    const profile = computeCrystal3DProfile(surfaceData.temperature, surfaceData.humidity);
    const marchSteps = clamp(Math.round(finiteOr(renderOpts?.marchSteps, 144)), 40, 144);
    const activeRadius = clamp(finiteOr(surfaceData.activeRadius, 1.01), 0.12, 1.01);
    const airDistScale = Math.max(0, finiteOr(surfaceData.airDistScale, 0));
    gl.uniform1f(u.uHalfThick, profile.halfThick);
    gl.uniform1f(u.uBaseRatio, profile.baseRatio);
    gl.uniform1f(u.uTerraceStrength, profile.terraceStrength);
    gl.uniform1f(u.uBevelK, profile.bevelK);
    gl.uniform1f(u.uMarchSteps, marchSteps);
    gl.uniform1f(u.uActiveRadius, activeRadius);
    gl.uniform1f(u.uAirDistScale, airDistScale);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return !gl.isContextLost();
  }

  renderToCanvas(targetCanvas, surfaceData, theme, renderOpts = null) {
    if (!targetCanvas) return false;
    const cw = Math.max(1, targetCanvas.width || 520);
    const ch = Math.max(1, targetCanvas.height || 520);
    const maxRenderSize = clamp(Math.round(finiteOr(renderOpts?.maxRenderSize, 720)), 256, 1024);
    const renderSize = clamp(Math.max(cw, ch), 256, maxRenderSize);
    if (!this.drawInternal(renderSize, surfaceData, theme, null, renderOpts)) {
      return false;
    }
    return this.presentToCanvas(targetCanvas, cw, ch, renderOpts?.smoothingQuality || 'high');
  }

  render3DFromHex(targetCanvas, hexData, theme, renderOpts = null) {
    const bakeSize = renderOpts?.preferHighResBake ? 1024 : 512;
    const baked = this.bakeSurfaceFromHex(hexData, bakeSize);
    if (!baked) return false;
    return this.renderToCanvas(targetCanvas, baked, theme, renderOpts);
  }

  drawInternal2D(size, hexData, theme, pose = null) {
    if (!this.ensureContext() || !this.program2d || !this.hexTex) return false;
    const gl = this.gl;
    const safeSize = this.prepareGlCanvasSize(size);
    if (!this.uploadHexTexture(hexData)) return false;

    const activeTheme = theme || BACKDROP_THEMES[0];
    const crystalAngle = finiteOr(pose?.crystalAngle, 0);
    const lightRig = computeLightRig(
      finiteOr(pose?.lightAzimuth, 0),
      finiteOr(pose?.lightElevation, 0)
    );
    const shadowDx520 = lightRig.isDefault ? 4 : -lightRig.l1x * 7.2;
    const shadowDy520 = lightRig.isDefault ? 6 : -lightRig.l1y * 8.6;
    const normScale = 2.0 / 520.0;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, safeSize, safeSize);
    this.bindQuadAndTexture(this.program2d, this.posAttrib2d, this.hexTex);

    const u = this.uniforms2d;
    gl.uniform1i(u.uHexTex, 0);
    gl.uniform1f(u.uInvHexTexSize, 1.0 / hexData.texSize);
    gl.uniform1f(u.uMaxCoord, Math.max(1, hexData.stride - 1));
    gl.uniform1f(u.uSpanHex, hexData.spanHex);
    gl.uniform1f(u.uActiveHexR, hexData.activeHexR);
    gl.uniform1f(u.uInvHaloHex, 1.0 / Math.max(18, hexData.activeHexR));
    gl.uniform1f(u.uCosC, Math.cos(crystalAngle));
    gl.uniform1f(u.uSinC, Math.sin(crystalAngle));
    gl.uniform2f(u.uShadowOffset, shadowDx520 * normScale, shadowDy520 * normScale);
    gl.uniform3fv(u.uVaporTint, rgb255To01(activeTheme.vaporTint));
    gl.uniform1f(u.uGlassBaseOpacity, finiteOr(activeTheme.glassBaseOpacity, 0.08));
    this.applyThemeAndLightUniforms(u, activeTheme, lightRig, 1);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return !gl.isContextLost();
  }

  render2DToCanvas(targetCanvas, hexData, theme, pose = null, renderOpts = null) {
    if (!targetCanvas) return false;
    const cw = Math.max(1, targetCanvas.width || 520);
    const ch = Math.max(1, targetCanvas.height || 520);
    const maxRenderSize = clamp(Math.round(finiteOr(renderOpts?.maxRenderSize, 1024)), 256, 1400);
    const renderSize = clamp(Math.max(cw, ch), 256, maxRenderSize);
    if (!this.drawInternal2D(renderSize, hexData, theme, pose)) {
      return false;
    }
    return this.presentToCanvas(targetCanvas, cw, ch, 'high');
  }

  captureThumbnail2D(hexData, theme, pose = null) {
    return this.captureGlThumbnail((size) => this.drawInternal2D(size, hexData, theme, pose));
  }

  exportHighResPngBlob2D(hexData, theme, requestedSize = 1400, pose = null) {
    if (!this.ensureContext() || !this.program2d) {
      return Promise.reject(new Error('2D GPU描画コンテキストを初期化できませんでした'));
    }
    return this.exportGlCanvasAsPngBlob(
      requestedSize,
      (safeSize) => this.drawInternal2D(safeSize, hexData, theme, pose),
      '2D GPUフレームの描画に失敗しました'
    );
  }

  captureThumbnail(surfaceData, theme) {
    return this.captureGlThumbnail((size) => this.drawInternal(size, surfaceData, theme));
  }

  exportHighResPngBlob(surfaceData, theme, requestedSize = 1400, poseSnapshot = null) {
    if (!this.ensureContext()) {
      return Promise.reject(new Error('3D描画コンテキストを初期化できませんでした'));
    }
    return this.exportGlCanvasAsPngBlob(
      requestedSize,
      (safeSize) => this.drawInternal(safeSize, surfaceData, theme, poseSnapshot),
      '3Dフレームの描画に失敗しました'
    );
  }
}
