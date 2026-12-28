import { BACKDROP_THEMES } from './presets.js?v=20261228-42';

const TWO_INV_SQRT3 = 2 / Math.sqrt(3);
const HIST_BINS = 64;
const DISPLAY_MARGIN_SCALE = 1.07;
const BEVEL_WIDTH_HEX = 3.2;
const AIR_DIST_MAX_HEX = 64;
const AIR_DIST_MARGIN_HEX = 2;
const SQRT3_HALF = Math.sqrt(3) * 0.5;
const BLOOM_STRENGTH_DIAGONAL = 0.14;
const BLOOM_STRENGTH_RADIAL = 0.20;
const QUALITY_TIER_SCALES = Object.freeze([1.0, 0.72, 0.56]);
const QUALITY_SMOOTHING = Object.freeze(['high', 'medium', 'low']);
export const MAX_LIGHT_ELEVATION = 0.55;

/**
 * 端末の縦向き基準で届く傾き差分 (deltaGamma, deltaBeta) を
 * 現在の画面回転角度（0 / 90 / 180 / 270°）に合わせて画面座標の左右・上下へ補正する。
 */
export function mapTiltDeltaToScreen(deltaGamma, deltaBeta, screenAngle = 0) {
  const g = Number.isFinite(deltaGamma) ? deltaGamma : 0;
  const b = Number.isFinite(deltaBeta) ? deltaBeta : 0;
  const rawAngle = Number.isFinite(screenAngle) ? screenAngle : 0;
  const norm = ((Math.round(rawAngle / 90) * 90) % 360 + 360) % 360;
  if (norm === 90) {
    return { screenX: b, screenY: -g };
  }
  if (norm === 180) {
    return { screenX: -g, screenY: -b };
  }
  if (norm === 270) {
    return { screenX: -b, screenY: g };
  }
  return { screenX: g, screenY: b };
}

// 斜光暗視野照明（主光＋反対側の補助リム光）の基準ベクトル
const L1X = -0.58;
const L1Y = -0.68;
const L1Z = 0.45;
const H1_LEN = Math.hypot(L1X, L1Y, L1Z + 1);
const H1X = L1X / H1_LEN;
const H1Y = L1Y / H1_LEN;
const H1Z = (L1Z + 1) / H1_LEN;

const L2X = 0.62;
const L2Y = 0.52;
const L2Z = 0.58;
const H2_LEN = Math.hypot(L2X, L2Y, L2Z + 1);
const H2X = L2X / H2_LEN;
const H2Y = L2Y / H2_LEN;
const H2Z = (L2Z + 1) / H2_LEN;

const DEFAULT_LIGHT_RIG = Object.freeze({
  isDefault: true,
  l1x: L1X,
  l1y: L1Y,
  l1z: L1Z,
  h1x: H1X,
  h1y: H1Y,
  h1z: H1Z,
  l2x: L2X,
  l2y: L2Y,
  l2z: L2Z,
  h2x: H2X,
  h2y: H2Y,
  h2z: H2Z,
  envKeyX: 0.46,
  envKeyY: 0.89,
  envFillX: 0.58,
  envFillY: 0.81,
  envShift: 0,
});

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nextPow2(value) {
  let n = 64;
  const target = Math.max(64, Math.ceil(value));
  while (n < target) {
    n <<= 1;
  }
  return n;
}

function normalizeQualityTier(tier = 0) {
  return clamp(Math.round(finiteOr(tier, 0)), 0, QUALITY_TIER_SCALES.length - 1);
}

function computeAirSkipMetrics(sim) {
  const spanHex = Math.max(1, (sim.radius - 2) * DISPLAY_MARGIN_SCALE);
  const maxSafeAirHex = AIR_DIST_MAX_HEX - AIR_DIST_MARGIN_HEX;
  return {
    spanHex,
    maxSafeAirHex,
    invMaxSafeAirHex: 255 / maxSafeAirHex,
    activeRadius: clamp((sim.maxFrozenRadius + 10) / spanHex, 0.14, 1.01),
    airDistScale: (maxSafeAirHex * SQRT3_HALF * 0.82) / spanHex,
  };
}

function createBufferSlot(size) {
  const offscreen = document.createElement('canvas');
  offscreen.width = size;
  offscreen.height = size;
  const offCtx = offscreen.getContext('2d');
  const bloomW = Math.ceil(size / 4) + 2;
  const bloomH = Math.ceil(size / 4) + 2;
  return {
    size,
    offscreen,
    offCtx,
    imageData: offCtx.createImageData(size, size),
    // 画面空間法線・ブルーム用の再利用バッファ（フレームごとのGC発生を防止）
    heightImg: new Float32Array(size * size),
    maskImg: new Float32Array(size * size),
    freshnessImg: new Float32Array(size * size),
    bloomW,
    bloomH,
    bloomA: new Float32Array(bloomW * bloomH * 3),
    bloomB: new Float32Array(bloomW * bloomH * 3),
    bgCache: null,
    bgCacheThemeId: '',
    pixelMap: null,
    pixelMapRadius: 0,
    surfaceTexData: null,
  };
}

function rotateAndTiltLight(bx, by, bz, cosA, sinA, elevDelta) {
  const rx = bx * cosA - by * sinA;
  const ry = bx * sinA + by * cosA;
  const horiz = Math.hypot(rx, ry);
  const baseLen = Math.hypot(horiz, bz);
  const baseElev = Math.atan2(bz, horiz);
  const nextElev = clamp(baseElev + elevDelta, 0.16, 1.38);
  const nextHoriz = Math.cos(nextElev) * baseLen;
  const nextZ = Math.sin(nextElev) * baseLen;
  const scale = horiz > 1e-6 ? nextHoriz / horiz : 0;
  const x = rx * scale;
  const y = ry * scale;
  const z = nextZ;
  const hLen = Math.hypot(x, y, z + 1);
  return { x, y, z, hx: x / hLen, hy: y / hLen, hz: (z + 1) / hLen };
}

export function computeLightRig(lightAzimuth = 0, lightElevation = 0) {
  const az = Number.isFinite(lightAzimuth) ? lightAzimuth : 0;
  const el = Number.isFinite(lightElevation)
    ? clamp(lightElevation, -MAX_LIGHT_ELEVATION, MAX_LIGHT_ELEVATION)
    : 0;
  if (Math.abs(az) < 1e-6 && Math.abs(el) < 1e-6) {
    return DEFAULT_LIGHT_RIG;
  }

  const cosA = Math.cos(az);
  const sinA = Math.sin(az);
  const l1 = rotateAndTiltLight(L1X, L1Y, L1Z, cosA, sinA, el);
  const l2 = rotateAndTiltLight(L2X, L2Y, L2Z, cosA, sinA, -el * 0.45);
  return {
    isDefault: false,
    l1x: l1.x,
    l1y: l1.y,
    l1z: l1.z,
    h1x: l1.hx,
    h1y: l1.hy,
    h1z: l1.hz,
    l2x: l2.x,
    l2y: l2.y,
    l2z: l2.z,
    h2x: l2.hx,
    h2y: l2.hy,
    h2z: l2.hz,
    envKeyX: 0.46 * cosA - 0.89 * sinA,
    envKeyY: 0.46 * sinA + 0.89 * cosA,
    envFillX: 0.58 * cosA - 0.81 * sinA,
    envFillY: 0.58 * sinA + 0.81 * cosA,
    envShift: el * 0.32,
  };
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

// 8bitグラデーションの縞模様を消す極微細・決定論的フィルムグレイン（±1.1）
function pixelGrain(px, py) {
  let h = Math.imul(px, 374761393) ^ Math.imul(py, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h & 255) / 255 - 0.5) * 2.2;
}

function writeLerpRgb(data, ptr, fromRgb, toRgb, t, grain = 0) {
  data[ptr] = clamp(Math.round(fromRgb[0] + (toRgb[0] - fromRgb[0]) * t + grain), 0, 255);
  data[ptr + 1] = clamp(Math.round(fromRgb[1] + (toRgb[1] - fromRgb[1]) * t + grain), 0, 255);
  data[ptr + 2] = clamp(Math.round(fromRgb[2] + (toRgb[2] - fromRgb[2]) * t + grain), 0, 255);
  data[ptr + 3] = 255;
}

function fillBackground(data, size, theme) {
  const half = size * 0.5;
  const invHalf = 1 / half;

  if (theme.bgMode === 'diagonal') {
    const topRight = hexToRgb(theme.bgInner);
    const mid = hexToRgb(theme.bgMid || theme.bgOuter);
    const bottomLeft = hexToRgb(theme.bgOuter);

    let ptr = 0;
    for (let py = 0; py < size; py++) {
      const ny = (py + 0.5 - half) * invHalf;
      for (let px = 0; px < size; px++) {
        const nx = (px + 0.5 - half) * invHalf;
        const grain = pixelGrain(px, py);
        // 右上の明るい銀白から左下の深い瑠璃色へなめらかに移ろう斜光グラデーション
        const rawT = clamp(0.56 + (-nx * 0.32 + ny * 0.88) * 0.56, 0, 1);
        const t = smoothstep(0.0, 1.0, rawT);
        if (t < 0.48) {
          writeLerpRgb(data, ptr, topRight, mid, t / 0.48, grain);
        } else {
          writeLerpRgb(data, ptr, mid, bottomLeft, (t - 0.48) / 0.52, grain);
        }
        ptr += 4;
      }
    }
    return;
  }

  const inner = hexToRgb(theme.bgInner);
  const outer = hexToRgb(theme.bgOuter);
  let ptr = 0;
  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5 - half) * invHalf;
    const ny2 = ny * ny;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5 - half) * invHalf;
      const r = Math.min(1.25, Math.sqrt(nx * nx + ny2));
      writeLerpRgb(data, ptr, inner, outer, smoothstep(0.0, 1.15, r), pixelGrain(px, py));
      ptr += 4;
    }
  }
}

function computeHexPerPx(radius, halfSize) {
  return ((radius - 2) * DISPLAY_MARGIN_SCALE) / halfSize;
}

function computeActiveBounds(sim, size, pxPerHex, padPx = 4, sampleStep = 1) {
  const half = size * 0.5;
  const activeHexR = Math.min(sim.radius - 1, sim.maxFrozenRadius + 10);
  const activePxR = Math.ceil(activeHexR * pxPerHex) + padPx;
  const minY = Math.max(padPx, Math.floor(half - activePxR));
  const maxY = Math.min(size - 1 - padPx, Math.ceil(half + activePxR));
  const minX = Math.max(padPx, Math.floor(half - activePxR));
  const maxX = Math.min(size - 1 - padPx, Math.ceil(half + activePxR));
  const padMargin = sampleStep * 2;
  return {
    activeHexR,
    minY,
    maxY,
    minX,
    maxX,
    padMinY: Math.max(0, minY - padMargin),
    padMaxY: Math.min(size - 1, maxY + padMargin),
    padMinX: Math.max(0, minX - padMargin),
    padMaxX: Math.min(size - 1, maxX + padMargin),
    invHaloHex: 1 / Math.max(18, activeHexR),
  };
}

function addColdHalo(data, ptr, distHex, invHaloHex, halo, strength = 0.05) {
  if (strength <= 0) return;
  const hRatio = 1 - distHex * invHaloHex;
  if (hRatio <= 0) return;
  const haloStr = hRatio * hRatio * strength;
  data[ptr] = Math.min(255, data[ptr] + halo[0] * haloStr);
  data[ptr + 1] = Math.min(255, data[ptr + 1] + halo[1] * haloStr);
  data[ptr + 2] = Math.min(255, data[ptr + 2] + halo[2] * haloStr);
}

function addVaporMist(data, ptr, vapor, i0, i1, i2, w0, w1, w2, fade, vaporTint) {
  if (i0 < 0 || fade <= 0) return;
  const vAvg =
    w0 * vapor[i0] +
    (i1 >= 0 ? w1 * vapor[i1] : 0) +
    (i2 >= 0 ? w2 * vapor[i2] : 0);
  if (vAvg <= 0.62) return;
  const mist = smoothstep(0.62, 0.88, vAvg) * fade * fade * 0.06;
  data[ptr] = Math.min(255, data[ptr] + vaporTint[0] * mist);
  data[ptr + 1] = Math.min(255, data[ptr + 1] + vaporTint[1] * mist);
  data[ptr + 2] = Math.min(255, data[ptr + 2] + vaporTint[2] * mist);
}

function writeSurfaceSample(
  hImg,
  mImg,
  fImg,
  pIdx,
  heightBuf,
  freshnessBuf,
  i0,
  i1,
  i2,
  f0,
  f1,
  f2,
  w0,
  w1,
  w2
) {
  const mask = w0 * f0 + w1 * f1 + w2 * f2;
  mImg[pIdx] = mask;
  if (mask <= 0.05) return;

  const invMask = 1 / mask;
  const hSum =
    (f0 ? w0 * heightBuf[i0] : 0) +
    (f1 ? w1 * heightBuf[i1] : 0) +
    (f2 ? w2 * heightBuf[i2] : 0);
  hImg[pIdx] = hSum * invMask * smoothstep(0.16, 0.55, mask);

  const frSum =
    (f0 ? w0 * freshnessBuf[i0] : 0) +
    (f1 ? w1 * freshnessBuf[i1] : 0) +
    (f2 ? w2 * freshnessBuf[i2] : 0);
  fImg[pIdx] = frSum * invMask;
}

/**
 * 凍結セル同士のみで複数パス平滑化し、外周輪郭を鈍らせずに内部の細かい凹凸だけ均した基準面を作る。
 */
function smoothFrozenHeights(bufA, bufB, attached, neighbors, cellCount, passes) {
  let src = bufA;
  let dst = bufB;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < cellCount; i++) {
      if (!attached[i]) {
        dst[i] = 0;
        continue;
      }
      let sum = src[i] * 2.0;
      let weight = 2.0;
      const base = i * 6;
      for (let d = 0; d < 6; d++) {
        const ni = neighbors[base + d];
        if (attached[ni]) {
          sum += src[ni];
          weight += 1.0;
        }
      }
      dst[i] = sum / weight;
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  return src;
}

/**
 * 結晶の外周（空気に接するセル）からの厳密な六角格子距離をBFSで算出する。
 * 等方ぼかしを行わず六角格子そのままの距離を保つことで、60度・120度の角が丸まらず
 * カミソリのように鋭い切子面の稜線（カットクリスタル）を形成する。
 */
function computeEdgeDistance(distBuf, bfsQueue, attached, neighbors, cellCount) {
  distBuf.fill(-1);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < cellCount; i++) {
    if (!attached[i]) continue;
    const base = i * 6;
    let isEdge = false;
    for (let d = 0; d < 6; d++) {
      if (!attached[neighbors[base + d]]) {
        isEdge = true;
        break;
      }
    }
    if (isEdge) {
      distBuf[i] = 0;
      bfsQueue[tail++] = i;
    }
  }

  while (head < tail) {
    const u = bfsQueue[head++];
    const nextD = distBuf[u] + 1;
    const base = u * 6;
    for (let d = 0; d < 6; d++) {
      const v = neighbors[base + d];
      if (attached[v] && distBuf[v] < 0) {
        distBuf[v] = nextD;
        bfsQueue[tail++] = v;
      }
    }
  }
}

/**
 * 未凍結セルから最も近い氷セルまでの六角格子BFS距離を算出する（3D空空間スキップ用）。
 * 1/12基本領域の7,209セルのみを走査するため0.2ms未満で完了し、空の空間を安全に飛び越えられる。
 */
function computeAirDistance(airDistBuf, bfsQueue, attached, neighbors, cellCount) {
  airDistBuf.fill(AIR_DIST_MAX_HEX);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < cellCount; i++) {
    if (attached[i]) {
      airDistBuf[i] = 0;
      continue;
    }
    const base = i * 6;
    for (let d = 0; d < 6; d++) {
      if (attached[neighbors[base + d]]) {
        airDistBuf[i] = 1;
        bfsQueue[tail++] = i;
        break;
      }
    }
  }

  while (head < tail) {
    const u = bfsQueue[head++];
    const nextD = airDistBuf[u] + 1;
    if (nextD >= AIR_DIST_MAX_HEX) continue;
    const base = u * 6;
    for (let d = 0; d < 6; d++) {
      const v = neighbors[base + d];
      if (!attached[v] && airDistBuf[v] > nextD) {
        airDistBuf[v] = nextD;
        bfsQueue[tail++] = v;
      }
    }
  }
}

function blurBloomAxis(src, dst, bw, bMinX, bMaxX, bMinY, bMaxY, offset) {
  for (let by = bMinY; by <= bMaxY; by++) {
    const row = by * bw;
    for (let bx = bMinX; bx <= bMaxX; bx++) {
      const i = (row + bx) * 3;
      for (let c = 0; c < 3; c++) {
        dst[i + c] = src[i - offset + c] * 0.24 + src[i + c] * 0.52 + src[i + offset + c] * 0.24;
      }
    }
  }
}

/**
 * 縮小バッファ上の極強い点ハイライトだけを1パス軽く滲ませ、
 * 鋭いエッジを一切丸めずに氷の冷たいきらめき（ピンポイント光）だけを添える。
 */
function applySpecularBloom(data, bloomA, bloomB, bw, bh, size, bounds, strength) {
  if (strength <= 0) return;
  const bMinY = Math.max(1, Math.floor(bounds.minY / 4) - 1);
  const bMaxY = Math.min(bh - 2, Math.ceil(bounds.maxY / 4) + 1);
  const bMinX = Math.max(1, Math.floor(bounds.minX / 4) - 1);
  const bMaxX = Math.min(bw - 2, Math.ceil(bounds.maxX / 4) + 1);

  // タイトな3タップ分離ぼかし1回のみ（横→縦：エッジを曇らせない極小ハレーション）
  blurBloomAxis(bloomA, bloomB, bw, bMinX, bMaxX, bMinY, bMaxY, 3);
  blurBloomAxis(bloomB, bloomA, bw, bMinX, bMaxX, bMinY, bMaxY, bw * 3);

  // 双線形補間で元の解像度へタイトに加算合成
  const { minY, maxY, minX, maxX } = bounds;
  const maxBx = bw - 2;
  const maxBy = bh - 2;
  for (let py = minY; py <= maxY; py++) {
    const fy = clamp(py * 0.25 - 0.375, 0, maxBy);
    const by0 = Math.floor(fy);
    const wy = fy - by0;
    const row0 = by0 * bw;
    const row1 = (by0 + 1) * bw;
    const imgRow = py * size;

    for (let px = minX; px <= maxX; px++) {
      const fx = clamp(px * 0.25 - 0.375, 0, maxBx);
      const bx0 = Math.floor(fx);
      const i00 = (row0 + bx0) * 3;
      const i10 = i00 + 3;
      const i01 = (row1 + bx0) * 3;
      const i11 = i01 + 3;
      if (
        bloomA[i00 + 2] + bloomA[i10 + 2] + bloomA[i01 + 2] + bloomA[i11 + 2] < 0.35 &&
        bloomA[i00] + bloomA[i10] + bloomA[i01] + bloomA[i11] < 0.35
      ) {
        continue;
      }

      const wx = fx - bx0;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const br =
        (bloomA[i00] * w00 + bloomA[i10] * w10 + bloomA[i01] * w01 + bloomA[i11] * w11) * strength;
      const bg =
        (bloomA[i00 + 1] * w00 + bloomA[i10 + 1] * w10 + bloomA[i01 + 1] * w01 + bloomA[i11 + 1] * w11) *
        strength;
      const bb =
        (bloomA[i00 + 2] * w00 + bloomA[i10 + 2] * w10 + bloomA[i01 + 2] * w01 + bloomA[i11 + 2] * w11) *
        strength;

      if (br + bg + bb < 1.2) continue;
      const ptr = (imgRow + px) * 4;
      data[ptr] = Math.min(255, Math.round(data[ptr] + br));
      data[ptr + 1] = Math.min(255, Math.round(data[ptr + 1] + bg));
      data[ptr + 2] = Math.min(255, Math.round(data[ptr + 2] + bb));
    }
  }
}

/**
 * 物理ガラス光学シェーダー：
 * - 3D切子面の厚み（二重輪郭・斜め壁）と広域・細密の2スケール曲率
 * - スネルの法則に基づく背景屈折＋微細プリズム色分散＋深い瑠璃色の屈折影
 * - 氷の屈折率（n=1.31）のフレネル反射＋スタジオ斜光の環境映り込み
 * - マクロレンズ特有のハイライト滲み（ブルーム）バッファ収集
 */
function shadeOpticalIcePass(
  data,
  bgData,
  hImg,
  mImg,
  fImg,
  bloomBuf,
  bloomW,
  size,
  bounds,
  theme,
  sampleStep = 1,
  lightRig = DEFAULT_LIGHT_RIG
) {
  const { minY, maxY, minX, maxX } = bounds;
  const {
    iceBase,
    iceMid,
    iceBright,
    darkRefractTint = [5, 14, 48],
    grooveShadow,
    glassBaseOpacity,
    refractStrength = 1.0,
    bevelShadowStrength = 0.6,
    bgMode = 'radial',
  } = theme;
  const {
    isDefault: isDefaultLight,
    l1x,
    l1y,
    l1z,
    h1x,
    h1y,
    h1z,
    l2x,
    l2y,
    l2z,
    h2x,
    h2y,
    h2z,
    envKeyX,
    envKeyY,
    envFillX,
    envFillY,
    envShift,
  } = lightRig;
  const envKeyLo = clamp(0.26 - envShift, 0.06, 0.46);
  const envKeyHi = envKeyLo + 0.52;
  const envFillLo = clamp(0.38 + envShift * 0.6, 0.16, 0.58);
  const envFillHi = envFillLo + 0.50;
  const baseR = iceBase[0];
  const baseG = iceBase[1];
  const baseB = iceBase[2];
  const midR = iceMid[0];
  const midG = iceMid[1];
  const midB = iceMid[2];
  const spanR = midR - baseR;
  const spanG = midG - baseG;
  const spanB = midB - baseB;
  const brR = iceBright[0];
  const brG = iceBright[1];
  const brB = iceBright[2];
  const drR = darkRefractTint[0];
  const drG = darkRefractTint[1];
  const drB = darkRefractTint[2];
  const grR = grooveShadow[0];
  const grG = grooveShadow[1];
  const grB = grooveShadow[2];

  const isDiagonal = bgMode === 'diagonal';
  const maxCoord = size - 1;
  const resScale = size / 520;
  const refrPx = resScale * (isDiagonal ? 185 : 54) * refractStrength;
  const shadowDx = isDefaultLight
    ? Math.max(2, Math.round(4 * resScale))
    : Math.round(-l1x * 7.2 * resScale);
  const shadowDy = isDefaultLight
    ? Math.max(2, Math.round(6 * resScale))
    : Math.round(-l1y * 8.6 * resScale);

  const step2 = sampleStep * 2;
  const rowStep = size * sampleStep;
  const rowStep2 = size * step2;
  const startY = Math.max(step2, minY);
  const endY = Math.min(size - 1 - step2, maxY);
  const startX = Math.max(step2, minX);
  const endX = Math.min(size - 1 - step2, maxX);

  for (let py = startY; py <= endY; py++) {
    const row = py * size;
    const by = py >> 2;
    const bloomRow = by * bloomW;
    for (let px = startX; px <= endX; px++) {
      const pIdx = row + px;
      const mask = mImg[pIdx];

      // 斜光モードでは結晶のすぐ下に極薄いガラス透過影を落とし、スライド上の立体感を演出
      if (mask <= 0.31) {
        if (isDiagonal) {
          const sx = px - shadowDx;
          const sy = py - shadowDy;
          if (sx >= 0 && sx <= maxCoord && sy >= 0 && sy <= maxCoord) {
            const castMask = mImg[sy * size + sx];
            if (castMask > 0.35) {
              const ptr = pIdx * 4;
              const sh = (castMask - 0.35) * 0.22;
              data[ptr] = Math.round(data[ptr] + (drR - data[ptr]) * sh);
              data[ptr + 1] = Math.round(data[ptr + 1] + (drG - data[ptr + 1]) * sh);
              data[ptr + 2] = Math.round(data[ptr + 2] + (drB - data[ptr + 2]) * sh);
            }
          }
        }
        continue;
      }

      const alpha = smoothstep(0.31, 0.55, mask);
      if (alpha <= 0.004) continue;

      const hC = hImg[pIdx];
      const hTL = hImg[pIdx - rowStep - sampleStep];
      const hT = hImg[pIdx - rowStep];
      const hTR = hImg[pIdx - rowStep + sampleStep];
      const hL = hImg[pIdx - sampleStep];
      const hR = hImg[pIdx + sampleStep];
      const hBL = hImg[pIdx + rowStep - sampleStep];
      const hB = hImg[pIdx + rowStep];
      const hBR = hImg[pIdx + rowStep + sampleStep];

      // 鋭い1px主体＋補助の曲率で、丸みのないカミソリのような稜線と角の折り目を捉える
      const gx = (hTR + 2 * hR + hBR - (hTL + 2 * hL + hBL)) * 0.25;
      const gy = (hBL + 2 * hB + hBR - (hTL + 2 * hT + hTR)) * 0.25;
      const lap1 = hC - (hT + hB + hL + hR) * 0.25;
      const lap2 =
        hC -
        (hImg[pIdx - rowStep2] +
          hImg[pIdx + rowStep2] +
          hImg[pIdx - step2] +
          hImg[pIdx + step2]) *
          0.25;
      const ridge = clamp(lap1 * 12.5 + lap2 * 2.2, 0, 1.0);
      const groove = clamp(-lap1 * 12.5 - lap2 * 2.2, 0, 1.0);

      // 外周輪郭の向き（外向き法線）：立ち上がりを鋭くし、冷たい結晶のエッジを際立たせる
      const mgx = mImg[pIdx + sampleStep] - mImg[pIdx - sampleStep];
      const mgy = mImg[pIdx + rowStep] - mImg[pIdx - rowStep];
      let outerRim = 0;
      let litRim = 0;
      let shadowRim = 0;
      let ex = 0;
      let ey = 0;
      if (mgx !== 0 || mgy !== 0) {
        const mLen = Math.hypot(mgx, mgy);
        outerRim = clamp(mLen * 1.32, 0, 1);
        if (mLen > 0.001) {
          const invLen = -1 / mLen;
          ex = mgx * invLen;
          ey = mgy * invLen;
          const rimDot1 = ex * l1x + ey * l1y;
          const rimDot2 = ex * l2x + ey * l2y;
          litRim =
            outerRim * clamp(Math.max(0, rimDot1) * 1.05 + Math.max(0, rimDot2) * 0.56, 0, 1);
          shadowRim = outerRim * clamp(Math.max(0, -rimDot1) * 0.92, 0, 1);
        }
      }

      // 鋭く切り立った切子面の法線
      const nx = -gx * 8.4;
      const ny = -gy * 8.4;
      const nInv = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
      const nnx = nx * nInv;
      const nny = ny * nInv;
      const nnz = nInv;

      // 反射ベクトル（視線(0,0,1)に対する鏡面反射）で冷たいシャープな反射帯を映し込む
      const refX = 2 * nnz * nnx;
      const refY = 2 * nnz * nny;
      const envKey = smoothstep(envKeyLo, envKeyHi, -(refX * envKeyX + refY * envKeyY));
      const envFill = smoothstep(envFillLo, envFillHi, refX * envFillX + refY * envFillY);

      const diff1 = Math.max(0, nnx * l1x + nny * l1y + nnz * l1z);
      const diff2 = Math.max(0, nnx * l2x + nny * l2y + nnz * l2z);
      const backTilt = clamp(-(nnx * l1x + nny * l1y) * 1.55, 0, 1);

      // 針のように鋭い結晶カットの鏡面反射（nh1^64, nh2^36）
      const nh1 = Math.max(0, nnx * h1x + nny * h1y + nnz * h1z);
      const s1_2 = nh1 * nh1;
      const s1_4 = s1_2 * s1_2;
      const s1_8 = s1_4 * s1_4;
      const s1_16 = s1_8 * s1_8;
      const s1_32 = s1_16 * s1_16;
      const spec1 = s1_32 * s1_32; // nh1^64

      const nh2 = Math.max(0, nnx * h2x + nny * h2y + nnz * h2z);
      const s2_2 = nh2 * nh2;
      const s2_4 = s2_2 * s2_2;
      const s2_8 = s2_4 * s2_4;
      const s2_16 = s2_8 * s2_8;
      const spec2 = s2_16 * s2_16 * s2_4; // nh2^36

      // 氷の屈折率（n=1.31）のフレネル曲線：平らな面は完全透明、急傾斜の切子面だけ鋭く反射
      const omz = 1 - nnz;
      const rawFresnel = clamp(omz * Math.sqrt(omz) * 2.35, 0, 1);
      const dirFactor = clamp(0.18 + diff1 * 0.96 + diff2 * 0.46, 0.18, 1.0);
      const edgeScale = 1 - outerRim * (1 - dirFactor);

      // 成長から時間が経った内側ほど細かいノイズを透かし、鋭い切子面の稜線と大きな骨格を残す
      const fresh = fImg[pIdx];
      const clearMask = (1 - outerRim) * (1 - fresh);
      const ridgeKeep = 1 - clearMask * (1 - smoothstep(0.15, 0.42, ridge) * 0.90);
      const slopeKeep = 1 - clearMask * (1 - smoothstep(0.14, 0.44, rawFresnel) * 0.82);
      const grooveKeep = 1 - clearMask * (1 - smoothstep(0.15, 0.42, groove) * 0.88);
      const specKeep = 0.50 + 0.50 * slopeKeep;

      const fresnel = rawFresnel * edgeScale * slopeKeep;
      const ridgeDir = ridge * edgeScale * ridgeKeep;
      const effGroove = groove * grooveKeep;
      const effBackTilt = backTilt * slopeKeep;
      const effSpec1 = spec1 * specKeep;
      const effSpec2 = spec2 * specKeep;

      // 斜光モードの上向き切子面は、白反射で濁らせず深い瑠璃の屈折色をくっきり通す
      const upperBevelShadow = isDiagonal
        ? clamp(-nny * slopeKeep * 1.15 + Math.max(0, -ey) * outerRim * 1.15, 0, 1)
        : 0;
      const envAtten = isDiagonal ? 1 - upperBevelShadow * 0.78 : 1;
      const envReflect = clamp(
        rawFresnel * slopeKeep * envAtten * (envKey * 0.88 + envFill * 0.64),
        0,
        1
      );
      const thickness = clamp((hC - 0.14) / 0.95, 0, 1);

      // 1. スネルの法則による背景屈折＋微細プリズム色分散
      const ptr = pIdx * 4;
      let bgR = data[ptr];
      let bgG = data[ptr + 1];
      let bgB = data[ptr + 2];

      const tiltMag = Math.abs(nnx) + Math.abs(nny) + outerRim;
      if (bgData && tiltMag > 0.025) {
        const refrScale = 0.42 + 0.58 * slopeKeep;
        const rvx = nnx * refrScale + ex * outerRim * 1.15;
        const rvy = nny * refrScale + ey * outerRim * 1.15;
        const dxG = rvx * refrPx;
        const dyG = rvy * refrPx;

        const rx = clamp(Math.round(px - dxG * 0.91), 0, maxCoord);
        const ry = clamp(Math.round(py - dyG * 0.91), 0, maxCoord);
        const gxPx = clamp(Math.round(px - dxG), 0, maxCoord);
        const gyPx = clamp(Math.round(py - dyG), 0, maxCoord);
        const bx = clamp(Math.round(px - dxG * 1.10), 0, maxCoord);
        const by = clamp(Math.round(py - dyG * 1.10), 0, maxCoord);

        const refrMix = clamp(
          alpha * (rawFresnel * slopeKeep * (isDiagonal ? 1.65 : 1.25) + outerRim * 0.96),
          0,
          0.98
        );
        bgR += (bgData[(ry * size + rx) * 4] - bgR) * refrMix;
        bgG += (bgData[(gyPx * size + gxPx) * 4 + 1] - bgG) * refrMix;
        bgB += (bgData[(by * size + bx) * 4 + 2] - bgB) * refrMix;
      }

      // 凸レンズ状の稜線を通る微かな集光（コースティクス）
      if (ridgeDir > 0.14) {
        const caustic = ridgeDir * 28;
        bgR = Math.min(255, bgR + caustic * 0.88);
        bgG = Math.min(255, bgG + caustic * 0.94);
        bgB = Math.min(255, bgB + caustic);
      }

      // 2. 切子面の裏側・溝に入る深い瑠璃色の全反射影（純白ハイライトのすぐ隣を引き締める）
      const darkRefract = clamp(
        alpha *
          bevelShadowStrength *
          (effGroove * 0.92 +
            effBackTilt * 0.68 +
            shadowRim * (isDiagonal ? 0.60 : 0.50) +
            upperBevelShadow * 0.95),
        0,
        0.92
      );
      bgR += (drR - bgR) * darkRefract;
      bgG += (drG - bgG) * darkRefract;
      bgB += (drB - bgB) * darkRefract;

      // 3. ガラス本体の透過と、スタジオ環境反射・純白の宝石エッジ合成
      const fresnelOp = fresnel * (isDiagonal ? 0.34 * envAtten : 0.34);
      const glassOpacity = clamp(
        glassBaseOpacity +
          thickness * thickness * 0.012 +
          fresnelOp +
          envReflect * 0.56 +
          outerRim * (isDiagonal ? 0.04 : 0.08) +
          litRim * 0.54 +
          ridgeDir * 0.50 +
          effSpec1 * 0.88 +
          effSpec2 * 0.44,
        0,
        0.98
      );

      const midMix = thickness * 0.45;
      let r = baseR + midMix * spanR + diff1 * 28 + diff2 * 14 - effGroove * grR;
      let g = baseG + midMix * spanG + diff1 * 32 + diff2 * 17 - effGroove * grG;
      let b = baseB + midMix * spanB + diff1 * 24 + diff2 * 19 - effGroove * grB;

      const iceGlow = clamp(fresnel * 0.52 + envReflect * 0.58 + litRim * 0.62 + outerRim * 0.16, 0, 0.95);
      r += (midR - r) * iceGlow;
      g += (midG - g) * iceGlow;
      b += (midB - b) * iceGlow;

      const shine = clamp(
        envReflect * 0.78 +
          fresnel * dirFactor * 0.46 +
          litRim * 0.80 +
          ridgeDir * 0.78 +
          effSpec1 * 1.0 +
          effSpec2 * 0.72,
        0,
        0.99
      );
      r += (brR - r) * shine;
      g += (brG - g) * shine;
      b += (brB - b) * shine;

      // 微細な光学分散ハイライト
      r = clamp(r + effSpec2 * 12 - effSpec1 * 2, 0, 255);
      g = clamp(g + effSpec1 * 4, 0, 255);
      b = clamp(b + effSpec1 * 12, 0, 255);

      const op = alpha * glassOpacity;
      const invOp = 1 - op;
      const outR = Math.round(bgR * invOp + r * op);
      const outG = Math.round(bgG * invOp + g * op);
      const outB = Math.round(bgB * invOp + b * op);
      data[ptr] = outR;
      data[ptr + 1] = outG;
      data[ptr + 2] = outB;

      // 4. 極端に強い点状の純白きらめきだけブルームへ蓄積（エッジ全体の輪郭は一切ぼかさない）
      if (bloomBuf) {
        const sparkle = clamp(
          (effSpec1 * 1.35 + effSpec2 * 0.65 + litRim * 0.45 + ridgeDir * 0.45) * alpha - 0.72,
          0,
          1
        );
        if (sparkle > 0) {
          const bIdx = (bloomRow + (px >> 2)) * 3;
          const weight = sparkle * 0.12;
          bloomBuf[bIdx] += outR * weight;
          bloomBuf[bIdx + 1] += outG * weight;
          bloomBuf[bIdx + 2] += outB * weight;
        }
      }
    }
  }
}

export class SnowCrystalRenderer {
  constructor(canvas, bufferSize = 520) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.baseBufferSize = bufferSize;
    this.qualityTier = 0;
    this.bufferSlots = new Map();
    this.bufferSize = 0;

    this.histBins = new Uint32Array(HIST_BINS);
    this.theme = BACKDROP_THEMES[0];

    this.heightBuf = null;
    this.rawHeightBuf = null;
    this.smoothBufA = null;
    this.smoothBufB = null;
    this.medSmoothBuf = null;
    this.edgeDistBuf = null;
    this.airDistBuf = null;
    this.bfsQueue = null;
    this.freshnessBuf = null;

    this.cellCacheSim = null;
    this.cellCacheStep = -1;
    this.cellCacheFrozen = -1;
    this.cellCacheSeed = -1;
    this.cellCacheTemp = NaN;
    this.cellCacheHum = NaN;

    this.crystalAngle = 0;
    this.lightAzimuth = 0;
    this.lightElevation = 0;

    this.surfaceTexCacheKey = '';
    this.surfaceTexVersion = 0;
    this.surfaceTexActiveRadius = 1.01;
    this.surfaceTexAirDistScale = 0;
    this.hexTexData = null;
    this.hexTexSize = 0;
    this.hexTexCacheKey = '';
    this.hexTexVersion = 0;
    this.hexTexMeta = null;
    this.renderOverride = null;
    this.lastRenderedHighRes = false;

    this.activateBufferSize(bufferSize);
  }

  resolveBufferSizeForTier(tier = 0) {
    const safeTier = normalizeQualityTier(tier);
    if (safeTier === 0) return this.baseBufferSize;
    const minSize = Math.min(this.baseBufferSize, 96);
    const quantized = Math.round((this.baseBufferSize * QUALITY_TIER_SCALES[safeTier]) / 4) * 4;
    return clamp(quantized, minSize, this.baseBufferSize);
  }

  activateBufferSize(size) {
    if (this.bufferSize === size && this.offscreen) {
      return;
    }

    const prev = this.bufferSize > 0 ? this.bufferSlots.get(this.bufferSize) : null;
    if (prev) {
      prev.bgCache = this.bgCache;
      prev.bgCacheThemeId = this.bgCacheThemeId;
      prev.pixelMap = this.pixelMap;
      prev.pixelMapRadius = this.pixelMapRadius;
      prev.surfaceTexData = this.surfaceTexData;
    }

    let slot = this.bufferSlots.get(size);
    if (!slot) {
      slot = createBufferSlot(size);
      this.bufferSlots.set(size, slot);
    }

    this.bufferSize = size;
    this.offscreen = slot.offscreen;
    this.offCtx = slot.offCtx;
    this.imageData = slot.imageData;
    this.heightImg = slot.heightImg;
    this.maskImg = slot.maskImg;
    this.freshnessImg = slot.freshnessImg;
    this.bloomW = slot.bloomW;
    this.bloomH = slot.bloomH;
    this.bloomA = slot.bloomA;
    this.bloomB = slot.bloomB;
    this.bgCache = slot.bgCache;
    this.bgCacheSize = slot.bgCache ? size : 0;
    this.bgCacheThemeId = slot.bgCacheThemeId;
    this.pixelMap = slot.pixelMap;
    this.pixelMapRadius = slot.pixelMapRadius;
    this.surfaceTexData = slot.surfaceTexData;
  }

  setQualityTier(tier = 0) {
    const safeTier = normalizeQualityTier(tier);
    const targetSize = this.resolveBufferSizeForTier(safeTier);
    const changed = this.qualityTier !== safeTier || this.bufferSize !== targetSize;
    this.qualityTier = safeTier;
    this.activateBufferSize(targetSize);
    return changed;
  }

  getQualityTier() {
    return this.qualityTier;
  }

  setRenderOverride(fn) {
    this.renderOverride = typeof fn === 'function' ? fn : null;
  }

  setTheme(themeId) {
    const found = BACKDROP_THEMES.find((t) => t.id === themeId);
    if (found) {
      this.theme = found;
    }
  }

  setViewPose({ crystalAngle, lightAzimuth, lightElevation } = {}) {
    this.crystalAngle = finiteOr(crystalAngle, this.crystalAngle);
    this.lightAzimuth = finiteOr(lightAzimuth, this.lightAzimuth);
    this.lightElevation = clamp(
      finiteOr(lightElevation, this.lightElevation),
      -MAX_LIGHT_ELEVATION,
      MAX_LIGHT_ELEVATION
    );
  }

  getViewPose() {
    return {
      crystalAngle: this.crystalAngle,
      lightAzimuth: this.lightAzimuth,
      lightElevation: this.lightElevation,
    };
  }

  resetViewPose() {
    this.crystalAngle = 0;
    this.lightAzimuth = 0;
    this.lightElevation = 0;
  }

  ensureBgBuffer(size) {
    if (
      this.bgCache &&
      this.bgCacheSize === size &&
      this.bgCacheThemeId === this.theme.id
    ) {
      return this.bgCache;
    }

    const buf = new Uint8ClampedArray(size * size * 4);
    fillBackground(buf, size, this.theme);

    this.bgCache = buf;
    this.bgCacheSize = size;
    this.bgCacheThemeId = this.theme.id;
    return buf;
  }

  /**
   * 結晶氷質量 c[i] の正規化・外周からの直線的な3D切子面・骨格リブ抽出を行い、
   * 角の鋭いカットクリスタル氷の高さ場・鮮度場を構築する。
   */
  ensureCellBuffers(sim) {
    const n = sim.cellCount;
    if (
      this.heightBuf &&
      this.heightBuf.length === n &&
      this.cellCacheSim === sim &&
      this.cellCacheStep === sim.stepCount &&
      this.cellCacheFrozen === sim.frozenCellCount &&
      this.cellCacheSeed === sim.seed &&
      this.cellCacheTemp === sim.temperature &&
      this.cellCacheHum === sim.humidity
    ) {
      return;
    }
    if (!this.heightBuf || this.heightBuf.length !== n) {
      this.heightBuf = new Float32Array(n);
      this.rawHeightBuf = new Float32Array(n);
      this.smoothBufA = new Float32Array(n);
      this.smoothBufB = new Float32Array(n);
      this.medSmoothBuf = new Float32Array(n);
      this.edgeDistBuf = new Float32Array(n);
      this.airDistBuf = new Uint8Array(n);
      this.bfsQueue = new Int32Array(n);
      this.freshnessBuf = new Float32Array(n);
    }

    const attached = sim.attached;
    const crystalMass = sim.crystalMass;
    const frozenStep = sim.frozenStep;
    const neighbors = sim.neighbors;
    const heightBuf = this.heightBuf;
    const rawHeightBuf = this.rawHeightBuf;
    const freshnessBuf = this.freshnessBuf;

    let rawMin = Infinity;
    let rawMax = -Infinity;
    let count = 0;

    for (let i = 0; i < n; i++) {
      if (attached[i]) {
        const c = crystalMass[i];
        if (c < rawMin) rawMin = c;
        if (c > rawMax) rawMax = c;
        count++;
      } else {
        heightBuf[i] = 0;
        rawHeightBuf[i] = 0;
        freshnessBuf[i] = 0;
      }
    }

    if (count === 0) return;

    let minC = rawMin;
    let maxC = rawMax;
    const span = rawMax - rawMin;

    // ゼロアロケーションのヒストグラムで上下外れ値を穏やかにトリミング
    if (count >= 16 && span > 0.05) {
      const bins = this.histBins;
      bins.fill(0);
      const scale = (HIST_BINS - 1) / span;
      for (let i = 0; i < n; i++) {
        if (attached[i]) {
          const b = Math.min(HIST_BINS - 1, Math.floor((crystalMass[i] - rawMin) * scale));
          bins[b]++;
        }
      }

      const lowTarget = Math.floor(count * 0.02);
      const highTarget = Math.floor(count * 0.985);
      let acc = 0;
      let lowBin = -1;
      let highBin = HIST_BINS - 1;
      for (let b = 0; b < HIST_BINS; b++) {
        acc += bins[b];
        if (lowBin === -1 && acc >= lowTarget) {
          lowBin = b;
        }
        if (acc >= highTarget) {
          highBin = b;
          break;
        }
      }
      if (lowBin === -1) lowBin = 0;
      minC = rawMin + (lowBin / (HIST_BINS - 1)) * span;
      maxC = rawMin + ((highBin + 1) / HIST_BINS) * span;
    }

    const invRange = 1 / Math.max(0.12, maxC - minC);
    const currentStep = sim.stepCount || 0;
    const fadeSpan = Math.max(55, currentStep * 0.16);

    for (let i = 0; i < n; i++) {
      if (attached[i]) {
        const norm = clamp((crystalMass[i] - minC) * invRange, 0, 1);
        const h = 0.20 + Math.pow(norm, 0.84) * 0.90;
        rawHeightBuf[i] = h;
        this.smoothBufA[i] = h;
        if (frozenStep && frozenStep[i] >= 0) {
          const age = Math.max(0, currentStep - frozenStep[i]);
          freshnessBuf[i] = 1 - smoothstep(0.05, 1.0, age / fadeSpan);
        } else {
          freshnessBuf[i] = 1;
        }
      }
    }

    // 1. 外周からの厳密な六角格子距離場（60度・120度の角を丸めず鋭い切子面を形成）
    computeEdgeDistance(this.edgeDistBuf, this.bfsQueue, attached, neighbors, n);
    // 1b. 未凍結空間から最寄り氷セルまでの安全距離場（3Dレイマーチの空空間スキップ用）
    computeAirDistance(this.airDistBuf, this.bfsQueue, attached, neighbors, n);

    // 2. 2段階の平滑化：中スケール（1パスのみで鋭い六角稜線を維持）と大スケール（広域の厚み）
    const medSrc = smoothFrozenHeights(this.smoothBufA, this.smoothBufB, attached, neighbors, n, 1);
    this.medSmoothBuf.set(medSrc);
    const macroSrc = smoothFrozenHeights(
      medSrc,
      medSrc === this.smoothBufA ? this.smoothBufB : this.smoothBufA,
      attached,
      neighbors,
      n,
      5
    );

    const edgeDistBuf = this.edgeDistBuf;
    const medSmoothBuf = this.medSmoothBuf;

    // 3. 直線的な切子面（丸みのない角張った傾斜面＋鋭い内側の折り目）と骨格リブを合成
    for (let i = 0; i < n; i++) {
      if (!attached[i]) continue;
      // S字丸めを排し、直線的に立ち上がって内側の肩でパキッと水平面へ折れるカットクリスタル断面
      const bevelH = clamp(edgeDistBuf[i] / BEVEL_WIDTH_HEX, 0, 1);

      const raw = rawHeightBuf[i];
      const med = medSmoothBuf[i];
      const macro = macroSrc[i];
      const fresh = freshnessBuf[i];
      const ageClear = 1 - fresh;

      // 細かいノイズは成長後に透かして消し、強い骨格の筋・六角段差は鋭い折り目として残す
      const ribDelta = med - macro;
      const ribMag = Math.abs(ribDelta);
      const ribGate = smoothstep(0.016, 0.088, ribMag);
      const sculptedRib = ribDelta * (0.16 + 0.84 * ribGate) * (1 - ageClear * 0.22);
      const microDetail = (raw - med) * (0.04 + 0.65 * fresh);

      heightBuf[i] = 0.08 + bevelH * 0.62 + (macro - 0.20) * 0.22 + sculptedRib * 1.45 + microDetail;
    }

    this.cellCacheSim = sim;
    this.cellCacheStep = sim.stepCount;
    this.cellCacheFrozen = sim.frozenCellCount;
    this.cellCacheSeed = sim.seed;
    this.cellCacheTemp = sim.temperature;
    this.cellCacheHum = sim.humidity;
  }

  ensurePixelMap(sim) {
    if (this.pixelMap && this.pixelMapRadius === sim.radius) {
      return this.pixelMap;
    }

    const size = this.bufferSize;
    const total = size * size;
    const i0Arr = new Int16Array(total);
    const i1Arr = new Int16Array(total);
    const i2Arr = new Int16Array(total);
    const w0Arr = new Float32Array(total);
    const w1Arr = new Float32Array(total);
    const w2Arr = new Float32Array(total);
    const distHexArr = new Float32Array(total);

    const half = size * 0.5;
    const hexPerPx = computeHexPerPx(sim.radius, half);

    let idx = 0;
    for (let py = 0; py < size; py++) {
      const dy = py + 0.5 - half;
      const hx = -dy * hexPerPx;
      for (let px = 0; px < size; px++) {
        const dx = px + 0.5 - half;
        const hy = dx * hexPerPx;
        distHexArr[idx] = Math.hypot(hx, hy);

        const rf = TWO_INV_SQRT3 * hy;
        const qf = hx - 0.5 * rf;
        const q0 = Math.floor(qf);
        const r0 = Math.floor(rf);
        const fq = qf - q0;
        const fr = rf - r0;

        if (fq + fr <= 1.0) {
          i0Arr[idx] = sim.getCellIndex(q0, r0);
          i1Arr[idx] = sim.getCellIndex(q0 + 1, r0);
          i2Arr[idx] = sim.getCellIndex(q0, r0 + 1);
          w0Arr[idx] = 1.0 - fq - fr;
          w1Arr[idx] = fq;
          w2Arr[idx] = fr;
        } else {
          i0Arr[idx] = sim.getCellIndex(q0 + 1, r0 + 1);
          i1Arr[idx] = sim.getCellIndex(q0, r0 + 1);
          i2Arr[idx] = sim.getCellIndex(q0 + 1, r0);
          w0Arr[idx] = fq + fr - 1.0;
          w1Arr[idx] = 1.0 - fq;
          w2Arr[idx] = 1.0 - fr;
        }
        idx++;
      }
    }

    this.pixelMap = {
      i0Arr,
      i1Arr,
      i2Arr,
      w0Arr,
      w1Arr,
      w2Arr,
      distHexArr,
      pxPerHex: 1 / hexPerPx,
    };
    this.pixelMapRadius = sim.radius;
    return this.pixelMap;
  }

  /**
   * ライブ表示用の高速光学レンダリング（3D切子面＋画面空間ガラス研磨＋屈折＆ブルーム）
   */
  renderFast(sim) {
    const size = this.bufferSize;
    const data = this.imageData.data;
    const theme = this.theme;
    const bgData = this.ensureBgBuffer(size);

    data.set(bgData);
    this.ensureCellBuffers(sim);

    const map = this.ensurePixelMap(sim);
    const { i0Arr, i1Arr, i2Arr, w0Arr, w1Arr, w2Arr, distHexArr, pxPerHex } = map;
    const heightBuf = this.heightBuf;
    const freshnessBuf = this.freshnessBuf;
    const attached = sim.attached;
    const vapor = sim.vapor;
    const hImg = this.heightImg;
    const mImg = this.maskImg;
    const fImg = this.freshnessImg;

    const bounds = computeActiveBounds(sim, size, pxPerHex, 4, 1);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo, haloStrength = 0.05, vaporTint, bgMode = 'radial' } = theme;
    const showMist = bgMode !== 'diagonal';

    // 前回の結晶のマスクが領域外へ残って斜光影に混入するのを防ぐため確実にゼロクリア
    this.maskImg.fill(0);

    const hasCrystalRotation = Math.abs(this.crystalAngle) >= 1e-6;
    const half = size * 0.5;
    const hexPerPx = 1 / pxPerHex;
    const cosC = hasCrystalRotation ? Math.cos(this.crystalAngle) : 1;
    const sinC = hasCrystalRotation ? Math.sin(this.crystalAngle) : 0;

    // Pass 1: 対象領域のみ背景ハロー・水蒸気ヴェール・高さ場/マスク場/鮮度場を構築
    for (let py = padMinY; py <= padMaxY; py++) {
      const rowBase = py * size;
      const hx0 = hasCrystalRotation ? -(py + 0.5 - half) * hexPerPx : 0;
      for (let px = padMinX; px <= padMaxX; px++) {
        const pIdx = rowBase + px;
        hImg[pIdx] = 0;
        mImg[pIdx] = 0;
        fImg[pIdx] = 0;

        const distHex = distHexArr[pIdx];
        if (distHex > activeHexR) continue;

        const ptr = pIdx * 4;
        addColdHalo(data, ptr, distHex, invHaloHex, halo, haloStrength);

        let i0;
        let i1;
        let i2;
        let w0;
        let w1;
        let w2;

        if (!hasCrystalRotation) {
          i0 = i0Arr[pIdx];
          i1 = i1Arr[pIdx];
          i2 = i2Arr[pIdx];
          w0 = w0Arr[pIdx];
          w1 = w1Arr[pIdx];
          w2 = w2Arr[pIdx];
        } else {
          const hy0 = (px + 0.5 - half) * hexPerPx;
          const hx = hx0 * cosC + hy0 * sinC;
          const hy = -hx0 * sinC + hy0 * cosC;
          const rf = TWO_INV_SQRT3 * hy;
          const qf = hx - 0.5 * rf;
          const q0 = Math.floor(qf);
          const r0 = Math.floor(rf);
          const fq = qf - q0;
          const fr = rf - r0;

          if (fq + fr <= 1.0) {
            i0 = sim.getCellIndex(q0, r0);
            i1 = sim.getCellIndex(q0 + 1, r0);
            i2 = sim.getCellIndex(q0, r0 + 1);
            w0 = 1.0 - fq - fr;
            w1 = fq;
            w2 = fr;
          } else {
            i0 = sim.getCellIndex(q0 + 1, r0 + 1);
            i1 = sim.getCellIndex(q0, r0 + 1);
            i2 = sim.getCellIndex(q0 + 1, r0);
            w0 = fq + fr - 1.0;
            w1 = 1.0 - fq;
            w2 = 1.0 - fr;
          }
        }

        const f0 = i0 >= 0 ? attached[i0] : 0;
        const f1 = i1 >= 0 ? attached[i1] : 0;
        const f2 = i2 >= 0 ? attached[i2] : 0;

        if ((f0 | f1 | f2) === 0) {
          if (showMist) {
            addVaporMist(
              data,
              ptr,
              vapor,
              i0,
              i1,
              i2,
              w0,
              w1,
              w2,
              1 - distHex * invHaloHex,
              vaporTint
            );
          }
          continue;
        }

        writeSurfaceSample(
          hImg,
          mImg,
          fImg,
          pIdx,
          heightBuf,
          freshnessBuf,
          i0,
          i1,
          i2,
          f0,
          f1,
          f2,
          w0,
          w1,
          w2
        );
      }
    }

    // Pass 2: 物理ガラス屈折・鋭利な切子面シェーディング＋点ハイライト抽出（画面ぼかしなしでエッジを維持）
    this.bloomA.fill(0);
    this.bloomB.fill(0);
    const lightRig = computeLightRig(this.lightAzimuth, this.lightElevation);
    shadeOpticalIcePass(
      data,
      bgData,
      hImg,
      mImg,
      fImg,
      this.bloomA,
      this.bloomW,
      size,
      bounds,
      theme,
      1,
      lightRig
    );

    // Pass 3: 強い点ハイライトのみに極小の冷たいきらめき（タイトブルーム）を添える
    const bloomStrength = bgMode === 'diagonal' ? BLOOM_STRENGTH_DIAGONAL : BLOOM_STRENGTH_RADIAL;
    applySpecularBloom(data, this.bloomA, this.bloomB, this.bloomW, this.bloomH, size, bounds, bloomStrength);
  }

  /**
   * 任意解像度への高精細レンダリング（1400×1400 PNG書き出し用）
   */
  renderToImageData(sim, imageData, size, pose = null) {
    const data = imageData.data;
    const theme = this.theme;
    this.ensureCellBuffers(sim);
    fillBackground(data, size, theme);
    const bgData = new Uint8ClampedArray(data);

    const heightBuf = this.heightBuf;
    const freshnessBuf = this.freshnessBuf;
    const attached = sim.attached;
    const hImg = new Float32Array(size * size);
    const mImg = new Float32Array(size * size);
    const fImg = new Float32Array(size * size);

    const half = size * 0.5;
    const hexPerPx = computeHexPerPx(sim.radius, half);
    const sampleStep = Math.max(1, Math.round(size / 540));
    const bounds = computeActiveBounds(sim, size, 1 / hexPerPx, sampleStep * 3, sampleStep);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo, haloStrength = 0.05, bgMode = 'radial' } = theme;

    const crystalAngle = finiteOr(pose?.crystalAngle, this.crystalAngle);
    const lightAzimuth = finiteOr(pose?.lightAzimuth, this.lightAzimuth);
    const lightElevation = finiteOr(pose?.lightElevation, this.lightElevation);

    const hasCrystalRotation = Math.abs(crystalAngle) >= 1e-6;
    const cosC = hasCrystalRotation ? Math.cos(crystalAngle) : 1;
    const sinC = hasCrystalRotation ? Math.sin(crystalAngle) : 0;

    for (let py = padMinY; py <= padMaxY; py++) {
      const dy = py + 0.5 - half;
      const hx0 = -dy * hexPerPx;
      const rowOffset = py * size;

      for (let px = padMinX; px <= padMaxX; px++) {
        const dx = px + 0.5 - half;
        const hy0 = dx * hexPerPx;
        const distHex = Math.hypot(hx0, hy0);
        if (distHex > activeHexR) continue;

        const pIdx = rowOffset + px;
        addColdHalo(data, pIdx * 4, distHex, invHaloHex, halo, haloStrength);

        const hx = hasCrystalRotation ? hx0 * cosC + hy0 * sinC : hx0;
        const hy = hasCrystalRotation ? -hx0 * sinC + hy0 * cosC : hy0;
        const rf = TWO_INV_SQRT3 * hy;
        const qf = hx - 0.5 * rf;
        const q0 = Math.floor(qf);
        const r0 = Math.floor(rf);
        const fq = qf - q0;
        const fr = rf - r0;

        let i0;
        let i1;
        let i2;
        let w0;
        let w1;
        let w2;

        if (fq + fr <= 1.0) {
          i0 = sim.getCellIndex(q0, r0);
          i1 = sim.getCellIndex(q0 + 1, r0);
          i2 = sim.getCellIndex(q0, r0 + 1);
          w0 = 1.0 - fq - fr;
          w1 = fq;
          w2 = fr;
        } else {
          i0 = sim.getCellIndex(q0 + 1, r0 + 1);
          i1 = sim.getCellIndex(q0, r0 + 1);
          i2 = sim.getCellIndex(q0 + 1, r0);
          w0 = fq + fr - 1.0;
          w1 = 1.0 - fq;
          w2 = 1.0 - fr;
        }

        const f0 = i0 >= 0 ? attached[i0] : 0;
        const f1 = i1 >= 0 ? attached[i1] : 0;
        const f2 = i2 >= 0 ? attached[i2] : 0;
        if ((f0 | f1 | f2) === 0) continue;

        writeSurfaceSample(
          hImg,
          mImg,
          fImg,
          pIdx,
          heightBuf,
          freshnessBuf,
          i0,
          i1,
          i2,
          f0,
          f1,
          f2,
          w0,
          w1,
          w2
        );
      }
    }

    const bw = Math.ceil(size / 4) + 2;
    const bh = Math.ceil(size / 4) + 2;
    const bloomA = new Float32Array(bw * bh * 3);
    const bloomB = new Float32Array(bw * bh * 3);
    const lightRig = computeLightRig(lightAzimuth, lightElevation);

    shadeOpticalIcePass(
      data,
      bgData,
      hImg,
      mImg,
      fImg,
      bloomA,
      bw,
      size,
      bounds,
      theme,
      sampleStep,
      lightRig
    );
    const bloomStrength = bgMode === 'diagonal' ? BLOOM_STRENGTH_DIAGONAL : BLOOM_STRENGTH_RADIAL;
    applySpecularBloom(data, bloomA, bloomB, bw, bh, size, bounds, bloomStrength);
  }

  /**
   * 1/12六角格子（0 <= r <= q）の生データを極小のパワーオブ2 RGBA8 テクスチャへパックして返す。
   * - 凍結セル (A=255): R/G=16bit精度の高さ, B=鮮度
   * - 未凍結セル (A=0): R=水蒸気密度, G=最寄り氷セルまでの安全距離(0..255)
   * 7,209セルのみを走査するため0.1ms未満で完了し、GPU側で画面実解像度へ直接展開できる。
   */
  buildHexTextureData(sim) {
    const cacheKey = `${sim.radius}|${sim.stepCount}|${sim.frozenCellCount}|${sim.seed}|${sim.temperature}|${sim.humidity}`;
    if (this.hexTexData && this.hexTexCacheKey === cacheKey && this.hexTexMeta) {
      return {
        data: this.hexTexData,
        ...this.hexTexMeta,
      };
    }

    this.ensureCellBuffers(sim);
    const stride = sim.stride;
    const texSize = nextPow2(stride);
    if (!this.hexTexData || this.hexTexSize !== texSize) {
      this.hexTexData = new Uint8Array(texSize * texSize * 4);
      this.hexTexSize = texSize;
    }

    const tex = this.hexTexData;
    // 有効範囲（stride行×texSize列）を遠方空気（R=0, G=255, B=0, A=0）で初期化
    const activeBytes = stride * texSize * 4;
    for (let ptr = 0; ptr < activeBytes; ptr += 4) {
      tex[ptr] = 0;
      tex[ptr + 1] = 255;
      tex[ptr + 2] = 0;
      tex[ptr + 3] = 0;
    }

    const n = sim.cellCount;
    const qCoords = sim.qCoords;
    const rCoords = sim.rCoords;
    const attached = sim.attached;
    const vapor = sim.vapor;
    const heightBuf = this.heightBuf;
    const freshnessBuf = this.freshnessBuf;
    const airDistBuf = this.airDistBuf;
    const { spanHex, invMaxSafeAirHex, activeRadius, airDistScale } = computeAirSkipMetrics(sim);
    const heightMin = -1.0;
    const invHeightSpan = 65535 / 3.0;

    for (let i = 0; i < n; i++) {
      const ptr = (rCoords[i] * texSize + qCoords[i]) * 4;
      if (attached[i]) {
        const h16 = clamp(Math.round((heightBuf[i] - heightMin) * invHeightSpan), 0, 65535);
        tex[ptr] = (h16 >> 8) & 255;
        tex[ptr + 1] = h16 & 255;
        tex[ptr + 2] = clamp(Math.round(freshnessBuf[i] * 255), 0, 255);
        tex[ptr + 3] = 255;
      } else {
        const safeHex = airDistBuf[i] - AIR_DIST_MARGIN_HEX;
        tex[ptr] = clamp(Math.round(clamp(vapor[i], 0, 1) * 255), 0, 255);
        tex[ptr + 1] = safeHex > 0 ? clamp(Math.round(safeHex * invMaxSafeAirHex), 0, 255) : 0;
        tex[ptr + 2] = 0;
        tex[ptr + 3] = 0;
      }
    }

    const activeHexR = Math.min(sim.radius - 1, sim.maxFrozenRadius + 10);

    this.hexTexCacheKey = cacheKey;
    this.hexTexVersion += 1;
    this.hexTexMeta = {
      texSize,
      stride,
      radius: sim.radius,
      maxFrozenRadius: sim.maxFrozenRadius,
      spanHex,
      activeHexR,
      activeRadius,
      airDistScale,
      version: this.hexTexVersion,
      temperature: sim.temperature,
      humidity: sim.humidity,
    };

    return {
      data: tex,
      ...this.hexTexMeta,
    };
  }

  /**
   * 3D描画用に結晶の高さ・輪郭マスク・鮮度を RGBA8 テクスチャ配列へパックして返す（同状態はキャッシュ再利用）
   */
  buildSurfaceTextureData(sim, preferFullRes = false) {
    const targetSize = preferFullRes ? this.baseBufferSize : this.bufferSize;
    const cacheKey = `${targetSize}|${sim.radius}|${sim.stepCount}|${sim.frozenCellCount}|${sim.seed}|${sim.temperature}|${sim.humidity}`;
    const targetSlot = this.bufferSlots.get(targetSize);
    const cachedTex =
      targetSize === this.bufferSize ? this.surfaceTexData : targetSlot?.surfaceTexData;
    if (cachedTex && this.surfaceTexCacheKey === cacheKey) {
      return {
        data: cachedTex,
        size: targetSize,
        version: this.surfaceTexVersion,
        temperature: sim.temperature,
        humidity: sim.humidity,
        activeRadius: this.surfaceTexActiveRadius,
        airDistScale: this.surfaceTexAirDistScale,
      };
    }

    const prevSize = this.bufferSize;
    if (targetSize !== prevSize) {
      this.activateBufferSize(targetSize);
    }

    try {
      const size = this.bufferSize;
      this.ensureCellBuffers(sim);
      const map = this.ensurePixelMap(sim);
      const { i0Arr, i1Arr, i2Arr, w0Arr, w1Arr, w2Arr, distHexArr, pxPerHex } = map;
      const heightBuf = this.heightBuf;
      const freshnessBuf = this.freshnessBuf;
      const airDistBuf = this.airDistBuf;
      const attached = sim.attached;

      if (!this.surfaceTexData || this.surfaceTexData.length !== size * size * 4) {
        this.surfaceTexData = new Uint8Array(size * size * 4);
      }
      const tex = this.surfaceTexData;
      tex.fill(0);

      const bounds = computeActiveBounds(sim, size, pxPerHex, 4, 1);
      const { activeHexR, padMinY, padMaxY, padMinX, padMaxX } = bounds;
      const { invMaxSafeAirHex, activeRadius, airDistScale } = computeAirSkipMetrics(sim);

      for (let py = padMinY; py <= padMaxY; py++) {
        const rowBase = py * size;
        for (let px = padMinX; px <= padMaxX; px++) {
          const pIdx = rowBase + px;
          const distHex = distHexArr[pIdx];
          if (distHex > activeHexR) {
            const safeHex = distHex - sim.maxFrozenRadius - AIR_DIST_MARGIN_HEX;
            if (safeHex > 0) {
              tex[pIdx * 4 + 3] = clamp(Math.round(safeHex * invMaxSafeAirHex), 0, 255);
            }
            continue;
          }

          const i0 = i0Arr[pIdx];
          const i1 = i1Arr[pIdx];
          const i2 = i2Arr[pIdx];
          const f0 = i0 >= 0 ? attached[i0] : 0;
          const f1 = i1 >= 0 ? attached[i1] : 0;
          const f2 = i2 >= 0 ? attached[i2] : 0;
          if ((f0 | f1 | f2) === 0) {
            const d0 = i0 >= 0 ? airDistBuf[i0] : AIR_DIST_MAX_HEX;
            const d1 = i1 >= 0 ? airDistBuf[i1] : AIR_DIST_MAX_HEX;
            const d2 = i2 >= 0 ? airDistBuf[i2] : AIR_DIST_MAX_HEX;
            const dMin = d0 < d1 ? (d0 < d2 ? d0 : d2) : d1 < d2 ? d1 : d2;
            const safeHex = dMin - AIR_DIST_MARGIN_HEX;
            if (safeHex > 0) {
              tex[pIdx * 4 + 3] = clamp(Math.round(safeHex * invMaxSafeAirHex), 0, 255);
            }
            continue;
          }

          const w0 = w0Arr[pIdx];
          const w1 = w1Arr[pIdx];
          const w2 = w2Arr[pIdx];
          const mask = (f0 ? w0 : 0) + (f1 ? w1 : 0) + (f2 ? w2 : 0);
          if (mask <= 0.05) continue;

          const invMask = 1 / mask;
          const hSum =
            (f0 ? w0 * heightBuf[i0] : 0) +
            (f1 ? w1 * heightBuf[i1] : 0) +
            (f2 ? w2 * heightBuf[i2] : 0);
          const hVal = hSum * invMask * smoothstep(0.16, 0.55, mask);
          const frSum =
            (f0 ? w0 * freshnessBuf[i0] : 0) +
            (f1 ? w1 * freshnessBuf[i1] : 0) +
            (f2 ? w2 * freshnessBuf[i2] : 0);
          const fVal = frSum * invMask;

          const ptr = pIdx * 4;
          tex[ptr] = clamp(Math.round((hVal / 1.38) * 255), 0, 255);
          tex[ptr + 1] = clamp(Math.round(mask * 255), 0, 255);
          tex[ptr + 2] = clamp(Math.round(fVal * 255), 0, 255);
          tex[ptr + 3] = 0;
        }
      }

      this.surfaceTexCacheKey = cacheKey;
      this.surfaceTexVersion += 1;
      this.surfaceTexActiveRadius = activeRadius;
      this.surfaceTexAirDistScale = airDistScale;
      return {
        data: tex,
        size,
        version: this.surfaceTexVersion,
        temperature: sim.temperature,
        humidity: sim.humidity,
        activeRadius,
        airDistScale,
      };
    } finally {
      if (targetSize !== prevSize) {
        this.activateBufferSize(prevSize);
      }
    }
  }

  blitToCanvas(source, smoothingQuality = 'high') {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    this.ctx.clearRect(0, 0, cw, ch);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = smoothingQuality;
    this.ctx.drawImage(source, 0, 0, cw, ch);
  }

  render(sim) {
    this.lastRenderedHighRes = false;
    if (this.renderOverride && this.renderOverride(sim)) {
      return;
    }
    this.renderFast(sim);
    this.offCtx.putImageData(this.imageData, 0, 0);
    this.blitToCanvas(this.offscreen, QUALITY_SMOOTHING[this.qualityTier] || 'high');
  }

  /**
   * 静止完了時向けの高精細仕上げ描画（Retina等の表示キャンバス解像度に合わせて最大maxSizeまで1枚描画）
   */
  renderHighRes(sim, maxSize = 1024) {
    this.setQualityTier(0);
    if (this.renderOverride && this.renderOverride(sim, { highResStill: true })) {
      this.lastRenderedHighRes = true;
      return;
    }
    const clampedMax = Math.max(this.baseBufferSize, Math.round(finiteOr(maxSize, 1024)));
    const targetSize = clamp(
      Math.round(Math.max(this.canvas.width, this.canvas.height) / 4) * 4,
      this.baseBufferSize,
      clampedMax
    );
    if (targetSize <= this.baseBufferSize) {
      this.render(sim);
      this.lastRenderedHighRes = true;
      return;
    }

    const hiCanvas = this.renderExportCanvas(sim, targetSize);
    try {
      this.blitToCanvas(hiCanvas, 'high');
      this.lastRenderedHighRes = true;
    } finally {
      hiCanvas.width = 0;
      hiCanvas.height = 0;
    }
  }

  captureThumbnail() {
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 280;
    thumbCanvas.height = 280;
    const tCtx = thumbCanvas.getContext('2d');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    const source =
      this.lastRenderedHighRes && this.canvas && this.canvas.width > 0
        ? this.canvas
        : this.offscreen;
    tCtx.drawImage(source, 0, 0, 280, 280);
    return thumbCanvas.toDataURL('image/jpeg', 0.84);
  }

  renderExportCanvas(sim, size, pose = null) {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = size;
    exportCanvas.height = size;
    try {
      const eCtx = exportCanvas.getContext('2d');
      const imgData = eCtx.createImageData(size, size);
      this.renderToImageData(sim, imgData, size, pose);
      eCtx.putImageData(imgData, 0, 0);
      return exportCanvas;
    } catch (err) {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
      throw err;
    }
  }

  exportHighResPng(sim, size = 1400, pose = null) {
    const exportCanvas = this.renderExportCanvas(sim, size, pose);
    try {
      return exportCanvas.toDataURL('image/png');
    } finally {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    }
  }

  exportHighResPngBlob(sim, size = 1400, pose = null) {
    const exportCanvas = this.renderExportCanvas(sim, size, pose);
    const cleanup = () => {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    };

    return new Promise((resolve, reject) => {
      if (typeof exportCanvas.toBlob === 'function') {
        exportCanvas.toBlob((blob) => {
          cleanup();
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('PNGデータの生成に失敗しました'));
          }
        }, 'image/png');
        return;
      }
      try {
        const dataUrl = exportCanvas.toDataURL('image/png');
        cleanup();
        resolve(dataUrl);
      } catch (err) {
        cleanup();
        reject(err);
      }
    });
  }
}
