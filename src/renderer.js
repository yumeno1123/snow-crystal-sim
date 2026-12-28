import { BACKDROP_THEMES } from './presets.js?v=20261228-16';

const TWO_INV_SQRT3 = 2 / Math.sqrt(3);
const HIST_BINS = 64;
const DISPLAY_MARGIN_SCALE = 1.07;

// 斜光暗視野照明（主光＋反対側の補助リム光）の固定ベクトル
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

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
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

function writeLerpRgb(data, ptr, fromRgb, toRgb, t) {
  data[ptr] = Math.round(fromRgb[0] + (toRgb[0] - fromRgb[0]) * t);
  data[ptr + 1] = Math.round(fromRgb[1] + (toRgb[1] - fromRgb[1]) * t);
  data[ptr + 2] = Math.round(fromRgb[2] + (toRgb[2] - fromRgb[2]) * t);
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
        // 右上の明るい銀白から左下の深い瑠璃色へなめらかに移ろう斜光グラデーション
        const rawT = clamp(0.56 + (-nx * 0.32 + ny * 0.88) * 0.56, 0, 1);
        const t = smoothstep(0.0, 1.0, rawT);
        if (t < 0.48) {
          writeLerpRgb(data, ptr, topRight, mid, t / 0.48);
        } else {
          writeLerpRgb(data, ptr, mid, bottomLeft, (t - 0.48) / 0.52);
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
      writeLerpRgb(data, ptr, inner, outer, smoothstep(0.0, 1.15, r));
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
  return {
    activeHexR,
    minY,
    maxY,
    minX,
    maxX,
    padMinY: Math.max(0, minY - sampleStep),
    padMaxY: Math.min(size - 1, maxY + sampleStep),
    padMinX: Math.max(0, minX - sampleStep),
    padMaxX: Math.min(size - 1, maxX + sampleStep),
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
  const mist = smoothstep(0.62, 0.88, vAvg) * fade * fade * 0.08;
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
  hImg[pIdx] = hSum * invMask * smoothstep(0.18, 0.55, mask);

  const frSum =
    (f0 ? w0 * freshnessBuf[i0] : 0) +
    (f1 ? w1 * freshnessBuf[i1] : 0) +
    (f2 ? w2 * freshnessBuf[i2] : 0);
  fImg[pIdx] = frSum * invMask;
}

/**
 * 凍結セル同士のみで複数パス平滑化し、外周輪郭を鈍らせずに内部の細かい凹凸だけ均した基準面を作る。
 */
function smoothFrozenHeights(bufA, bufB, attached, neighbors, cellCount, passes = 4) {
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
 * 画面空間の3×3 Sobel勾配と曲率（ラプラシアン）を用いて、
 * 透明なガラス氷の背景屈折・純白の鋭い輝き・反対斜面の深い屈折影を合成する。
 * 成長から時間が経った内側ほど細かい線を溶かし、大きな骨格と育つ縁を残す。
 */
function shadeOpticalIcePass(data, bgData, hImg, mImg, fImg, size, bounds, theme, sampleStep = 1) {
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
  // 画面解像度に合わせて屈折シフト量を比例させ、ライブ表示とPNG書き出しで同じ屈折感にする
  const refrPx = (size / 520) * (isDiagonal ? 165 : 46) * refractStrength;

  const rowStep = size * sampleStep;
  const startY = Math.max(sampleStep, minY);
  const endY = Math.min(size - 1 - sampleStep, maxY);
  const startX = Math.max(sampleStep, minX);
  const endX = Math.min(size - 1 - sampleStep, maxX);

  for (let py = startY; py <= endY; py++) {
    const row = py * size;
    for (let px = startX; px <= endX; px++) {
      const pIdx = row + px;
      const mask = mImg[pIdx];
      if (mask <= 0.31) continue;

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

      // 滑らかな画面空間法線と曲率（三角メッシュのギザつきを完全に排除）
      const gx = (hTR + 2 * hR + hBR - (hTL + 2 * hL + hBL)) * 0.25;
      const gy = (hBL + 2 * hB + hBR - (hTL + 2 * hT + hTR)) * 0.25;
      const lap = hC - (hT + hB + hL + hR) * 0.25;
      const ridge = clamp(lap * 9.5, 0, 0.95);
      const groove = clamp(-lap * 9.5, 0, 0.95);

      // 外周輪郭の向き（外向き法線）から、光の当たる縁と暗い屈折縁を切り分ける
      const mgx = mImg[pIdx + sampleStep] - mImg[pIdx - sampleStep];
      const mgy = mImg[pIdx + rowStep] - mImg[pIdx - rowStep];
      let outerRim = 0;
      let litRim = 0;
      let shadowRim = 0;
      let ex = 0;
      let ey = 0;
      if (mgx !== 0 || mgy !== 0) {
        const mLen = Math.hypot(mgx, mgy);
        outerRim = clamp(mLen * 1.18, 0, 1);
        if (mLen > 0.001) {
          const invLen = -1 / mLen;
          ex = mgx * invLen;
          ey = mgy * invLen;
          const rimDot1 = ex * L1X + ey * L1Y;
          const rimDot2 = ex * L2X + ey * L2Y;
          litRim = outerRim * clamp(Math.max(0, rimDot1) * 0.95 + Math.max(0, rimDot2) * 0.45, 0, 1);
          shadowRim = outerRim * clamp(Math.max(0, -rimDot1) * 0.85, 0, 1);
        }
      }

      const nx = -gx * 5.6;
      const ny = -gy * 5.6;
      const nInv = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
      const nnx = nx * nInv;
      const nny = ny * nInv;
      const nnz = nInv;

      // 主光＋反対側補助光による斜光ライティング
      const diff1 = Math.max(0, nnx * L1X + nny * L1Y + nnz * L1Z);
      const diff2 = Math.max(0, nnx * L2X + nny * L2Y + nnz * L2Z);
      // 光源と逆向きに傾いた切子面（深い屈折影が入る側）
      const backTilt = clamp(-(nnx * L1X + nny * L1Y) * 1.35, 0, 1);

      const nh1 = Math.max(0, nnx * H1X + nny * H1Y + nnz * H1Z);
      const s1_2 = nh1 * nh1;
      const s1_4 = s1_2 * s1_2;
      const s1_8 = s1_4 * s1_4;
      const s1_16 = s1_8 * s1_8;
      const spec1 = s1_16 * s1_8 * s1_4 * s1_2; // nh1^30

      const nh2 = Math.max(0, nnx * H2X + nny * H2Y + nnz * H2Z);
      const s2_2 = nh2 * nh2;
      const s2_4 = s2_2 * s2_2;
      const s2_16 = s2_4 * s2_4 * s2_4 * s2_4;
      const spec2 = s2_16 * s2_4; // nh2^20

      // 境界の段差で一律に白くならないよう、外周付近のフレネルと稜線は光の向きで強弱をつける
      const omz = 1 - nnz;
      const rawFresnel = clamp(omz * Math.sqrt(omz) * 2.15, 0, 1);
      const dirFactor = clamp(0.18 + diff1 * 0.96 + diff2 * 0.42, 0.18, 1.0);
      const edgeScale = 1 - outerRim * (1 - dirFactor);

      // 成長から時間が経った内側ほど細かい線を透かして消し、強い骨格の筋と外周・育つ先端を残す
      const fresh = fImg[pIdx];
      const clearMask = (1 - outerRim) * (1 - fresh);
      const ridgeKeep = 1 - clearMask * (1 - smoothstep(0.18, 0.52, ridge) * 0.52);
      const slopeKeep = 1 - clearMask * (1 - smoothstep(0.18, 0.54, rawFresnel) * 0.50);
      const grooveKeep = 1 - clearMask * 0.58;
      const specKeep = 0.42 + 0.58 * slopeKeep;

      const fresnel = rawFresnel * edgeScale * slopeKeep;
      const ridgeDir = ridge * edgeScale * ridgeKeep;
      const effGroove = groove * grooveKeep;
      const effBackTilt = backTilt * slopeKeep;
      const effSpec1 = spec1 * specKeep;
      const effSpec2 = spec2 * specKeep;
      const thickness = clamp((hC - 0.22) / 0.96, 0, 1);

      // 1. 本物のガラス屈折（スネルの法則）：外向きの斜面ほど反対側の背景色を引き込む（微小な色分散つき）
      const ptr = pIdx * 4;
      let bgR = data[ptr];
      let bgG = data[ptr + 1];
      let bgB = data[ptr + 2];

      const tiltMag = Math.abs(nnx) + Math.abs(nny) + outerRim;
      if (bgData && tiltMag > 0.03) {
        const refrScale = 0.35 + 0.65 * slopeKeep;
        const rvx = nnx * refrScale + ex * outerRim * 1.15;
        const rvy = nny * refrScale + ey * outerRim * 1.15;
        const dxG = rvx * refrPx;
        const dyG = rvy * refrPx;

        // 微細なプリズム色分散（氷の屈折率差により反対側へ曲げてサンプル）
        const rx = clamp(Math.round(px - dxG * 0.93), 0, maxCoord);
        const ry = clamp(Math.round(py - dyG * 0.93), 0, maxCoord);
        const gxPx = clamp(Math.round(px - dxG), 0, maxCoord);
        const gyPx = clamp(Math.round(py - dyG), 0, maxCoord);
        const bx = clamp(Math.round(px - dxG * 1.08), 0, maxCoord);
        const by = clamp(Math.round(py - dyG * 1.08), 0, maxCoord);

        const refrMix = clamp(
          alpha * (rawFresnel * slopeKeep * (isDiagonal ? 1.45 : 1.1) + outerRim * 0.96),
          0,
          0.98
        );
        const refrR = bgData[(ry * size + rx) * 4];
        const refrG = bgData[(gyPx * size + gxPx) * 4 + 1];
        const refrB = bgData[(by * size + bx) * 4 + 2];

        bgR += (refrR - bgR) * refrMix;
        bgG += (refrG - bgG) * refrMix;
        bgB += (refrB - bgB) * refrMix;
      }

      // 2. 切子面の裏側・くぼみに入る「深い瑠璃色の屈折影」（純白の線のすぐ隣を引き締める）
      const upperBevelShadow = isDiagonal
        ? clamp((-nny * slopeKeep * 0.72 + Math.max(0, -ey) * outerRim * 0.95), 0, 1)
        : 0;
      const darkRefract = clamp(
        alpha *
          bevelShadowStrength *
          (effGroove * 0.78 +
            effBackTilt * 0.56 +
            shadowRim * (isDiagonal ? 0.52 : 0.44) +
            upperBevelShadow * 0.65),
        0,
        0.86
      );
      bgR += (drR - bgR) * darkRefract;
      bgG += (drG - bgG) * darkRefract;
      bgB += (drB - bgB) * darkRefract;

      // 3. ガラス本体の透過と、純白にきらめく宝石エッジ・骨格リブ
      const glassOpacity = clamp(
        glassBaseOpacity +
          thickness * thickness * 0.018 +
          fresnel * 0.42 +
          outerRim * 0.08 +
          litRim * 0.48 +
          ridgeDir * 0.36 +
          effSpec1 * 0.72 +
          effSpec2 * 0.34,
        0,
        0.96
      );

      const midMix = thickness * 0.48;
      let r = baseR + midMix * spanR + diff1 * 30 + diff2 * 15 - effGroove * grR;
      let g = baseG + midMix * spanG + diff1 * 34 + diff2 * 18 - effGroove * grG;
      let b = baseB + midMix * spanB + diff1 * 26 + diff2 * 20 - effGroove * grB;

      // 縁と斜面は透明感のある氷白（iceMid）へ寄せ、強い光・稜線・鏡面反射で純白（iceBright）へ抜ける
      const iceGlow = clamp(fresnel * 0.56 + litRim * 0.62 + outerRim * 0.16, 0, 0.92);
      r += (midR - r) * iceGlow;
      g += (midG - g) * iceGlow;
      b += (midB - b) * iceGlow;

      const shine = clamp(
        fresnel * dirFactor * 0.52 +
          litRim * 0.74 +
          ridgeDir * 0.72 +
          effSpec1 * 1.0 +
          effSpec2 * 0.62,
        0,
        0.98
      );
      r += (brR - r) * shine;
      g += (brG - g) * shine;
      b += (brB - b) * shine;

      // ごく繊細な光学分散ハイライト
      r = clamp(r + effSpec2 * 14 - effSpec1 * 3, 0, 255);
      g = clamp(g + effSpec1 * 4, 0, 255);
      b = clamp(b + effSpec1 * 14, 0, 255);

      const op = alpha * glassOpacity;
      const invOp = 1 - op;
      data[ptr] = Math.round(bgR * invOp + r * op);
      data[ptr + 1] = Math.round(bgG * invOp + g * op);
      data[ptr + 2] = Math.round(bgB * invOp + b * op);
    }
  }
}

export class SnowCrystalRenderer {
  constructor(canvas, bufferSize = 520) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bufferSize = bufferSize;

    this.offscreen = document.createElement('canvas');
    this.offscreen.width = bufferSize;
    this.offscreen.height = bufferSize;
    this.offCtx = this.offscreen.getContext('2d');
    this.imageData = this.offCtx.createImageData(bufferSize, bufferSize);

    // 画面空間法線計算用の再利用バッファ（フレームごとのGC発生を防止）
    this.heightImg = new Float32Array(bufferSize * bufferSize);
    this.maskImg = new Float32Array(bufferSize * bufferSize);
    this.freshnessImg = new Float32Array(bufferSize * bufferSize);
    this.histBins = new Uint32Array(HIST_BINS);

    this.theme = BACKDROP_THEMES[0];
    this.bgCache = null;
    this.bgCacheSize = 0;
    this.bgCacheThemeId = '';

    this.pixelMap = null;
    this.pixelMapRadius = 0;

    this.heightBuf = null;
    this.rawHeightBuf = null;
    this.smoothBufA = null;
    this.smoothBufB = null;
    this.freshnessBuf = null;
  }

  setTheme(themeId) {
    const found = BACKDROP_THEMES.find((t) => t.id === themeId);
    if (found) {
      this.theme = found;
    }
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
   * 結晶氷質量 c[i] を 2%〜98.5% パーセンタイルで正規化し、
   * 成長から時間が経った内側ほど細かい凹凸をなめらかに溶かしつつ
   * 大きな骨格の筋と育ったばかりの縁を際立たせる高さ場・鮮度場を作る。
   */
  ensureCellBuffers(sim) {
    const n = sim.cellCount;
    if (!this.heightBuf || this.heightBuf.length !== n) {
      this.heightBuf = new Float32Array(n);
      this.rawHeightBuf = new Float32Array(n);
      this.smoothBufA = new Float32Array(n);
      this.smoothBufB = new Float32Array(n);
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
        const h = 0.24 + Math.pow(norm, 0.82) * 0.96;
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

    const smoothed = smoothFrozenHeights(this.smoothBufA, this.smoothBufB, attached, neighbors, n);

    // 古いセルほど細かい線を基準面へ溶かし、太い骨格の段差だけ繊細に残す
    for (let i = 0; i < n; i++) {
      if (!attached[i]) continue;
      const raw = rawHeightBuf[i];
      const smooth = smoothed[i];
      const ageClear = 1 - freshnessBuf[i];
      const majorRibKeep = smoothstep(0.065, 0.25, Math.abs(raw - smooth)) * 0.44;
      const dissolve = ageClear * (0.94 - majorRibKeep);
      heightBuf[i] = raw + (smooth - raw) * dissolve;
    }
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
   * ライブ表示用の高速光学レンダリング（事前キャッシュマップ＋2パスSobel）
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

    const bounds = computeActiveBounds(sim, size, pxPerHex, 2, 1);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo, haloStrength = 0.05, vaporTint, bgMode = 'radial' } = theme;
    const showMist = bgMode !== 'diagonal';

    // Pass 1: 対象領域のみ背景ハロー・水蒸気ヴェール・高さ場/マスク場/鮮度場を構築
    for (let py = padMinY; py <= padMaxY; py++) {
      const rowBase = py * size;
      for (let px = padMinX; px <= padMaxX; px++) {
        const pIdx = rowBase + px;
        hImg[pIdx] = 0;
        mImg[pIdx] = 0;
        fImg[pIdx] = 0;

        const distHex = distHexArr[pIdx];
        if (distHex > activeHexR) continue;

        const ptr = pIdx * 4;
        addColdHalo(data, ptr, distHex, invHaloHex, halo, haloStrength);

        const i0 = i0Arr[pIdx];
        const i1 = i1Arr[pIdx];
        const i2 = i2Arr[pIdx];

        const f0 = i0 >= 0 ? attached[i0] : 0;
        const f1 = i1 >= 0 ? attached[i1] : 0;
        const f2 = i2 >= 0 ? attached[i2] : 0;
        const w0 = w0Arr[pIdx];
        const w1 = w1Arr[pIdx];
        const w2 = w2Arr[pIdx];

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

    // Pass 2: 透明ガラス氷の屈折＆暗視野シェーディング
    shadeOpticalIcePass(data, bgData, hImg, mImg, fImg, size, bounds, theme, 1);
  }

  /**
   * 任意解像度への高精細レンダリング（1400×1400 PNG書き出し用）
   */
  renderToImageData(sim, imageData, size) {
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
    const bounds = computeActiveBounds(sim, size, 1 / hexPerPx, sampleStep + 1, sampleStep);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo, haloStrength = 0.05 } = theme;

    for (let py = padMinY; py <= padMaxY; py++) {
      const dy = py + 0.5 - half;
      const hx = -dy * hexPerPx;
      const rowOffset = py * size;

      for (let px = padMinX; px <= padMaxX; px++) {
        const dx = px + 0.5 - half;
        const hy = dx * hexPerPx;
        const distHex = Math.hypot(hx, hy);
        if (distHex > activeHexR) continue;

        const pIdx = rowOffset + px;
        addColdHalo(data, pIdx * 4, distHex, invHaloHex, halo, haloStrength);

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

    shadeOpticalIcePass(data, bgData, hImg, mImg, fImg, size, bounds, theme, sampleStep);
  }

  render(sim) {
    this.renderFast(sim);
    this.offCtx.putImageData(this.imageData, 0, 0);

    const cw = this.canvas.width;
    const ch = this.canvas.height;
    this.ctx.clearRect(0, 0, cw, ch);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.drawImage(this.offscreen, 0, 0, cw, ch);
  }

  captureThumbnail() {
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 280;
    thumbCanvas.height = 280;
    const tCtx = thumbCanvas.getContext('2d');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(this.offscreen, 0, 0, 280, 280);
    return thumbCanvas.toDataURL('image/jpeg', 0.84);
  }

  renderExportCanvas(sim, size) {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = size;
    exportCanvas.height = size;
    try {
      const eCtx = exportCanvas.getContext('2d');
      const imgData = eCtx.createImageData(size, size);
      this.renderToImageData(sim, imgData, size);
      eCtx.putImageData(imgData, 0, 0);
      return exportCanvas;
    } catch (err) {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
      throw err;
    }
  }

  exportHighResPng(sim, size = 1400) {
    const exportCanvas = this.renderExportCanvas(sim, size);
    try {
      return exportCanvas.toDataURL('image/png');
    } finally {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    }
  }

  exportHighResPngBlob(sim, size = 1400) {
    const exportCanvas = this.renderExportCanvas(sim, size);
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
