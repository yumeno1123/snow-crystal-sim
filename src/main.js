import {
  PRESETS,
  AUTO_DRIFT_MODES,
  COURSE_DRIFT_MODES,
  BACKDROP_THEMES,
  getAutoDriftMode,
  isCourseAutoDriftMode,
  pickNextSlideshowStep,
  describeTemperature,
  describeHumidity,
  createRandomSeed,
  createRandomCondition,
} from './presets.js?v=20261229-1';
import { SnowCrystalSimulation } from './simulation.js?v=20261229-1';
import {
  SnowCrystalRenderer,
  MAX_LIGHT_ELEVATION,
  mapTiltDeltaToScreen,
} from './renderer.js?v=20261229-1';
import {
  SnowCrystalRenderer3D,
  DEFAULT_3D_POSE,
  STILL_3D_QUALITY_CONFIG,
  STILL_2D_GPU_QUALITY_CONFIG,
  quatFromEuler,
  isWebGLSupported,
  compute3DQualityConfig,
  compute2DGpuQualityConfig,
} from './renderer3d.js?v=20261229-1';
import { CrystalGallery, STORAGE_KEY } from './gallery.js?v=20261229-1';
import { ConditionDiagram } from './diagram.js?v=20261229-1';
import {
  STAMP_STORAGE_KEY,
  getStampById,
  classifyPresetByCondition,
  classifyCrystalStamp,
  StampBook,
} from './stamps.js?v=20261229-1';
import {
  renderStageTriviaView,
  renderStampBookView,
  renderGalleryView,
} from './collection-ui.js?v=20261229-1';
import { IceSoundEngine, SOUND_STORAGE_KEY } from './sound.js?v=20261229-1';
import { ScreenWakeLockController } from './wake-lock.js?v=20261229-1';

const DEFAULT_3D_QUAT = quatFromEuler(
  DEFAULT_3D_POSE.rotX,
  DEFAULT_3D_POSE.rotY,
  DEFAULT_3D_POSE.rotZ
);

const SPEED_STEPS = {
  slow: 4,
  normal: 12,
  fast: 28,
};

const PERF_CONFIG = {
  targetFrameMs: 1000 / 60,
  maxIntervalSampleMs: 250,
  emaAlpha: 0.28,
  maxStepDtMs: 80,
  maxStepMultiplier: 3,
  downgradeThresholds: [
    { workMs: 18, emaMs: 28 },
    { workMs: 24, emaMs: 40 },
  ],
  upgradeThresholds: [
    null,
    { workMs: 7.5, emaMs: 17.5 },
    { workMs: 9, emaMs: 20 },
  ],
  upgradeMinProgress: 0.45,
  downgradeStreak: 3,
  upgradeStreak: 24,
  liteThrottleWorkMs: 26,
  liteRenderMinIntervalMs: 42,
  completedSpinDowngrade: { workMs: 65, emaMs: 75, streak: 4 },
  highResStillMaxSize: 1024,
};

const SPEED_LABELS = {
  slow: 'ゆっくり',
  normal: '標準',
  fast: 'はやい',
};

const PLAY_BUTTON_ICONS = {
  pause:
    '<rect x="4" y="3" width="2.8" height="10" rx="0.8" /><rect x="9.2" y="3" width="2.8" height="10" rx="0.8" />',
  play: '<path d="M4.5 3.2 12.8 8 4.5 12.8V3.2Z" />',
  replay:
    '<path d="M13 8a5 5 0 1 1-1.4-3.5L13 6M13 2.5V6H9.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />',
};

const DOUBLE_TAP_WINDOW_MS = 360;
const DOUBLE_TAP_MAX_DIST = 28;
const TILT_FALLBACK_TIMEOUT_MS = 1800;
const EXPORT_URL_REVOKE_MS = 60000;
const TILT_UNAVAILABLE_MSG =
  'この環境では傾きセンサーを使えません（なぞり操作や自動回転でお楽しみください）';
const WEBGL_UNAVAILABLE_MSG =
  'お使いのブラウザでは3D立体表示に対応していないため、2D表示のままお楽しみいただけます';
const WEBGL_LOST_MSG =
  '省電力などの影響で3D表示が中断されたため、2D表示へ戻しました';
const HINT_TEXT_2D = 'なぞって光・回転 · ダブルタップで戻す';
const HINT_TEXT_3D = 'なぞって360°回転 · ダブルタップで戻す';
const ARIA_LABEL_2D =
  'リアルタイムに成長する雪の結晶（なぞって光と角度を操作、ダブルタップで戻す）';
const ARIA_LABEL_3D =
  '3D立体表示の雪の結晶（なぞって360°回転、ダブルタップで基準角度に戻す）';

const DRAG_SENSITIVITY = {
  thresholdPx: 4,
  touchScrollThresholdPx: 10,
  crystal: 0.0085,
  lightAzimuth: 0.015,
  lightElevation: 0.0075,
  orbit3d: 0.011,
};

const AUTO_SPIN = {
  crystalRadPerSec: 0.24,
  lightRadPerSec: 0.62,
  elevationFreq: 0.55,
  elevationAmp: 0.28,
  orbitYawRadPerSec: 0.42,
  orbitPitchFreq: 0.52,
  orbitPitchAmp: 0.34,
  orbitRollFreq: 0.35,
  orbitRollAmp: 0.14,
};

const TILT_CONFIG = {
  maxDeg: 45,
  azimuthRange: 1.45,
  elevationRange: 0.48,
  crystalRange: 0.42,
  orbitPitchRange: 0.65,
  orbitYawRange: 0.72,
  orbitRollRange: 0.14,
  smoothing: 0.28,
  minRenderDelta: 0.0025,
};

const SLIDESHOW_CONFIG = {
  dwellMs: 10000,
  resumeDwellMs: 5000,
  nextHintLeadMs: 3000,
  fadeMs: 350,
};

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function formatThemeBackdrop(theme) {
  return theme.bgMode === 'diagonal'
    ? `linear-gradient(155deg, ${theme.bgInner}, ${theme.bgMid || theme.bgOuter} 52%, ${theme.bgOuter})`
    : `radial-gradient(circle, ${theme.bgInner}, ${theme.bgOuter})`;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function computeNextFrameEma(prevEma, workMs, intervalMs) {
  const clampedInterval =
    Number.isFinite(intervalMs) && intervalMs > 0
      ? Math.min(intervalMs, PERF_CONFIG.maxIntervalSampleMs)
      : PERF_CONFIG.targetFrameMs;
  const effectiveMs = Math.max(workMs, clampedInterval);
  return prevEma * (1 - PERF_CONFIG.emaAlpha) + effectiveMs * PERF_CONFIG.emaAlpha;
}

function normalizeAngleDeltaDeg(delta) {
  return ((((delta + 180) % 360) + 360) % 360) - 180;
}

function getScreenOrientationAngle() {
  if (typeof window === 'undefined') return 0;
  const screenAngle = window.screen?.orientation?.angle;
  if (typeof screenAngle === 'number' && Number.isFinite(screenAngle)) {
    return screenAngle;
  }
  if (typeof window.orientation === 'number' && Number.isFinite(window.orientation)) {
    return window.orientation;
  }
  return 0;
}

function syncToggleButton(btn, active) {
  if (!btn) return;
  btn.classList.toggle('is-active', active);
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
}

function isTiltSensorSupported() {
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return false;
  const hasPermissionApi =
    typeof window.DeviceOrientationEvent?.requestPermission === 'function';
  const isCoarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return hasPermissionApi || isCoarsePointer;
}

function syncToggleGroup(buttons, activeValue, dataKey) {
  for (const btn of buttons) {
    const active = btn.dataset[dataKey] === activeValue;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function buildPngFilename(exportMeta) {
  const tempVal = exportMeta.temperature;
  const signPrefix = tempVal < 0 ? 'm' : '';
  const tStr = `${signPrefix}${Math.abs(tempVal).toFixed(1).replace('.', 'p')}`;
  return `snow-crystal_${tStr}C_${exportMeta.humidity}pct_${exportMeta.seed}.png`;
}

function triggerFileDownload(href, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = href;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function setButtonLabel(btn, text) {
  if (!btn) return;
  const labelEl = btn.querySelector('.btn-label');
  if (labelEl) {
    labelEl.textContent = text;
  } else {
    btn.textContent = text;
  }
}

function setPlayButtonState(btn, iconKey, label) {
  if (!btn) return;
  if (btn.dataset.playIconKey === iconKey && btn.dataset.playLabel === label) return;
  btn.dataset.playIconKey = iconKey;
  btn.dataset.playLabel = label;
  setButtonLabel(btn, label);
  const iconEl = btn.querySelector('.btn-icon');
  if (iconEl && PLAY_BUTTON_ICONS[iconKey]) {
    iconEl.innerHTML = PLAY_BUTTON_ICONS[iconKey];
  }
}

function syncRightScrollCue(wrapEl, scrollEl) {
  if (!wrapEl || !scrollEl) return;
  const hasMoreRight = scrollEl.scrollWidth - scrollEl.clientWidth - scrollEl.scrollLeft > 4;
  wrapEl.classList.toggle('is-scrollable-right', hasMoreRight);
}

class SnowCrystalApp {
  constructor() {
    this.sim = new SnowCrystalSimulation(152);
    this.canvas = document.getElementById('crystal-canvas');
    this.glCanvas = document.getElementById('crystal-gl-canvas');
    this.renderer = new SnowCrystalRenderer(this.canvas, 520);
    this.gallery = new CrystalGallery();
    this.stampBook = new StampBook();
    this.sound = new IceSoundEngine();
    this.wakeLock = new ScreenWakeLockController();

    this.isPlaying = true;
    this.speedKey = 'normal';
    this.activePresetId = PRESETS[0].id;
    this.selectedStampId = PRESETS[0].id;
    this.isStageTriviaOpen = false;
    this.lastRenderedStageTriviaKey = null;
    this.autoDriftMode = 'off';
    this.isAutoDriftFromRandom = false;
    this.replayedCourseId = null;
    this.activeThemeId = BACKDROP_THEMES[0].id;
    this.isFocusMode = false;
    this.isExporting = false;
    this.activeExportObjectUrl = null;
    this.exportUrlRevokeTimer = null;
    this.pendingConditions = null;
    this.rafId = null;
    this.poseRenderRafId = null;
    this.toastTimer = null;
    this.isUndoToastVisible = false;
    this.lastDeleted = null;

    this.isAutoSpinning = false;
    this.isTiltEnabled = false;
    this.isRequestingTilt = false;
    this.tiltOrigin = null;
    this.tiltReceived = false;
    this.tiltTimeoutId = null;
    this.lastSpinTime = null;
    this.spinPhase = 0;
    this.perfTier = 0;
    this.lastRenderedTier = 0;
    this.isHighResRendered = false;
    this.emaFrameMs = PERF_CONFIG.targetFrameMs;
    this.perfHeavyStreak = 0;
    this.perfLightStreak = 0;
    this.completedSpinTier = 0;
    this.completedSpinEmaMs = PERF_CONFIG.targetFrameMs;
    this.completedSpinHeavyStreak = 0;
    this.lastLoopRafTime = null;
    this.lastGrowthTime = null;
    this.lastRenderTime = 0;
    this.lastRenderWorkMs = 0;
    this.stepCarry = 0;
    this.lastStatusUi = null;
    this.canvasDrag = null;
    this.lastCanvasTap = null;
    this.boundHandleDeviceOrientation = (e) => this.handleDeviceOrientation(e);

    this.is3DMode = false;
    this.isGpu2DActive = false;
    this.renderer3d = null;
    this.tilt3DTarget = this.createDefaultTilt3DTarget();

    this.isSlideshowActive = false;
    this.isSlideshowNextSoon = false;
    this.slideshowNextHintTimer = null;
    this.slideshowDwellTimer = null;
    this.slideshowFadeTimer = null;
    this.slideshowStepIndex = 0;
    this.slideshowCourses = [...COURSE_DRIFT_MODES].sort(() => Math.random() - 0.5);
    this.openSaveMenuKey = null;
    this.hasWarnedStampStorage = false;

    this.bindElements();
    this.diagram = new ConditionDiagram(this.els.diagramContainer, {
      presets: PRESETS,
      onChange: (cond) => this.handleConditionInput(cond),
      onSelectPreset: (preset) => this.applyPreset(preset, true),
      onRestartAt: (cond) => this.restartAtCondition(cond),
    });
    this.renderAutoDriftButtons();
    this.renderPresetButtons();
    this.renderThemeButtons();
    this.syncSoundVolumeUI();
    this.syncCanvasFrameBackdrop(this.activeThemeId);
    this.applyPreset(PRESETS[0], false);
    this.bindEvents();
    this.updateLightControlsUI();
    this.updateDrawerSummaries();
    this.renderStamps();
    this.renderGallery();
    this.initGpu2DAcceleration();
    this.resizeCanvas();
    this.updateDriftScrollCue();
    this.updateLightScrollCue();
    this.renderer.render(this.sim);
    this.updateStatusUI();
    this.scheduleLoop();
  }

  bindElements() {
    this.els = {
      statusDot: document.getElementById('status-dot'),
      statusText: document.getElementById('status-text'),
      crystalNameBadge: document.getElementById('crystal-name-badge'),
      stageTriviaCard: document.getElementById('stage-trivia-card'),
      stageTriviaTitle: document.getElementById('stage-trivia-title'),
      stageTriviaStatus: document.getElementById('stage-trivia-status'),
      stageTriviaBody: document.getElementById('stage-trivia-body'),
      stageTriviaCond: document.getElementById('stage-trivia-cond'),
      stageTriviaCloseBtn: document.getElementById('btn-stage-trivia-close'),
      openStampBookBtn: document.getElementById('btn-open-stamp-book'),
      jumpStampsBtn: document.getElementById('btn-jump-stamps'),
      jumpGalleryBtn: document.getElementById('btn-jump-gallery'),
      headerStampCount: document.getElementById('header-stamp-count'),
      headerGalleryCount: document.getElementById('header-gallery-count'),
      stampSection: document.getElementById('stamp-section'),
      gallerySection: document.getElementById('gallery-section'),
      stampCount: document.getElementById('stamp-count'),
      stampGrid: document.getElementById('stamp-grid'),
      stampDetailName: document.getElementById('stamp-detail-name'),
      stampDetailStatus: document.getElementById('stamp-detail-status'),
      stampDetailCond: document.getElementById('stamp-detail-cond'),
      stampDetailTrivia: document.getElementById('stamp-detail-trivia'),
      stampDetailHint: document.getElementById('stamp-detail-hint'),
      stampGrowBtn: document.getElementById('btn-stamp-grow'),
      growthMeter: document.getElementById('growth-meter'),
      growthMeterFill: document.getElementById('growth-meter-fill'),
      conditionReadout: document.getElementById('condition-readout'),
      playToggleBtn: document.getElementById('btn-play-toggle'),
      resetBtn: document.getElementById('btn-reset'),
      saveMenuBtn: document.getElementById('btn-save-menu'),
      savePopover: document.getElementById('save-popover'),
      saveGalleryBtn: document.getElementById('btn-save-gallery'),
      exportPngBtn: document.getElementById('btn-export-png'),
      focusModeBtn: document.getElementById('btn-focus-mode'),
      focusPlayBtn: document.getElementById('focus-btn-play'),
      focusResetBtn: document.getElementById('focus-btn-reset'),
      focus3DBtn: document.getElementById('focus-btn-3d'),
      focusSlideshowBtn: document.getElementById('focus-btn-slideshow'),
      focusSoundBtn: document.getElementById('focus-btn-sound'),
      focusSaveMenuBtn: document.getElementById('focus-btn-save-menu'),
      focusSavePopover: document.getElementById('focus-save-popover'),
      focusSaveBtn: document.getElementById('focus-btn-save'),
      focusPngBtn: document.getElementById('focus-btn-png'),
      focusExitBtn: document.getElementById('focus-btn-exit'),
      canvasFrame: document.querySelector('.canvas-frame'),
      lightBarScroll: document.getElementById('light-bar-scroll'),
      lightBarActions: document.getElementById('light-bar-actions'),
      toggle3DBtn: document.getElementById('btn-toggle-3d'),
      slideshowBtn: document.getElementById('btn-slideshow'),
      soundBtn: document.getElementById('btn-sound'),
      soundVolumeSlider: document.getElementById('slider-sound-volume'),
      soundVolumeValue: document.getElementById('value-sound-volume'),
      autoSpinBtn: document.getElementById('btn-auto-spin'),
      tiltSettingRow: document.getElementById('tilt-setting-row'),
      tiltSensorBtn: document.getElementById('btn-tilt-sensor'),
      resetPoseBtn: document.getElementById('btn-reset-pose'),
      lightBarHint: document.getElementById('light-bar-hint'),
      presetsDrawer: document.getElementById('panel-presets'),
      presetDrawerSummary: document.getElementById('preset-drawer-summary'),
      advancedDrawerSummary: document.getElementById('advanced-drawer-summary'),
      presetList: document.getElementById('preset-list'),
      presetDescription: document.getElementById('preset-description'),
      randomBtn: document.getElementById('btn-random'),
      themeGroup: document.getElementById('theme-group'),
      diagramContainer: document.getElementById('condition-diagram'),
      diagramPendingNote: document.getElementById('diagram-pending-note'),
      autoDriftScroll: document.getElementById('auto-drift-scroll'),
      autoDriftGroup: document.getElementById('auto-drift-group'),
      autoDriftStatus: document.getElementById('auto-drift-status'),
      autoDriftDesc: document.getElementById('auto-drift-desc'),
      fineTuneSummaryVal: document.getElementById('fine-tune-summary-val'),
      tempSlider: document.getElementById('slider-temp'),
      tempValue: document.getElementById('value-temp'),
      tempDesc: document.getElementById('desc-temp'),
      humiditySlider: document.getElementById('slider-humidity'),
      humidityValue: document.getElementById('value-humidity'),
      humidityDesc: document.getElementById('desc-humidity'),
      speedButtons: Array.from(document.querySelectorAll('[data-speed]')),
      galleryGrid: document.getElementById('gallery-grid'),
      galleryEmpty: document.getElementById('gallery-empty'),
      emptySaveBtn: document.getElementById('btn-empty-save'),
      galleryCount: document.getElementById('gallery-count'),
      toast: document.getElementById('toast'),
      toastText: document.getElementById('toast-text'),
      toastUndoBtn: document.getElementById('toast-undo'),
    };
  }

  renderAutoDriftButtons() {
    if (!this.els.autoDriftGroup) return;
    this.els.autoDriftGroup.innerHTML = '';
    for (const mode of AUTO_DRIFT_MODES) {
      const isActive = mode.id === this.autoDriftMode;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isActive ? 'drift-chip is-active' : 'drift-chip';
      btn.dataset.driftMode = mode.id;
      btn.title = mode.description;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.textContent = mode.label;
      btn.addEventListener('click', () => {
        this.selectAutoDriftMode(mode.id);
      });
      this.els.autoDriftGroup.appendChild(btn);
    }
  }

  renderPresetButtons() {
    this.els.presetList.innerHTML = '';
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.dataset.presetId = preset.id;
      btn.innerHTML = `
        <span class="preset-name">${preset.name}</span>
        <span class="preset-sub">${preset.subtitle}</span>
      `;
      btn.addEventListener('click', () => {
        this.applyPreset(preset, true);
      });
      this.els.presetList.appendChild(btn);
    }
  }

  renderThemeButtons() {
    this.els.themeGroup.innerHTML = '';
    for (const theme of BACKDROP_THEMES) {
      const isActive = theme.id === this.activeThemeId;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isActive ? 'theme-btn is-active' : 'theme-btn';
      btn.dataset.themeId = theme.id;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      const swatchBg = formatThemeBackdrop(theme);
      btn.innerHTML = `
        <span class="theme-swatch" style="background: ${swatchBg};"></span>
        <span>${theme.label}</span>
      `;
      btn.addEventListener('click', () => {
        this.setTheme(theme.id);
      });
      this.els.themeGroup.appendChild(btn);
    }
  }

  bindEvents() {
    this.bindPlaybackAndSaveEvents();
    this.bindViewAndLightEvents();
    this.bindConditionAndDrawerEvents();
    this.bindStampAndGalleryEvents();
    this.bindWindowAndKeyboardEvents();
  }

  bindPlaybackAndSaveEvents() {
    this.els.playToggleBtn.addEventListener('click', () => this.togglePlay());
    this.els.focusPlayBtn.addEventListener('click', () => this.togglePlay());

    this.els.resetBtn.addEventListener('click', () => this.resetCrystal(true));
    this.els.focusResetBtn.addEventListener('click', () => this.resetCrystal(true));

    const onSaveGallery = () => {
      this.closeSaveMenus();
      this.saveToGallery();
    };
    const onExportPng = () => {
      this.closeSaveMenus();
      this.exportPng();
    };
    this.els.saveMenuBtn?.addEventListener('click', () => this.toggleSaveMenu('main'));
    this.els.focusSaveMenuBtn?.addEventListener('click', () => this.toggleSaveMenu('focus'));
    this.els.saveGalleryBtn.addEventListener('click', onSaveGallery);
    this.els.focusSaveBtn?.addEventListener('click', onSaveGallery);
    if (this.els.emptySaveBtn) {
      this.els.emptySaveBtn.addEventListener('click', () => this.saveToGallery());
    }
    this.els.exportPngBtn.addEventListener('click', onExportPng);
    this.els.focusPngBtn?.addEventListener('click', onExportPng);

    this.els.jumpStampsBtn?.addEventListener('click', () => {
      this.els.stampSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    this.els.jumpGalleryBtn?.addEventListener('click', () => {
      this.els.gallerySection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  bindViewAndLightEvents() {
    this.els.focusModeBtn.addEventListener('click', () => this.setFocusMode(true));
    this.els.focusExitBtn.addEventListener('click', () => this.setFocusMode(false));

    this.els.toggle3DBtn?.addEventListener('click', () => this.toggle3DMode());
    this.els.focus3DBtn?.addEventListener('click', () => this.toggle3DMode());
    this.els.slideshowBtn?.addEventListener('click', () => this.toggleSlideshow());
    this.els.focusSlideshowBtn?.addEventListener('click', () => this.toggleSlideshow());
    this.els.soundBtn?.addEventListener('click', () => this.toggleSound());
    this.els.focusSoundBtn?.addEventListener('click', () => this.toggleSound());
    this.els.autoSpinBtn?.addEventListener('click', () => this.toggleAutoSpin());

    const tiltSupported = isTiltSensorSupported();
    if (this.els.tiltSettingRow) {
      this.els.tiltSettingRow.hidden = !tiltSupported;
    }
    if (this.els.tiltSensorBtn) {
      this.els.tiltSensorBtn.hidden = !tiltSupported;
      this.els.tiltSensorBtn.addEventListener('click', () => this.toggleTiltSensor());
    }
    this.els.resetPoseBtn?.addEventListener('click', () => {
      if (this.isExporting) return;
      this.handleCanvasDoubleTap();
    });
    this.els.lightBarActions?.addEventListener('scroll', () => this.updateLightScrollCue(), {
      passive: true,
    });
    this.bindCanvasLightEvents();
  }

  bindConditionAndDrawerEvents() {
    this.els.presetsDrawer?.addEventListener('toggle', () => {
      if (this.els.presetsDrawer.open) {
        this.updateDriftScrollCue();
      }
    });
    this.els.autoDriftStatus?.addEventListener('click', () => this.resumeAutoDrift());
    this.els.autoDriftGroup?.addEventListener('scroll', () => this.updateDriftScrollCue(), {
      passive: true,
    });
    this.els.randomBtn.addEventListener('click', () => this.startRandomCrystal());

    this.els.tempSlider.addEventListener('input', (e) => {
      this.handleConditionInput({ temperature: parseFloat(e.target.value) });
    });
    this.els.humiditySlider.addEventListener('input', (e) => {
      this.handleConditionInput({ humidity: parseInt(e.target.value, 10) });
    });
    this.els.soundVolumeSlider?.addEventListener('input', (e) => {
      this.handleSoundVolumeInput(parseInt(e.target.value, 10));
    });

    for (const btn of this.els.speedButtons) {
      btn.addEventListener('click', () => {
        this.speedKey = btn.dataset.speed;
        syncToggleGroup(this.els.speedButtons, this.speedKey, 'speed');
        this.updateDrawerSummaries();
      });
    }
  }

  bindStampAndGalleryEvents() {
    this.els.crystalNameBadge?.addEventListener('click', () => this.toggleStageTrivia());
    this.els.stageTriviaCloseBtn?.addEventListener('click', () => this.closeStageTrivia());
    this.els.openStampBookBtn?.addEventListener('click', () => {
      const stampId = this.getCurrentStampId();
      this.closeStageTrivia();
      if (this.isFocusMode) {
        this.setFocusMode(false);
      }
      this.selectStamp(stampId);
      this.els.stampSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    this.els.stampGrowBtn?.addEventListener('click', () => {
      this.growFromStamp(this.selectedStampId);
    });

    this.els.toastUndoBtn.addEventListener('click', () => {
      if (!this.lastDeleted) return;
      const res = this.gallery.restore(this.lastDeleted.item, this.lastDeleted.index);
      if (!res.ok) {
        this.showToast(res.reason || '図鑑への復元に失敗しました');
        return;
      }
      this.lastDeleted = null;
      this.renderGallery();
      if (res.evicted) {
        this.showToast(
          `結晶を図鑑に戻しました（上限24件のため最古の「${res.evicted.name}」を整理しました）`
        );
      } else {
        this.showToast('結晶を図鑑に戻しました');
      }
    });
  }

  bindWindowAndKeyboardEvents() {
    document.addEventListener('pointerdown', (e) => {
      this.sound.resumeFromUserGesture();
      const target = e.target;
      if (this.openSaveMenuKey !== null && !this.isInsideSaveMenu(target)) {
        this.closeSaveMenus();
      }
      if (!this.isStageTriviaOpen) return;
      if (this.els.stageTriviaCard?.contains(target) || this.els.crystalNameBadge?.contains(target)) {
        return;
      }
      this.closeStageTrivia();
    });

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        this.gallery.load();
        this.renderGallery();
      }
      if (e.key === STAMP_STORAGE_KEY || e.key === null) {
        this.stampBook.syncFromStorage();
        this.renderStamps();
        this.syncStageTrivia(true);
      }
      if (e.key === SOUND_STORAGE_KEY || e.key === null) {
        this.sound.syncVolumeFromStorage();
        this.syncSoundVolumeUI();
      }
    });

    window.addEventListener('resize', () => {
      this.resizeCanvas();
      this.updateDriftScrollCue();
      this.updateLightScrollCue();
    });

    const onOrientationChange = () => {
      if (this.isTiltEnabled) {
        this.tiltOrigin = null;
      }
    };
    window.addEventListener('orientationchange', onOrientationChange);
    window.screen?.orientation?.addEventListener?.('change', onOrientationChange);

    window.addEventListener('blur', () => {
      this.cancelCanvasDrag();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.sound.handleVisibilityChange(true);
        void this.wakeLock.handleVisibilityChange(true);
        this.cancelCanvasDrag();
        this.clearSlideshowTimers();
        this.clearTiltTimeout();
        this.stopLoop();
        this.cancelPoseRender();
        this.lastSpinTime = null;
      } else {
        this.sound.handleVisibilityChange(false);
        void this.wakeLock.handleVisibilityChange(false);
        this.lastSpinTime = null;
        if (this.isTiltEnabled && !this.tiltReceived) {
          this.scheduleTiltTimeout();
        }
        if (this.needsAnimationLoop()) {
          this.scheduleLoop();
        } else if (!this.isExporting && (this.isGpu2DActive || this.is3DMode)) {
          this.renderCurrentFrame();
        }
        this.scheduleSlideshowAdvance(SLIDESHOW_CONFIG.resumeDwellMs);
      }
    });

    window.addEventListener('pagehide', () => {
      this.revokeExportObjectUrl();
      void this.wakeLock.release();
    });

    window.addEventListener('keydown', (e) => this.handleGlobalKeydown(e));
  }

  handleGlobalKeydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    this.sound.resumeFromUserGesture();
    const tag = e.target && e.target.tagName;
    if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
      return;
    }
    if (e.target && e.target.isContentEditable) {
      return;
    }
    if (e.code === 'Space') {
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return;
      if (e.target && e.target.closest && e.target.closest('summary, [role="button"]')) return;
      e.preventDefault();
      if (e.repeat) return;
      this.togglePlay();
    } else if (e.key === 'r' || e.key === 'R') {
      if (e.repeat) return;
      this.resetCrystal(true);
    } else if (e.key === 'f' || e.key === 'F') {
      if (e.repeat) return;
      this.setFocusMode(!this.isFocusMode);
    } else if (e.key === 'm' || e.key === 'M') {
      if (e.repeat) return;
      this.toggleSound();
    } else if (e.key === 'Escape') {
      if (e.repeat) return;
      if (this.openSaveMenuKey !== null) {
        this.closeSaveMenus();
      } else if (this.isStageTriviaOpen) {
        this.closeStageTrivia();
      } else if (this.isFocusMode) {
        this.setFocusMode(false);
      }
    }
  }

  resizeCanvas() {
    if (this.isExporting) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.max(300, Math.round(Math.min(rect.width, rect.height) * dpr));
    if (this.canvas.width !== size || this.canvas.height !== size) {
      this.canvas.width = size;
      this.canvas.height = size;
      this.renderCurrentFrame();
      return true;
    }
    return false;
  }

  handleConditionInput(partial) {
    if (this.isExporting) return;
    this.stopSlideshow(false);

    if (this.sim.isComplete) {
      const base = this.pendingConditions || {
        temperature: this.sim.temperature,
        humidity: this.sim.humidity,
      };
      const nextTemp =
        typeof partial.temperature === 'number' ? partial.temperature : base.temperature;
      const nextHum =
        typeof partial.humidity === 'number' ? partial.humidity : base.humidity;
      if (nextTemp === this.sim.temperature && nextHum === this.sim.humidity) {
        this.pendingConditions = null;
        this.syncSlidersFromSim();
      } else {
        this.pendingConditions = { temperature: nextTemp, humidity: nextHum };
        this.syncSlidersFromSim(nextTemp, nextHum);
      }
      this.syncDiagram();
      return;
    }

    const prevStepCount = this.sim.stepCount;
    this.replayedCourseId = null;
    this.sim.setConditions(partial);
    if (this.sim.stepCount < prevStepCount) {
      this.renderer.render(this.sim);
    }
    this.activePresetId = 'custom';
    this.updateActivePresetUI();
    this.updateAutoDriftUI();
    this.syncSlidersFromSim();
    this.syncDiagram();
    this.updateStatusUI();
  }

  clearTransientAutoDrift() {
    if (isCourseAutoDriftMode(this.autoDriftMode) || this.isAutoDriftFromRandom) {
      this.autoDriftMode = 'off';
      this.isAutoDriftFromRandom = false;
    }
  }

  startCourseSimulation(mode, seed = createRandomSeed()) {
    const startPt = mode.waypoints[0];
    return this.startSimulation(
      {
        temperature: startPt.temperature,
        humidity: startPt.humidity,
        seed,
        autoDriftMode: mode.id,
      },
      'custom'
    );
  }

  startWanderSimulation(temperature, humidity) {
    return this.startSimulation(
      {
        temperature,
        humidity,
        seed: createRandomSeed(),
        autoDriftMode: 'wander',
      },
      'custom'
    );
  }

  selectAutoDriftMode(modeId) {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    const mode = getAutoDriftMode(modeId);
    this.autoDriftMode = mode.id;
    this.isAutoDriftFromRandom = false;
    this.replayedCourseId = null;

    if (mode.id === 'off') {
      this.sim.setAutoDriftMode('off');
      this.updateAutoDriftUI();
      this.syncDiagram();
      this.updateStatusUI();
      this.showToast('条件を固定にしました');
      return;
    }

    if (mode.id === 'wander') {
      let started = true;
      if (this.sim.isComplete || this.sim.replayQueue.length > 0) {
        const base = this.pendingConditions || {
          temperature: this.sim.temperature,
          humidity: this.sim.humidity,
        };
        started = this.startWanderSimulation(base.temperature, base.humidity);
      } else {
        this.sim.setAutoDriftMode('wander');
        this.updateAutoDriftUI();
        this.syncDiagram();
        if (!this.isPlaying) {
          this.isPlaying = true;
          this.scheduleLoop();
        }
        this.updateStatusUI();
      }
      if (started) {
        this.showToast('今の位置から「ランダム移動」を開始しました');
      }
      return;
    }

    if (this.startCourseSimulation(mode)) {
      this.showToast(`「${mode.label}」コースで成長を開始しました`);
    }
  }

  resumeAutoDrift() {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    if (this.autoDriftMode === 'off' || !this.sim.isAutoDriftSuspended) return;
    if (this.sim.replayQueue.length > 0 && !this.sim.isComplete) return;

    const mode = getAutoDriftMode(this.autoDriftMode);
    if (mode.id === 'wander') {
      if (this.startWanderSimulation(this.sim.temperature, this.sim.humidity)) {
        this.showToast('「ランダム移動」を再開しました');
      }
      return;
    }
    if (this.startCourseSimulation(mode)) {
      this.showToast(`「${mode.label}」コースを再開しました`);
    }
  }

  updateDriftScrollCue() {
    syncRightScrollCue(this.els.autoDriftScroll, this.els.autoDriftGroup);
  }

  updateLightScrollCue() {
    syncRightScrollCue(this.els.lightBarScroll, this.els.lightBarActions);
  }

  startSimulation(conditions, presetId = null) {
    if (this.isExporting) return false;
    this.isSlideshowNextSoon = false;
    this.pendingConditions = null;
    this.replayedCourseId = null;
    if (typeof conditions?.autoDriftMode === 'string') {
      this.autoDriftMode = getAutoDriftMode(conditions.autoDriftMode).id;
    }
    if (this.autoDriftMode !== 'wander') {
      this.isAutoDriftFromRandom = false;
    }
    if (presetId !== null) {
      this.activePresetId = presetId;
    }
    this.sim.reset(conditions);
    this.sound.resetGrowthChimeCooldown(900);
    this.syncSlidersFromSim();
    if (presetId !== null) {
      this.updateActivePresetUI();
    }
    this.updateAutoDriftUI();
    this.syncDiagram();
    this.isPlaying = true;
    this.lastGrowthTime = null;
    this.stepCarry = 0;
    this.resetCompletedSpinPerf();
    this.renderWithQuality(0);
    this.updateStatusUI();
    this.scheduleLoop();
    return true;
  }

  startRandomCrystal() {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    const keepManualWander = this.autoDriftMode === 'wander' && !this.isAutoDriftFromRandom;
    this.isAutoDriftFromRandom = !keepManualWander;
    const cond = createRandomCondition();
    if (!this.startSimulation({ ...cond, autoDriftMode: 'wander' }, 'random')) return;
    this.showToast(
      `一期一会の旅を開始しました（${cond.temperature.toFixed(1)}℃ / ${cond.humidity}% からランダム移動）`
    );
  }

  applyPreset(preset, notify = true) {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    this.clearTransientAutoDrift();
    const started = this.startSimulation(
      {
        temperature: preset.temperature,
        humidity: preset.humidity,
        seed: preset.seed,
        autoDriftMode: this.autoDriftMode,
      },
      preset.id
    );
    if (started && notify) {
      const modeNote = this.autoDriftMode === 'wander' ? '（ランダム移動）' : '';
      this.showToast(`「${preset.name}」の条件で成長を開始しました${modeNote}`);
    }
  }

  restartAtCondition(cond) {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    this.clearTransientAutoDrift();
    const temperature =
      typeof cond?.temperature === 'number' ? cond.temperature : this.sim.temperature;
    const humidity =
      typeof cond?.humidity === 'number' ? cond.humidity : this.sim.humidity;
    const matchedPreset = PRESETS.find(
      (p) => p.temperature === temperature && p.humidity === humidity
    );
    const started = this.startSimulation(
      {
        temperature,
        humidity,
        seed: createRandomSeed(),
        lockInitial: true,
        autoDriftMode: this.autoDriftMode,
      },
      matchedPreset ? matchedPreset.id : 'custom'
    );
    if (started) {
      const modeNote = this.autoDriftMode === 'wander' ? '・ランダム移動' : '';
      this.showToast(
        `${temperature.toFixed(1)}℃ / 水蒸気 ${humidity}% から新しく成長を開始しました${modeNote}`
      );
    }
  }

  resolveMatchingPresetId(temperature, humidity) {
    const activePreset = PRESETS.find((p) => p.id === this.activePresetId);
    return activePreset &&
      activePreset.temperature === temperature &&
      activePreset.humidity === humidity
      ? activePreset.id
      : 'custom';
  }

  resetCrystal(newSeed = true) {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    const seed = newSeed ? createRandomSeed() : this.sim.seed;
    const hasPending = this.pendingConditions !== null;

    if (hasPending) {
      this.clearTransientAutoDrift();
      this.startSimulation(
        {
          temperature: this.pendingConditions.temperature,
          humidity: this.pendingConditions.humidity,
          seed,
          autoDriftMode: this.autoDriftMode,
        },
        'custom'
      );
      return;
    }

    if (isCourseAutoDriftMode(this.autoDriftMode)) {
      this.startCourseSimulation(getAutoDriftMode(this.autoDriftMode), seed);
      return;
    }

    const useInitialOrigin =
      this.autoDriftMode === 'wander' &&
      this.sim.wasAutoDrifted &&
      !this.sim.isAutoDriftSuspended;
    const nextTemp = useInitialOrigin ? this.sim.initialTemperature : this.sim.temperature;
    const nextHum = useInitialOrigin ? this.sim.initialHumidity : this.sim.humidity;
    const nextPresetId = this.resolveMatchingPresetId(nextTemp, nextHum);
    this.startSimulation(
      {
        temperature: nextTemp,
        humidity: nextHum,
        seed,
        autoDriftMode: this.autoDriftMode,
      },
      nextPresetId
    );
  }

  togglePlay() {
    if (this.isExporting) return;
    if (this.sim.isComplete) {
      if (this.isSlideshowActive) {
        this.stopSlideshow(false);
        this.showToast('ここで止めました（連続おまかせオフ）');
        return;
      }
      this.resetCrystal(true);
      return;
    }
    if (this.isPlaying && this.isSlideshowActive) {
      this.stopSlideshow(false);
      this.isPlaying = false;
      if (!this.needsAnimationLoop()) {
        this.stopLoop();
        this.ensureCrispRender();
      }
      this.updateStatusUI();
      this.showToast('一時停止しました（連続おまかせオフ）');
      return;
    }
    this.isPlaying = !this.isPlaying;
    if (this.needsAnimationLoop()) {
      this.scheduleLoop();
    } else {
      this.stopLoop();
      this.ensureCrispRender();
    }
    this.updateStatusUI();
  }

  bindCanvasLightEvents() {
    const canvas = this.canvas;
    if (!canvas) return;

    canvas.addEventListener('pointerdown', (e) => {
      if (this.isExporting) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.canvasDrag !== null) return;
      if (this.isSlideshowActive) {
        this.clearSlideshowTimers();
      }

      this.canvasDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // テスト環境・非対応環境では無視
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      const drag = this.canvasDrag;
      if (!drag || drag.pointerId !== e.pointerId || this.isExporting) return;

      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;

      if (!drag.moved) {
        const totalX = e.clientX - drag.startX;
        const totalY = e.clientY - drag.startY;
        const dist = Math.hypot(totalX, totalY);
        const isNormalTouch = e.pointerType === 'touch' && !this.isFocusMode;
        const minDist =
          isNormalTouch && !this.is3DMode
            ? DRAG_SENSITIVITY.touchScrollThresholdPx
            : DRAG_SENSITIVITY.thresholdPx;
        if (
          dist < minDist ||
          (isNormalTouch && !this.is3DMode && Math.abs(totalX) < Math.abs(totalY))
        ) {
          return;
        }
        drag.moved = true;
        canvas.classList.add('is-dragging');
        this.interruptAutoViewForManualDrag();
      }

      if (this.is3DMode && this.renderer3d) {
        this.renderer3d.applyScreenDrag(dx, dy, DRAG_SENSITIVITY.orbit3d);
      } else {
        const pose = this.renderer.getViewPose();
        this.renderer.setViewPose({
          crystalAngle: pose.crystalAngle + dx * DRAG_SENSITIVITY.crystal,
          lightAzimuth: pose.lightAzimuth + dx * DRAG_SENSITIVITY.lightAzimuth,
          lightElevation: clamp(
            pose.lightElevation - dy * DRAG_SENSITIVITY.lightElevation,
            -MAX_LIGHT_ELEVATION,
            MAX_LIGHT_ELEVATION
          ),
        });
      }
      this.updateResetPoseButton();
      this.requestPoseRender();
    });

    const finishDrag = (e, allowTap) => {
      const drag = this.canvasDrag;
      if (!drag || (e.pointerId !== undefined && drag.pointerId !== e.pointerId)) return;

      const wasMoved = drag.moved;
      this.cancelCanvasDrag();

      if (!allowTap || wasMoved || this.isExporting) return;

      const now = Date.now();
      const prev = this.lastCanvasTap;
      if (
        prev &&
        now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
        Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= DOUBLE_TAP_MAX_DIST
      ) {
        this.lastCanvasTap = null;
        this.handleCanvasDoubleTap();
      } else {
        this.lastCanvasTap = { time: now, x: e.clientX, y: e.clientY };
      }
    };

    canvas.addEventListener('pointerup', (e) => finishDrag(e, true));
    canvas.addEventListener('pointercancel', (e) => finishDrag(e, false));
    canvas.addEventListener('lostpointercapture', () => this.cancelCanvasDrag());
  }

  cancelCanvasDrag() {
    if (!this.canvasDrag) return;
    const { pointerId } = this.canvasDrag;
    this.canvasDrag = null;
    if (!this.canvas) return;
    this.canvas.classList.remove('is-dragging');
    if (typeof this.canvas.releasePointerCapture === 'function') {
      try {
        if (!this.canvas.hasPointerCapture || this.canvas.hasPointerCapture(pointerId)) {
          this.canvas.releasePointerCapture(pointerId);
        }
      } catch {
        // 既に解放済みなら無視
      }
    }
    this.scheduleSlideshowAdvance(SLIDESHOW_CONFIG.resumeDwellMs);
    if (!this.needsAnimationLoop()) {
      this.ensureCrispRender();
    }
  }

  stopAutoSpin() {
    this.isAutoSpinning = false;
    this.lastSpinTime = null;
    if (!this.needsAnimationLoop()) {
      this.stopLoop();
      this.ensureCrispRender();
    }
  }

  interruptAutoViewForManualDrag() {
    const hadAutoSpin = this.isAutoSpinning;
    const hadTilt = this.isTiltEnabled;
    if (hadAutoSpin) this.stopAutoSpin();
    if (hadTilt) this.disableTiltSensor(false);
    if (hadAutoSpin || hadTilt) {
      this.updateLightControlsUI();
    }
  }

  createDefaultTilt3DTarget() {
    return {
      rotX: DEFAULT_3D_POSE.rotX,
      rotY: DEFAULT_3D_POSE.rotY,
      rotZ: DEFAULT_3D_POSE.rotZ,
    };
  }

  reset3DViewState() {
    if (this.renderer3d) {
      this.renderer3d.resetPose();
    }
    this.tilt3DTarget = this.createDefaultTilt3DTarget();
    this.spinPhase = 0;
  }

  isPoseModified() {
    if (this.isAutoSpinning) return false;
    if (this.is3DMode && this.renderer3d) {
      const pose = this.renderer3d.getPose();
      const q = pose.quat;
      const dot =
        q[0] * DEFAULT_3D_QUAT[0] +
        q[1] * DEFAULT_3D_QUAT[1] +
        q[2] * DEFAULT_3D_QUAT[2] +
        q[3] * DEFAULT_3D_QUAT[3];
      return (
        Math.abs(dot) < 0.9992 ||
        Math.abs(pose.lightAzimuth - DEFAULT_3D_POSE.lightAzimuth) > 0.03 ||
        Math.abs(pose.lightElevation - DEFAULT_3D_POSE.lightElevation) > 0.03
      );
    }
    const pose = this.renderer.getViewPose();
    return (
      Math.abs(pose.crystalAngle) > 0.02 ||
      Math.abs(pose.lightAzimuth) > 0.02 ||
      Math.abs(pose.lightElevation) > 0.02
    );
  }

  updateResetPoseButton() {
    const btn = this.els.resetPoseBtn;
    if (!btn) return;
    const shouldShow = this.isPoseModified();
    if (btn.hidden === !shouldShow) return;
    btn.hidden = !shouldShow;
    this.updateLightScrollCue();
  }

  handleCanvasDoubleTap() {
    const in3D = Boolean(this.is3DMode && this.renderer3d);
    if (in3D) {
      this.reset3DViewState();
    } else {
      this.renderer.resetViewPose();
      this.spinPhase = 0;
    }
    this.updateResetPoseButton();
    this.requestPoseRender();
    if (this.isTiltEnabled) {
      this.tiltOrigin = null;
      this.showToast(
        in3D ? '今の持ち方を基準角度に合わせました' : '今の持ち方を基準（0°）に合わせました'
      );
      return;
    }
    this.showToast(
      in3D ? '3D角度を基準の立体角度に戻しました' : '光と結晶の角度を標準（0°）に戻しました'
    );
  }

  toggleAutoSpin() {
    if (this.isExporting) return;
    if (this.isAutoSpinning) {
      this.stopAutoSpin();
      this.updateLightControlsUI();
      this.showToast('自動回転を止めました');
      return;
    }

    if (this.isTiltEnabled) {
      this.disableTiltSensor(false);
    }
    this.isAutoSpinning = true;
    this.lastSpinTime = null;
    this.resetCompletedSpinPerf();
    this.updateLightControlsUI();
    this.scheduleLoop();
    this.showToast('自動回転をオンにしました');
  }

  async toggleTiltSensor() {
    if (this.isExporting || this.isRequestingTilt) return;
    if (this.isTiltEnabled) {
      this.disableTiltSensor(true);
      return;
    }

    if (!isTiltSensorSupported()) {
      this.showToast(TILT_UNAVAILABLE_MSG);
      return;
    }

    if (typeof window.DeviceOrientationEvent?.requestPermission === 'function') {
      this.isRequestingTilt = true;
      try {
        const permission = await window.DeviceOrientationEvent.requestPermission();
        if (permission !== 'granted') {
          this.showToast('傾きセンサーの許可が得られませんでした（なぞり操作や自動回転でお楽しみください）');
          return;
        }
      } catch {
        this.showToast(TILT_UNAVAILABLE_MSG);
        return;
      } finally {
        this.isRequestingTilt = false;
      }
    }

    if (this.isExporting) return;
    if (this.isAutoSpinning) this.stopAutoSpin();

    this.isTiltEnabled = true;
    this.tiltOrigin = null;
    this.tiltReceived = false;
    window.addEventListener('deviceorientation', this.boundHandleDeviceOrientation, {
      passive: true,
    });
    this.scheduleTiltTimeout();

    this.updateLightControlsUI();
    this.showToast('傾き連動をオンにしました（ダブルタップで基準リセット）');
  }

  scheduleTiltTimeout() {
    this.clearTiltTimeout();
    if (!this.isTiltEnabled || this.tiltReceived || document.hidden) return;
    this.tiltTimeoutId = window.setTimeout(() => {
      this.tiltTimeoutId = null;
      if (this.isTiltEnabled && !this.tiltReceived && !document.hidden) {
        this.disableTiltSensor(false);
        this.showToast(TILT_UNAVAILABLE_MSG);
      }
    }, TILT_FALLBACK_TIMEOUT_MS);
  }

  clearTiltTimeout() {
    if (this.tiltTimeoutId !== null) {
      window.clearTimeout(this.tiltTimeoutId);
      this.tiltTimeoutId = null;
    }
  }

  disableTiltSensor(notify = false) {
    this.clearTiltTimeout();
    window.removeEventListener('deviceorientation', this.boundHandleDeviceOrientation);
    this.isTiltEnabled = false;
    this.tiltOrigin = null;
    this.tiltReceived = false;
    this.updateLightControlsUI();
    if (!this.canvasDrag && !this.needsAnimationLoop()) {
      this.ensureCrispRender();
    }
    if (notify) {
      this.showToast('傾き連動をオフにしました');
    }
  }

  handleDeviceOrientation(e) {
    if (!this.isTiltEnabled || this.isExporting || document.hidden) return;
    const beta = e.beta;
    const gamma = e.gamma;
    if (typeof beta !== 'number' || typeof gamma !== 'number' || !Number.isFinite(beta) || !Number.isFinite(gamma)) {
      return;
    }

    if (!this.tiltReceived) {
      this.tiltReceived = true;
      this.clearTiltTimeout();
    }

    if (!this.tiltOrigin) {
      this.tiltOrigin = { beta, gamma };
      return;
    }

    const rawDeltaGamma = gamma - this.tiltOrigin.gamma;
    const rawDeltaBeta = normalizeAngleDeltaDeg(beta - this.tiltOrigin.beta);
    const { screenX, screenY } = mapTiltDeltaToScreen(
      rawDeltaGamma,
      rawDeltaBeta,
      getScreenOrientationAngle()
    );
    const normGamma = clamp(screenX, -TILT_CONFIG.maxDeg, TILT_CONFIG.maxDeg) / TILT_CONFIG.maxDeg;
    const normBeta = clamp(screenY, -TILT_CONFIG.maxDeg, TILT_CONFIG.maxDeg) / TILT_CONFIG.maxDeg;
    const targetAzimuth = normGamma * TILT_CONFIG.azimuthRange;
    const targetElevation = clamp(
      -normBeta * TILT_CONFIG.elevationRange,
      -MAX_LIGHT_ELEVATION,
      MAX_LIGHT_ELEVATION
    );

    if (this.is3DMode && this.renderer3d) {
      const targetRotX = DEFAULT_3D_POSE.rotX - normBeta * TILT_CONFIG.orbitPitchRange;
      const targetRotY = DEFAULT_3D_POSE.rotY + normGamma * TILT_CONFIG.orbitYawRange;
      const targetRotZ = normGamma * TILT_CONFIG.orbitRollRange;
      const s = TILT_CONFIG.smoothing;
      const nextRotX = this.tilt3DTarget.rotX + (targetRotX - this.tilt3DTarget.rotX) * s;
      const nextRotY = this.tilt3DTarget.rotY + (targetRotY - this.tilt3DTarget.rotY) * s;
      const nextRotZ = this.tilt3DTarget.rotZ + (targetRotZ - this.tilt3DTarget.rotZ) * s;
      const pose3d = this.renderer3d.getPose();
      const nextAzimuth = pose3d.lightAzimuth + (targetAzimuth - pose3d.lightAzimuth) * s;
      const nextElevation = pose3d.lightElevation + (targetElevation - pose3d.lightElevation) * s;
      const delta =
        Math.abs(nextRotX - this.tilt3DTarget.rotX) +
        Math.abs(nextRotY - this.tilt3DTarget.rotY) +
        Math.abs(nextRotZ - this.tilt3DTarget.rotZ) +
        Math.abs(nextAzimuth - pose3d.lightAzimuth) +
        Math.abs(nextElevation - pose3d.lightElevation);
      if (delta < TILT_CONFIG.minRenderDelta) return;

      this.tilt3DTarget = { rotX: nextRotX, rotY: nextRotY, rotZ: nextRotZ };
      this.renderer3d.setEulerPose(nextRotX, nextRotY, nextRotZ, nextAzimuth, nextElevation);
      this.requestPoseRender();
      return;
    }

    const targetCrystal = normGamma * TILT_CONFIG.crystalRange;

    const current = this.renderer.getViewPose();
    const s = TILT_CONFIG.smoothing;
    const nextCrystal = current.crystalAngle + (targetCrystal - current.crystalAngle) * s;
    const nextAzimuth = current.lightAzimuth + (targetAzimuth - current.lightAzimuth) * s;
    const nextElevation = current.lightElevation + (targetElevation - current.lightElevation) * s;

    const delta =
      Math.abs(nextCrystal - current.crystalAngle) +
      Math.abs(nextAzimuth - current.lightAzimuth) +
      Math.abs(nextElevation - current.lightElevation);
    if (delta < TILT_CONFIG.minRenderDelta) return;

    this.renderer.setViewPose({
      crystalAngle: nextCrystal,
      lightAzimuth: nextAzimuth,
      lightElevation: nextElevation,
    });
    this.requestPoseRender();
  }

  clearSlideshowTimers(keepNextSoon = false) {
    const wasNextSoon = this.isSlideshowNextSoon;
    if (this.slideshowNextHintTimer !== null) {
      window.clearTimeout(this.slideshowNextHintTimer);
      this.slideshowNextHintTimer = null;
    }
    if (this.slideshowDwellTimer !== null) {
      window.clearTimeout(this.slideshowDwellTimer);
      this.slideshowDwellTimer = null;
    }
    if (this.slideshowFadeTimer !== null) {
      window.clearTimeout(this.slideshowFadeTimer);
      this.slideshowFadeTimer = null;
    }
    if (!keepNextSoon) {
      this.isSlideshowNextSoon = false;
    }
    if (this.canvas) {
      this.canvas.classList.remove('is-fading');
    }
    if (wasNextSoon && !keepNextSoon && this.isSlideshowActive && this.sim?.isComplete) {
      this.updateStatusUI();
    }
  }

  canAdvanceSlideshow() {
    return (
      this.isSlideshowActive &&
      !this.isExporting &&
      !document.hidden &&
      this.canvasDrag === null
    );
  }

  scheduleSlideshowAdvance(delayMs = SLIDESHOW_CONFIG.dwellMs) {
    if (!this.canAdvanceSlideshow() || !this.sim.isComplete) {
      return;
    }
    this.clearSlideshowTimers();
    const hintDelayMs = Math.max(0, delayMs - SLIDESHOW_CONFIG.nextHintLeadMs);
    if (hintDelayMs === 0) {
      this.isSlideshowNextSoon = true;
      this.updateStatusUI();
    } else {
      this.slideshowNextHintTimer = window.setTimeout(() => {
        this.slideshowNextHintTimer = null;
        if (!this.canAdvanceSlideshow() || !this.sim.isComplete) return;
        this.isSlideshowNextSoon = true;
        this.updateStatusUI();
      }, hintDelayMs);
    }
    this.slideshowDwellTimer = window.setTimeout(() => {
      this.slideshowDwellTimer = null;
      this.triggerNextSlideshowCrystal();
    }, delayMs);
  }

  triggerNextSlideshowCrystal() {
    if (!this.canAdvanceSlideshow()) {
      return;
    }
    this.clearSlideshowTimers(true);
    if (!this.isSlideshowNextSoon) {
      this.isSlideshowNextSoon = true;
      this.updateStatusUI();
    }
    if (prefersReducedMotion() || !this.canvas) {
      this.startNextSlideshowCrystal();
      return;
    }
    this.canvas.classList.add('is-fading');
    this.slideshowFadeTimer = window.setTimeout(() => {
      this.slideshowFadeTimer = null;
      if (!this.canAdvanceSlideshow()) {
        this.isSlideshowNextSoon = false;
        if (this.canvas) this.canvas.classList.remove('is-fading');
        this.updateStatusUI();
        return;
      }
      this.startNextSlideshowCrystal();
      if (this.canvas) this.canvas.classList.remove('is-fading');
    }, SLIDESHOW_CONFIG.fadeMs);
  }

  startNextSlideshowCrystal() {
    const plan = pickNextSlideshowStep(this.slideshowStepIndex, this.slideshowCourses);
    this.slideshowStepIndex += 1;
    if (plan.kind === 'course') {
      this.startCourseSimulation(plan.mode);
      return;
    }
    this.isAutoDriftFromRandom = true;
    const cond = createRandomCondition();
    this.startSimulation({ ...cond, autoDriftMode: 'wander' }, 'random');
  }

  stopSlideshow(notify = false) {
    if (!this.isSlideshowActive) return false;
    this.isSlideshowActive = false;
    this.clearSlideshowTimers();
    void this.wakeLock.setActive(false);
    this.updateLightControlsUI();
    this.updateStatusUI();
    if (notify) {
      this.showToast('連続おまかせを止めました');
    }
    return true;
  }

  toggleSlideshow() {
    if (this.isExporting) return;
    if (this.isSlideshowActive) {
      this.stopSlideshow(true);
      return;
    }

    this.isSlideshowActive = true;
    void this.wakeLock.setActive(true);
    this.updateLightControlsUI();
    this.showToast('連続おまかせをオンにしました（エンドレスで結晶を巡ります）');

    if (this.sim.isComplete) {
      this.updateStatusUI();
      this.triggerNextSlideshowCrystal();
      return;
    }

    if (!this.isPlaying) {
      this.isPlaying = true;
      this.scheduleLoop();
    }
    this.updateStatusUI();
  }

  ensureGpuEngine() {
    if (this.renderer3d) {
      return this.renderer3d.ensureContext();
    }
    if (!isWebGLSupported()) {
      return false;
    }
    this.renderer3d = new SnowCrystalRenderer3D({
      canvas: this.glCanvas,
      onContextLost: () => this.handleGpuContextLost(),
      onContextRestored: () => this.handleGpuContextRestored(),
    });
    return this.renderer3d.ensureContext();
  }

  handleGpuContextLost() {
    this.isGpu2DActive = false;
    if (this.is3DMode) {
      this.fallbackTo2D(WEBGL_LOST_MSG);
      this.renderCurrentFrame();
      return;
    }
    this.syncGpuRenderOverride();
    this.renderCurrentFrame();
  }

  handleGpuContextRestored() {
    if (this.isExporting || !this.renderer3d || !this.glCanvas) return;
    if (!this.renderer3d.supports2DGpu()) return;
    this.isGpu2DActive = true;
    this.syncGpuRenderOverride();
    if (!document.hidden) {
      this.renderCurrentFrame();
    }
  }

  initGpu2DAcceleration() {
    if (!this.glCanvas) return;
    if (this.ensureGpuEngine() && this.renderer3d.supports2DGpu()) {
      this.isGpu2DActive = true;
      this.syncGpuRenderOverride();
    }
  }

  syncGpuRenderOverride() {
    if (this.is3DMode && this.renderer3d) {
      if (this.glCanvas) this.glCanvas.hidden = false;
      this.renderer.setRenderOverride((sim, opts) => this.render3DFrame(sim, opts));
    } else if (this.isGpu2DActive && this.renderer3d) {
      if (this.glCanvas) this.glCanvas.hidden = false;
      this.renderer.setRenderOverride((sim, opts) => this.render2DGpuFrame(sim, opts));
    } else {
      if (this.glCanvas) this.glCanvas.hidden = true;
      this.renderer.setRenderOverride(null);
    }
  }

  render2DGpuFrame(sim, opts = null) {
    if (this.is3DMode || !this.isGpu2DActive || !this.renderer3d) return false;
    const isHighResStill = Boolean(opts?.highResStill);
    const quality = isHighResStill
      ? STILL_2D_GPU_QUALITY_CONFIG
      : compute2DGpuQualityConfig(this.renderer.getQualityTier());
    const hexData = this.renderer.buildHexTextureData(sim);
    const ok = this.renderer3d.render2DToCanvas(
      this.canvas,
      hexData,
      this.renderer.theme,
      this.renderer.getViewPose(),
      quality
    );
    if (!ok) {
      this.isGpu2DActive = false;
      this.syncGpuRenderOverride();
      return false;
    }
    return true;
  }

  render3DFrame(sim, opts = null) {
    if (!this.is3DMode || !this.renderer3d) return false;
    const isHighResStill = Boolean(opts?.highResStill);
    const quality = isHighResStill
      ? STILL_3D_QUALITY_CONFIG
      : compute3DQualityConfig(this.renderer.getQualityTier());
    const preferFullSurface = isHighResStill || Boolean(sim?.isComplete);
    const ok =
      this.renderer3d.supportsHexBake() &&
      this.renderer3d.render3DFromHex(
        this.canvas,
        this.renderer.buildHexTextureData(sim),
        this.renderer.theme,
        {
          ...quality,
          preferHighResBake: preferFullSurface,
        }
      );
    if (!ok) {
      const lost = Boolean(this.renderer3d.isContextLost || this.renderer3d.gl?.isContextLost());
      if (!lost && this.isGpu2DActive && this.renderer3d.supports2DGpu()) {
        this.fallbackTo2D(WEBGL_UNAVAILABLE_MSG);
        return this.render2DGpuFrame(sim, opts);
      }
      this.isGpu2DActive = false;
      this.fallbackTo2D(lost ? WEBGL_LOST_MSG : WEBGL_UNAVAILABLE_MSG);
      return false;
    }
    return true;
  }

  fallbackTo2D(message = null) {
    this.is3DMode = false;
    this.syncGpuRenderOverride();
    this.updateLightControlsUI();
    if (message) {
      this.showToast(message);
    }
  }

  toggle3DMode() {
    if (this.isExporting) return;
    this.cancelCanvasDrag();
    if (this.is3DMode) {
      this.fallbackTo2D('2D顕微鏡表示に切り替えました');
      this.renderCurrentFrame();
      return;
    }

    if (!this.ensureGpuEngine() || !this.renderer3d.supportsHexBake()) {
      this.showToast(WEBGL_UNAVAILABLE_MSG);
      return;
    }

    this.reset3DViewState();
    if (this.isTiltEnabled) {
      this.tiltOrigin = null;
    }
    this.is3DMode = true;
    this.syncGpuRenderOverride();
    this.updateLightControlsUI();
    this.renderCurrentFrame();
    if (this.is3DMode) {
      this.showToast('3D立体表示に切り替えました（なぞって360°回転）');
    }
  }

  syncSoundVolumeUI() {
    if (this.els.soundVolumeSlider) {
      this.els.soundVolumeSlider.value = String(this.sound.volume);
    }
    if (this.els.soundVolumeValue) {
      this.els.soundVolumeValue.textContent = `${this.sound.volume}%`;
    }
  }

  handleSoundVolumeInput(rawValue) {
    if (this.isExporting) return;
    this.sound.setVolume(rawValue);
    this.syncSoundVolumeUI();
  }

  async toggleSound() {
    if (this.isExporting) return;
    if (this.sound.isEnabled) {
      this.sound.disable();
      this.updateLightControlsUI();
      this.showToast('氷のサウンドをオフにしました');
      return;
    }

    const enablePromise = this.sound.enable();
    this.updateLightControlsUI();
    const res = await enablePromise;
    this.updateLightControlsUI();
    if (!res.ok) {
      this.showToast(res.reason || 'この環境ではサウンドを再生できません');
      return;
    }
    if (this.sound.isEnabled && !res.cancelled) {
      this.showToast('氷のサウンドをオンにしました');
    }
  }

  updateLightControlsUI() {
    syncToggleButton(this.els.toggle3DBtn, this.is3DMode);
    syncToggleButton(this.els.focus3DBtn, this.is3DMode);
    syncToggleButton(this.els.slideshowBtn, this.isSlideshowActive);
    syncToggleButton(this.els.focusSlideshowBtn, this.isSlideshowActive);
    syncToggleButton(this.els.soundBtn, this.sound.isEnabled);
    syncToggleButton(this.els.focusSoundBtn, this.sound.isEnabled);
    syncToggleButton(this.els.autoSpinBtn, this.isAutoSpinning);
    syncToggleButton(this.els.tiltSensorBtn, this.isTiltEnabled);
    if (this.canvas) {
      this.canvas.classList.toggle('is-3d', this.is3DMode);
      this.canvas.setAttribute('aria-label', this.is3DMode ? ARIA_LABEL_3D : ARIA_LABEL_2D);
    }
    if (this.els.lightBarHint) {
      this.els.lightBarHint.textContent = this.is3DMode ? HINT_TEXT_3D : HINT_TEXT_2D;
    }
    this.updateResetPoseButton();
    this.updateLightScrollCue();
  }

  getSaveMenuPairs() {
    return [
      { key: 'main', trigger: this.els.saveMenuBtn, popover: this.els.savePopover },
      { key: 'focus', trigger: this.els.focusSaveMenuBtn, popover: this.els.focusSavePopover },
    ];
  }

  isInsideSaveMenu(target) {
    return this.getSaveMenuPairs().some(
      ({ trigger, popover }) => popover?.contains(target) || trigger?.contains(target)
    );
  }

  closeSaveMenus() {
    this.openSaveMenuKey = null;
    for (const { trigger, popover } of this.getSaveMenuPairs()) {
      if (popover) popover.hidden = true;
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
  }

  toggleSaveMenu(key) {
    if (this.isExporting) return;
    const willOpen = this.openSaveMenuKey !== key;
    this.closeSaveMenus();
    if (!willOpen) return;
    const pair = this.getSaveMenuPairs().find((item) => item.key === key);
    if (!pair) return;
    this.openSaveMenuKey = key;
    if (pair.popover) pair.popover.hidden = false;
    if (pair.trigger) pair.trigger.setAttribute('aria-expanded', 'true');
  }

  updateDrawerSummaries() {
    if (this.els.presetDrawerSummary) {
      const matched = PRESETS.find((p) => p.id === this.activePresetId);
      let presetLabel = 'カスタム';
      if (matched) {
        presetLabel = matched.name;
      } else if (this.activePresetId === 'random') {
        presetLabel = '一期一会';
      }
      const driftLabel = getAutoDriftMode(this.autoDriftMode).label;
      this.els.presetDrawerSummary.textContent = `${presetLabel} · ${driftLabel}`;
    }
    if (this.els.advancedDrawerSummary) {
      const speedLabel = SPEED_LABELS[this.speedKey] || SPEED_LABELS.normal;
      const theme = BACKDROP_THEMES.find((t) => t.id === this.activeThemeId) || BACKDROP_THEMES[0];
      this.els.advancedDrawerSummary.textContent = `${speedLabel} · ${theme.label}`;
    }
  }

  cancelPoseRender() {
    if (this.poseRenderRafId !== null) {
      window.cancelAnimationFrame(this.poseRenderRafId);
      this.poseRenderRafId = null;
    }
  }

  requestPoseRender() {
    if (this.rafId !== null || this.poseRenderRafId !== null || this.isExporting) return;
    this.poseRenderRafId = window.requestAnimationFrame(() => {
      this.poseRenderRafId = null;
      if (this.isExporting || document.hidden) return;
      if (this.canRenderHighResStill()) {
        this.renderCrispFinish();
        return;
      }
      const start = performance.now();
      const tier = this.canvasDrag ? this.getActivePerfTier() : 0;
      this.renderWithQuality(tier);
      if (this.canvasDrag && !this.sim.isComplete) {
        this.recordFrameTiming(performance.now() - start, PERF_CONFIG.targetFrameMs);
      }
    });
  }

  needsAnimationLoop() {
    return (this.isPlaying && !this.sim.isComplete) || this.isAutoSpinning;
  }

  syncCanvasFrameBackdrop(themeId) {
    if (!this.els.canvasFrame) return;
    const theme = BACKDROP_THEMES.find((t) => t.id === themeId) || BACKDROP_THEMES[0];
    this.els.canvasFrame.style.background = formatThemeBackdrop(theme);
  }

  setTheme(themeId) {
    if (this.isExporting) return;
    this.activeThemeId = themeId;
    this.renderer.setTheme(themeId);
    this.syncCanvasFrameBackdrop(themeId);
    syncToggleGroup(
      this.els.themeGroup.querySelectorAll('.theme-btn'),
      themeId,
      'themeId'
    );
    this.updateDrawerSummaries();
    this.renderCurrentFrame();
  }

  setFocusMode(enabled) {
    if (this.isExporting) return;
    this.isFocusMode = enabled;
    this.closeSaveMenus();
    this.cancelCanvasDrag();
    if (enabled && this.diagram) {
      this.diagram.cancelDrag();
    }
    document.body.classList.toggle('focus-mode', enabled);
    window.requestAnimationFrame(() => {
      if (this.isExporting) return;
      const resized = this.resizeCanvas();
      if (!resized) {
        this.renderCurrentFrame();
      }
      if (!enabled) {
        this.updateDriftScrollCue();
      }
      this.updateLightScrollCue();
    });
  }

  syncSlidersFromSim(t = this.sim.temperature, h = this.sim.humidity) {
    this.els.tempSlider.value = String(t);
    this.els.humiditySlider.value = String(h);
    this.updateSliderLabels(t, h);
  }

  syncDiagram() {
    if (!this.diagram) return;
    if (this.pendingConditions) {
      this.diagram.update({
        temperature: this.pendingConditions.temperature,
        humidity: this.pendingConditions.humidity,
        activePresetId: null,
        isPending: true,
      });
      this.els.diagramPendingNote.hidden = false;
      return;
    }
    this.els.diagramPendingNote.hidden = true;
    this.diagram.update({
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
      activePresetId: this.activePresetId,
      isPending: false,
      initialTemperature: this.sim.initialTemperature,
      initialHumidity: this.sim.initialHumidity,
      conditionHistory: this.sim.conditionHistory,
      plannedPath: this.sim.getAutoDriftPlan(),
    });
  }

  updateAutoDriftUI() {
    if (!this.els.autoDriftGroup) return;
    syncToggleGroup(
      this.els.autoDriftGroup.querySelectorAll('.drift-chip'),
      this.autoDriftMode,
      'driftMode'
    );
    if (this.els.autoDriftDesc) {
      const mode = getAutoDriftMode(this.autoDriftMode);
      this.els.autoDriftDesc.hidden = false;
      this.els.autoDriftDesc.textContent = mode.description;
    }
    this.updateDrawerSummaries();
    const statusBtn = this.els.autoDriftStatus;
    if (!statusBtn) return;
    if (this.sim.replayQueue.length > 0 && !this.sim.isComplete) {
      statusBtn.textContent = '図鑑再現中';
      statusBtn.disabled = true;
      statusBtn.title = '保存した条件履歴を再現しています';
      statusBtn.hidden = false;
    } else if (this.autoDriftMode !== 'off' && this.sim.isAutoDriftSuspended) {
      statusBtn.textContent = '手動優先中 · 再開';
      statusBtn.disabled = false;
      statusBtn.title = 'クリックするとこの成長コースで新しく育て直します';
      statusBtn.hidden = false;
    } else {
      statusBtn.hidden = true;
    }
  }

  updateSliderLabels(t = this.sim.temperature, h = this.sim.humidity) {
    this.els.tempValue.textContent = `${t.toFixed(1)}℃`;
    this.els.tempDesc.textContent = describeTemperature(t);
    this.els.humidityValue.textContent = `${h}%`;
    this.els.humidityDesc.textContent = describeHumidity(h);
    if (this.els.fineTuneSummaryVal) {
      this.els.fineTuneSummaryVal.textContent = `${t.toFixed(1)}℃ / ${h}%`;
    }
  }

  updateActivePresetUI() {
    syncToggleGroup(
      this.els.presetList.querySelectorAll('.preset-btn'),
      this.activePresetId,
      'presetId'
    );
    if (this.els.presetDescription) {
      const matched = PRESETS.find((p) => p.id === this.activePresetId);
      this.els.presetDescription.hidden = !matched;
      if (matched) this.els.presetDescription.textContent = matched.description;
    }
    this.updateDrawerSummaries();
  }

  updateStatusUI() {
    const progress = this.sim.getProgress();
    const pct = Math.round(progress * 100);
    let dotState = 'growing';
    let playLabel = '一時停止';
    let playIconKey = 'pause';
    let statusSummary = `成長中 · ${pct}%`;

    if (this.sim.isComplete) {
      dotState = 'complete';
      if (this.isSlideshowActive) {
        statusSummary = this.isSlideshowNextSoon ? 'まもなく次へ' : `完成 · ${pct}%`;
      } else {
        statusSummary = `成長完了 · ${pct}%`;
      }
      playLabel = this.isSlideshowActive ? '一時停止' : 'もう一度育てる';
      playIconKey = this.isSlideshowActive ? 'pause' : 'replay';
    } else if (!this.isPlaying) {
      dotState = 'paused';
      statusSummary = `一時停止中 · ${pct}%`;
      playLabel = '再生';
      playIconKey = 'play';
    }

    const crystalName = this.getCurrentCrystalName();
    const conditionText = `${this.sim.temperature.toFixed(1)}℃ / 水蒸気 ${this.sim.humidity}%`;
    const progressMilli = Math.round(progress * 1000);
    const prev = this.lastStatusUi;

    if (!prev || prev.dotState !== dotState) {
      this.els.statusDot.dataset.state = dotState;
      if (this.els.growthMeter) {
        this.els.growthMeter.dataset.state = dotState;
      }
    }
    if (!prev || prev.statusSummary !== statusSummary) {
      this.els.statusText.textContent = statusSummary;
    }
    if (this.els.crystalNameBadge && (!prev || prev.crystalName !== crystalName)) {
      this.els.crystalNameBadge.textContent = crystalName;
    }
    if (this.els.growthMeter && this.els.growthMeterFill) {
      if (!prev || prev.pct !== pct) {
        this.els.growthMeter.setAttribute('aria-valuenow', String(pct));
      }
      if (!prev || prev.progressMilli !== progressMilli) {
        this.els.growthMeterFill.style.transition = progress === 0 ? 'none' : '';
        this.els.growthMeterFill.style.transform = `scaleX(${progress.toFixed(4)})`;
      }
    }
    if (!prev || prev.conditionText !== conditionText) {
      this.els.conditionReadout.textContent = conditionText;
    }

    this.lastStatusUi = {
      dotState,
      statusSummary,
      crystalName,
      pct,
      progressMilli,
      conditionText,
    };

    setPlayButtonState(this.els.playToggleBtn, playIconKey, playLabel);
    setPlayButtonState(
      this.els.focusPlayBtn,
      playIconKey,
      playLabel === 'もう一度育てる' ? 'もう一度' : playLabel
    );
    this.syncStageTrivia();
  }

  getCurrentStampId() {
    return classifyCrystalStamp({
      activePresetId: this.activePresetId,
      autoDriftMode: this.sim.autoDriftMode,
      isAutoDriftSuspended: this.sim.isAutoDriftSuspended,
      isReplay: this.sim.replayQueue.length > 0,
      replayCourseId: this.replayedCourseId,
      wasModifiedMidGrowth: this.sim.wasModifiedMidGrowth,
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
    });
  }

  resolveEffectiveDriftMode() {
    if (
      this.sim.replayQueue.length > 0 &&
      this.replayedCourseId &&
      isCourseAutoDriftMode(this.replayedCourseId)
    ) {
      return this.replayedCourseId;
    }
    if (
      this.sim.autoDriftMode !== 'off' &&
      !this.sim.isAutoDriftSuspended &&
      this.sim.replayQueue.length === 0
    ) {
      return this.sim.autoDriftMode;
    }
    return 'off';
  }

  getCurrentCrystalName() {
    const effectiveDrift = this.resolveEffectiveDriftMode();
    if (effectiveDrift !== 'off') {
      if (effectiveDrift === 'wander') {
        return this.activePresetId === 'random' ? '一期一会結晶' : '雲の旅結晶';
      }
      const driftMode = getAutoDriftMode(effectiveDrift);
      if (driftMode.id !== 'off') return driftMode.label;
    }
    const matched = PRESETS.find((p) => p.id === this.activePresetId);
    if (matched && !this.sim.wasModifiedMidGrowth) return matched.name;
    if (this.sim.wasModifiedMidGrowth) return '変化結晶';
    return getStampById(classifyPresetByCondition(this.sim.temperature, this.sim.humidity)).name;
  }

  toggleStageTrivia(forceOpen = null) {
    if (!this.els.stageTriviaCard || !this.els.crystalNameBadge) return;
    const nextOpen = forceOpen === null ? !this.isStageTriviaOpen : Boolean(forceOpen);
    this.isStageTriviaOpen = nextOpen;
    this.els.stageTriviaCard.hidden = !nextOpen;
    this.els.crystalNameBadge.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) {
      this.syncStageTrivia(true);
    } else {
      this.lastRenderedStageTriviaKey = null;
    }
  }

  closeStageTrivia() {
    if (!this.isStageTriviaOpen) return;
    this.toggleStageTrivia(false);
  }

  syncStageTrivia(force = false) {
    if (!this.isStageTriviaOpen || !this.els.stageTriviaCard) return;
    const stampId = this.getCurrentStampId();
    const record = this.stampBook.getRecord(stampId);
    const count = record ? record.count : 0;
    const renderKey = `${stampId}:${count}`;
    if (!force && renderKey === this.lastRenderedStageTriviaKey) return;

    this.lastRenderedStageTriviaKey = renderKey;
    renderStageTriviaView(this.els, getStampById(stampId), count);
  }

  selectStamp(stampId) {
    this.selectedStampId = getStampById(stampId).id;
    this.renderStamps();
  }

  renderStamps() {
    renderStampBookView(this.els, this.stampBook, this.selectedStampId, (stampId) =>
      this.selectStamp(stampId)
    );
  }

  growFromStamp(stampId) {
    if (this.isExporting) return;
    const stamp = getStampById(stampId);
    this.stopSlideshow(false);
    this.closeStageTrivia();

    if (stamp.category === 'preset') {
      const preset = PRESETS.find((p) => p.id === stamp.id);
      if (preset) {
        this.autoDriftMode = 'off';
        this.isAutoDriftFromRandom = false;
        const started = this.startSimulation(
          {
            temperature: preset.temperature,
            humidity: preset.humidity,
            seed: createRandomSeed(),
            autoDriftMode: 'off',
          },
          preset.id
        );
        if (started) {
          this.showToast(`「${preset.name}」の条件で成長を開始しました`);
        }
      }
    } else if (stamp.category === 'course') {
      this.selectAutoDriftMode(stamp.id);
    } else {
      this.startRandomCrystal();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  recordCurrentCrystalStamp() {
    const stampId = this.getCurrentStampId();
    const res = this.stampBook.record(stampId);
    if (!res.ok) return null;

    this.renderStamps();
    this.syncStageTrivia(true);

    if (res.persisted) {
      this.hasWarnedStampStorage = false;
    } else if (!this.hasWarnedStampStorage && !this.isUndoToastVisible) {
      this.hasWarnedStampStorage = true;
      const prefix = res.isFirstTime
        ? `「${res.stamp.name}」を獲得しましたが、`
        : '観測スタンプを';
      this.showToast(
        `${prefix}ブラウザへ保存できませんでした（プライベートモードや容量不足の可能性があります）`
      );
      return res;
    }

    if (res.isFirstTime && !this.isUndoToastVisible) {
      if (res.totalCollected >= res.totalCount) {
        this.showToast(`全${res.totalCount}種の観測スタンプを達成しました！`);
      } else {
        this.showToast(
          `観測スタンプ獲得：「${res.stamp.name}」（${res.totalCollected}/${res.totalCount}）`
        );
      }
    }
    return res;
  }

  resolveHighRes3DSurface() {
    if (!this.renderer3d?.supportsHexBake()) return null;
    return this.renderer3d.bakeSurfaceFromHex(
      this.renderer.buildHexTextureData(this.sim),
      1024
    );
  }

  saveToGallery() {
    if (this.isExporting) return;
    if (this.sim.stepCount < 5) {
      this.showToast('もう少し結晶が育ってから保存してください');
      return;
    }

    let thumbnail = null;
    let fellBackTo2D = false;
    if (this.is3DMode && this.renderer3d) {
      const surface = this.resolveHighRes3DSurface();
      thumbnail = this.renderer3d.captureThumbnail(surface, this.renderer.theme);
      if (!thumbnail) {
        fellBackTo2D = true;
        this.isGpu2DActive = false;
        this.fallbackTo2D();
        this.renderWithQuality(0);
      }
    } else if (this.isGpu2DActive && this.renderer3d) {
      thumbnail = this.renderer3d.captureThumbnail2D(
        this.renderer.buildHexTextureData(this.sim),
        this.renderer.theme,
        this.renderer.getViewPose()
      );
      if (!thumbnail) {
        this.isGpu2DActive = false;
        this.syncGpuRenderOverride();
        this.renderWithQuality(0);
      }
    }
    if (!thumbnail) {
      if (this.lastRenderedTier > 0) {
        this.renderWithQuality(0);
      }
      thumbnail = this.renderer.captureThumbnail();
    }
    const result = this.gallery.add({
      name: this.getCurrentCrystalName(),
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
      initialTemperature: this.sim.initialTemperature,
      initialHumidity: this.sim.initialHumidity,
      seed: this.sim.seed,
      stepCount: this.sim.stepCount,
      themeId: this.activeThemeId,
      autoDriftMode: this.resolveEffectiveDriftMode(),
      wasModifiedMidGrowth: this.sim.wasModifiedMidGrowth,
      conditionHistory: this.sim.conditionHistory.map((h) => ({ ...h })),
      thumbnail,
    });

    if (!result.ok) {
      this.showToast(result.reason);
      return;
    }

    this.renderGallery();
    if (result.evicted) {
      this.showToast(
        `「${result.item.name}」を保存しました（上限24件のため最古の「${result.evicted.name}」を整理しました）`
      );
    } else if (fellBackTo2D) {
      this.showToast(`3D描画が中断されたため、2D表示で「${result.item.name}」を図鑑に保存しました`);
    } else {
      this.showToast(`「${result.item.name}」を図鑑に保存しました`);
    }
  }

  setExportControlsDisabled(disabled) {
    const exportButtons = [this.els.exportPngBtn, this.els.focusPngBtn];
    const saveTriggers = [this.els.saveMenuBtn, this.els.focusSaveMenuBtn];
    for (const btn of exportButtons) {
      if (btn) btn.disabled = disabled;
    }
    for (const btn of saveTriggers) {
      if (btn) {
        btn.disabled = disabled;
        setButtonLabel(btn, disabled ? '書き出し中…' : '保存');
      }
    }
    if (this.els.toggle3DBtn) {
      this.els.toggle3DBtn.disabled = disabled;
    }
    if (this.els.focus3DBtn) {
      this.els.focus3DBtn.disabled = disabled;
    }
    if (this.els.soundBtn) {
      this.els.soundBtn.disabled = disabled;
    }
    if (this.els.focusSoundBtn) {
      this.els.focusSoundBtn.disabled = disabled;
    }
    if (this.els.resetPoseBtn) {
      this.els.resetPoseBtn.disabled = disabled;
    }
    for (const slider of [
      this.els.tempSlider,
      this.els.humiditySlider,
      this.els.soundVolumeSlider,
    ]) {
      if (slider) slider.disabled = disabled;
    }
  }

  revokeExportObjectUrl() {
    if (this.exportUrlRevokeTimer !== null) {
      window.clearTimeout(this.exportUrlRevokeTimer);
      this.exportUrlRevokeTimer = null;
    }
    if (this.activeExportObjectUrl) {
      URL.revokeObjectURL(this.activeExportObjectUrl);
      this.activeExportObjectUrl = null;
    }
  }

  exportPng() {
    if (this.isExporting) return;
    this.isExporting = true;
    this.closeSaveMenus();
    this.cancelCanvasDrag();
    this.cancelPoseRender();
    this.clearSlideshowTimers();

    const exportMeta = {
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
      seed: this.sim.seed,
    };
    const exportPose = this.renderer.getViewPose();
    const exportIn3D = this.is3DMode && Boolean(this.renderer3d);
    const exportPose3D = exportIn3D ? this.renderer3d.getPose() : null;
    this.stopLoop();
    this.lastSpinTime = null;
    this.setExportControlsDisabled(true);

    window.setTimeout(async () => {
      let objectUrl = null;
      try {
        let result;
        let exportedSize = 1400;
        if (exportIn3D) {
          const surface = this.resolveHighRes3DSurface();
          if (!surface) {
            throw new Error('3D表面データの生成に失敗しました');
          }
          const res3d = await this.renderer3d.exportHighResPngBlob(
            surface,
            this.renderer.theme,
            1400,
            exportPose3D
          );
          result = res3d.blob || res3d.dataUrl;
          exportedSize = res3d.size || 1400;
        } else if (this.isGpu2DActive && this.renderer3d) {
          try {
            const hexData = this.renderer.buildHexTextureData(this.sim);
            const res2d = await this.renderer3d.exportHighResPngBlob2D(
              hexData,
              this.renderer.theme,
              1400,
              exportPose
            );
            result = res2d.blob || res2d.dataUrl;
            exportedSize = res2d.size || 1400;
          } catch {
            result = await this.renderer.exportHighResPngBlob(this.sim, 1400, exportPose);
          }
        } else {
          result = await this.renderer.exportHighResPngBlob(this.sim, 1400, exportPose);
        }

        const filename = buildPngFilename(exportMeta);
        if (typeof result !== 'string') {
          this.revokeExportObjectUrl();
          objectUrl = URL.createObjectURL(result);
          this.activeExportObjectUrl = objectUrl;
        }
        const href = typeof result === 'string' ? result : objectUrl;
        triggerFileDownload(href, filename);
        this.showToast(
          exportIn3D
            ? `3D高精細PNG画像（${exportedSize}×${exportedSize}）を書き出しました`
            : `高精細PNG画像（${exportedSize}×${exportedSize}）を書き出しました`
        );
      } catch {
        this.showToast('画像の書き出しに失敗しました。もう一度お試しください。');
      } finally {
        if (objectUrl && this.activeExportObjectUrl === objectUrl) {
          this.exportUrlRevokeTimer = window.setTimeout(
            () => this.revokeExportObjectUrl(),
            EXPORT_URL_REVOKE_MS
          );
        }
        this.isExporting = false;
        this.setExportControlsDisabled(false);
        const resized = this.resizeCanvas();
        if (!resized && (exportIn3D || this.isGpu2DActive)) {
          this.renderCurrentFrame();
        }
        if (this.needsAnimationLoop()) {
          this.scheduleLoop();
        }
        this.scheduleSlideshowAdvance(SLIDESHOW_CONFIG.resumeDwellMs);
      }
    }, 20);
  }

  restoreGalleryItem(item) {
    if (this.isExporting) return;
    this.stopSlideshow(false);
    if (item.themeId) this.setTheme(item.themeId);
    this.startSimulation(
      {
        temperature: item.initialTemperature ?? item.temperature,
        humidity: item.initialHumidity ?? item.humidity,
        seed: item.seed,
        conditionHistory: item.conditionHistory || [],
        autoDriftMode: 'off',
      },
      'custom'
    );
    if (this.sim.replayQueue.length > 0 && isCourseAutoDriftMode(item.autoDriftMode)) {
      this.replayedCourseId = item.autoDriftMode;
      this.updateStatusUI();
    }
    this.showToast(`「${item.name}」の条件を復元しました`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  deleteGalleryItem(item) {
    const removed = this.gallery.remove(item.id);
    if (!removed.ok) {
      if (removed.reason) this.showToast(removed.reason);
      this.renderGallery();
      return;
    }
    this.lastDeleted = { item: removed.item, index: removed.index };
    this.renderGallery();
    this.showToast(`「${item.name}」を削除しました`, true);
  }

  renderGallery() {
    renderGalleryView(this.els, this.gallery.getAll(), {
      onRestore: (item) => this.restoreGalleryItem(item),
      onDelete: (item) => this.deleteGalleryItem(item),
    });
  }

  showToast(message, showUndo = false) {
    if (this.toastTimer) {
      window.clearTimeout(this.toastTimer);
    }
    this.isUndoToastVisible = Boolean(showUndo);
    this.els.toastText.textContent = message;
    this.els.toastUndoBtn.hidden = !showUndo;
    this.els.toast.classList.add('is-visible');

    this.toastTimer = window.setTimeout(() => {
      this.els.toast.classList.remove('is-visible');
      this.els.toastUndoBtn.hidden = true;
      this.isUndoToastVisible = false;
    }, showUndo ? 5500 : 3000);
  }

  syncPerfBodyClass() {
    document.body.classList.toggle('perf-lite', this.perfTier >= 2);
  }

  resetCompletedSpinPerf() {
    this.completedSpinTier = 0;
    this.completedSpinEmaMs = PERF_CONFIG.targetFrameMs;
    this.completedSpinHeavyStreak = 0;
  }

  canRenderHighResStill() {
    return (
      this.sim.isComplete &&
      !this.needsAnimationLoop() &&
      !this.canvasDrag &&
      !this.isTiltEnabled
    );
  }

  getActivePerfTier() {
    return this.sim.isComplete ? this.completedSpinTier : this.perfTier;
  }

  renderWithQuality(tier = 0) {
    const safeTier = clamp(Math.round(tier), 0, 2);
    this.renderer.setQualityTier(safeTier);
    this.lastRenderedTier = safeTier;
    this.isHighResRendered = false;
    this.renderer.render(this.sim);
  }

  renderCrispFinish() {
    this.lastRenderedTier = 0;
    this.isHighResRendered = true;
    this.renderer.renderHighRes(this.sim, PERF_CONFIG.highResStillMaxSize);
  }

  renderCurrentFrame() {
    if (this.canRenderHighResStill()) {
      this.renderCrispFinish();
      return;
    }
    this.renderWithQuality(this.needsAnimationLoop() ? this.getActivePerfTier() : 0);
  }

  ensureCrispRender() {
    if (this.canRenderHighResStill()) {
      if (!this.isHighResRendered || this.lastRenderedTier > 0) {
        this.renderCrispFinish();
      }
      return;
    }
    if (this.lastRenderedTier > 0) {
      this.renderWithQuality(0);
    }
  }

  recordCompletedSpinTiming(workMs, intervalMs) {
    if (this.completedSpinTier >= 1) return;
    this.completedSpinEmaMs = computeNextFrameEma(this.completedSpinEmaMs, workMs, intervalMs);

    const rule = PERF_CONFIG.completedSpinDowngrade;
    if (workMs >= rule.workMs || this.completedSpinEmaMs >= rule.emaMs) {
      this.completedSpinHeavyStreak += 1;
      if (this.completedSpinHeavyStreak >= rule.streak) {
        this.completedSpinTier = 1;
        this.completedSpinHeavyStreak = 0;
      }
    } else {
      this.completedSpinHeavyStreak = 0;
    }
  }

  resetLoopTiming() {
    this.lastLoopRafTime = null;
    this.lastGrowthTime = null;
    this.stepCarry = 0;
  }

  recordFrameTiming(workMs, intervalMs) {
    this.emaFrameMs = computeNextFrameEma(this.emaFrameMs, workMs, intervalMs);
    this.lastRenderWorkMs = workMs;

    const downRule = PERF_CONFIG.downgradeThresholds[this.perfTier];
    if (downRule && (workMs >= downRule.workMs || this.emaFrameMs >= downRule.emaMs)) {
      this.perfHeavyStreak += 1;
      this.perfLightStreak = 0;
      if (this.perfHeavyStreak >= PERF_CONFIG.downgradeStreak) {
        this.perfTier += 1;
        this.perfHeavyStreak = 0;
        this.syncPerfBodyClass();
      }
      return;
    }

    const upRule = PERF_CONFIG.upgradeThresholds[this.perfTier];
    const canEvaluateUpgrade =
      Boolean(upRule) &&
      (this.is3DMode || this.isGpu2DActive || this.sim.getProgress() >= PERF_CONFIG.upgradeMinProgress);
    if (canEvaluateUpgrade && workMs <= upRule.workMs && this.emaFrameMs <= upRule.emaMs) {
      this.perfLightStreak += 1;
      this.perfHeavyStreak = 0;
      if (this.perfLightStreak >= PERF_CONFIG.upgradeStreak) {
        this.perfTier -= 1;
        this.perfLightStreak = 0;
        this.syncPerfBodyClass();
      }
      return;
    }

    this.perfHeavyStreak = 0;
    this.perfLightStreak = 0;
  }

  computeGrowthSteps(now) {
    const baseSteps = SPEED_STEPS[this.speedKey] || SPEED_STEPS.normal;
    const dtMs =
      this.lastGrowthTime === null
        ? PERF_CONFIG.targetFrameMs
        : clamp(now - this.lastGrowthTime, 4, PERF_CONFIG.maxStepDtMs);
    this.lastGrowthTime = now;
    this.stepCarry += (baseSteps * dtMs) / PERF_CONFIG.targetFrameMs;
    const maxSteps = baseSteps * PERF_CONFIG.maxStepMultiplier;
    const steps = clamp(Math.floor(this.stepCarry), 1, maxSteps);
    this.stepCarry = Math.max(0, Math.min(this.stepCarry - steps, baseSteps));
    return steps;
  }

  stopLoop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resetLoopTiming();
  }

  stepGrowthFrame(stepCount = SPEED_STEPS[this.speedKey]) {
    const prevT = this.sim.temperature;
    const prevH = this.sim.humidity;
    const prevHistLen = this.sim.conditionHistory.length;
    this.sim.step(stepCount);
    if (
      this.sim.temperature !== prevT ||
      this.sim.humidity !== prevH ||
      this.sim.conditionHistory.length !== prevHistLen
    ) {
      if (
        this.activePresetId !== 'custom' &&
        this.activePresetId !== 'random' &&
        this.resolveMatchingPresetId(this.sim.temperature, this.sim.humidity) === 'custom'
      ) {
        this.activePresetId = 'custom';
        this.updateActivePresetUI();
      }
      this.syncSlidersFromSim();
      this.syncDiagram();
    }
    if (this.sim.isComplete) {
      this.updateAutoDriftUI();
      const stampRes = this.recordCurrentCrystalStamp();
      this.sound.playCompleteChime({
        temperature: this.sim.temperature,
        humidity: this.sim.humidity,
        isNewStamp: Boolean(stampRes?.isFirstTime),
      });
      this.scheduleSlideshowAdvance(SLIDESHOW_CONFIG.dwellMs);
    } else {
      this.sound.maybePlayGrowthChime({
        temperature: this.sim.temperature,
        humidity: this.sim.humidity,
        progress: this.sim.getProgress(),
      });
    }
  }

  stepAutoSpinFrame(now) {
    const dt =
      this.lastSpinTime === null
        ? 0.016
        : Math.min(0.05, Math.max(0, (now - this.lastSpinTime) / 1000));
    this.lastSpinTime = now;
    this.spinPhase += dt;
    if (this.is3DMode && this.renderer3d) {
      const pose3d = this.renderer3d.getPose();
      const nextYaw = pose3d.spinYaw + dt * AUTO_SPIN.orbitYawRadPerSec;
      const nextPitch =
        DEFAULT_3D_POSE.rotX +
        Math.sin(this.spinPhase * AUTO_SPIN.orbitPitchFreq) * AUTO_SPIN.orbitPitchAmp;
      const nextRoll =
        Math.sin(this.spinPhase * AUTO_SPIN.orbitRollFreq) * AUTO_SPIN.orbitRollAmp;
      const nextLightAz = pose3d.lightAzimuth + dt * AUTO_SPIN.lightRadPerSec;
      const nextLightEl =
        Math.sin(this.spinPhase * AUTO_SPIN.elevationFreq) * AUTO_SPIN.elevationAmp;
      this.renderer3d.setEulerPose(nextPitch, nextYaw, nextRoll, nextLightAz, nextLightEl);
    } else {
      const pose = this.renderer.getViewPose();
      this.renderer.setViewPose({
        crystalAngle: pose.crystalAngle + dt * AUTO_SPIN.crystalRadPerSec,
        lightAzimuth: pose.lightAzimuth + dt * AUTO_SPIN.lightRadPerSec,
        lightElevation: Math.sin(this.spinPhase * AUTO_SPIN.elevationFreq) * AUTO_SPIN.elevationAmp,
      });
    }
  }

  scheduleLoop() {
    if (this.rafId !== null || this.isExporting || document.hidden || !this.needsAnimationLoop()) {
      return;
    }
    this.rafId = window.requestAnimationFrame((now) => {
      this.rafId = null;
      if (this.isExporting || document.hidden) return;
      const shouldGrow = this.isPlaying && !this.sim.isComplete;
      const shouldSpin = this.isAutoSpinning;
      if (!shouldGrow && !shouldSpin) return;

      const frameStart = performance.now();
      const intervalMs =
        this.lastLoopRafTime === null ? PERF_CONFIG.targetFrameMs : now - this.lastLoopRafTime;
      this.lastLoopRafTime = now;

      if (shouldGrow) {
        this.stepGrowthFrame(this.computeGrowthSteps(now));
      } else {
        this.lastGrowthTime = null;
        this.stepCarry = 0;
      }
      if (shouldSpin) {
        this.stepAutoSpinFrame(now);
      } else {
        this.lastSpinTime = null;
      }

      const justCompleted = shouldGrow && this.sim.isComplete;
      const isCompletedSpinOnly = !shouldGrow && shouldSpin && this.sim.isComplete;
      const shouldThrottleRender =
        !justCompleted &&
        !isCompletedSpinOnly &&
        !this.canvasDrag &&
        this.perfTier >= 2 &&
        this.lastRenderWorkMs >= PERF_CONFIG.liteThrottleWorkMs &&
        now - this.lastRenderTime < PERF_CONFIG.liteRenderMinIntervalMs;

      if (justCompleted) {
        this.resetCompletedSpinPerf();
        if (this.canRenderHighResStill()) {
          this.renderCrispFinish();
        } else {
          this.renderWithQuality(0);
        }
        this.lastRenderTime = now;
      } else if (!shouldThrottleRender) {
        const renderTier = isCompletedSpinOnly ? this.completedSpinTier : this.perfTier;
        this.renderWithQuality(renderTier);
        this.lastRenderTime = now;
        const workMs = performance.now() - frameStart;
        if (isCompletedSpinOnly) {
          this.recordCompletedSpinTiming(workMs, intervalMs);
        } else {
          this.recordFrameTiming(workMs, intervalMs);
        }
      }

      if (shouldGrow) {
        this.updateStatusUI();
      }

      if (this.needsAnimationLoop()) {
        this.scheduleLoop();
      } else {
        this.resetLoopTiming();
        this.ensureCrispRender();
      }
    });
  }
}

function bootApp() {
  new SnowCrystalApp();
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootApp, { once: true });
} else {
  bootApp();
}
