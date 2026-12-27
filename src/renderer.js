import { BACKDROP_THEMES } from './presets.js';

const INV_SQRT3 = 1 / Math.sqrt(3);
const TWO_INV_SQRT3 = 2 / Math.sqrt(3);

// 斜光照明と鏡面ハイライト用の固定ベクトル
const L1X = -0.54;
const L1Y = -0.71;
const L1Z = 0.45;
const H1_LEN = Math.hypot(L1X, L1Y, L1Z + 1);
const H1X = L1X / H1_LEN;
const H1Y = L1Y / H1_LEN;
const H1Z = (L1Z + 1) / H1_LEN;
const L2X = 0.58;
const L2Y = 0.56;
const L2Z = 0.59;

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

function computeActiveBounds(sim, size, pxPerHex) {
  const half = size * 0.5;
  const activeHexR = Math.min(sim.radius - 2, sim.maxFrozenRadius + 10);
  const activePxR = Math.ceil(activeHexR * pxPerHex);
  return {
    activeHexR,
    minY: Math.max(0, Math.floor(half - activePxR)),
    maxY: Math.min(size - 1, Math.ceil(half + activePxR)),
    minX: Math.max(0, Math.floor(half - activePxR)),
    maxX: Math.min(size - 1, Math.ceil(half + activePxR)),
    invHaloHex: 1 / Math.max(14, sim.maxFrozenRadius + 9),
  };
}

function addColdHalo(data, ptr, distHex, invHaloHex, halo) {
  const hRatio = 1 - distHex * invHaloHex;
  if (hRatio <= 0) return;
  const haloStr = hRatio * hRatio * 0.19;
  data[ptr] = Math.min(255, data[ptr] + halo[0] * haloStr);
  data[ptr + 1] = Math.min(255, data[ptr + 1] + halo[1] * haloStr);
  data[ptr + 2] = Math.min(255, data[ptr + 2] + halo[2] * haloStr);
}

function blendIcePixel(
  data,
  ptr,
  iceDeep,
  iceMid,
  iceBright,
  frozenMask,
  alpha,
  height,
  dHdq,
  dHdr
) {
  const gxScreen = -INV_SQRT3 * dHdq + TWO_INV_SQRT3 * dHdr;
  const gyScreen = -dHdq;

  const nx = -gxScreen * 2.2;
  const ny = -gyScreen * 2.2;
  const nInv = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
  const nnx = nx * nInv;
  const nny = ny * nInv;
  const nnz = nInv;

  const diff1 = Math.max(0, nnx * L1X + nny * L1Y + nnz * L1Z);
  const diff2 = Math.max(0, nnx * L2X + nny * L2Y + nnz * L2Z);
  const ndoth = Math.max(0, nnx * H1X + nny * H1Y + nnz * H1Z);
  const s2 = ndoth * ndoth;
  const s4 = s2 * s2;
  const s8 = s4 * s4;
  const spec = s8 * s8 * 0.72;

  // 透明感と輝きを両立した氷のシェーディング
  const thickness = clamp((height - 0.35) / 1.25, 0, 1);
  const edgeRim = smoothstep(0.94, 0.40, frozenMask) * 0.32;
  const shade = clamp(0.46 + diff1 * 0.48 + diff2 * 0.22 + edgeRim, 0, 1.3);

  const mix1 = clamp(0.32 + thickness * 0.48 + shade * 0.28, 0, 1);
  let r = iceDeep[0] + (iceMid[0] - iceDeep[0]) * mix1;
  let g = iceDeep[1] + (iceMid[1] - iceDeep[1]) * mix1;
  let b = iceDeep[2] + (iceMid[2] - iceDeep[2]) * mix1;

  const brightMix = clamp((shade - 0.42) * 0.78 + spec, 0, 1);
  r += (iceBright[0] - r) * brightMix;
  g += (iceBright[1] - g) * brightMix;
  b += (iceBright[2] - b) * brightMix;

  const opacity = alpha * (0.82 + 0.18 * thickness);
  const invOp = 1 - opacity;

  data[ptr] = Math.round(data[ptr] * invOp + r * opacity);
  data[ptr + 1] = Math.round(data[ptr + 1] * invOp + g * opacity);
  data[ptr + 2] = Math.round(data[ptr + 2] * invOp + b * opacity);
}

export class SnowCrystalRenderer {
  constructor(canvas, bufferSize = 460) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bufferSize = bufferSize;

    this.offscreen = document.createElement('canvas');
    this.offscreen.width = bufferSize;
    this.offscreen.height = bufferSize;
    this.offCtx = this.offscreen.getContext('2d');
    this.imageData = this.offCtx.createImageData(bufferSize, bufferSize);

    this.theme = BACKDROP_THEMES[0];
    this.bgCache = null;
    this.bgCacheSize = 0;
    this.bgCacheThemeId = '';

    // ライブ描画高速化のためのピクセル→六角三角形マッピングキャッシュ
    this.pixelMap = null;
    this.pixelMapRadius = 0;

    // セルごとの事前計算バッファ（フレームごとに1回だけ更新）
    this.heightBuf = null;
    this.frozenBuf = null;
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

  ensureCellBuffers(sim) {
    const n = sim.cellCount;
    if (!this.heightBuf || this.heightBuf.length !== n) {
      this.heightBuf = new Float32Array(n);
      this.frozenBuf = new Uint8Array(n);
    }

    const mass = sim.mass;
    const heightBuf = this.heightBuf;
    const frozenBuf = this.frozenBuf;

    // 結晶ごとの厚みスケールを自動正規化し、繊細な樹枝も厚い六角板も美しく光らせる
    let maxExcess = 0.25;
    for (let i = 0; i < n; i++) {
      const m = mass[i];
      if (m >= 1.0) {
        const ex = m - 1.0;
        if (ex > maxExcess) maxExcess = ex;
      }
    }
    const normInv = 1 / Math.log1p(maxExcess * 4.2);

    for (let i = 0; i < n; i++) {
      const m = mass[i];
      if (m >= 1.0) {
        frozenBuf[i] = 1;
        const rel = Math.log1p((m - 1.0) * 4.2) * normInv;
        heightBuf[i] = 0.42 + rel * 1.18;
      } else {
        frozenBuf[i] = 0;
        heightBuf[i] = 0;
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
    const upperArr = new Uint8Array(total);
    const distHexArr = new Float32Array(total);

    const half = size * 0.5;
    const maxDisplayHexR = sim.radius - 2;
    const hexPerPx = (maxDisplayHexR * 1.08) / half;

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
          upperArr[idx] = 0;
        } else {
          i0Arr[idx] = sim.getCellIndex(q0 + 1, r0 + 1);
          i1Arr[idx] = sim.getCellIndex(q0, r0 + 1);
          i2Arr[idx] = sim.getCellIndex(q0 + 1, r0);
          w0Arr[idx] = fq + fr - 1.0;
          w1Arr[idx] = 1.0 - fq;
          w2Arr[idx] = 1.0 - fr;
          upperArr[idx] = 1;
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
      upperArr,
      distHexArr,
      pxPerHex: 1 / hexPerPx,
    };
    this.pixelMapRadius = sim.radius;
    return this.pixelMap;
  }

  /**
   * ライブ表示用の超高速レンダリング（事前キャッシュマップ使用）
   */
  renderFast(sim) {
    const size = this.bufferSize;
    const data = this.imageData.data;
    const theme = this.theme;

    data.set(this.ensureBgBuffer(size));
    this.ensureCellBuffers(sim);

    const map = this.ensurePixelMap(sim);
    const { i0Arr, i1Arr, i2Arr, w0Arr, w1Arr, w2Arr, upperArr, distHexArr, pxPerHex } = map;
    const heightBuf = this.heightBuf;
    const frozenBuf = this.frozenBuf;
    const mass = sim.mass;

    const { activeHexR, minY, maxY, minX, maxX, invHaloHex } = computeActiveBounds(
      sim,
      size,
      pxPerHex
    );
    const { haloColor: halo, iceDeep, iceMid, iceBright, vaporTint } = theme;

    for (let py = minY; py <= maxY; py++) {
      const rowBase = py * size;
      for (let px = minX; px <= maxX; px++) {
        const pIdx = rowBase + px;
        const distHex = distHexArr[pIdx];
        if (distHex > activeHexR) continue;

        const ptr = pIdx * 4;
        addColdHalo(data, ptr, distHex, invHaloHex, halo);

        const i0 = i0Arr[pIdx];
        const i1 = i1Arr[pIdx];
        const i2 = i2Arr[pIdx];

        const f0 = i0 >= 0 ? frozenBuf[i0] : 0;
        const f1 = i1 >= 0 ? frozenBuf[i1] : 0;
        const f2 = i2 >= 0 ? frozenBuf[i2] : 0;

        // 3頂点すべて未凍結なら水蒸気ヴェールのみ軽量判定してスキップ
        if ((f0 | f1 | f2) === 0) {
          if (i0 >= 0) {
            const mAvg =
              w0Arr[pIdx] * mass[i0] +
              (i1 >= 0 ? w1Arr[pIdx] * mass[i1] : 0) +
              (i2 >= 0 ? w2Arr[pIdx] * mass[i2] : 0);
            if (mAvg > 0.72) {
              const mist = smoothstep(0.72, 1.0, mAvg) * 0.14;
              data[ptr] = Math.min(255, data[ptr] + vaporTint[0] * mist);
              data[ptr + 1] = Math.min(255, data[ptr + 1] + vaporTint[1] * mist);
              data[ptr + 2] = Math.min(255, data[ptr + 2] + vaporTint[2] * mist);
            }
          }
          continue;
        }

        const w0 = w0Arr[pIdx];
        const w1 = w1Arr[pIdx];
        const w2 = w2Arr[pIdx];
        const frozenMask = w0 * f0 + w1 * f1 + w2 * f2;
        const alpha = smoothstep(0.26, 0.54, frozenMask);
        if (alpha <= 0.004) continue;

        const h0 = i0 >= 0 ? heightBuf[i0] : 0;
        const h1 = i1 >= 0 ? heightBuf[i1] : 0;
        const h2 = i2 >= 0 ? heightBuf[i2] : 0;
        const height = w0 * h0 + w1 * h1 + w2 * h2;
        const isUpper = upperArr[pIdx];
        const dHdq = isUpper ? h0 - h1 : h1 - h0;
        const dHdr = isUpper ? h0 - h2 : h2 - h0;

        blendIcePixel(data, ptr, iceDeep, iceMid, iceBright, frozenMask, alpha, height, dHdq, dHdr);
      }
    }
  }

  /**
   * 任意解像度への高品質レンダリング（高精細PNG書き出し用）
   */
  renderToImageData(sim, imageData, size) {
    const data = imageData.data;
    const theme = this.theme;
    this.ensureCellBuffers(sim);
    fillRadialBackground(data, size, theme);

    const heightBuf = this.heightBuf;
    const frozenBuf = this.frozenBuf;
    const half = size * 0.5;
    const hexPerPx = ((sim.radius - 2) * 1.08) / half;
    const { activeHexR, minY, maxY, minX, maxX, invHaloHex } = computeActiveBounds(
      sim,
      size,
      1 / hexPerPx
    );
    const { haloColor: halo, iceDeep, iceMid, iceBright } = theme;

    for (let py = minY; py <= maxY; py++) {
      const dy = py + 0.5 - half;
      const hx = -dy * hexPerPx;
      const rowOffset = py * size;

      for (let px = minX; px <= maxX; px++) {
        const dx = px + 0.5 - half;
        const hy = dx * hexPerPx;
        const distHex = Math.hypot(hx, hy);
        if (distHex > activeHexR) continue;

        const ptr = (rowOffset + px) * 4;
        addColdHalo(data, ptr, distHex, invHaloHex, halo);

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
        let isUpper = 0;

        if (fq + fr <= 1.0) {
          i0 = sim.getCellIndex(q0, r0);
          i1 = sim.getCellIndex(q0 + 1, r0);
          i2 = sim.getCellIndex(q0, r0 + 1);
          w0 = 1.0 - fq - fr;
          w1 = fq;
          w2 = fr;
        } else {
          isUpper = 1;
          i0 = sim.getCellIndex(q0 + 1, r0 + 1);
          i1 = sim.getCellIndex(q0, r0 + 1);
          i2 = sim.getCellIndex(q0 + 1, r0);
          w0 = fq + fr - 1.0;
          w1 = 1.0 - fq;
          w2 = 1.0 - fr;
        }

        const f0 = i0 >= 0 ? frozenBuf[i0] : 0;
        const f1 = i1 >= 0 ? frozenBuf[i1] : 0;
        const f2 = i2 >= 0 ? frozenBuf[i2] : 0;
        if ((f0 | f1 | f2) === 0) continue;

        const frozenMask = w0 * f0 + w1 * f1 + w2 * f2;
        const alpha = smoothstep(0.26, 0.54, frozenMask);
        if (alpha <= 0.004) continue;

        const h0 = i0 >= 0 ? heightBuf[i0] : 0;
        const h1 = i1 >= 0 ? heightBuf[i1] : 0;
        const h2 = i2 >= 0 ? heightBuf[i2] : 0;
        const height = w0 * h0 + w1 * h1 + w2 * h2;
        const dHdq = isUpper ? h0 - h1 : h1 - h0;
        const dHdr = isUpper ? h0 - h2 : h2 - h0;

        blendIcePixel(data, ptr, iceDeep, iceMid, iceBright, frozenMask, alpha, height, dHdq, dHdr);
      }
    }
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

  exportHighResPng(sim, size = 1400) {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = size;
    exportCanvas.height = size;
    const eCtx = exportCanvas.getContext('2d');
    const imgData = eCtx.createImageData(size, size);
    this.renderToImageData(sim, imgData, size);
    eCtx.putImageData(imgData, 0, 0);
    return exportCanvas.toDataURL('image/png');
  }
}
