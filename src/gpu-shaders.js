/**
 * 2D高精細GPU光学描画と、1/12六角格子データからの3D表面テクスチャGPUベイク用シェーダー定義。
 * WebGL 1.0 / 2.0 共通（floatテクスチャ拡張不要・power-of-two RGBA8 NEARESTテクスチャ前提）。
 */

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

const QUALITY_2D_GPU_CONFIGS = Object.freeze([
  Object.freeze({ maxRenderSize: 1024 }),
  Object.freeze({ maxRenderSize: 768 }),
  Object.freeze({ maxRenderSize: 560 }),
]);

export const STILL_2D_GPU_QUALITY_CONFIG = Object.freeze({
  maxRenderSize: 1200,
});

export function compute2DGpuQualityConfig(tier = 0) {
  const safeTier = clamp(Math.round(finiteOr(tier, 0)), 0, QUALITY_2D_GPU_CONFIGS.length - 1);
  return { ...QUALITY_2D_GPU_CONFIGS[safeTier] };
}

const HEX_SAMPLING_GLSL = `
uniform sampler2D uHexTex;
uniform float uInvHexTexSize;
uniform float uMaxCoord;

const float TWO_INV_SQRT3 = 1.1547005383792515;
const float HEX_HEIGHT_MIN = -1.0;
const float HEX_HEIGHT_SPAN = 3.0;
const float SURFACE_HEIGHT_SCALE = 1.38;

vec4 fetchHexCell(float q, float r) {
  float x = abs(q);
  float y = abs(r);
  float z = abs(q + r);
  float hi = max(x, max(y, z));
  float lo = min(x, min(y, z));
  float mid = x + y + z - hi - lo;
  if (mid > uMaxCoord || lo > uMaxCoord) {
    return vec4(0.0, 1.0, 0.0, 0.0);
  }
  vec2 uv = (vec2(mid, lo) + 0.5) * uInvHexTexSize;
  return texture2D(uHexTex, uv);
}

float decodeHeight16(vec4 cell) {
  return ((cell.r * 256.0 + cell.g) / 257.0) * HEX_HEIGHT_SPAN + HEX_HEIGHT_MIN;
}

// 戻り値: x=height(0..1.38), y=mask(0..1), z=freshness(0..1), w=air補助(未凍結時はvaporまたはairDist)
vec4 sampleHexSurface(vec2 pHex, out float airMinDist) {
  float rf = TWO_INV_SQRT3 * pHex.y;
  float qf = pHex.x - 0.5 * rf;
  float q0 = floor(qf);
  float r0 = floor(rf);
  float fq = qf - q0;
  float fr = rf - r0;

  vec4 c0;
  vec4 c1;
  vec4 c2;
  float w0;
  float w1;
  float w2;

  if (fq + fr <= 1.0) {
    c0 = fetchHexCell(q0, r0);
    c1 = fetchHexCell(q0 + 1.0, r0);
    c2 = fetchHexCell(q0, r0 + 1.0);
    w0 = 1.0 - fq - fr;
    w1 = fq;
    w2 = fr;
  } else {
    c0 = fetchHexCell(q0 + 1.0, r0 + 1.0);
    c1 = fetchHexCell(q0, r0 + 1.0);
    c2 = fetchHexCell(q0 + 1.0, r0);
    w0 = fq + fr - 1.0;
    w1 = 1.0 - fq;
    w2 = 1.0 - fr;
  }

  float f0 = step(0.5, c0.a);
  float f1 = step(0.5, c1.a);
  float f2 = step(0.5, c2.a);
  float mask = w0 * f0 + w1 * f1 + w2 * f2;

  if (f0 + f1 + f2 < 0.5) {
    airMinDist = min(c0.g, min(c1.g, c2.g));
    float vapor = w0 * c0.r + w1 * c1.r + w2 * c2.r;
    return vec4(0.0, 0.0, 0.0, vapor);
  }

  airMinDist = 0.0;
  if (mask <= 0.05) {
    return vec4(0.0, mask, 0.0, 0.0);
  }

  float invMask = 1.0 / mask;
  float hSum =
    f0 * w0 * decodeHeight16(c0) +
    f1 * w1 * decodeHeight16(c1) +
    f2 * w2 * decodeHeight16(c2);
  float hVal = hSum * invMask * smoothstep(0.16, 0.55, mask);

  float frSum =
    f0 * w0 * c0.b +
    f1 * w1 * c1.b +
    f2 * w2 * c2.b;
  float frVal = frSum * invMask;

  return vec4(hVal, mask, frVal, 0.0);
}
`;

/**
 * 1/12六角格子テクスチャから3Dレイマーチ用RGBA8表面テクスチャをGPU上で直接生成するシェーダー。
 */
export const BAKE_SURFACE_FRAGMENT_SHADER_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

${HEX_SAMPLING_GLSL}

uniform float uSpanHex;
uniform float uActiveHexR;
uniform float uMaxFrozenRadius;

void main() {
  vec2 pHex = vec2(vUv.y, vUv.x) * uSpanHex;
  float distHex = length(pHex);
  if (distHex > uActiveHexR) {
    float safeAir = clamp((distHex - uMaxFrozenRadius - 2.0) / 62.0, 0.0, 1.0);
    gl_FragColor = vec4(0.0, 0.0, 0.0, safeAir);
    return;
  }

  float airMinDist = 0.0;
  vec4 s = sampleHexSurface(pHex, airMinDist);
  if (s.y <= 0.05) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, airMinDist);
    return;
  }

  gl_FragColor = vec4(
    clamp(s.x / SURFACE_HEIGHT_SCALE, 0.0, 1.0),
    clamp(s.y, 0.0, 1.0),
    clamp(s.z, 0.0, 1.0),
    0.0
  );
}
`;

/**
 * 2D高精細GPU光学シェーダー：
 * 1/12六角格子生データから画面実解像度（最大1024px+）で直接ガラス屈折・切子面・プリズム分散を描画する。
 */
export const FRAGMENT_SHADER_2D_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

${HEX_SAMPLING_GLSL}

uniform float uSpanHex;
uniform float uActiveHexR;
uniform float uInvHaloHex;
uniform float uCosC;
uniform float uSinC;
uniform vec2 uShadowOffset;

uniform float uBgMode;
uniform vec3 uBgInner;
uniform vec3 uBgMid;
uniform vec3 uBgOuter;
uniform vec3 uHaloColor;
uniform float uHaloStrength;
uniform vec3 uVaporTint;

uniform vec3 uIceBase;
uniform vec3 uIceMid;
uniform vec3 uIceBright;
uniform vec3 uDarkRefractTint;
uniform vec3 uGrooveShadow;
uniform float uGlassBaseOpacity;
uniform float uRefractStrength;
uniform float uBevelShadowStrength;

uniform vec3 uL1;
uniform vec3 uH1;
uniform vec3 uL2;
uniform vec3 uH2;
uniform vec2 uEnvKey;
uniform vec2 uEnvFill;
uniform float uEnvShift;

const float SAMPLE_STEP_NORM = 2.0 / 520.0;

float hashGrain(vec2 p) {
  float h = fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  return (h - 0.5) * (2.2 / 255.0);
}

vec3 evalBackdrop2D(float nx, float ny) {
  if (uBgMode > 0.5) {
    float rawT = clamp(0.56 + (-nx * 0.32 + ny * 0.88) * 0.56, 0.0, 1.0);
    float t = smoothstep(0.0, 1.0, rawT);
    if (t < 0.48) {
      return mix(uBgInner, uBgMid, t / 0.48);
    }
    return mix(uBgMid, uBgOuter, (t - 0.48) / 0.52);
  }
  float r = min(1.25, length(vec2(nx, ny)));
  return mix(uBgInner, uBgOuter, smoothstep(0.0, 1.15, r));
}

vec2 toRotatedHex(float nx, float ny) {
  float hx0 = -ny * uSpanHex;
  float hy0 = nx * uSpanHex;
  return vec2(hx0 * uCosC + hy0 * uSinC, -hx0 * uSinC + hy0 * uCosC);
}

void main() {
  float nx = vUv.x;
  float ny = -vUv.y;
  float grain = hashGrain(gl_FragCoord.xy);
  vec3 bg = evalBackdrop2D(nx, ny);

  float distHex = length(vec2(nx, ny)) * uSpanHex;
  if (distHex > uActiveHexR) {
    gl_FragColor = vec4(clamp(bg + grain, 0.0, 1.0), 1.0);
    return;
  }

  // 結晶周囲の冷たいハロー
  if (uHaloStrength > 0.0001) {
    float hRatio = 1.0 - distHex * uInvHaloHex;
    if (hRatio > 0.0) {
      bg = min(vec3(1.0), bg + uHaloColor * (hRatio * hRatio * uHaloStrength));
    }
  }

  vec2 pHex = toRotatedHex(nx, ny);
  float airDist = 0.0;
  vec4 sC = sampleHexSurface(pHex, airDist);
  float mask = sC.y;

  // 氷の外側：放射テーマでは水蒸気ミスト、斜光テーマでは薄いガラス透過影を描画
  if (mask <= 0.31) {
    vec3 outCol = bg;
    if (uBgMode < 0.5 && mask <= 0.05) {
      float fade = 1.0 - distHex * uInvHaloHex;
      if (fade > 0.0 && sC.w > 0.62) {
        float mist = smoothstep(0.62, 0.88, sC.w) * fade * fade * 0.06;
        outCol = min(vec3(1.0), outCol + uVaporTint * mist);
      }
    } else if (uBgMode > 0.5) {
      vec2 shadowUv = vec2(nx, ny) - uShadowOffset;
      if (abs(shadowUv.x) <= 1.0 && abs(shadowUv.y) <= 1.0) {
        float dummyAir = 0.0;
        float castMask = sampleHexSurface(toRotatedHex(shadowUv.x, shadowUv.y), dummyAir).y;
        if (castMask > 0.35) {
          float sh = (castMask - 0.35) * 0.22;
          outCol = mix(outCol, uDarkRefractTint, sh);
        }
      }
    }
    gl_FragColor = vec4(clamp(outCol + grain, 0.0, 1.0), 1.0);
    return;
  }

  float alpha = smoothstep(0.31, 0.55, mask);
  if (alpha <= 0.004) {
    gl_FragColor = vec4(clamp(bg + grain, 0.0, 1.0), 1.0);
    return;
  }

  // 画面空間(+x右, +y下)に対応する回転済み六角空間ステップ（解像度に依らず一定の切子面スケール）
  float stepHex = uSpanHex * SAMPLE_STEP_NORM;
  vec2 dX = vec2(uSinC, uCosC) * stepHex;
  vec2 dY = vec2(-uCosC, uSinC) * stepHex;
  float d0 = 0.0;

  vec4 sTL = sampleHexSurface(pHex - dY - dX, d0);
  vec4 sT = sampleHexSurface(pHex - dY, d0);
  vec4 sTR = sampleHexSurface(pHex - dY + dX, d0);
  vec4 sL = sampleHexSurface(pHex - dX, d0);
  vec4 sR = sampleHexSurface(pHex + dX, d0);
  vec4 sBL = sampleHexSurface(pHex + dY - dX, d0);
  vec4 sB = sampleHexSurface(pHex + dY, d0);
  vec4 sBR = sampleHexSurface(pHex + dY + dX, d0);

  float hC = sC.x;
  float hT2 = sampleHexSurface(pHex - dY * 2.0, d0).x;
  float hB2 = sampleHexSurface(pHex + dY * 2.0, d0).x;
  float hL2 = sampleHexSurface(pHex - dX * 2.0, d0).x;
  float hR2 = sampleHexSurface(pHex + dX * 2.0, d0).x;

  float gx = (sTR.x + 2.0 * sR.x + sBR.x - (sTL.x + 2.0 * sL.x + sBL.x)) * 0.25;
  float gy = (sBL.x + 2.0 * sB.x + sBR.x - (sTL.x + 2.0 * sT.x + sTR.x)) * 0.25;
  float lap1 = hC - (sT.x + sB.x + sL.x + sR.x) * 0.25;
  float lap2 = hC - (hT2 + hB2 + hL2 + hR2) * 0.25;
  float ridge = clamp(lap1 * 12.5 + lap2 * 2.2, 0.0, 1.0);
  float groove = clamp(-lap1 * 12.5 - lap2 * 2.2, 0.0, 1.0);

  float mgx = sR.y - sL.y;
  float mgy = sB.y - sT.y;
  float mLen = length(vec2(mgx, mgy));
  float outerRim = clamp(mLen * 1.32, 0.0, 1.0);
  float ex = 0.0;
  float ey = 0.0;
  float litRim = 0.0;
  float shadowRim = 0.0;
  if (mLen > 0.001) {
    float invLen = -1.0 / mLen;
    ex = mgx * invLen;
    ey = mgy * invLen;
    float rimDot1 = ex * uL1.x + ey * uL1.y;
    float rimDot2 = ex * uL2.x + ey * uL2.y;
    litRim = outerRim * clamp(max(0.0, rimDot1) * 1.05 + max(0.0, rimDot2) * 0.56, 0.0, 1.0);
    shadowRim = outerRim * clamp(max(0.0, -rimDot1) * 0.92, 0.0, 1.0);
  }

  vec3 nRaw = vec3(-gx * 8.4, -gy * 8.4, 1.0);
  vec3 N = normalize(nRaw);

  vec2 refXY = vec2(2.0 * N.z * N.x, 2.0 * N.z * N.y);
  float envKeyLo = clamp(0.26 - uEnvShift, 0.06, 0.46);
  float envFillLo = clamp(0.38 + uEnvShift * 0.6, 0.16, 0.58);
  float envKey = smoothstep(envKeyLo, envKeyLo + 0.52, -dot(refXY, uEnvKey));
  float envFill = smoothstep(envFillLo, envFillLo + 0.50, dot(refXY, uEnvFill));

  float diff1 = max(0.0, dot(N, uL1));
  float diff2 = max(0.0, dot(N, uL2));
  float backTilt = clamp(-(N.x * uL1.x + N.y * uL1.y) * 1.55, 0.0, 1.0);

  float nh1 = max(0.0, dot(N, uH1));
  float s1_2 = nh1 * nh1;
  float s1_4 = s1_2 * s1_2;
  float s1_8 = s1_4 * s1_4;
  float s1_16 = s1_8 * s1_8;
  float s1_32 = s1_16 * s1_16;
  float spec1 = s1_32 * s1_32; // nh1^64

  float nh2 = max(0.0, dot(N, uH2));
  float s2_2 = nh2 * nh2;
  float s2_4 = s2_2 * s2_2;
  float s2_8 = s2_4 * s2_4;
  float s2_16 = s2_8 * s2_8;
  float spec2 = s2_16 * s2_16 * s2_4; // nh2^36

  float omz = 1.0 - N.z;
  float rawFresnel = clamp(omz * sqrt(max(0.0, omz)) * 2.35, 0.0, 1.0);
  float dirFactor = clamp(0.18 + diff1 * 0.96 + diff2 * 0.46, 0.18, 1.0);
  float edgeScale = 1.0 - outerRim * (1.0 - dirFactor);

  float fresh = sC.z;
  float clearMask = (1.0 - outerRim) * (1.0 - fresh);
  float ridgeKeep = 1.0 - clearMask * (1.0 - smoothstep(0.15, 0.42, ridge) * 0.90);
  float slopeKeep = 1.0 - clearMask * (1.0 - smoothstep(0.14, 0.44, rawFresnel) * 0.82);
  float grooveKeep = 1.0 - clearMask * (1.0 - smoothstep(0.15, 0.42, groove) * 0.88);
  float specKeep = 0.50 + 0.50 * slopeKeep;

  float fresnel = rawFresnel * edgeScale * slopeKeep;
  float ridgeDir = ridge * edgeScale * ridgeKeep;
  float effGroove = groove * grooveKeep;
  float effBackTilt = backTilt * slopeKeep;
  float effSpec1 = spec1 * specKeep;
  float effSpec2 = spec2 * specKeep;

  bool isDiagonal = uBgMode > 0.5;
  float upperBevelShadow = isDiagonal
    ? clamp(-N.y * slopeKeep * 1.15 + max(0.0, -ey) * outerRim * 1.15, 0.0, 1.0)
    : 0.0;
  float envAtten = isDiagonal ? (1.0 - upperBevelShadow * 0.78) : 1.0;
  float envReflect = clamp(
    rawFresnel * slopeKeep * envAtten * (envKey * 0.88 + envFill * 0.64),
    0.0,
    1.0
  );
  float thickness = clamp((hC - 0.14) / 0.95, 0.0, 1.0);

  // 1. スネル屈折＋微細プリズム色分散
  vec3 bgCol = bg;
  float tiltMag = abs(N.x) + abs(N.y) + outerRim;
  if (tiltMag > 0.025) {
    float refrNorm = (isDiagonal ? (185.0 / 260.0) : (54.0 / 260.0)) * uRefractStrength;
    float refrScale = 0.42 + 0.58 * slopeKeep;
    vec2 rv = vec2(N.x * refrScale + ex * outerRim * 1.15, N.y * refrScale + ey * outerRim * 1.15);
    vec2 dUv = rv * refrNorm;

    vec2 pR = clamp(vec2(nx, ny) - dUv * 0.91, vec2(-1.0), vec2(1.0));
    vec2 pG = clamp(vec2(nx, ny) - dUv, vec2(-1.0), vec2(1.0));
    vec2 pB = clamp(vec2(nx, ny) - dUv * 1.10, vec2(-1.0), vec2(1.0));

    vec3 refrBg = vec3(
      evalBackdrop2D(pR.x, pR.y).r,
      evalBackdrop2D(pG.x, pG.y).g,
      evalBackdrop2D(pB.x, pB.y).b
    );
    float refrMix = clamp(
      alpha * (rawFresnel * slopeKeep * (isDiagonal ? 1.65 : 1.25) + outerRim * 0.96),
      0.0,
      0.98
    );
    bgCol = mix(bgCol, refrBg, refrMix);
  }

  // 凸レンズ状の稜線を通る微かな集光（コースティクス）
  if (ridgeDir > 0.14) {
    float caustic = ridgeDir * (28.0 / 255.0);
    bgCol = min(vec3(1.0), bgCol + vec3(caustic * 0.88, caustic * 0.94, caustic));
  }

  // 2. 切子面の裏側・溝に入る深い瑠璃色の全反射影
  float darkRefract = clamp(
    alpha *
      uBevelShadowStrength *
      (effGroove * 0.92 +
        effBackTilt * 0.68 +
        shadowRim * (isDiagonal ? 0.60 : 0.50) +
        upperBevelShadow * 0.95),
    0.0,
    0.92
  );
  bgCol = mix(bgCol, uDarkRefractTint, darkRefract);

  // 3. ガラス本体の透過と、スタジオ環境反射・純白の宝石エッジ合成
  float fresnelOp = fresnel * (isDiagonal ? 0.34 * envAtten : 0.34);
  float glassOpacity = clamp(
    uGlassBaseOpacity +
      thickness * thickness * 0.012 +
      fresnelOp +
      envReflect * 0.56 +
      outerRim * (isDiagonal ? 0.04 : 0.08) +
      litRim * 0.54 +
      ridgeDir * 0.50 +
      effSpec1 * 0.88 +
      effSpec2 * 0.44,
    0.0,
    0.98
  );

  float midMix = thickness * 0.45;
  vec3 iceCol =
    mix(uIceBase, uIceMid, midMix) +
    vec3(28.0 / 255.0, 32.0 / 255.0, 24.0 / 255.0) * diff1 +
    vec3(14.0 / 255.0, 17.0 / 255.0, 19.0 / 255.0) * diff2 -
    uGrooveShadow * effGroove;

  float iceGlow = clamp(fresnel * 0.52 + envReflect * 0.58 + litRim * 0.62 + outerRim * 0.16, 0.0, 0.95);
  iceCol = mix(iceCol, uIceMid, iceGlow);

  float shine = clamp(
    envReflect * 0.78 +
      fresnel * dirFactor * 0.46 +
      litRim * 0.80 +
      ridgeDir * 0.78 +
      effSpec1 * 1.0 +
      effSpec2 * 0.72,
    0.0,
    0.99
  );
  iceCol = mix(iceCol, uIceBright, shine);

  iceCol = clamp(
    iceCol + vec3((effSpec2 * 12.0 - effSpec1 * 2.0) / 255.0, (effSpec1 * 4.0) / 255.0, (effSpec1 * 12.0) / 255.0),
    0.0,
    1.0
  );

  vec3 finalCol = mix(bgCol, iceCol, alpha * glassOpacity);

  // 4. 点ハイライトの極小きらめき（エッジを曇らせないタイトな解析ブルーム）
  float bloomStr = isDiagonal ? 0.14 : 0.20;
  float tightHalo = (s1_16 * 0.65 + s2_8 * 0.35) * specKeep * alpha;
  float sparkleBoost = clamp(
    (effSpec1 * 0.85 + effSpec2 * 0.45 + litRim * 0.22 + ridgeDir * 0.22 + tightHalo * 0.55) - 0.52,
    0.0,
    1.0
  );
  finalCol = min(vec3(1.0), finalCol + uIceBright * (sparkleBoost * bloomStr * 0.38));

  gl_FragColor = vec4(clamp(finalCol + grain, 0.0, 1.0), 1.0);
}
`;
