import {
  PRESETS,
  AUTO_DRIFT_MODES,
  BACKDROP_THEMES,
  getAutoDriftMode,
  isCourseAutoDriftMode,
  describeTemperature,
  describeHumidity,
  createRandomSeed,
  createRandomCondition,
} from './presets.js?v=20261228-19';
import { SnowCrystalSimulation } from './simulation.js?v=20261228-19';
import { SnowCrystalRenderer } from './renderer.js?v=20261228-19';
import { CrystalGallery, STORAGE_KEY, isSafeThumbnailUrl } from './gallery.js?v=20261228-19';
import { ConditionDiagram } from './diagram.js?v=20261228-19';

const SPEED_STEPS = {
  slow: 4,
  normal: 12,
  fast: 28,
};

function syncToggleGroup(buttons, activeValue, dataKey) {
  for (const btn of buttons) {
    const active = btn.dataset[dataKey] === activeValue;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

class SnowCrystalApp {
  constructor() {
    this.sim = new SnowCrystalSimulation(152);
    this.canvas = document.getElementById('crystal-canvas');
    this.renderer = new SnowCrystalRenderer(this.canvas, 520);
    this.gallery = new CrystalGallery();

    this.isPlaying = true;
    this.speedKey = 'normal';
    this.activePresetId = PRESETS[0].id;
    this.autoDriftMode = 'off';
    this.activeThemeId = BACKDROP_THEMES[0].id;
    this.isFocusMode = false;
    this.isExporting = false;
    this.pendingConditions = null;
    this.rafId = null;
    this.toastTimer = null;
    this.lastDeleted = null;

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
    this.applyPreset(PRESETS[0], false);
    this.bindEvents();
    this.renderGallery();
    this.resizeCanvas();
    this.updateDriftScrollCue();
    this.renderer.render(this.sim);
    this.updateStatusUI();
    this.scheduleLoop();
  }

  bindElements() {
    this.els = {
      statusDot: document.getElementById('status-dot'),
      statusText: document.getElementById('status-text'),
      crystalNameBadge: document.getElementById('crystal-name-badge'),
      growthMeter: document.getElementById('growth-meter'),
      growthMeterFill: document.getElementById('growth-meter-fill'),
      conditionReadout: document.getElementById('condition-readout'),
      playToggleBtn: document.getElementById('btn-play-toggle'),
      resetBtn: document.getElementById('btn-reset'),
      saveGalleryBtn: document.getElementById('btn-save-gallery'),
      exportPngBtn: document.getElementById('btn-export-png'),
      focusModeBtn: document.getElementById('btn-focus-mode'),
      focusPlayBtn: document.getElementById('focus-btn-play'),
      focusResetBtn: document.getElementById('focus-btn-reset'),
      focusSaveBtn: document.getElementById('focus-btn-save'),
      focusPngBtn: document.getElementById('focus-btn-png'),
      focusExitBtn: document.getElementById('focus-btn-exit'),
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
      const swatchBg =
        theme.bgMode === 'diagonal'
          ? `linear-gradient(155deg, ${theme.bgInner}, ${theme.bgMid || theme.bgOuter} 52%, ${theme.bgOuter})`
          : `radial-gradient(circle, ${theme.bgInner}, ${theme.bgOuter})`;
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
    this.els.playToggleBtn.addEventListener('click', () => this.togglePlay());
    this.els.focusPlayBtn.addEventListener('click', () => this.togglePlay());

    this.els.resetBtn.addEventListener('click', () => this.resetCrystal(true));
    this.els.focusResetBtn.addEventListener('click', () => this.resetCrystal(true));

    this.els.saveGalleryBtn.addEventListener('click', () => this.saveToGallery());
    if (this.els.focusSaveBtn) {
      this.els.focusSaveBtn.addEventListener('click', () => this.saveToGallery());
    }
    this.els.exportPngBtn.addEventListener('click', () => this.exportPng());
    this.els.focusPngBtn.addEventListener('click', () => this.exportPng());

    this.els.focusModeBtn.addEventListener('click', () => this.setFocusMode(true));
    this.els.focusExitBtn.addEventListener('click', () => this.setFocusMode(false));

    if (this.els.autoDriftStatus) {
      this.els.autoDriftStatus.addEventListener('click', () => this.resumeAutoDrift());
    }
    if (this.els.autoDriftGroup) {
      this.els.autoDriftGroup.addEventListener('scroll', () => this.updateDriftScrollCue(), {
        passive: true,
      });
    }

    this.els.randomBtn.addEventListener('click', () => {
      if (this.isExporting) return;
      this.clearCourseAutoDriftIfActive();
      const cond = createRandomCondition();
      if (!this.startSimulation({ ...cond, autoDriftMode: this.autoDriftMode }, 'random')) return;
      const modeNote = this.autoDriftMode === 'wander' ? '・雲まかせ' : '';
      this.showToast(
        `一期一会の結晶を生成しました（${cond.temperature.toFixed(1)}℃ / ${cond.humidity}%${modeNote}）`
      );
    });

    this.els.tempSlider.addEventListener('input', (e) => {
      this.handleConditionInput({ temperature: parseFloat(e.target.value) });
    });

    this.els.humiditySlider.addEventListener('input', (e) => {
      this.handleConditionInput({ humidity: parseInt(e.target.value, 10) });
    });

    for (const btn of this.els.speedButtons) {
      btn.addEventListener('click', () => {
        this.speedKey = btn.dataset.speed;
        syncToggleGroup(this.els.speedButtons, this.speedKey, 'speed');
      });
    }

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

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        this.gallery.load();
        this.renderGallery();
      }
    });

    window.addEventListener('resize', () => {
      this.resizeCanvas();
      this.updateDriftScrollCue();
    });

    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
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
      } else if (e.key === 'Escape' && this.isFocusMode) {
        if (e.repeat) return;
        this.setFocusMode(false);
      }
    });
  }

  resizeCanvas() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.max(300, Math.round(Math.min(rect.width, rect.height) * dpr));
    if (this.canvas.width !== size || this.canvas.height !== size) {
      this.canvas.width = size;
      this.canvas.height = size;
      this.renderer.render(this.sim);
    }
  }

  handleConditionInput(partial) {
    if (this.isExporting) return;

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

  clearCourseAutoDriftIfActive() {
    if (isCourseAutoDriftMode(this.autoDriftMode)) {
      this.autoDriftMode = 'off';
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
    const mode = getAutoDriftMode(modeId);
    this.autoDriftMode = mode.id;

    if (mode.id === 'off') {
      this.sim.setAutoDriftMode('off');
      this.updateAutoDriftUI();
      this.syncDiagram();
      this.updateStatusUI();
      this.showToast('自動変化をオフにしました');
      return;
    }

    if (mode.id === 'wander') {
      let started = true;
      if (this.sim.isComplete || this.sim.replayQueue.length > 0) {
        const base = this.pendingConditions || {
          temperature: this.sim.initialTemperature ?? this.sim.temperature,
          humidity: this.sim.initialHumidity ?? this.sim.humidity,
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
        this.showToast('「雲まかせ」で自動変化を開始しました');
      }
      return;
    }

    if (this.startCourseSimulation(mode)) {
      this.showToast(`「${mode.label}」コースで成長を開始しました`);
    }
  }

  resumeAutoDrift() {
    if (this.isExporting) return;
    if (this.autoDriftMode === 'off' || !this.sim.isAutoDriftSuspended) return;
    if (this.sim.replayQueue.length > 0 && !this.sim.isComplete) return;

    const mode = getAutoDriftMode(this.autoDriftMode);
    if (mode.id === 'wander') {
      if (this.startWanderSimulation(this.sim.temperature, this.sim.humidity)) {
        this.showToast('「雲まかせ」で自動変化を再開しました');
      }
      return;
    }
    if (this.startCourseSimulation(mode)) {
      this.showToast(`「${mode.label}」コースを再開しました`);
    }
  }

  updateDriftScrollCue() {
    if (!this.els.autoDriftScroll || !this.els.autoDriftGroup) return;
    const el = this.els.autoDriftGroup;
    const hasMoreRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
    this.els.autoDriftScroll.classList.toggle('is-scrollable-right', hasMoreRight);
  }

  startSimulation(conditions, presetId = null) {
    if (this.isExporting) return false;
    this.pendingConditions = null;
    if (typeof conditions?.autoDriftMode === 'string') {
      this.autoDriftMode = getAutoDriftMode(conditions.autoDriftMode).id;
    }
    if (presetId !== null) {
      this.activePresetId = presetId;
    }
    this.sim.reset(conditions);
    this.syncSlidersFromSim();
    if (presetId !== null) {
      this.updateActivePresetUI();
    }
    this.updateAutoDriftUI();
    this.syncDiagram();
    this.isPlaying = true;
    this.renderer.render(this.sim);
    this.updateStatusUI();
    this.scheduleLoop();
    return true;
  }

  applyPreset(preset, notify = true) {
    if (this.isExporting) return;
    this.clearCourseAutoDriftIfActive();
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
      const modeNote = this.autoDriftMode === 'wander' ? '（雲まかせ）' : '';
      this.showToast(`「${preset.name}」の条件で成長を開始しました${modeNote}`);
    }
  }

  restartAtCondition(cond) {
    if (this.isExporting) return;
    this.clearCourseAutoDriftIfActive();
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
      const modeNote = this.autoDriftMode === 'wander' ? '・雲まかせ' : '';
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
    const seed = newSeed ? createRandomSeed() : this.sim.seed;
    const hasPending = this.pendingConditions !== null;

    if (hasPending) {
      this.clearCourseAutoDriftIfActive();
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
      this.resetCrystal(true);
      return;
    }
    this.isPlaying = !this.isPlaying;
    if (this.isPlaying) {
      this.scheduleLoop();
    } else {
      this.stopLoop();
    }
    this.updateStatusUI();
  }

  setTheme(themeId) {
    if (this.isExporting) return;
    this.activeThemeId = themeId;
    this.renderer.setTheme(themeId);
    syncToggleGroup(
      this.els.themeGroup.querySelectorAll('.theme-btn'),
      themeId,
      'themeId'
    );
    this.renderer.render(this.sim);
  }

  setFocusMode(enabled) {
    this.isFocusMode = enabled;
    if (enabled && this.diagram) {
      this.diagram.cancelDrag();
    }
    document.body.classList.toggle('focus-mode', enabled);
    window.requestAnimationFrame(() => {
      this.resizeCanvas();
      this.renderer.render(this.sim);
      if (!enabled) {
        this.updateDriftScrollCue();
      }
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
      const isActive = mode.id !== 'off';
      this.els.autoDriftDesc.hidden = !isActive;
      if (isActive) this.els.autoDriftDesc.textContent = mode.description;
    }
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
      statusBtn.title = 'クリックするとこの自動変化モードで新しく育て直します';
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
    this.els.randomBtn.classList.toggle('is-active', this.activePresetId === 'random');
    if (this.els.presetDescription) {
      const matched = PRESETS.find((p) => p.id === this.activePresetId);
      this.els.presetDescription.hidden = !matched;
      if (matched) this.els.presetDescription.textContent = matched.description;
    }
  }

  updateStatusUI() {
    const progress = this.sim.getProgress();
    const pct = Math.round(progress * 100);
    let stateLabel = '成長中';
    let dotState = 'growing';
    let playLabel = '一時停止';

    if (this.sim.isComplete) {
      stateLabel = '成長完了';
      dotState = 'complete';
      playLabel = 'もう一度育てる';
    } else if (!this.isPlaying) {
      stateLabel = '一時停止中';
      dotState = 'paused';
      playLabel = '再生';
    }

    this.els.statusDot.dataset.state = dotState;
    this.els.statusText.textContent = `${stateLabel} · ${pct}%`;
    if (this.els.crystalNameBadge) {
      this.els.crystalNameBadge.textContent = this.getCurrentCrystalName();
    }
    if (this.els.growthMeter && this.els.growthMeterFill) {
      this.els.growthMeter.dataset.state = dotState;
      this.els.growthMeter.setAttribute('aria-valuenow', String(pct));
      this.els.growthMeterFill.style.transition = progress === 0 ? 'none' : '';
      this.els.growthMeterFill.style.transform = `scaleX(${progress.toFixed(4)})`;
    }
    this.els.conditionReadout.textContent = `${this.sim.temperature.toFixed(1)}℃ / 水蒸気 ${this.sim.humidity}%`;

    this.els.playToggleBtn.textContent = playLabel;
    this.els.focusPlayBtn.textContent = playLabel;
  }

  getCurrentCrystalName() {
    if (
      this.sim.autoDriftMode !== 'off' &&
      !this.sim.isAutoDriftSuspended &&
      this.sim.replayQueue.length === 0
    ) {
      if (this.sim.autoDriftMode === 'wander') return '雲まかせ結晶';
      const driftMode = getAutoDriftMode(this.sim.autoDriftMode);
      if (driftMode.id !== 'off') return driftMode.label;
    }
    const matched = PRESETS.find((p) => p.id === this.activePresetId);
    if (matched && !this.sim.wasModifiedMidGrowth) return matched.name;
    if (this.sim.wasModifiedMidGrowth) return '変化結晶';
    const t = this.sim.temperature;
    const h = this.sim.humidity;
    if (t >= -4.5) return '六角板';
    if (t >= -10) return '細星結晶';
    if (t <= -20) return '複層星板';
    if (h >= 75) return '樹枝状結晶';
    if (h >= 50) return '扇状星板';
    return '雪の結晶';
  }

  saveToGallery() {
    if (this.isExporting) return;
    if (this.sim.stepCount < 5) {
      this.showToast('もう少し結晶が育ってから保存してください');
      return;
    }

    const thumbnail = this.renderer.captureThumbnail();
    const result = this.gallery.add({
      name: this.getCurrentCrystalName(),
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
      initialTemperature: this.sim.initialTemperature,
      initialHumidity: this.sim.initialHumidity,
      seed: this.sim.seed,
      stepCount: this.sim.stepCount,
      themeId: this.activeThemeId,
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
    } else {
      this.showToast(`「${result.item.name}」を図鑑に保存しました`);
    }
  }

  exportPng() {
    if (this.isExporting) return;
    this.isExporting = true;

    const wasPlaying = this.isPlaying;
    const exportMeta = {
      temperature: this.sim.temperature,
      humidity: this.sim.humidity,
      seed: this.sim.seed,
    };
    this.stopLoop();

    const exportButtons = [this.els.exportPngBtn, this.els.focusPngBtn];
    for (const btn of exportButtons) {
      btn.disabled = true;
      btn.textContent = '書き出し中…';
    }

    window.setTimeout(async () => {
      let objectUrl = null;
      try {
        const result = await this.renderer.exportHighResPngBlob(this.sim, 1400);
        const link = document.createElement('a');
        const tempVal = exportMeta.temperature;
        const signPrefix = tempVal < 0 ? 'm' : '';
        const tStr = `${signPrefix}${Math.abs(tempVal).toFixed(1).replace('.', 'p')}`;
        link.download = `snow-crystal_${tStr}C_${exportMeta.humidity}pct_${exportMeta.seed}.png`;

        if (typeof result === 'string') {
          link.href = result;
        } else {
          objectUrl = URL.createObjectURL(result);
          link.href = objectUrl;
        }

        document.body.appendChild(link);
        link.click();
        link.remove();
        this.showToast('高精細PNG画像（1400×1400）を書き出しました');
      } catch {
        this.showToast('画像の書き出しに失敗しました。もう一度お試しください。');
      } finally {
        if (objectUrl) {
          const urlToRevoke = objectUrl;
          window.setTimeout(() => URL.revokeObjectURL(urlToRevoke), 10000);
        }
        this.isExporting = false;
        for (const btn of exportButtons) {
          btn.disabled = false;
          btn.textContent = 'PNG保存';
        }
        if (wasPlaying && this.isPlaying && !this.sim.isComplete) {
          this.scheduleLoop();
        }
      }
    }, 20);
  }

  createGalleryCard(item) {
    const card = document.createElement('article');
    card.className = 'gallery-card';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'gallery-card-main';
    loadBtn.title = 'この条件で結晶を再現する';

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'gallery-thumb-wrap';
    if (isSafeThumbnailUrl(item.thumbnail)) {
      const img = document.createElement('img');
      img.src = item.thumbnail;
      img.alt = `${item.name}のサムネイル`;
      img.loading = 'lazy';
      thumbWrap.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'gallery-meta';
    const nameEl = document.createElement('strong');
    nameEl.className = 'gallery-name';
    nameEl.textContent = item.name;
    const condEl = document.createElement('span');
    condEl.className = 'gallery-cond';
    const badge = item.wasModifiedMidGrowth ? ' · 途中変化あり' : '';
    condEl.textContent = `${Number(item.temperature).toFixed(1)}℃ / ${item.humidity}%${badge}`;
    meta.appendChild(nameEl);
    meta.appendChild(condEl);

    loadBtn.appendChild(thumbWrap);
    loadBtn.appendChild(meta);

    loadBtn.addEventListener('click', () => {
      if (this.isExporting) return;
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
      this.showToast(`「${item.name}」の条件を復元しました`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'gallery-del-btn';
    delBtn.setAttribute('aria-label', `${item.name}を図鑑から削除`);
    delBtn.textContent = '×';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const removed = this.gallery.remove(item.id);
      if (!removed.ok) {
        if (removed.reason) this.showToast(removed.reason);
        this.renderGallery();
        return;
      }
      this.lastDeleted = { item: removed.item, index: removed.index };
      this.renderGallery();
      this.showToast(`「${item.name}」を削除しました`, true);
    });

    card.appendChild(loadBtn);
    card.appendChild(delBtn);
    return card;
  }

  renderGallery() {
    const items = this.gallery.getAll();
    this.els.galleryCount.textContent = `${items.length} / 24`;
    this.els.galleryGrid.innerHTML = '';

    const isEmpty = items.length === 0;
    this.els.galleryEmpty.hidden = !isEmpty;
    this.els.galleryGrid.hidden = isEmpty;
    if (isEmpty) return;

    for (const item of items) {
      this.els.galleryGrid.appendChild(this.createGalleryCard(item));
    }
  }

  showToast(message, showUndo = false) {
    if (this.toastTimer) {
      window.clearTimeout(this.toastTimer);
    }
    this.els.toastText.textContent = message;
    this.els.toastUndoBtn.hidden = !showUndo;
    this.els.toast.classList.add('is-visible');

    this.toastTimer = window.setTimeout(() => {
      this.els.toast.classList.remove('is-visible');
      this.els.toastUndoBtn.hidden = true;
    }, showUndo ? 5500 : 3000);
  }

  stopLoop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  scheduleLoop() {
    if (this.rafId !== null || !this.isPlaying || this.sim.isComplete) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      if (!this.isPlaying || this.sim.isComplete) return;

      const prevT = this.sim.temperature;
      const prevH = this.sim.humidity;
      const prevHistLen = this.sim.conditionHistory.length;
      this.sim.step(SPEED_STEPS[this.speedKey]);
      if (
        this.sim.temperature !== prevT ||
        this.sim.humidity !== prevH ||
        this.sim.conditionHistory.length !== prevHistLen
      ) {
        if (
          this.activePresetId !== 'custom' &&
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
      }
      this.renderer.render(this.sim);
      this.updateStatusUI();

      if (this.isPlaying && !this.sim.isComplete) {
        this.scheduleLoop();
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
