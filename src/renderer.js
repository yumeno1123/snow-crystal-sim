import { BACKDROP_THEMES } from './presets.js?v=20261228-12';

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

function fillRadialBackground(data, size, theme) {
  const inner = hexToRgb(theme.bgInner);
  const outer = hexToRgb(theme.bgOuter);
  const half = size * 0.5;
  const invHalf = 1 / half;

  let ptr = 0;
  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5 - half) * invHalf;
    const ny2 = ny * ny;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5 - half) * invHalf;
      const r = Math.min(1.25, Math.sqrt(nx * nx + ny2));
      const t = smoothstep(0.0, 1.15, r);
      data[ptr] = Math.round(inner[0] + (outer[0] - inner[0]) * t);
      data[ptr + 1] = Math.round(inner[1] + (outer[1] - inner[1]) * t);
      data[ptr + 2] = Math.round(inner[2] + (outer[2] - inner[2]) * t);
      data[ptr + 3] = 255;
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

function addColdHalo(data, ptr, distHex, invHaloHex, halo) {
  const hRatio = 1 - distHex * invHaloHex;
  if (hRatio <= 0) return;
  const haloStr = hRatio * hRatio * 0.14;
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

function writeSurfaceSample(hImg, mImg, pIdx, heightBuf, i0, i1, i2, f0, f1, f2, w0, w1, w2) {
  const mask = w0 * f0 + w1 * f1 + w2 * f2;
  mImg[pIdx] = mask;
  if (mask > 0.05) {
    const hSum =
      (f0 ? w0 * heightBuf[i0] : 0) +
      (f1 ? w1 * heightBuf[i1] : 0) +
      (f2 ? w2 * heightBuf[i2] : 0);
    hImg[pIdx] = (hSum / mask) * smoothstep(0.18, 0.55, mask);
  }
}

/**
 * 画面空間の3×3 Sobel勾配と曲率（ラプラシアン）を用いて、
 * 透明なガラス氷の透過・エッジのフレネル光・内部リブの輝きを合成する。
 */
function shadeOpticalIcePass(data, hImg, mImg, size, bounds, theme, sampleStep = 1) {
  const { minY, maxY, minX, maxX } = bounds;
  const { iceBase, iceMid, iceBright, grooveShadow, glassBaseOpacity } = theme;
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
  const grR = grooveShadow[0];
  const grG = grooveShadow[1];
  const grB = grooveShadow[2];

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
      const ridge = clamp(lap * 9.0, 0, 0.85);
      const groove = clamp(-lap * 9.0, 0, 0.9);

      // 外周輪郭の向き（外向き法線）から、光の当たる縁だけ自然に光らせる
      const mgx = mImg[pIdx + sampleStep] - mImg[pIdx - sampleStep];
      const mgy = mImg[pIdx + rowStep] - mImg[pIdx - rowStep];
      let outerRim = 0;
      let litRim = 0;
      if (mgx !== 0 || mgy !== 0) {
        const mLen = Math.hypot(mgx, mgy);
        outerRim = clamp(mLen * 1.15, 0, 1);
        if (mLen > 0.001) {
          const invLen = -1 / mLen;
          const ex = mgx * invLen;
          const ey = mgy * invLen;
          const rimDot1 = Math.max(0, ex * L1X + ey * L1Y);
          const rimDot2 = Math.max(0, ex * L2X + ey * L2Y);
          litRim = outerRim * clamp(rimDot1 * 0.92 + rimDot2 * 0.32, 0, 1);
        }
      }

      const nx = -gx * 5.0;
      const ny = -gy * 5.0;
      const nInv = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
      const nnx = nx * nInv;
      const nny = ny * nInv;
      const nnz = nInv;

      // 主光＋反対側補助光による斜光ライティング
      const diff1 = Math.max(0, nnx * L1X + nny * L1Y + nnz * L1Z);
      const diff2 = Math.max(0, nnx * L2X + nny * L2Y + nnz * L2Z);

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
      const rawFresnel = clamp(omz * Math.sqrt(omz) * 1.85, 0, 1);
      const dirFactor = clamp(0.16 + diff1 * 0.95 + diff2 * 0.38, 0.16, 1.0);
      const edgeScale = 1 - outerRim * (1 - dirFactor);
      const fresnel = rawFresnel * edgeScale;
      const ridgeDir = ridge * edgeScale;
      const thickness = clamp((hC - 0.22) / 0.96, 0, 1);

      const glassOpacity = clamp(
        glassBaseOpacity +
          thickness * thickness * 0.13 +
          fresnel * 0.36 +
          outerRim * 0.05 +
          litRim * 0.22 +
          ridgeDir * 0.22 +
          spec1 * 0.52 +
          spec2 * 0.26,
        0,
        0.86
      );

      const midMix = thickness * 0.62;
      let r = baseR + midMix * spanR + diff1 * 28 + diff2 * 14 - groove * grR;
      let g = baseG + midMix * spanG + diff1 * 32 + diff2 * 17 - groove * grG;
      let b = baseB + midMix * spanB + diff1 * 24 + diff2 * 19 - groove * grB;

      // 縁と斜面はまず淡い氷色（iceMid）へ寄せ、白ハイライト（iceBright）は強い光・鏡面反射に絞る
      const iceGlow = clamp(fresnel * 0.42 + litRim * 0.45 + outerRim * 0.10, 0, 0.85);
      r += (midR - r) * iceGlow;
      g += (midG - g) * iceGlow;
      b += (midB - b) * iceGlow;

      const shine = clamp(
        fresnel * dirFactor * 0.28 +
          litRim * litRim * 0.38 +
          ridgeDir * 0.46 +
          spec1 * 1.0 +
          spec2 * 0.48,
        0,
        0.92
      );
      r += (brR - r) * shine;
      g += (brG - g) * shine;
      b += (brB - b) * shine;

      // ごく繊細な光学分散（暗視野斜光の微かな青・暖ハイライト差）
      r = clamp(r + spec2 * 14 - spec1 * 4, 0, 255);
      g = clamp(g + spec1 * 4, 0, 255);
      b = clamp(b + spec1 * 16, 0, 255);

      const ptr = pIdx * 4;
      const op = alpha * glassOpacity;
      const invOp = (1 - op) * (1 - groove * 0.24);
      data[ptr] = Math.round(data[ptr] * invOp + r * op);
      data[ptr + 1] = Math.round(data[ptr + 1] * invOp + g * op);
      data[ptr + 2] = Math.round(data[ptr + 2] * invOp + b * op);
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
    this.histBins = new Uint32Array(HIST_BINS);

    this.theme = BACKDROP_THEMES[0];
    this.bgCache = null;
    this.bgCacheSize = 0;
    this.bgCacheThemeId = '';

    this.pixelMap = null;
    this.pixelMapRadius = 0;

    this.heightBuf = null;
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
    fillRadialBackground(buf, size, this.theme);

    this.bgCache = buf;
    this.bgCacheSize = size;
    this.bgCacheThemeId = this.theme.id;
    return buf;
  }

  /**
   * 結晶氷質量 c[i] を 2%〜98.5% パーセンタイルで正規化し、
   * 極端な1点スパイクに潰されず内部の筋・段差・年輪がくっきり映える高さ場を作る。
   */
  ensureCellBuffers(sim) {
    const n = sim.cellCount;
    if (!this.heightBuf || this.heightBuf.length !== n) {
      this.heightBuf = new Float32Array(n);
    }

    const attached = sim.attached;
    const crystalMass = sim.crystalMass;
    const heightBuf = this.heightBuf;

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
    for (let i = 0; i < n; i++) {
      if (attached[i]) {
        const norm = clamp((crystalMass[i] - minC) * invRange, 0, 1);
        heightBuf[i] = 0.24 + Math.pow(norm, 0.82) * 0.96;
      }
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

    data.set(this.ensureBgBuffer(size));
    this.ensureCellBuffers(sim);

    const map = this.ensurePixelMap(sim);
    const { i0Arr, i1Arr, i2Arr, w0Arr, w1Arr, w2Arr, distHexArr, pxPerHex } = map;
    const heightBuf = this.heightBuf;
    const attached = sim.attached;
    const vapor = sim.vapor;
    const hImg = this.heightImg;
    const mImg = this.maskImg;

    const bounds = computeActiveBounds(sim, size, pxPerHex, 2, 1);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo, vaporTint } = theme;

    // Pass 1: 対象領域のみ背景ハロー・水蒸気ヴェール・高さ場/マスク場を構築
    for (let py = padMinY; py <= padMaxY; py++) {
      const rowBase = py * size;
      for (let px = padMinX; px <= padMaxX; px++) {
        const pIdx = rowBase + px;
        hImg[pIdx] = 0;
        mImg[pIdx] = 0;

        const distHex = distHexArr[pIdx];
        if (distHex > activeHexR) continue;

        const ptr = pIdx * 4;
        addColdHalo(data, ptr, distHex, invHaloHex, halo);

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
          continue;
        }

        writeSurfaceSample(hImg, mImg, pIdx, heightBuf, i0, i1, i2, f0, f1, f2, w0, w1, w2);
      }
    }

    // Pass 2: 透明ガラス氷の暗視野シェーディング
    shadeOpticalIcePass(data, hImg, mImg, size, bounds, theme, 1);
  }

  /**
   * 任意解像度への高精細レンダリング（1400×1400 PNG書き出し用）
   */
  renderToImageData(sim, imageData, size) {
    const data = imageData.data;
    const theme = this.theme;
    this.ensureCellBuffers(sim);
    fillRadialBackground(data, size, theme);

    const heightBuf = this.heightBuf;
    const attached = sim.attached;
    const hImg = new Float32Array(size * size);
    const mImg = new Float32Array(size * size);

    const half = size * 0.5;
    const hexPerPx = computeHexPerPx(sim.radius, half);
    const sampleStep = Math.max(1, Math.round(size / 540));
    const bounds = computeActiveBounds(sim, size, 1 / hexPerPx, sampleStep + 1, sampleStep);
    const { activeHexR, padMinY, padMaxY, padMinX, padMaxX, invHaloHex } = bounds;
    const { haloColor: halo } = theme;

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
        addColdHalo(data, pIdx * 4, distHex, invHaloHex, halo);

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

        writeSurfaceSample(hImg, mImg, pIdx, heightBuf, i0, i1, i2, f0, f1, f2, w0, w1, w2);
      }
    }

    shadeOpticalIcePass(data, hImg, mImg, size, bounds, theme, sampleStep);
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
