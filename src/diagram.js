export const DIAGRAM_TEMP_MIN = -25;
export const DIAGRAM_TEMP_MAX = -1;
export const DIAGRAM_HUMIDITY_MIN = 20;
export const DIAGRAM_HUMIDITY_MAX = 100;

export const SVG_VIEWBOX = {
  width: 360,
  height: 228,
};

export const PLOT_BOX = {
  left: 42,
  top: 16,
  width: 300,
  height: 176,
};

const PLOT_RECT_ATTRS = {
  x: PLOT_BOX.left,
  y: PLOT_BOX.top,
  width: PLOT_BOX.width,
  height: PLOT_BOX.height,
  rx: 8,
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const TEMP_TICKS = [-1, -5, -10, -15, -20, -25];
const HUMIDITY_TICKS = [100, 80, 60, 40, 20];
const HUMIDITY_LABEL_TICKS = [100, 60, 20];

const DOUBLE_TAP_MAX_MS = 340;
const DOUBLE_TAP_MAX_DIST_PX = 28;
const TAP_MAX_DRAG_PX = 10;

const TEMP_ZONES = [
  { from: -1, to: -4.5, tint: 'rgba(130, 185, 240, 0.055)' },
  { from: -4.5, to: -10, tint: 'rgba(155, 210, 250, 0.03)' },
  { from: -10, to: -19.5, tint: 'rgba(143, 211, 244, 0.085)' },
  { from: -19.5, to: -25, tint: 'rgba(110, 155, 225, 0.055)' },
];

const PRESET_LABEL_LAYOUT = {
  plate: { dx: 10, dy: 4, anchor: 'start' },
  'needle-star': { dx: 0, dy: -12, anchor: 'middle' },
  sectored: { dx: 0, dy: 18, anchor: 'middle' },
  dendrite: { dx: 4, dy: 18, anchor: 'middle' },
  fern: { dx: 10, dy: 4, anchor: 'start' },
  'cold-plate': { dx: -10, dy: 4, anchor: 'end' },
};

function clamp(value, min, max, fallback = min) {
  if (!Number.isFinite(value)) return fallback;
  return value < min ? min : value > max ? max : value;
}

/**
 * 気温（左=-1℃、右=-25℃）と水蒸気量（下=20%、上=100%）を
 * 2次元グラフ上のSVG座標へ変換する。
 */
export function conditionToDiagramPoint(temperature, humidity, box = PLOT_BOX) {
  const t = clamp(temperature, DIAGRAM_TEMP_MIN, DIAGRAM_TEMP_MAX, -14.5);
  const h = clamp(humidity, DIAGRAM_HUMIDITY_MIN, DIAGRAM_HUMIDITY_MAX, 76);
  const nx = (DIAGRAM_TEMP_MAX - t) / (DIAGRAM_TEMP_MAX - DIAGRAM_TEMP_MIN);
  const ny = (DIAGRAM_HUMIDITY_MAX - h) / (DIAGRAM_HUMIDITY_MAX - DIAGRAM_HUMIDITY_MIN);
  return {
    x: box.left + nx * box.width,
    y: box.top + ny * box.height,
    nx,
    ny,
  };
}

/**
 * 2次元グラフ上のSVG座標を気温（0.5℃刻み）・水蒸気量（1%刻み）へ逆変換する。
 */
export function diagramPointToCondition(x, y, box = PLOT_BOX) {
  const nx = clamp((x - box.left) / box.width, 0, 1, 0.5);
  const ny = clamp((y - box.top) / box.height, 0, 1, 0.5);
  const rawTemp = DIAGRAM_TEMP_MAX - nx * (DIAGRAM_TEMP_MAX - DIAGRAM_TEMP_MIN);
  const rawHum = DIAGRAM_HUMIDITY_MAX - ny * (DIAGRAM_HUMIDITY_MAX - DIAGRAM_HUMIDITY_MIN);
  const temperature = clamp(
    Math.round(rawTemp * 2) / 2,
    DIAGRAM_TEMP_MIN,
    DIAGRAM_TEMP_MAX,
    -14.5
  );
  const humidity = clamp(
    Math.round(rawHum),
    DIAGRAM_HUMIDITY_MIN,
    DIAGRAM_HUMIDITY_MAX,
    76
  );
  return { temperature, humidity };
}

function createSvgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (text !== null) {
    el.textContent = text;
  }
  return el;
}

/**
 * 中谷ダイヤグラム風の2次元環境マップUI。
 * グラフ上のタップ・ドラッグで気温と水蒸気量を同時変更でき、
 * プリセット名のタップで代表結晶へ素早く切り替えられる。
 */
export class ConditionDiagram {
  constructor(container, { presets, onChange, onSelectPreset, onRestartAt = null }) {
    this.container = container;
    this.presets = presets;
    this.onChange = onChange;
    this.onSelectPreset = onSelectPreset;
    this.onRestartAt = onRestartAt;

    this.currentTemp = -14.5;
    this.currentHumidity = 76;
    this.activePresetId = null;
    this.pointerSession = null;
    this.lastTap = null;
    this.presetNodes = new Map();

    this.build();
    this.bindEvents();
  }

  build() {
    this.container.innerHTML = '';

    const svg = createSvgEl('svg', {
      class: 'diagram-svg',
      viewBox: `0 0 ${SVG_VIEWBOX.width} ${SVG_VIEWBOX.height}`,
      width: SVG_VIEWBOX.width,
      height: SVG_VIEWBOX.height,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'group',
      'aria-label': '気温と水蒸気量の2次元グラフ（中谷ダイヤグラム）',
    });

    svg.appendChild(this.buildDefs());
    svg.appendChild(
      createSvgEl('rect', {
        ...PLOT_RECT_ATTRS,
        class: 'diagram-plot-bg',
        fill: 'url(#diagram-vapor-grad)',
      })
    );
    svg.appendChild(this.buildZonesAndGrid());
    svg.appendChild(
      createSvgEl('rect', {
        ...PLOT_RECT_ATTRS,
        class: 'diagram-plot-border',
        fill: 'none',
      })
    );
    svg.appendChild(this.buildAxes());
    svg.appendChild(this.buildTrailLayer());
    svg.appendChild(this.buildCrosshairLayer());

    this.hitSurface = createSvgEl('rect', {
      ...PLOT_RECT_ATTRS,
      class: 'diagram-hit-surface',
      fill: 'transparent',
      tabindex: '0',
      role: 'slider',
      'aria-label':
        '気温と水蒸気量を2次元グラフで選択（矢印キーで調整、Enterまたはダブルタップで再生成）',
    });
    svg.appendChild(this.hitSurface);
    svg.appendChild(this.buildPresetsLayer());
    svg.appendChild(this.buildRippleLayer());
    svg.appendChild(this.buildHandleLayer());

    this.svg = svg;
    this.container.appendChild(svg);
  }

  buildDefs() {
    const defs = createSvgEl('defs');
    const bgGrad = createSvgEl('linearGradient', {
      id: 'diagram-vapor-grad',
      x1: '0',
      y1: '0',
      x2: '0',
      y2: '1',
    });
    for (const [offset, color, opacity] of [
      ['0%', '#183354', '0.92'],
      ['55%', '#0e1d33', '0.94'],
      ['100%', '#091220', '0.98'],
    ]) {
      bgGrad.appendChild(
        createSvgEl('stop', { offset, 'stop-color': color, 'stop-opacity': opacity })
      );
    }
    defs.appendChild(bgGrad);

    const clipPath = createSvgEl('clipPath', { id: 'diagram-plot-clip' });
    clipPath.appendChild(createSvgEl('rect', PLOT_RECT_ATTRS));
    defs.appendChild(clipPath);
    return defs;
  }

  buildZonesAndGrid() {
    const group = createSvgEl('g', { 'clip-path': 'url(#diagram-plot-clip)' });

    for (const zone of TEMP_ZONES) {
      const p1 = conditionToDiagramPoint(zone.from, DIAGRAM_HUMIDITY_MAX);
      const p2 = conditionToDiagramPoint(zone.to, DIAGRAM_HUMIDITY_MIN);
      group.appendChild(
        createSvgEl('rect', {
          x: p1.x.toFixed(2),
          y: PLOT_BOX.top,
          width: Math.max(0, p2.x - p1.x).toFixed(2),
          height: PLOT_BOX.height,
          fill: zone.tint,
        })
      );
    }

    for (const t of TEMP_TICKS) {
      if (t === DIAGRAM_TEMP_MIN || t === DIAGRAM_TEMP_MAX) continue;
      const { x } = conditionToDiagramPoint(t, DIAGRAM_HUMIDITY_MAX);
      group.appendChild(
        createSvgEl('line', {
          class: 'diagram-grid-line',
          x1: x.toFixed(2),
          y1: PLOT_BOX.top,
          x2: x.toFixed(2),
          y2: PLOT_BOX.top + PLOT_BOX.height,
        })
      );
    }

    for (const h of HUMIDITY_TICKS) {
      if (h === DIAGRAM_HUMIDITY_MIN || h === DIAGRAM_HUMIDITY_MAX) continue;
      const { y } = conditionToDiagramPoint(DIAGRAM_TEMP_MAX, h);
      group.appendChild(
        createSvgEl('line', {
          class: 'diagram-grid-line',
          x1: PLOT_BOX.left,
          y1: y.toFixed(2),
          x2: PLOT_BOX.left + PLOT_BOX.width,
          y2: y.toFixed(2),
        })
      );
    }

    return group;
  }

  buildAxes() {
    const axisGroup = createSvgEl('g', { class: 'diagram-axes', 'aria-hidden': 'true' });

    for (const t of TEMP_TICKS) {
      const { x } = conditionToDiagramPoint(t, DIAGRAM_HUMIDITY_MIN);
      const anchor =
        t === DIAGRAM_TEMP_MAX ? 'start' : t === DIAGRAM_TEMP_MIN ? 'end' : 'middle';
      axisGroup.appendChild(
        createSvgEl(
          'text',
          {
            class: 'diagram-tick-label',
            x: x.toFixed(2),
            y: PLOT_BOX.top + PLOT_BOX.height + 15,
            'text-anchor': anchor,
          },
          `−${Math.abs(t)}℃`
        )
      );
    }

    axisGroup.appendChild(
      createSvgEl(
        'text',
        {
          class: 'diagram-axis-caption',
          x: PLOT_BOX.left + PLOT_BOX.width / 2,
          y: SVG_VIEWBOX.height - 2,
          'text-anchor': 'middle',
        },
        '気温（暖かい ← 　 → 寒い）'
      )
    );

    for (const h of HUMIDITY_LABEL_TICKS) {
      const { y } = conditionToDiagramPoint(DIAGRAM_TEMP_MAX, h);
      axisGroup.appendChild(
        createSvgEl(
          'text',
          {
            class: 'diagram-tick-label',
            x: PLOT_BOX.left - 6,
            y: (y + 3.5).toFixed(2),
            'text-anchor': 'end',
          },
          `${h}%`
        )
      );
    }

    axisGroup.appendChild(
      createSvgEl(
        'text',
        {
          class: 'diagram-axis-caption',
          x: PLOT_BOX.left - 6,
          y: 10,
          'text-anchor': 'end',
        },
        '水蒸気'
      )
    );

    return axisGroup;
  }

  buildTrailLayer() {
    const trailGroup = createSvgEl('g', {
      class: 'diagram-trail-layer',
      'clip-path': 'url(#diagram-plot-clip)',
    });
    this.plannedPath = createSvgEl('polyline', {
      class: 'diagram-planned-line',
      fill: 'none',
      points: '',
    });
    this.trailPath = createSvgEl('polyline', {
      class: 'diagram-trail-line',
      fill: 'none',
      points: '',
    });
    this.trailStart = createSvgEl('circle', {
      class: 'diagram-trail-start',
      r: 3.5,
      cx: 0,
      cy: 0,
      visibility: 'hidden',
    });
    trailGroup.appendChild(this.plannedPath);
    trailGroup.appendChild(this.trailPath);
    trailGroup.appendChild(this.trailStart);
    return trailGroup;
  }

  buildCrosshairLayer() {
    const crossGroup = createSvgEl('g', {
      class: 'diagram-crosshair',
      'clip-path': 'url(#diagram-plot-clip)',
      'aria-hidden': 'true',
    });
    this.crossX = createSvgEl('line', { class: 'diagram-cross-line' });
    this.crossY = createSvgEl('line', { class: 'diagram-cross-line' });
    crossGroup.appendChild(this.crossX);
    crossGroup.appendChild(this.crossY);
    return crossGroup;
  }

  buildPresetsLayer() {
    const presetGroup = createSvgEl('g', { class: 'diagram-presets' });
    for (const preset of this.presets) {
      const pt = conditionToDiagramPoint(preset.temperature, preset.humidity);
      const layout = PRESET_LABEL_LAYOUT[preset.id] || { dx: 0, dy: -12, anchor: 'middle' };

      const node = createSvgEl('g', {
        class: 'diagram-preset',
        'data-preset-id': preset.id,
        tabindex: '0',
        role: 'button',
        'aria-label': `${preset.name}（${preset.temperature.toFixed(1)}℃ / 水蒸気 ${preset.humidity}%）`,
      });

      node.appendChild(
        createSvgEl('circle', {
          class: 'diagram-preset-hit',
          cx: pt.x.toFixed(2),
          cy: pt.y.toFixed(2),
          r: 15,
        })
      );

      const d = 4.2;
      const diamond = [
        `${pt.x.toFixed(2)},${(pt.y - d).toFixed(2)}`,
        `${(pt.x + d).toFixed(2)},${pt.y.toFixed(2)}`,
        `${pt.x.toFixed(2)},${(pt.y + d).toFixed(2)}`,
        `${(pt.x - d).toFixed(2)},${pt.y.toFixed(2)}`,
      ].join(' ');
      node.appendChild(createSvgEl('polygon', { class: 'diagram-preset-dot', points: diamond }));

      node.appendChild(
        createSvgEl(
          'text',
          {
            class: 'diagram-preset-label',
            x: (pt.x + layout.dx).toFixed(2),
            y: (pt.y + layout.dy).toFixed(2),
            'text-anchor': layout.anchor,
          },
          preset.name
        )
      );

      presetGroup.appendChild(node);
      this.presetNodes.set(preset.id, { node, preset });
    }
    return presetGroup;
  }

  buildRippleLayer() {
    this.rippleWrap = createSvgEl('g', {
      class: 'diagram-ripple-wrap',
      transform: 'translate(0 0)',
      'aria-hidden': 'true',
    });
    this.rippleCircle = createSvgEl('circle', {
      class: 'diagram-ripple',
      cx: 0,
      cy: 0,
      r: 8,
    });
    this.rippleWrap.appendChild(this.rippleCircle);
    return this.rippleWrap;
  }

  buildHandleLayer() {
    this.handleGroup = createSvgEl('g', { class: 'diagram-handle' });
    this.handleCircles = [
      createSvgEl('circle', { class: 'diagram-handle-hit', r: 18, cx: 0, cy: 0 }),
      createSvgEl('circle', { class: 'diagram-handle-glow', r: 13, cx: 0, cy: 0 }),
      createSvgEl('circle', { class: 'diagram-handle-ring', r: 7, cx: 0, cy: 0 }),
      createSvgEl('circle', { class: 'diagram-handle-core', r: 3, cx: 0, cy: 0 }),
    ];
    for (const circle of this.handleCircles) {
      this.handleGroup.appendChild(circle);
    }
    return this.handleGroup;
  }

  clientToSvgPoint(clientX, clientY) {
    const rect = this.svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { x: PLOT_BOX.left + PLOT_BOX.width / 2, y: PLOT_BOX.top + PLOT_BOX.height / 2 };
    }
    return {
      x: ((clientX - rect.left) / rect.width) * SVG_VIEWBOX.width,
      y: ((clientY - rect.top) / rect.height) * SVG_VIEWBOX.height,
    };
  }

  clientToCondition(clientX, clientY) {
    const pt = this.clientToSvgPoint(clientX, clientY);
    return diagramPointToCondition(pt.x, pt.y);
  }

  emitConditionFromClient(clientX, clientY) {
    const cond = this.clientToCondition(clientX, clientY);
    if (cond.temperature !== this.currentTemp || cond.humidity !== this.currentHumidity) {
      this.onChange(cond);
    }
  }

  playRestartPulse(temperature, humidity) {
    if (!this.rippleWrap || !this.rippleCircle) return;
    const pt = conditionToDiagramPoint(temperature, humidity);
    this.rippleWrap.setAttribute(
      'transform',
      `translate(${pt.x.toFixed(2)} ${pt.y.toFixed(2)})`
    );
    this.rippleCircle.classList.remove('is-pulsing');
    if (typeof this.rippleCircle.getBoundingClientRect === 'function') {
      void this.rippleCircle.getBoundingClientRect();
    }
    this.rippleCircle.classList.add('is-pulsing');
  }

  triggerRestart(cond) {
    if (typeof this.onRestartAt !== 'function') return;
    this.playRestartPulse(cond.temperature, cond.humidity);
    this.onRestartAt(cond);
  }

  isDoubleTapAt(clientX, clientY, now) {
    const prev = this.lastTap;
    return Boolean(
      prev &&
        now - prev.time <= DOUBLE_TAP_MAX_MS &&
        Math.hypot(clientX - prev.x, clientY - prev.y) <= DOUBLE_TAP_MAX_DIST_PX
    );
  }

  clearPointerSession(pointerId = null) {
    const session = this.pointerSession;
    if (!session || (pointerId !== null && session.id !== pointerId)) return null;
    this.pointerSession = null;
    this.svg.classList.remove('is-dragging');
    if (this.svg.releasePointerCapture) {
      try {
        this.svg.releasePointerCapture(session.id);
      } catch {
        // 既に解放済みの場合は無視
      }
    }
    return session;
  }

  cancelDrag() {
    if (this.clearPointerSession()) {
      this.lastTap = null;
    }
  }

  bindEvents() {
    const startDrag = (e, fromHandle) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (this.pointerSession && this.pointerSession.id !== e.pointerId) {
        this.lastTap = null;
        return;
      }
      e.preventDefault();

      const isDoubleTap = this.isDoubleTapAt(e.clientX, e.clientY, Date.now());
      const restartCond = isDoubleTap ? this.lastTap.cond : null;

      this.pointerSession = {
        id: e.pointerId,
        fromHandle,
        restarted: isDoubleTap,
        holdUntilDrag: fromHandle || isDoubleTap,
        downX: e.clientX,
        downY: e.clientY,
        moved: false,
      };
      this.svg.classList.add('is-dragging');
      if (this.svg.setPointerCapture) {
        try {
          this.svg.setPointerCapture(e.pointerId);
        } catch {
          // PointerCapture未対応環境ではそのまま継続
        }
      }

      if (isDoubleTap) {
        this.lastTap = null;
        this.triggerRestart(restartCond);
      } else if (!fromHandle) {
        this.emitConditionFromClient(e.clientX, e.clientY);
      }
    };

    const finishPointer = (e, cancelled) => {
      const session = this.clearPointerSession(e.pointerId);
      if (!session) return;

      if (cancelled || session.moved || session.restarted) {
        this.lastTap = null;
        return;
      }

      const tapCond = session.fromHandle
        ? { temperature: this.currentTemp, humidity: this.currentHumidity }
        : this.clientToCondition(e.clientX, e.clientY);
      this.lastTap = { time: Date.now(), x: e.clientX, y: e.clientY, cond: tapCond };
    };

    this.hitSurface.addEventListener('pointerdown', (e) => startDrag(e, false));
    this.handleGroup.addEventListener('pointerdown', (e) => startDrag(e, true));
    this.svg.addEventListener('pointermove', (e) => {
      const session = this.pointerSession;
      if (!session || session.id !== e.pointerId) return;
      e.preventDefault();
      if (
        !session.moved &&
        Math.hypot(e.clientX - session.downX, e.clientY - session.downY) > TAP_MAX_DRAG_PX
      ) {
        session.moved = true;
      }
      if (!session.holdUntilDrag || session.moved) {
        this.emitConditionFromClient(e.clientX, e.clientY);
      }
    });
    this.svg.addEventListener('pointerup', (e) => finishPointer(e, false));
    this.svg.addEventListener('pointercancel', (e) => finishPointer(e, true));
    this.svg.addEventListener('lostpointercapture', (e) => finishPointer(e, true));

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', () => this.cancelDrag());
      window.addEventListener('pointerup', (e) => finishPointer(e, false));
      window.addEventListener('pointercancel', (e) => finishPointer(e, true));
    }

    for (const { node, preset } of this.presetNodes.values()) {
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        this.lastTap = null;
        this.onSelectPreset(preset);
      });
      node.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.code !== 'Space') return;
        e.preventDefault();
        e.stopPropagation();
        this.lastTap = null;
        this.onSelectPreset(preset);
      });
    }

    this.hitSurface.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.repeat) return;
        this.triggerRestart({
          temperature: this.currentTemp,
          humidity: this.currentHumidity,
        });
        return;
      }

      const tempStep = e.shiftKey ? 2.0 : 0.5;
      const humStep = e.shiftKey ? 5 : 2;
      const deltaMap = {
        ArrowLeft: [tempStep, 0],
        ArrowRight: [-tempStep, 0],
        ArrowUp: [0, humStep],
        ArrowDown: [0, -humStep],
      };
      const delta = deltaMap[e.key];
      if (!delta) return;

      e.preventDefault();
      const nextT = Math.round(clamp(this.currentTemp + delta[0], DIAGRAM_TEMP_MIN, DIAGRAM_TEMP_MAX) * 2) / 2;
      const nextH = Math.round(clamp(this.currentHumidity + delta[1], DIAGRAM_HUMIDITY_MIN, DIAGRAM_HUMIDITY_MAX));
      if (nextT !== this.currentTemp || nextH !== this.currentHumidity) {
        this.onChange({ temperature: nextT, humidity: nextH });
      }
    });
  }

  update({
    temperature,
    humidity,
    activePresetId = null,
    isPending = false,
    initialTemperature = temperature,
    initialHumidity = humidity,
    conditionHistory = [],
    plannedPath = [],
  }) {
    this.currentTemp = clamp(temperature, DIAGRAM_TEMP_MIN, DIAGRAM_TEMP_MAX, -14.5);
    this.currentHumidity = clamp(humidity, DIAGRAM_HUMIDITY_MIN, DIAGRAM_HUMIDITY_MAX, 76);
    this.activePresetId = activePresetId;

    const pt = conditionToDiagramPoint(this.currentTemp, this.currentHumidity);
    const px = pt.x.toFixed(2);
    const py = pt.y.toFixed(2);

    for (const circle of this.handleCircles) {
      circle.setAttribute('cx', px);
      circle.setAttribute('cy', py);
    }
    this.handleGroup.classList.toggle('is-pending', isPending);

    this.crossX.setAttribute('x1', px);
    this.crossX.setAttribute('y1', String(PLOT_BOX.top));
    this.crossX.setAttribute('x2', px);
    this.crossX.setAttribute('y2', String(PLOT_BOX.top + PLOT_BOX.height));

    this.crossY.setAttribute('x1', String(PLOT_BOX.left));
    this.crossY.setAttribute('y1', py);
    this.crossY.setAttribute('x2', String(PLOT_BOX.left + PLOT_BOX.width));
    this.crossY.setAttribute('y2', py);

    this.hitSurface.setAttribute(
      'aria-valuetext',
      `${this.currentTemp.toFixed(1)}℃、水蒸気量 ${this.currentHumidity}%`
    );

    for (const [id, { node }] of this.presetNodes.entries()) {
      const active = !isPending && id === activePresetId;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (Array.isArray(plannedPath) && plannedPath.length >= 2 && !isPending) {
      const planPts = plannedPath.map((entry) => {
        const ep = conditionToDiagramPoint(entry.temperature, entry.humidity);
        return `${ep.x.toFixed(1)},${ep.y.toFixed(1)}`;
      });
      this.plannedPath.setAttribute('points', planPts.join(' '));
    } else {
      this.plannedPath.setAttribute('points', '');
    }

    if (Array.isArray(conditionHistory) && conditionHistory.length > 0 && !isPending) {
      const startPt = conditionToDiagramPoint(initialTemperature, initialHumidity);
      const pts = [`${startPt.x.toFixed(1)},${startPt.y.toFixed(1)}`];
      for (const entry of conditionHistory) {
        const ep = conditionToDiagramPoint(entry.temperature, entry.humidity);
        pts.push(`${ep.x.toFixed(1)},${ep.y.toFixed(1)}`);
      }
      pts.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
      this.trailPath.setAttribute('points', pts.join(' '));
      this.trailStart.setAttribute('cx', startPt.x.toFixed(2));
      this.trailStart.setAttribute('cy', startPt.y.toFixed(2));
      this.trailStart.setAttribute('visibility', 'visible');
    } else {
      this.trailPath.setAttribute('points', '');
      this.trailStart.setAttribute('visibility', 'hidden');
    }
  }
}
