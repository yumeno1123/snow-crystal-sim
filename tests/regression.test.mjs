import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PRESETS,
  AUTO_DRIFT_MODES,
  COURSE_DRIFT_MODES,
  BACKDROP_THEMES,
  getAutoDriftMode,
  pickNextSlideshowStep,
} from '../src/presets.js';
import { SnowCrystalSimulation } from '../src/simulation.js';
import { SnowCrystalRenderer, computeLightRig } from '../src/renderer.js';
import { CrystalGallery, STORAGE_KEY, isSafeThumbnailUrl } from '../src/gallery.js';
import {
  ConditionDiagram,
  PLOT_BOX,
  conditionToDiagramPoint,
  diagramPointToCondition,
} from '../src/diagram.js';
import { STAMP_CATALOG, StampBook } from '../src/stamps.js';
import { createStampIconSvg } from '../src/stamp-icons.js';
import {
  createGalleryCardElement,
  renderGalleryView,
  renderStampBookView,
  renderStageTriviaView,
} from '../src/collection-ui.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createStorageMock({ failOnSet = false } = {}) {
  const map = new Map();
  let shouldFail = failOnSet;
  return {
    map,
    setFail(flag) {
      shouldFail = flag;
    },
    localStorage: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => {
        if (shouldFail) {
          const err = new Error('Quota exceeded');
          err.name = 'QuotaExceededError';
          throw err;
        }
        map.set(k, String(v));
      },
    },
  };
}

function createMockSvgElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  return {
    tagName: tag,
    children: [],
    textContent: '',
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (n, force) => (force ? classes.add(n) : classes.delete(n)),
      contains: (n) => classes.has(n),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k),
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 228 }),
  };
}

test('#1 横長画面・低画面高でも結晶フレームが正方形と収まりを維持するCSS制約がある', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /\.canvas-frame\s*\{[^}]*width:\s*min\(100%,\s*70vh\)/s);
  assert.match(
    css,
    /body\.focus-mode\s+\.canvas-frame\s*\{[^}]*width:\s*min\(100%,\s*82vh,\s*calc\(100vh - 142px\)\)/s
  );
  assert.match(
    css,
    /body\.focus-mode\s+\.canvas-frame\s*\{[^}]*width:\s*min\(100%,\s*82vh,\s*calc\(100dvh - 142px\)\)/s
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*560px\)\s*\{[^}]*body\.focus-mode\s+\.canvas-frame\s*\{[^}]*calc\(100dvh - 184px\)/s
  );
});

test('#2a 開始直後（10ステップ以内）の条件変更は初期条件にも反映される', () => {
  const sim = new SnowCrystalSimulation(112);
  sim.reset({ temperature: -15.0, humidity: 84, seed: 15084 });
  sim.step(5);
  sim.setConditions({ temperature: -2.5, humidity: 36 });

  assert.equal(sim.initialTemperature, -2.5);
  assert.equal(sim.initialHumidity, 36);
  assert.equal(sim.wasModifiedMidGrowth, false);
  assert.equal(sim.conditionHistory.length, 0);
});

test('#2b 成長途中の条件変更履歴を保存・リプレイすると完全に同じ結晶が再現される', () => {
  const original = new SnowCrystalSimulation(112);
  original.reset({ temperature: -2.5, humidity: 36, seed: 2536 });
  original.step(120);
  original.setConditions({ temperature: -15.0, humidity: 88 });
  original.step(60);
  original.setConditions({ temperature: -7.5, humidity: 70 });
  while (!original.isComplete) original.step(10);

  assert.equal(original.wasModifiedMidGrowth, true);
  assert.equal(original.conditionHistory.length, 2);

  const replayed = new SnowCrystalSimulation(112);
  replayed.reset({
    temperature: original.initialTemperature,
    humidity: original.initialHumidity,
    seed: original.seed,
    conditionHistory: original.conditionHistory,
  });
  while (!replayed.isComplete) replayed.step(10);

  assert.equal(replayed.stepCount, original.stepCount);
  assert.equal(replayed.frozenCellCount, original.frozenCellCount);
  assert.equal(replayed.maxFrozenRadius, original.maxFrozenRadius);
  assert.equal(replayed.temperature, original.temperature);
  assert.equal(replayed.humidity, original.humidity);
  assert.equal(replayed.wasModifiedMidGrowth, true);
  assert.deepEqual(Array.from(replayed.crystalMass), Array.from(original.crystalMass));
});

test('#3a NaN/Infinity の不正入力でもシミュレーションが破綻せず成長完了する', () => {
  const sim = new SnowCrystalSimulation(112);
  sim.reset({ temperature: Number.NaN, humidity: Number.POSITIVE_INFINITY, seed: Number.NaN });
  sim.setConditions({ temperature: Number.NaN, humidity: Number.NaN });
  while (!sim.isComplete) sim.step(10);

  assert.equal(Number.isFinite(sim.temperature), true);
  assert.equal(Number.isFinite(sim.humidity), true);
  assert.equal(sim.isComplete, true);
  assert.ok(sim.frozenCellCount > 50);
});

test('#3b 破損データやXSS向けURLを含むlocalStorageを安全に無害化して読み込む', () => {
  const mock = createStorageMock();
  globalThis.window = { localStorage: mock.localStorage };

  const dirty = [
    null,
    'invalid',
    { id: '', name: 'IDなし' },
    {
      id: 'ok_1',
      name: '<img src=x onerror=alert(1)>',
      temperature: 'not-a-number',
      humidity: 999,
      seed: 12345,
      stepCount: -5,
      themeId: 'evil-theme',
      thumbnail: 'javascript:alert(1)',
    },
    {
      id: 'ok_2',
      name: '正常な結晶',
      temperature: -15,
      humidity: 84,
      seed: 54321,
      stepCount: 100,
      themeId: 'obsidian',
      thumbnail: 'data:image/jpeg;base64,AAAA',
    },
  ];
  mock.localStorage.setItem(STORAGE_KEY, JSON.stringify(dirty));

  const gallery = new CrystalGallery();
  const items = gallery.getAll();
  assert.equal(items.length, 2);
  assert.equal(items[0].temperature, -15);
  assert.equal(items[0].humidity, 100);
  assert.equal(items[0].stepCount, 0);
  assert.equal(items[0].themeId, 'indigo');
  assert.equal(items[0].thumbnail, '');
  assert.equal(items[1].thumbnail, 'data:image/jpeg;base64,AAAA');

  const collectionUiJs = fs.readFileSync(path.join(ROOT_DIR, 'src/collection-ui.js'), 'utf8');
  const cardStart = collectionUiJs.indexOf('export function createGalleryCardElement(');
  const cardEnd = collectionUiJs.indexOf('export function renderGalleryView(', cardStart);
  assert.ok(cardStart !== -1 && cardEnd > cardStart);
  const cardFn = collectionUiJs.slice(cardStart, cardEnd);
  assert.equal(cardFn.includes('innerHTML'), false);
  assert.match(cardFn, /textContent/);
});

test('#5 図鑑の重複抑止・24件上限押し出し通知・複数タブ同期・保存失敗ロールバック', () => {
  const mock = createStorageMock();
  globalThis.window = { localStorage: mock.localStorage };

  const tabA = new CrystalGallery();
  const tabB = new CrystalGallery();

  // 1. 重複保存の抑止
  const baseEntry = {
    name: '樹枝状',
    temperature: -15,
    humidity: 84,
    initialTemperature: -15,
    initialHumidity: 84,
    seed: 15084,
    stepCount: 184,
    themeId: 'indigo',
    wasModifiedMidGrowth: false,
    conditionHistory: [],
    thumbnail: 'data:image/jpeg;base64,AA',
  };
  const first = tabA.add(baseEntry);
  assert.equal(first.ok, true);
  const dup = tabA.add(baseEntry);
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicate, true);

  // 2. 複数タブでの上書き消失防止（tabBが保存してもtabAの1件を消さない）
  const fromB = tabB.add({ ...baseEntry, seed: 20001 });
  assert.equal(fromB.ok, true);
  assert.equal(tabB.getAll().length, 2);

  // 3. 上限24件到達時に最古アイテムがevictedとして返る
  for (let i = 0; i < 22; i++) {
    const r = tabA.add({ ...baseEntry, seed: 30000 + i, name: `結晶${i}` });
    assert.equal(r.ok, true);
    assert.equal(r.evicted, null);
  }
  assert.equal(tabA.getAll().length, 24);
  const overflow = tabA.add({ ...baseEntry, seed: 99999, name: '25件目' });
  assert.equal(overflow.ok, true);
  assert.equal(overflow.evicted.seed, 15084);
  assert.equal(tabA.getAll().length, 24);

  // 4. 保存失敗時のremove/restoreロールバック
  const targetId = tabA.getAll()[0].id;
  mock.setFail(true);
  const failedRemove = tabA.remove(targetId);
  assert.equal(failedRemove.ok, false);
  assert.equal(tabA.getAll()[0].id, targetId);

  mock.setFail(false);
  const removed = tabA.remove(targetId);
  assert.equal(removed.ok, true);
  mock.setFail(true);
  const failedRestore = tabA.restore(removed.item, removed.index);
  assert.equal(failedRestore.ok, false);
  assert.equal(tabA.getAll().length, 23);

  mock.setFail(false);
  const okRestore = tabA.restore(removed.item, removed.index);
  assert.equal(okRestore.ok, true);
  assert.equal(tabA.getAll().length, 24);
});

test('#4 #6 #7 #8 #9 README整合・PNG連打ガード・ショートカット・初期テーマ・省電力rAF', () => {
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  assert.match(readme, /1400×1400/);
  assert.doesNotMatch(readme, /1600×1600/);
  for (const preset of PRESETS) {
    assert.ok(readme.includes(preset.name), `READMEに${preset.name}が含まれること`);
  }

  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  // #4: PNG export guard + both buttons
  assert.match(mainJs, /if \(this\.isExporting\) return;/);
  assert.match(mainJs, /\[this\.els\.exportPngBtn,\s*this\.els\.focusPngBtn\]/);
  // #7: modifier keys + Space on BUTTON/A
  assert.match(mainJs, /e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/);
  assert.match(mainJs, /tag === 'BUTTON' \|\| tag === 'A'/);
  // #8: initial theme active class
  assert.match(mainJs, /isActive \? 'theme-btn is-active' : 'theme-btn'/);
  // #9: conditional rAF loop with stopLoop
  assert.match(mainJs, /cancelAnimationFrame/);
  assert.match(mainJs, /needsAnimationLoop\(\)\s*\{\s*return \(this\.isPlaying && !this\.sim\.isComplete\) \|\| this\.isAutoSpinning;/s);
  assert.match(mainJs, /if \(this\.needsAnimationLoop\(\)\) \{\s*this\.scheduleLoop\(\);/s);
});

test('#10 Gravner-Griffeath物理エンジンで全6プリセットと極端条件が破綻なく豊かに成長する', () => {
  const sim = new SnowCrystalSimulation(152);
  for (const preset of PRESETS) {
    sim.reset({
      temperature: preset.temperature,
      humidity: preset.humidity,
      seed: preset.seed,
    });
    while (!sim.isComplete) sim.step(20);
    assert.equal(sim.isComplete, true, `${preset.name}が完了すること`);
    assert.ok(sim.maxFrozenRadius >= 75, `${preset.name}が十分なサイズまで育つこと (maxR=${sim.maxFrozenRadius})`);
    assert.ok(sim.frozenCellCount >= 1000, `${preset.name}に十分な氷セルがあること`);
  }

  for (const [t, h] of [
    [-1, 20],
    [-1, 100],
    [-25, 20],
    [-25, 100],
  ]) {
    sim.reset({ temperature: t, humidity: h, seed: 55555 });
    while (!sim.isComplete) sim.step(20);
    assert.equal(sim.isComplete, true);
    assert.ok(sim.maxFrozenRadius >= 55, `極端条件(${t}℃, ${h}%)で停滞しないこと`);
  }
});

test('#11 スマホ鑑賞モードの操作バー・通知が幅50%に潰れず重ならないCSS制約がある', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /body\.focus-mode\s+\.focus-dock\s*\{[^}]*width:\s*max-content;/s);
  assert.match(css, /\.toast\s*\{[^}]*width:\s*max-content;/s);
  assert.match(css, /@media\s*\(max-width:\s*860px\)[\s\S]*body\.focus-mode\s+\.app-shell\s*\{[^}]*padding-bottom:\s*132px;/);
  assert.match(css, /@media\s*\(max-width:\s*860px\)[\s\S]*body\.focus-mode\s+\.toast\s*\{[^}]*bottom:\s*124px;/);
});

test('#12 成長完了後のsetConditionsで完成済み結晶の状態・履歴が汚染されない', () => {
  const sim = new SnowCrystalSimulation(112);
  sim.reset({ temperature: -16.0, humidity: 96, seed: 16096 });
  while (!sim.isComplete) sim.step(20);

  const prevStep = sim.stepCount;
  const prevTemp = sim.temperature;
  const prevHum = sim.humidity;

  sim.setConditions({ temperature: -2.5, humidity: 36 });
  assert.equal(sim.temperature, prevTemp);
  assert.equal(sim.humidity, prevHum);
  assert.equal(sim.wasModifiedMidGrowth, false);
  assert.equal(sim.conditionHistory.length, 0);
  assert.equal(sim.stepCount, prevStep);
});

test('#13 開始10ステップ以内の条件変更は水蒸気場ごと初期化され図鑑再現と完全一致する', () => {
  const live = new SnowCrystalSimulation(112);
  live.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
  live.step(5);
  live.setConditions({ temperature: -2.5, humidity: 36 });
  while (!live.isComplete) live.step(20);

  const replayed = new SnowCrystalSimulation(112);
  replayed.reset({
    temperature: live.initialTemperature,
    humidity: live.initialHumidity,
    seed: live.seed,
    conditionHistory: live.conditionHistory,
  });
  while (!replayed.isComplete) replayed.step(20);

  assert.equal(live.wasModifiedMidGrowth, false);
  assert.equal(live.frozenCellCount, replayed.frozenCellCount);
  assert.equal(live.maxFrozenRadius, replayed.maxFrozenRadius);
  assert.deepEqual(Array.from(live.crystalMass), Array.from(replayed.crystalMass));
});

test('#14 一時停止中の往復スライダー操作でも図鑑リプレイと1ビットも違わず完全一致する', () => {
  const live = new SnowCrystalSimulation(112);
  live.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
  live.step(120);
  // 一時停止中にスライダーを何往復も動かす操作を模擬
  live.setConditions({ temperature: -2.5, humidity: 36 });
  live.setConditions({ temperature: -16.0, humidity: 96 });
  live.setConditions({ temperature: -7.5, humidity: 50 });
  live.setConditions({ temperature: -12.5, humidity: 54 });
  while (!live.isComplete) live.step(20);

  const replayed = new SnowCrystalSimulation(112);
  replayed.reset({
    temperature: live.initialTemperature,
    humidity: live.initialHumidity,
    seed: live.seed,
    conditionHistory: live.conditionHistory,
  });
  while (!replayed.isComplete) replayed.step(20);

  assert.equal(live.conditionHistory.length, 1);
  assert.equal(live.frozenCellCount, replayed.frozenCellCount);
  assert.deepEqual(Array.from(live.crystalMass), Array.from(replayed.crystalMass));
});

test('#15 600件超の途中変更履歴も最終条件を落とさず安全に圧縮保存し、restore押し出しも通知できる', () => {
  const mock = createStorageMock();
  globalThis.window = { localStorage: mock.localStorage };

  const gallery = new CrystalGallery();
  const hugeHistory = [];
  for (let i = 0; i < 850; i++) {
    hugeHistory.push({ step: 20 + i, temperature: -15 + (i % 10) * 0.5, humidity: 40 + (i % 50) });
  }
  const lastEntry = { step: 999, temperature: -2.5, humidity: 36 };
  hugeHistory.push(lastEntry);

  const added = gallery.add({
    name: '長時間変化',
    temperature: -2.5,
    humidity: 36,
    initialTemperature: -15,
    initialHumidity: 76,
    seed: 77777,
    stepCount: 1000,
    themeId: 'indigo',
    wasModifiedMidGrowth: true,
    conditionHistory: hugeHistory,
    thumbnail: 'data:image/jpeg;base64,AA',
  });
  assert.equal(added.ok, true);
  assert.equal(added.item.conditionHistory.length, 600);
  assert.deepEqual(added.item.conditionHistory[added.item.conditionHistory.length - 1], lastEntry);

  // 24件満杯時にrestoreしたときevictedが返ることを検証
  for (let i = 0; i < 23; i++) {
    gallery.add({
      name: `結晶${i}`,
      temperature: -15,
      humidity: 76,
      seed: 80000 + i,
      stepCount: 500,
      themeId: 'indigo',
      thumbnail: 'data:image/jpeg;base64,AA',
    });
  }
  assert.equal(gallery.getAll().length, 24);
  const res = gallery.restore(
    {
      id: 'restored_1',
      name: '復元結晶',
      temperature: -12.5,
      humidity: 54,
      seed: 91234,
      stepCount: 800,
      themeId: 'obsidian',
      thumbnail: 'data:image/jpeg;base64,AA',
    },
    0
  );
  assert.equal(res.ok, true);
  assert.ok(res.evicted, '上限超過時に押し出された結晶が返ること');
  assert.equal(res.evicted.seed, 77777);
  assert.equal(gallery.getAll().length, 24);
});

test('#16 #17 PNG書き出しがBlob+URL解放・氷点下符号付きファイル名・完了後保留条件を備える', () => {
  const rendererJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer.js'), 'utf8');
  assert.match(rendererJs, /exportHighResPngBlob/);
  assert.match(rendererJs, /toBlob\(/);
  assert.match(rendererJs, /exportCanvas\.width = 0;\s*exportCanvas\.height = 0;/);

  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(mainJs, /URL\.createObjectURL/);
  assert.match(mainJs, /URL\.revokeObjectURL/);
  assert.match(mainJs, /const signPrefix = tempVal < 0 \? 'm' : '';/);
  assert.match(mainJs, /this\.pendingConditions/);
  assert.match(mainJs, /if \(res\.evicted\)/);
});

test('#18 2次元環境マップ（中谷ダイヤグラム）が左-1℃・右-25℃で全6プリセットを正確に変換・往復できる', () => {
  const warmHigh = conditionToDiagramPoint(-1, 100);
  const coldLow = conditionToDiagramPoint(-25, 20);
  assert.equal(warmHigh.x, PLOT_BOX.left);
  assert.equal(warmHigh.y, PLOT_BOX.top);
  assert.equal(coldLow.x, PLOT_BOX.left + PLOT_BOX.width);
  assert.equal(coldLow.y, PLOT_BOX.top + PLOT_BOX.height);

  // 全6プリセットがプロット領域内に収まり、往復変換で完全一致する
  for (const preset of PRESETS) {
    const pt = conditionToDiagramPoint(preset.temperature, preset.humidity);
    assert.ok(pt.x >= PLOT_BOX.left && pt.x <= PLOT_BOX.left + PLOT_BOX.width);
    assert.ok(pt.y >= PLOT_BOX.top && pt.y <= PLOT_BOX.top + PLOT_BOX.height);
    const back = diagramPointToCondition(pt.x, pt.y);
    assert.equal(back.temperature, preset.temperature, `${preset.name}の気温往復一致`);
    assert.equal(back.humidity, preset.humidity, `${preset.name}の水蒸気量往復一致`);
  }

  // 範囲外座標・不正値でも安全にクランプされる
  const clampedTopLeft = diagramPointToCondition(-999, -999);
  assert.deepEqual(clampedTopLeft, { temperature: -1, humidity: 100 });
  const clampedBottomRight = diagramPointToCondition(999, 999);
  assert.deepEqual(clampedBottomRight, { temperature: -25, humidity: 20 });
  const safeNaN = diagramPointToCondition(Number.NaN, Number.NaN);
  assert.equal(Number.isFinite(safeNaN.temperature), true);
  assert.equal(Number.isFinite(safeNaN.humidity), true);

  // スマホ操作用のtouch-action: none・aspect-ratioとキャッシュバスト付きDOM連携を確認
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /\.diagram-svg\s*\{[^}]*touch-action:\s*none;/s);
  assert.match(css, /\.diagram-svg\s*\{[^}]*aspect-ratio:\s*360\s*\/\s*228;/s);
  const diagramJs = fs.readFileSync(path.join(ROOT_DIR, 'src/diagram.js'), 'utf8');
  assert.match(diagramJs, /width:\s*SVG_VIEWBOX\.width/);
  assert.match(diagramJs, /height:\s*SVG_VIEWBOX\.height/);
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.match(html, /id="condition-diagram"/);
  assert.match(html, /src="\.\/src\/main\.js\?v=/);
  assert.match(html, /href="\.\/style\.css\?v=/);
});

test('#19 スマホ表示で結晶プレビューと環境マップが隣接配置され1画面に収まるCSS制約がある', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.match(html, /class="stage-preview"/);
  assert.match(html, /class="control-section diagram-section"/);
  assert.match(html, /id="panel-presets"[^>]*class="settings-drawer presets-drawer"/);
  assert.match(html, /id="panel-advanced"[^>]*class="settings-drawer advanced-drawer"/);
  // 背景色選択はヘッダー内ではなく代表プリセットの下にあること
  const headerBlock = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.equal(headerBlock.includes('id="theme-group"'), false);
  assert.ok(html.indexOf('id="preset-list"') < html.indexOf('id="theme-group"'));

  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /\.brand\s*\{[^}]*display:\s*flex;/s);
  assert.match(css, /\.brand-title\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(css, /\.brand-sub\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(css, /\.canvas-frame\s*\{[^}]*align-self:\s*center;/s);
  assert.match(
    css,
    /@media\s*\(max-width:\s*860px\)[\s\S]*body:not\(\.focus-mode\)\s+\.studio-layout\s*\{[^}]*align-items:\s*stretch;/
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*860px\)[\s\S]*body:not\(\.focus-mode\)\s+\.stage-column,\s*body:not\(\.focus-mode\)\s+\.control-column\s*\{[^}]*display:\s*contents;/
  );
  assert.match(css, /body:not\(\.focus-mode\)\s+\.stage-preview\s*\{[^}]*order:\s*1;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.light-bar\s*\{[^}]*order:\s*2;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.diagram-section\s*\{[^}]*order:\s*3;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.action-bar\s*\{[^}]*order:\s*4;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.presets-drawer\s*\{[^}]*order:\s*5;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.advanced-drawer\s*\{[^}]*order:\s*6;/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.canvas-frame\s*\{[^}]*max-height:\s*42svh;/);
  // 2カラム（iPad・PC）では左列がプレビューまで、右列に連続おまかせ以降を配置すること
  const stageSection = html.slice(
    html.indexOf('<section class="stage-column"'),
    html.indexOf('<aside class="control-column"')
  );
  const controlSection = html.slice(
    html.indexOf('<aside class="control-column"'),
    html.indexOf('</aside>')
  );
  assert.match(stageSection, /class="canvas-frame"[\s\S]*?id="btn-toggle-3d"/);
  assert.equal(stageSection.includes('id="light-bar-actions"'), false);
  assert.equal(stageSection.includes('class="action-bar"'), false);
  assert.match(
    controlSection,
    /id="btn-slideshow"[\s\S]*?class="action-bar"[\s\S]*?class="control-section diagram-section"/
  );
  assert.match(css, /\.save-popover\s*\{[^}]*top:\s*calc\(100%\s*\+\s*8px\);/s);
});

test('#20 環境マップのダブルタップ再生成が誤爆防止・ハンドル維持・Enter対応つきで動作する', () => {
  const prevDoc = globalThis.document;
  globalThis.document = { createElementNS: (_ns, tag) => createMockSvgElement(tag) };

  try {
    const container = createMockSvgElement('div');
    const changes = [];
    const restarts = [];
    const diagram = new ConditionDiagram(container, {
      presets: PRESETS,
      onChange: (c) => {
        changes.push(c);
        diagram.update({ temperature: c.temperature, humidity: c.humidity });
      },
      onSelectPreset: () => {},
      onRestartAt: (c) => restarts.push(c),
    });

    const tapOn = (target, x, y, pointerId = 1) => {
      const ev = {
        button: 0,
        pointerId,
        clientX: x,
        clientY: y,
        preventDefault() {},
      };
      target.dispatch('pointerdown', ev);
      diagram.svg.dispatch('pointerup', ev);
    };

    // 1. 単一タップは条件変更のみ（再生成しない）
    const p1 = conditionToDiagramPoint(-10, 80);
    tapOn(diagram.hitSurface, p1.x, p1.y, 1);
    assert.equal(changes.length, 1);
    assert.equal(restarts.length, 0);

    // 2. 同じ場所を素早く2回タップすると再生成が1回発火し波紋クラスが付く
    tapOn(diagram.hitSurface, p1.x + 3, p1.y - 2, 2);
    assert.equal(restarts.length, 1);
    assert.deepEqual(restarts[0], { temperature: -10, humidity: 80 });
    assert.equal(diagram.rippleCircle.classList.contains('is-pulsing'), true);

    // 3. 3回目（トリプルタップ）では二重発火しない
    tapOn(diagram.hitSurface, p1.x, p1.y, 3);
    assert.equal(restarts.length, 1);

    // 4. 離れた別地点を連続タップしても誤発火しない
    const p2 = conditionToDiagramPoint(-20, 40);
    tapOn(diagram.hitSurface, p2.x, p2.y, 4);
    assert.equal(restarts.length, 1);

    // 5. ドラッグ直後のタップでは誤発火しない
    const pStart = conditionToDiagramPoint(-15, 70);
    const pEnd = conditionToDiagramPoint(-12, 70);
    diagram.hitSurface.dispatch('pointerdown', {
      button: 0,
      pointerId: 5,
      clientX: pStart.x,
      clientY: pStart.y,
      preventDefault() {},
    });
    diagram.svg.dispatch('pointermove', {
      pointerId: 5,
      clientX: pEnd.x,
      clientY: pEnd.y,
      preventDefault() {},
    });
    diagram.svg.dispatch('pointerup', {
      pointerId: 5,
      clientX: pEnd.x,
      clientY: pEnd.y,
      preventDefault() {},
    });
    tapOn(diagram.hitSurface, pEnd.x, pEnd.y, 6);
    assert.equal(restarts.length, 1);

    // 6. ハンドル上を少しズレてダブルタップしても現在条件を維持したまま再生成する
    diagram.update({ temperature: -14.5, humidity: 76 });
    diagram.lastTap = null;
    const ph = conditionToDiagramPoint(-14.5, 76);
    tapOn(diagram.handleGroup, ph.x + 4, ph.y + 4, 7);
    tapOn(diagram.handleGroup, ph.x + 4, ph.y + 4, 8);
    assert.equal(restarts.length, 2);
    assert.deepEqual(restarts[1], { temperature: -14.5, humidity: 76 });

    // 7. ダブルタップの2回目を離さずそのままドラッグで条件変更できる
    diagram.lastTap = null;
    const pTap = conditionToDiagramPoint(-5, 45);
    const pDrag = conditionToDiagramPoint(-15, 85);
    tapOn(diagram.hitSurface, pTap.x, pTap.y, 9);
    const changesBeforeDrag = changes.length;
    diagram.hitSurface.dispatch('pointerdown', {
      button: 0,
      pointerId: 10,
      clientX: pTap.x + 2,
      clientY: pTap.y - 2,
      preventDefault() {},
    });
    // 指を離す前に再生成が即開始されること
    assert.equal(restarts.length, 3);
    assert.deepEqual(restarts[2], { temperature: -5, humidity: 45 });
    // 微小なブレ（<=10px）では余計なonChangeが走らないこと
    diagram.svg.dispatch('pointermove', {
      pointerId: 10,
      clientX: pTap.x + 5,
      clientY: pTap.y - 4,
      preventDefault() {},
    });
    assert.equal(changes.length, changesBeforeDrag);
    // そのままドラッグすると新しい座標へ連続してパラメーター変更されること
    diagram.svg.dispatch('pointermove', {
      pointerId: 10,
      clientX: pDrag.x,
      clientY: pDrag.y,
      preventDefault() {},
    });
    assert.equal(changes.length, changesBeforeDrag + 1);
    assert.deepEqual(changes[changes.length - 1], { temperature: -15, humidity: 85 });
    diagram.svg.dispatch('pointerup', {
      pointerId: 10,
      clientX: pDrag.x,
      clientY: pDrag.y,
      preventDefault() {},
    });

    // 8. キーボードEnterでも再生成できる
    diagram.hitSurface.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    assert.equal(restarts.length, 4);
    assert.deepEqual(restarts[3], { temperature: -15, humidity: 85 });

    // 9. main.jsがonRestartAtとキャッシュバスト付きdiagram.jsを接続していること
    const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
    assert.match(mainJs, /from '\.\/diagram\.js\?v=/);
    assert.match(mainJs, /onRestartAt:/);
    assert.match(mainJs, /restartAtCondition\(/);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('#21 全モジュール・CSSのキャッシュ更新番号が統一されHTML初期表示も既定プリセットと一致する', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const cssVer = html.match(/href="\.\/style\.css\?v=([^"]+)"/)?.[1];
  const mainVer = html.match(/src="\.\/src\/main\.js\?v=([^"]+)"/)?.[1];
  assert.ok(cssVer && mainVer, 'index.htmlにstyle.cssとmain.jsの?v=があること');
  assert.equal(cssVer, mainVer, 'style.cssとmain.jsの?v=が一致すること');

  const srcDir = path.join(ROOT_DIR, 'src');
  const jsFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js'));
  for (const file of jsFiles) {
    const code = fs.readFileSync(path.join(srcDir, file), 'utf8');
    const imports = [...code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      const m = spec.match(/\.js\?v=([^'"]+)$/);
      assert.ok(m, `${file}の内部import(${spec})に?v=が付いていること`);
      assert.equal(m[1], mainVer, `${file}の${spec}が統一バージョン(${mainVer})と一致すること`);
    }
  }

  // index.htmlの初期テキスト表示がPRESETS[0]と一致すること
  const def = PRESETS[0];
  const expectedReadout = `${def.temperature.toFixed(1)}℃ / 水蒸気 ${def.humidity}%`;
  assert.ok(
    html.includes(`>${expectedReadout}<`),
    `index.htmlの初期表示が ${expectedReadout} と一致すること`
  );
});

test('#22 lockInitial時は開始直後の連続ドラッグでも0%へ巻き戻らず図鑑リプレイと完全一致する', () => {
  const original = new SnowCrystalSimulation(112);
  original.reset({ temperature: -5.0, humidity: 45, seed: 5045, lockInitial: true });

  // 「ゆっくり」（4ステップ/フレーム）でのダブルタップ即ドラッグを再現
  original.setConditions({ temperature: -7.0, humidity: 55 });
  original.step(4);
  assert.equal(original.stepCount, 4);
  original.setConditions({ temperature: -12.0, humidity: 75 });
  original.step(4);
  assert.equal(original.stepCount, 8);
  original.setConditions({ temperature: -15.0, humidity: 86 });
  original.step(4);
  assert.equal(original.stepCount, 12);

  assert.equal(original.initialTemperature, -5.0);
  assert.equal(original.initialHumidity, 45);
  assert.equal(original.wasModifiedMidGrowth, true);
  assert.equal(original.conditionHistory.length, 3);

  while (!original.isComplete) original.step(16);

  const replayed = new SnowCrystalSimulation(112);
  replayed.reset({
    temperature: original.initialTemperature,
    humidity: original.initialHumidity,
    seed: original.seed,
    conditionHistory: original.conditionHistory,
  });
  while (!replayed.isComplete) replayed.step(16);

  assert.equal(replayed.stepCount, original.stepCount);
  assert.equal(replayed.frozenCellCount, original.frozenCellCount);
  assert.deepEqual(Array.from(replayed.crystalMass), Array.from(original.crystalMass));
});

test('#23 環境マップの割り込み（lostpointercapture/blur/cancelDrag）後も操作不能にならずEnter長押しも連打しない', () => {
  const winListeners = new Map();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = { createElementNS: (_ns, tag) => createMockSvgElement(tag) };
  globalThis.window = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
  };

  try {
    const container = createMockSvgElement('div');
    const changes = [];
    const restarts = [];
    const diagram = new ConditionDiagram(container, {
      presets: PRESETS,
      onChange: (c) => {
        changes.push(c);
        diagram.update({ temperature: c.temperature, humidity: c.humidity });
      },
      onSelectPreset: () => {},
      onRestartAt: (c) => restarts.push(c),
    });

    const p1 = conditionToDiagramPoint(-10, 70);
    const p2 = conditionToDiagramPoint(-18, 50);

    // 1. ドラッグ中にlostpointercaptureが起きたら解放され、新しいpointerIdのタッチが正常に効く
    diagram.hitSurface.dispatch('pointerdown', {
      button: 0,
      pointerId: 101,
      clientX: p1.x,
      clientY: p1.y,
      preventDefault() {},
    });
    assert.equal(diagram.svg.classList.contains('is-dragging'), true);
    diagram.svg.dispatch('lostpointercapture', { pointerId: 101 });
    assert.equal(diagram.svg.classList.contains('is-dragging'), false);
    assert.equal(diagram.pointerSession, null);

    const beforeNewTouch = changes.length;
    diagram.hitSurface.dispatch('pointerdown', {
      button: 0,
      pointerId: 102,
      clientX: p2.x,
      clientY: p2.y,
      preventDefault() {},
    });
    assert.equal(changes.length, beforeNewTouch + 1);

    // 2. ドラッグ中にwindow blurが起きても確実に解除される
    globalThis.window.dispatch('blur', {});
    assert.equal(diagram.pointerSession, null);
    assert.equal(diagram.svg.classList.contains('is-dragging'), false);

    // 3. 枠外で指を離した場合（window側pointerup）でも確実に解除される
    diagram.hitSurface.dispatch('pointerdown', {
      button: 0,
      pointerId: 103,
      clientX: p1.x,
      clientY: p1.y,
      preventDefault() {},
    });
    assert.notEqual(diagram.pointerSession, null);
    globalThis.window.dispatch('pointerup', { pointerId: 103, clientX: p1.x, clientY: p1.y });
    assert.equal(diagram.pointerSession, null);

    // 4. Enter長押し（repeat: true）では再生成が連打されない
    diagram.hitSurface.dispatch('keydown', { key: 'Enter', repeat: false, preventDefault() {} });
    diagram.hitSurface.dispatch('keydown', { key: 'Enter', repeat: true, preventDefault() {} });
    diagram.hitSurface.dispatch('keydown', { key: 'Enter', repeat: true, preventDefault() {} });
    assert.equal(restarts.length, 1);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('#24 図鑑のrestore重複抑止とサムネイルのSVG拒否・ラスター画像許可が機能する', () => {
  assert.equal(isSafeThumbnailUrl('data:image/jpeg;base64,AAAA'), true);
  assert.equal(isSafeThumbnailUrl('data:image/png;base64,iVBORw=='), true);
  assert.equal(isSafeThumbnailUrl('data:image/webp;base64,UklGRg=='), true);
  assert.equal(isSafeThumbnailUrl('data:image/svg+xml,<svg onload=alert(1)>'), false);
  assert.equal(isSafeThumbnailUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafeThumbnailUrl('javascript:alert(1)'), false);

  const mock = createStorageMock();
  globalThis.window = { localStorage: mock.localStorage };
  const tabA = new CrystalGallery();
  const tabB = new CrystalGallery();

  const entry = {
    name: '樹枝状',
    temperature: -14.5,
    humidity: 76,
    initialTemperature: -14.5,
    initialHumidity: 76,
    seed: 14576,
    stepCount: 200,
    themeId: 'indigo',
    wasModifiedMidGrowth: false,
    conditionHistory: [],
    thumbnail: 'data:image/jpeg;base64,AAAA',
  };
  const added = tabA.add(entry);
  assert.equal(added.ok, true);
  const removed = tabA.remove(added.item.id);
  assert.equal(removed.ok, true);

  // 別タブで同じ状態の結晶を保存した直後に元タブで「元に戻す」を押しても重複しない
  const addedByB = tabB.add(entry);
  assert.equal(addedByB.ok, true);
  const restored = tabA.restore(removed.item, removed.index);
  assert.equal(restored.ok, true);
  assert.equal(restored.alreadyExists, true);
  assert.equal(tabA.getAll().length, 1);

  // SVGサムネイル混入データは読み込み時に空文字へ無害化される
  mock.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify([{ ...addedByB.item, thumbnail: 'data:image/svg+xml;base64,PHN2Zz4=' }])
  );
  tabA.load();
  assert.equal(tabA.getAll()[0].thumbnail, '');
});

test('#25 main.jsにPNG書き出し競合防止・長押し抑止・保留解除・リプレイ軌跡同期が備わっている', () => {
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(mainJs, /const exportMeta = \{/);
  assert.match(mainJs, /startSimulation\(conditions, presetId = null\)\s*\{\s*if \(this\.isExporting\) return false;/s);
  assert.match(mainJs, /handleConditionInput\(partial\)\s*\{\s*if \(this\.isExporting\) return;/s);
  assert.match(mainJs, /if \(nextTemp === this\.sim\.temperature && nextHum === this\.sim\.humidity\)/);
  assert.match(mainJs, /if \(this\.sim\.stepCount < prevStepCount\)\s*\{\s*this\.renderer\.render\(this\.sim\);/s);
  assert.match(mainJs, /if \(enabled && this\.diagram\)\s*\{\s*this\.diagram\.cancelDrag\(\);/s);
  assert.match(mainJs, /if \(e\.repeat\) return;/);
  assert.match(mainJs, /this\.sim\.conditionHistory\.length !== prevHistLen/);
  const collectionUiJs = fs.readFileSync(path.join(ROOT_DIR, 'src/collection-ui.js'), 'utf8');
  assert.match(collectionUiJs, /isSafeThumbnailUrl\(item\.thumbnail\)/);
});

test('#26 プレビュー直上の成長率メーターがアクセシビリティ属性・状態連動・即時リセットを備えている', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  assert.match(html, /id="growth-meter"[\s\S]*?role="progressbar"[\s\S]*?aria-valuenow="0"/);
  assert.match(html, /id="growth-meter-fill"/);
  assert.match(css, /\.growth-meter\[data-state='complete'\]\s+\.growth-meter-fill/);
  assert.match(css, /\.growth-meter\[data-state='paused'\]\s+\.growth-meter-fill/);
  assert.match(mainJs, /this\.els\.growthMeter\.setAttribute\('aria-valuenow',\s*String\(pct\)\)/);
  assert.match(mainJs, /this\.els\.growthMeterFill\.style\.transform\s*=\s*`scaleX\(\$\{progress\.toFixed\(4\)\}\)`/);
});

test('#27 時間上限で完了する六角板でも成長率が90%から100%へ急飛躍せず99%まで滑らかに進む', () => {
  const plate = PRESETS.find((p) => p.id === 'plate');
  const sim = new SnowCrystalSimulation();
  sim.reset({ temperature: plate.temperature, humidity: plate.humidity, seed: plate.seed });

  let prev = 0;
  let lastBeforeDone = 0;
  let maxJump = 0;
  while (!sim.isComplete) {
    lastBeforeDone = sim.getProgress();
    assert.ok(lastBeforeDone >= prev, '成長率が逆戻りしないこと');
    assert.ok(Math.round(lastBeforeDone * 100) < 100, '完了前に100%表示にならないこと');
    maxJump = Math.max(maxJump, lastBeforeDone - prev);
    prev = lastBeforeDone;
    sim.step(12);
  }

  assert.equal(sim.getProgress(), 1);
  assert.ok(lastBeforeDone >= 0.99, `完了直前が99%以上であること (実測: ${lastBeforeDone})`);
  assert.ok(1 - lastBeforeDone <= 0.015, `完了時の飛躍が1.5%以内であること (実測: ${1 - lastBeforeDone})`);
  assert.ok(maxJump < 0.03, `1フレームごとの伸びが急飛躍しないこと (最大: ${maxJump})`);
});

test('#28 自動変化モード（雲まかせ＆代表3コース）が無操作で条件変化し図鑑リプレイと完全一致する', () => {
  const activeModes = AUTO_DRIFT_MODES.filter((m) => m.id !== 'off');
  assert.equal(activeModes.length, 4, '雲まかせ＋代表3コースの計4モードが定義されていること');

  for (const mode of activeModes) {
    const startPt = mode.waypoints ? mode.waypoints[0] : { temperature: -14.5, humidity: 76 };
    const sim = new SnowCrystalSimulation(112);
    sim.reset({
      temperature: startPt.temperature,
      humidity: startPt.humidity,
      seed: 42424,
      autoDriftMode: mode.id,
    });

    const plan = sim.getAutoDriftPlan();
    assert.ok(plan.length >= 20, `${mode.id}: 予定ルートが生成されること`);

    while (!sim.isComplete) {
      sim.step(16);
    }

    assert.equal(sim.wasAutoDrifted, true, `${mode.id}: 自動変化が発動すること`);
    assert.equal(sim.wasModifiedMidGrowth, true, `${mode.id}: 途中変化フラグが立つこと`);
    assert.ok(
      sim.conditionHistory.length >= 5 && sim.conditionHistory.length <= 600,
      `${mode.id}: 条件履歴数が適正範囲内であること (${sim.conditionHistory.length})`
    );
    assert.ok(
      sim.temperature !== sim.initialTemperature || sim.humidity !== sim.initialHumidity,
      `${mode.id}: 開始時からパラメーターが実際に変化していること`
    );

    // 図鑑保存→再現（replayQueue）で100%同じ結晶が再現されること
    const replayed = new SnowCrystalSimulation(112);
    replayed.reset({
      temperature: sim.initialTemperature,
      humidity: sim.initialHumidity,
      seed: sim.seed,
      conditionHistory: sim.conditionHistory,
      autoDriftMode: 'off',
    });
    while (!replayed.isComplete) {
      replayed.step(16);
    }

    assert.equal(replayed.stepCount, sim.stepCount, `${mode.id}: 再現ステップ数が一致すること`);
    assert.equal(replayed.frozenCellCount, sim.frozenCellCount, `${mode.id}: 再現凍結セル数が一致すること`);
    assert.deepEqual(Array.from(replayed.crystalMass), Array.from(sim.crystalMass), `${mode.id}: 再現氷質量が完全一致すること`);
  }
});

test('#29 自動変化中の手動操作はその結晶だけ自動変化を一時解除し、再生成で再開する（序盤変更・図鑑再現中も含む）', () => {
  const sim = new SnowCrystalSimulation(112);

  // 1. 成長序盤（step <= 10）の手動操作でも自動変化が復活せず手動優先になること
  sim.reset({ temperature: -4.0, humidity: 42, seed: 33333, autoDriftMode: 'plate-to-dendrite' });
  sim.step(4);
  sim.setConditions({ temperature: -18.0, humidity: 65 });
  assert.equal(sim.isAutoDriftSuspended, true);
  assert.deepEqual(sim.getAutoDriftPlan(), []);
  sim.step(40);
  assert.equal(sim.temperature, -18.0);
  assert.equal(sim.humidity, 65);

  // 2. 成長中盤の手動操作でも以降の自動変化が止まり、次のresetで再開すること
  sim.reset({ temperature: -14.5, humidity: 76, seed: 55555, autoDriftMode: 'wander' });
  sim.step(120);
  assert.equal(sim.wasAutoDrifted, true);
  sim.setConditions({ temperature: -20.0, humidity: 50 });
  assert.equal(sim.isAutoDriftSuspended, true);
  assert.deepEqual(sim.getAutoDriftPlan(), []);
  sim.step(80);
  assert.equal(sim.temperature, -20.0);
  assert.equal(sim.humidity, 50);

  // 再生成で自動変化が再開
  sim.reset({ temperature: -14.5, humidity: 76, seed: 55556, autoDriftMode: 'wander' });
  assert.equal(sim.isAutoDriftSuspended, false);
  assert.ok(sim.getAutoDriftPlan().length >= 20);

  // 3. 成長途中で「雲まかせ」をONにしたらリセットせず現在位置から自動変化が始まること
  sim.reset({ temperature: -12.0, humidity: 60, seed: 77777, autoDriftMode: 'off' });
  sim.step(80);
  const stepBeforeOn = sim.stepCount;
  sim.setAutoDriftMode('wander');
  assert.equal(sim.stepCount, stepBeforeOn);
  assert.ok(sim.getAutoDriftPlan().length >= 20);
  while (!sim.isComplete) sim.step(16);
  assert.equal(sim.wasAutoDrifted, true);
});

test('#30 環境マップの予定ルート点線描画と自動変化UI接続が整っている', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS: (_ns, tag) => createMockSvgElement(tag),
  };

  try {
    const container = createMockSvgElement('div');
    const diagram = new ConditionDiagram(container, {
      presets: PRESETS,
      onChange: () => {},
      onSelectPreset: () => {},
    });

    diagram.update({
      temperature: -4.0,
      humidity: 42,
      plannedPath: [
        { temperature: -4.0, humidity: 42 },
        { temperature: -14.5, humidity: 82 },
        { temperature: -15.5, humidity: 92 },
      ],
    });
    const pts = diagram.plannedPath.getAttribute('points');
    assert.ok(pts && pts.split(' ').length === 3, '予定ルート3点がSVGに描画されること');

    // 保留状態や空配列では予定ルートが消える
    diagram.update({
      temperature: -4.0,
      humidity: 42,
      isPending: true,
      plannedPath: [
        { temperature: -4.0, humidity: 42 },
        { temperature: -15.5, humidity: 92 },
      ],
    });
    assert.equal(diagram.plannedPath.getAttribute('points'), '');

    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
    assert.match(html, /id="auto-drift-group"/);
    assert.match(html, /id="auto-drift-status"/);
    assert.match(mainJs, /selectAutoDriftMode\(/);
    assert.match(mainJs, /plannedPath:\s*this\.sim\.getAutoDriftPlan\(\)/);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('#31 UI/UX改善（当たり判定拡大・鑑賞保存・結晶名・折りたたみ微調整・再開ボタン）が整っている', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const diagramJs = fs.readFileSync(path.join(ROOT_DIR, 'src/diagram.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  // #1 当たり判定拡大と目盛り視認性
  assert.match(diagramJs, /class:\s*'diagram-preset-hit'[\s\S]*?r:\s*15/);
  assert.match(diagramJs, /class:\s*'diagram-handle-hit',\s*r:\s*18/);
  assert.match(css, /\.diagram-handle\.is-pending\s+\.diagram-handle-glow\s*\{/);

  // #2 自動変化バーの横スクロール目印と1行説明
  assert.match(html, /id="auto-drift-scroll"/);
  assert.match(html, /id="auto-drift-desc"/);
  assert.match(css, /\.auto-drift-scroll\.is-scrollable-right::after/);
  assert.match(mainJs, /updateDriftScrollCue\(\)/);

  // #3 図鑑削除ボタンをサムネイル上から下部メタ欄へ移動
  assert.match(css, /\.gallery-del-btn\s*\{[^}]*bottom:\s*9px;/s);
  assert.doesNotMatch(css, /\.gallery-del-btn\s*\{[^}]*top:\s*6px;/s);

  // #4 鑑賞モードの図鑑保存と結晶名バッジ
  assert.match(html, /id="focus-btn-save"/);
  assert.match(html, /id="crystal-name-badge"/);
  assert.match(mainJs, /focusSaveBtn:/);
  assert.match(mainJs, /crystalNameBadge:/);

  // #5 詳細設定の開閉式ドロワーとプリセット解説表示
  assert.match(html, /<details id="panel-advanced" class="settings-drawer advanced-drawer">/);
  assert.match(html, /id="fine-tune-summary-val"/);
  assert.match(html, /id="preset-description"/);

  // #6 手動優先中の再開ボタン化とPCショートカット案内
  assert.match(html, /<button[\s\S]*?id="auto-drift-status"/);
  assert.match(html, /title="再生・一時停止（Space）"/);
  assert.match(mainJs, /resumeAutoDrift\(\)/);
});

function withMockCanvasDocument(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        clearRect: () => {},
        drawImage: () => {},
        putImageData: () => {},
      }),
    }),
  };
  try {
    fn();
  } finally {
    globalThis.document = prevDoc;
  }
}

test('#32 成長に伴う古い内側の線の溶解と透明ガラス描画・図鑑再現の一致が機能する', () => {
  withMockCanvasDocument(() => {
    const sim = new SnowCrystalSimulation(112);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
    assert.equal(sim.frozenStep[0], 0);
    assert.equal(sim.frozenStep[10], -1);

    const renderer = new SnowCrystalRenderer(globalThis.document.createElement('canvas'), 180);

    // 成長序盤（step 220）で直近に凍結したセル群（step 170〜220）の鮮度を記録
    sim.step(220);
    renderer.ensureCellBuffers(sim);
    const earlyCells = [];
    for (let i = 1; i < sim.cellCount; i++) {
      if (sim.attached[i] && sim.frozenStep[i] >= 170 && sim.frozenStep[i] <= 220) {
        earlyCells.push(i);
      }
    }
    assert.ok(earlyCells.length >= 20, '序盤に凍結したセルが十分あること');
    const earlyFreshAvg =
      earlyCells.reduce((acc, i) => acc + renderer.freshnessBuf[i], 0) / earlyCells.length;

    // 同じセル群の細かな1セル凹凸（高周波のざらつき）を測るヘルパー
    const measureFineRoughness = (indices) => {
      let sum = 0;
      let cnt = 0;
      for (const i of indices) {
        // 3Dベベル壁ではなく平らな内側セルに限定して細かな線の残り具合を比較
        if (renderer.edgeDistBuf[i] < 1.5) continue;
        const base = i * 6;
        let nbSum = 0;
        let nbCnt = 0;
        for (let d = 0; d < 6; d++) {
          const ni = sim.neighbors[base + d];
          if (sim.attached[ni]) {
            nbSum += renderer.heightBuf[ni];
            nbCnt++;
          }
        }
        if (nbCnt === 6) {
          sum += Math.abs(renderer.heightBuf[i] - nbSum / 6);
          cnt++;
        }
      }
      return cnt > 0 ? sum / cnt : 0;
    };

    // さらに成長させると、同じセル群が内側へ入り鮮度が低下する
    sim.step(500);
    renderer.ensureCellBuffers(sim);
    const agedFreshAvg =
      earlyCells.reduce((acc, i) => acc + renderer.freshnessBuf[i], 0) / earlyCells.length;

    assert.ok(
      earlyFreshAvg > 0.45 && agedFreshAvg < 0.05,
      `成長後に古いセルの鮮度が低下すること (${earlyFreshAvg.toFixed(2)} -> ${agedFreshAvg.toFixed(2)})`
    );

    // 3D切子面（外周セルは距離0で低く、内側の平らな面へ滑らかに立ち上がる）が形成されること
    let maxEdgeDist = 0;
    let edgeHeightSum = 0;
    let edgeCount = 0;
    let innerHeightSum = 0;
    let innerCount = 0;
    for (let i = 0; i < sim.cellCount; i++) {
      if (!sim.attached[i]) continue;
      const d = renderer.edgeDistBuf[i];
      if (d > maxEdgeDist) maxEdgeDist = d;
      if (d === 0) {
        edgeHeightSum += renderer.heightBuf[i];
        edgeCount++;
      } else if (d >= 4) {
        innerHeightSum += renderer.heightBuf[i];
        innerCount++;
      }
    }
    assert.ok(maxEdgeDist >= 4 && edgeCount > 10 && innerCount > 10, '3D切子面の距離場が生成されること');
    assert.ok(
      innerHeightSum / innerCount > edgeHeightSum / edgeCount + 0.35,
      '外周より内側の方が高く3Dベベル壁が形成されていること'
    );

    // 内側の古いセル群は高周波の細かな凹凸が十分に抑えられていること
    const agedRoughness = measureFineRoughness(earlyCells);
    assert.ok(
      agedRoughness < 0.035,
      `古い内側セルの細かな凹凸が滑らかに溶けていること (${agedRoughness.toFixed(4)})`
    );

    // 直近に凍結した外縁セルは鮮度が高く保たれる
    let recentMaxFresh = 0;
    for (let i = 0; i < sim.cellCount; i++) {
      if (sim.attached[i] && sim.frozenStep[i] >= sim.stepCount - 5) {
        if (renderer.freshnessBuf[i] > recentMaxFresh) recentMaxFresh = renderer.freshnessBuf[i];
      }
    }
    assert.ok(recentMaxFresh > 0.9, `直近凍結セルの鮮度が高いこと (${recentMaxFresh.toFixed(2)})`);

    // renderFast・renderToImageData の両方が破綻なく描画できること
    renderer.renderFast(sim);
    const img = { data: new Uint8ClampedArray(180 * 180 * 4) };
    renderer.renderToImageData(sim, img, 180);
    assert.equal(img.data[3], 255);

    // 図鑑再現（同条件・同シード）で frozenStep も完全一致すること
    const replay = new SnowCrystalSimulation(112);
    replay.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
    replay.step(sim.stepCount);
    assert.deepEqual(Array.from(replay.frozenStep), Array.from(sim.frozenStep));
  });
});

test('#33 群青・斜光テーマの追加とガラス屈折・斜光グラデーション描画が正しく機能する', () => {
  withMockCanvasDocument(() => {
    const ids = BACKDROP_THEMES.map((t) => t.id);
    assert.deepEqual(ids, ['indigo', 'cobalt', 'prism', 'obsidian', 'frost']);

    const sim = new SnowCrystalSimulation(112);
    sim.reset({ temperature: -12.5, humidity: 54, seed: 12554 });
    sim.step(400);

    const renderer = new SnowCrystalRenderer(globalThis.document.createElement('canvas'), 160);

    // 全5テーマでライブ描画・高解像度書き出し描画が破綻せず完了すること
    for (const theme of BACKDROP_THEMES) {
      renderer.setTheme(theme.id);
      renderer.renderFast(sim);
      const img = { data: new Uint8ClampedArray(160 * 160 * 4) };
      renderer.renderToImageData(sim, img, 160);
      assert.equal(img.data[3], 255, `${theme.id}: アルファ値が255であること`);
    }

    // 「斜光（prism）」は右上（明）から左下（深い瑠璃）への斜めグラデーションになること
    renderer.setTheme('prism');
    const prismImg = { data: new Uint8ClampedArray(160 * 160 * 4) };
    renderer.renderToImageData(sim, prismImg, 160);
    const pxLum = (x, y) => {
      const i = (y * 160 + x) * 4;
      return 0.299 * prismImg.data[i] + 0.587 * prismImg.data[i + 1] + 0.114 * prismImg.data[i + 2];
    };
    const topRightLum = pxLum(150, 10);
    const bottomLeftLum = pxLum(10, 150);
    assert.ok(
      topRightLum > bottomLeftLum + 100,
      `斜光背景で右上が左下より十分明るいこと (右上=${topRightLum.toFixed(1)}, 左下=${bottomLeftLum.toFixed(1)})`
    );

    // ミニ図鑑でも新テーマ（cobalt / prism）が正規テーマとして保持されること
    const mock = createStorageMock();
    globalThis.window = { localStorage: mock.localStorage };
    const gallery = new CrystalGallery();
    const saved = gallery.add({
      name: '斜光の星板',
      temperature: -12.5,
      humidity: 54,
      seed: 12554,
      stepCount: 400,
      themeId: 'prism',
      thumbnail: 'data:image/jpeg;base64,AAA=',
    });
    assert.equal(saved.ok, true);
    assert.equal(gallery.getAll()[0].themeId, 'prism');
  });
});

test('#34 第4回監査の修正8件（斜光ゴースト影防止・図鑑復元同期・雲まかせ整合・UI境界・README）が機能する', () => {
  // #2: 斜光テーマで大きな結晶を描画したあとリセットしても前回の残留影（ゴースト）が一切出ないこと
  withMockCanvasDocument(() => {
    const size = 240;
    const renderer = new SnowCrystalRenderer(globalThis.document.createElement('canvas'), size);
    const simLarge = new SnowCrystalSimulation(112);
    simLarge.reset({ temperature: -22.5, humidity: 60, seed: 22560 });
    while (!simLarge.isComplete) simLarge.step(16);

    // 先に大きな結晶を描画して maskImg / bloomB に値を残す
    renderer.setTheme('prism');
    renderer.renderFast(simLarge);

    // 新しい結晶（step 0）を同じレンダラーで描画したとき、清潔な新規レンダラーと1ピクセルも違わないこと
    const simFresh = new SnowCrystalSimulation(112);
    simFresh.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
    renderer.renderFast(simFresh);
    const afterReset = new Uint8ClampedArray(renderer.imageData.data);

    const cleanRenderer = new SnowCrystalRenderer(globalThis.document.createElement('canvas'), size);
    cleanRenderer.setTheme('prism');
    cleanRenderer.renderFast(simFresh);
    const cleanExpected = cleanRenderer.imageData.data;

    let diffPixels = 0;
    for (let i = 0; i < afterReset.length; i += 4) {
      if (
        afterReset[i] !== cleanExpected[i] ||
        afterReset[i + 1] !== cleanExpected[i + 1] ||
        afterReset[i + 2] !== cleanExpected[i + 2]
      ) {
        diffPixels++;
      }
    }
    assert.equal(diffPixels, 0, `リセット後に前結晶の残留影・ブルーム汚染が0pxであること (${diffPixels}px)`);
  });

  // #1 #3 #4 #5 #7: main.js の状態同期・再生再開・Space除外・スクロール目印復帰
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(
    mainJs,
    /startSimulation\(conditions,\s*presetId = null\)[\s\S]*?if \(typeof conditions\?\.autoDriftMode === 'string'\)/
  );
  assert.match(mainJs, /tag === 'BUTTON' \|\| tag === 'A' \|\| tag === 'SUMMARY'/);
  assert.match(mainJs, /closest\('summary, \[role="button"\]'\)/);
  assert.match(
    mainJs,
    /this\.sim\.setAutoDriftMode\('wander'\);[\s\S]*?if \(!this\.isPlaying\) \{\s*this\.isPlaying = true;\s*this\.scheduleLoop\(\);/s
  );
  assert.match(mainJs, /if \(!enabled\) \{\s*this\.updateDriftScrollCue\(\);\s*\}/s);
  assert.match(mainJs, /const nextPresetId =[\s\S]*?'custom'/);

  // #6: 鑑賞モード含むスマホ狭幅でも .stage-meta が常に1行に収まり、折り返しによるUIズレが起きないこと
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /\.stage-meta\s*\{[^}]*flex-wrap:\s*nowrap;/);
  assert.match(css, /\.status-pill\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
  assert.match(css, /\.condition-readout\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
  assert.match(css, /\.crystal-name-badge\s*\{[^}]*min-width:\s*0;/s);
  assert.match(css, /@media\s*\(max-width:\s*860px\)\s*\{[\s\S]*?\n\s*\.stage-meta\s*\{[^}]*flex-wrap:\s*nowrap;/);

  // #8: README.md が全5背景テーマ・雲の旅・ダブルタップ再生成を正しく記載していること
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  for (const theme of BACKDROP_THEMES) {
    assert.ok(readme.includes(theme.label), `READMEに背景テーマ「${theme.label}」が含まれること`);
  }
  assert.match(readme, /雲の旅/);
  assert.match(readme, /ダブルタップ/);
});

test('#35 「一期一会（おまかせ）」と「成長中の自動変化（固定／ランダム移動）」の役割分離が整っている', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');

  // 1. 「一期一会（1粒）」は1タップのアクションボタン（固定点灯なし・単発ボタン装飾）で、開始点＋wanderを同時開始すること
  assert.match(html, /id="btn-random"[\s\S]*?btn-inline-action[\s\S]*?一期一会（1粒）/);
  assert.match(mainJs, /startSimulation\(\{\s*\.\.\.cond,\s*autoDriftMode:\s*'wander'\s*\},\s*'random'\)/);
  assert.doesNotMatch(mainJs, /randomBtn\.classList\.toggle\('is-active'/);
  assert.doesNotMatch(css, /\.btn-inline\.is-active/);

  // 2. 成長コース（雲の旅）のラベルと1行説明が明確に分離され、常時表示されること
  assert.match(html, /成長コース（雲の旅）/);
  assert.match(html, /<p id="auto-drift-desc" class="auto-drift-desc">[^<]+<\/p>/);
  assert.equal(getAutoDriftMode('off').label, '固定');
  assert.equal(getAutoDriftMode('wander').label, 'ランダム移動');

  // 3. 一期一会由来の自動移動はプリセット選択等で固定へ戻り、手動選択したランダム移動は維持される構造であること
  assert.match(mainJs, /this\.isAutoDriftFromRandom\s*=\s*false;/);
  assert.match(
    mainJs,
    /clearTransientAutoDrift\(\)\s*\{\s*if\s*\(isCourseAutoDriftMode\(this\.autoDriftMode\)\s*\|\|\s*this\.isAutoDriftFromRandom\)/
  );
  assert.match(mainJs, /this\.activePresetId === 'random' \? '一期一会結晶' : '雲の旅結晶'/);
});

test('#36 光・回転鑑賞（背景固定の鋭利な回転・光ベクトル連動・セルキャッシュ・PNG角度スナップショット・UI設計）が機能する', () => {
  // 1. 光リグ計算：0°は完全デフォルト、非ゼロで主光・環境反射が変化し仰角は安全範囲に収まる
  const defRig = computeLightRig(0, 0);
  assert.equal(defRig.isDefault, true);
  const tiltedRig = computeLightRig(1.1, 2.5);
  assert.equal(tiltedRig.isDefault, false);
  assert.notEqual(tiltedRig.l1x, defRig.l1x);
  assert.notEqual(tiltedRig.envKeyX, defRig.envKeyX);
  assert.ok(tiltedRig.l1z > 0.15 && tiltedRig.l1z <= 1.0, '極端な仰角入力でも光Zが破綻しないこと');

  // 2. レンダラーの回転・光連動・背景固定・セルバッファキャッシュ・高精細PNG角度反映
  withMockCanvasDocument(() => {
    const size = 220;
    const sim = new SnowCrystalSimulation(112);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 14576 });
    while (!sim.isComplete) sim.step(16);

    const renderer = new SnowCrystalRenderer(globalThis.document.createElement('canvas'), size);
    renderer.setTheme('prism');
    renderer.renderFast(sim);
    const baseData = new Uint8ClampedArray(renderer.imageData.data);

    // 同じ条件で再描画時はセルバッファキャッシュが一致維持されること
    const cachedHeightBuf = renderer.heightBuf;
    renderer.setViewPose({ crystalAngle: 0.42, lightAzimuth: 0.95, lightElevation: 0.25 });
    renderer.renderFast(sim);
    assert.equal(renderer.heightBuf, cachedHeightBuf);
    assert.equal(renderer.cellCacheStep, sim.stepCount);
    const rotatedData = new Uint8ClampedArray(renderer.imageData.data);

    // 四隅の斜光背景ピクセルは結晶を回しても1pxもズレず固定されていること
    for (const [px, py] of [
      [2, 2],
      [size - 3, 2],
      [2, size - 3],
      [size - 3, size - 3],
    ]) {
      const ptr = (py * size + px) * 4;
      assert.equal(rotatedData[ptr], baseData[ptr], `斜光背景の角(${px},${py})Rが固定であること`);
      assert.equal(rotatedData[ptr + 1], baseData[ptr + 1], `斜光背景の角(${px},${py})Gが固定であること`);
      assert.equal(rotatedData[ptr + 2], baseData[ptr + 2], `斜光背景の角(${px},${py})Bが固定であること`);
    }

    // 結晶領域のピクセルは回転・光の傾きで確実に変化すること
    let changedCrystalPx = 0;
    for (let i = 0; i < baseData.length; i += 4) {
      if (
        Math.abs(rotatedData[i] - baseData[i]) +
          Math.abs(rotatedData[i + 1] - baseData[i + 1]) +
          Math.abs(rotatedData[i + 2] - baseData[i + 2]) >
        12
      ) {
        changedCrystalPx++;
      }
    }
    assert.ok(changedCrystalPx > 500, `回転・光傾斜で結晶の輝きが十分変化すること (${changedCrystalPx}px)`);

    // 0°リセットで元の描画と完全一致に戻ること
    renderer.resetViewPose();
    renderer.renderFast(sim);
    let resetDiff = 0;
    for (let i = 0; i < baseData.length; i += 4) {
      if (
        renderer.imageData.data[i] !== baseData[i] ||
        renderer.imageData.data[i + 1] !== baseData[i + 1] ||
        renderer.imageData.data[i + 2] !== baseData[i + 2]
      ) {
        resetDiff++;
      }
    }
    assert.equal(resetDiff, 0, '0°リセットで初期描画と完全一致に戻ること');

    // renderToImageData が指定スナップショット角度を正しく反映すること
    const expSize = 220;
    const expDefault = { data: new Uint8ClampedArray(expSize * expSize * 4) };
    const expRotated = { data: new Uint8ClampedArray(expSize * expSize * 4) };
    renderer.renderToImageData(sim, expDefault, expSize, {
      crystalAngle: 0,
      lightAzimuth: 0,
      lightElevation: 0,
    });
    renderer.renderToImageData(sim, expRotated, expSize, {
      crystalAngle: 0.42,
      lightAzimuth: 0.95,
      lightElevation: 0.25,
    });
    let expDiff = 0;
    for (let i = 0; i < expDefault.data.length; i += 4) {
      if (
        Math.abs(expRotated.data[i] - expDefault.data[i]) +
          Math.abs(expRotated.data[i + 1] - expDefault.data[i + 1]) +
          Math.abs(expRotated.data[i + 2] - expDefault.data[i + 2]) >
        12
      ) {
        expDiff++;
      }
    }
    assert.ok(expDiff > 500, `高精細PNG書き出しでも指定角度が反映されること (${expDiff}px)`);
  });

  // 3. HTML / CSS / main.js のUI・スクロール両立・排他制御・例外処理・PNGスナップショット
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  assert.match(html, /id="btn-auto-spin"/);
  assert.match(html, /id="btn-tilt-sensor"[\s\S]*?hidden/);
  assert.match(css, /#crystal-canvas\s*\{[^}]*touch-action:\s*pan-y;/s);
  assert.match(css, /body\.focus-mode\s+#crystal-canvas\s*\{[^}]*touch-action:\s*none;/s);
  assert.match(css, /body\.focus-mode\s+\.light-bar\s*\{[^}]*display:\s*none;/s);
  assert.match(mainJs, /function isTiltSensorSupported\(\)/);
  assert.match(mainJs, /const exportPose = this\.renderer\.getViewPose\(\);/);
  assert.match(mainJs, /exportHighResPngBlob\(this\.sim,\s*1400,\s*exportPose\)/);
  assert.match(mainJs, /document\.addEventListener\('visibilitychange'/);
});

test('#37 自動鑑賞（エンドレス雪結晶スライドショー）の巡回・余韻停止・スマホ1行表示・例外処理が整っている', () => {
  // 1. 巡回プログラム：一期一会2回 → 雲の旅コース1回 のペースで全3コースが重複なく巡ること
  assert.equal(COURSE_DRIFT_MODES.length, 3);
  const steps = Array.from({ length: 9 }, (_, i) => pickNextSlideshowStep(i, COURSE_DRIFT_MODES));
  assert.deepEqual(
    steps.map((s) => s.kind),
    ['random', 'random', 'course', 'random', 'random', 'course', 'random', 'random', 'course']
  );
  assert.deepEqual(
    steps.filter((s) => s.kind === 'course').map((s) => s.mode.id),
    COURSE_DRIFT_MODES.map((m) => m.id)
  );
  // 異常値でも安全にフォールバックすること
  assert.equal(pickNextSlideshowStep(-3).kind, 'random');
  assert.equal(pickNextSlideshowStep(NaN).kind, 'random');

  // 2. HTML / CSS：ボタン配置・フェード・鑑賞モード幅・スマホ3ボタン1行収まり
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  assert.match(html, /class="light-bar-actions"[\s\S]*?id="btn-slideshow"[\s\S]*?連続おまかせ[\s\S]*?toggle-dot/);
  assert.match(css, /#crystal-canvas\.is-fading\s*\{[^}]*opacity:\s*0;/s);
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*#crystal-canvas\s*\{[^}]*transition:\s*none;/s
  );
  assert.match(css, /body\.focus-mode\s+\.focus-dock\s*\{[^}]*width:\s*max-content;/s);
  assert.match(
    css,
    /@media\s*\(max-width:\s*860px\)\s*\{[\s\S]*?\n\s*\.light-chip\s*\{[^}]*min-height:\s*32px;/
  );

  // 3. 状態連携・例外処理（鑑賞時間10秒/再開5秒・完成余韻中の停止・なぞり一時停止・タブ非表示・PNG保存後再開・背景なじみ）
  assert.match(mainJs, /dwellMs:\s*10000,\s*\n\s*resumeDwellMs:\s*5000,\s*\n\s*nextHintLeadMs:\s*3000,/);
  assert.match(mainJs, /this\.isSlideshowNextSoon \? 'まもなく次へ' : `完成 · \$\{pct\}%`/);
  assert.match(mainJs, /slideshowNextHintTimer/);
  assert.match(
    mainJs,
    /if\s*\(this\.sim\.isComplete\)\s*\{\s*if\s*\(this\.isSlideshowActive\)\s*\{\s*this\.stopSlideshow\(false\);/s
  );
  assert.match(mainJs, /if\s*\(this\.isSlideshowActive\)\s*\{\s*this\.clearSlideshowTimers\(\);\s*\}/s);
  assert.match(
    mainJs,
    /cancelCanvasDrag\(\)[\s\S]*?this\.scheduleSlideshowAdvance\(SLIDESHOW_CONFIG\.resumeDwellMs\)/
  );
  assert.match(
    mainJs,
    /document\.addEventListener\('visibilitychange'[\s\S]*?this\.clearSlideshowTimers\(\)[\s\S]*?this\.scheduleSlideshowAdvance\(SLIDESHOW_CONFIG\.resumeDwellMs\)/
  );
  assert.match(
    mainJs,
    /exportPng\(\)[\s\S]*?this\.clearSlideshowTimers\(\)[\s\S]*?finally[\s\S]*?this\.scheduleSlideshowAdvance\(SLIDESHOW_CONFIG\.resumeDwellMs\)/
  );
  assert.match(mainJs, /syncCanvasFrameBackdrop\(themeId\)/);
  assert.match(mainJs, /resumeAutoDrift\(\)\s*\{\s*if\s*\(this\.isExporting\)\s*return;\s*this\.stopSlideshow\(false\);/s);
});

test('#38 観測スタンプ帳（全10種）と豆知識・自動押印・例外処理が整っている', async () => {
  const {
    STAMP_STORAGE_KEY,
    STAMP_CATALOG,
    classifyPresetByCondition,
    classifyCrystalStamp,
    StampBook,
  } = await import('../src/stamps.js');

  // 1. 全10種の一意性と代表6種の全域カバー
  assert.equal(STAMP_CATALOG.length, 10);
  assert.equal(new Set(STAMP_CATALOG.map((s) => s.id)).size, 10);
  const presetIds = new Set(PRESETS.map((p) => p.id));
  for (const preset of PRESETS) {
    assert.equal(classifyPresetByCondition(preset.temperature, preset.humidity), preset.id);
  }
  for (let t = -25; t <= -1; t += 0.5) {
    for (let h = 20; h <= 100; h += 5) {
      const id = classifyPresetByCondition(t, h);
      assert.ok(presetIds.has(id), `範囲外分類: ${t}℃ / ${h}% -> ${id}`);
    }
  }
  assert.equal(classifyPresetByCondition(-15, 30), 'plate');
  assert.equal(classifyPresetByCondition(-16, 95), 'fern');
  assert.equal(classifyPresetByCondition(-2, 90), 'plate');

  // 2. 分類優先順位（コース継続／コース途中手動変更／序盤リセット／図鑑リプレイ）
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'plate-to-dendrite',
      isAutoDriftSuspended: false,
      isReplay: false,
      wasModifiedMidGrowth: true,
      temperature: -15,
      humidity: 80,
    }),
    'plate-to-dendrite'
  );
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'plate-to-dendrite',
      isAutoDriftSuspended: true,
      isReplay: false,
      wasModifiedMidGrowth: true,
      temperature: -15,
      humidity: 80,
    }),
    'journey-hybrid'
  );
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'plate-to-dendrite',
      isAutoDriftSuspended: true,
      isReplay: false,
      wasModifiedMidGrowth: false,
      temperature: -22,
      humidity: 60,
    }),
    'cold-plate'
  );
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'wander',
      isAutoDriftSuspended: false,
      isReplay: false,
      wasModifiedMidGrowth: false,
      temperature: -14.5,
      humidity: 76,
    }),
    'journey-hybrid'
  );
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'plate-to-dendrite',
      isAutoDriftSuspended: false,
      isReplay: true,
      wasModifiedMidGrowth: true,
      temperature: -15,
      humidity: 80,
    }),
    'journey-hybrid'
  );

  // 3. StampBook 永続化・既存図鑑キー非干渉・破損耐性・書込不可時のセッション保持
  assert.notEqual(STAMP_STORAGE_KEY, STORAGE_KEY);
  const store = new Map();
  let failWrites = false;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        if (failWrites) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        store.set(k, String(v));
      },
      removeItem: (k) => store.delete(k),
    },
  };

  store.set(STORAGE_KEY, JSON.stringify([{ id: 'keep_me' }]));
  store.set(
    STAMP_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      stamps: {
        dendrite: { firstCollectedAt: '2026-12-28T00:00:00Z', count: 2 },
        unknown_id: { firstCollectedAt: '2026-12-28T00:00:00Z', count: 9 },
        plate: { firstCollectedAt: '2026-12-28T00:00:00Z', count: -1 },
      },
    })
  );

  const book = new StampBook();
  assert.equal(book.getCollectedCount(), 1);
  assert.equal(book.getRecord('dendrite').count, 2);

  const repeatRes = book.record('dendrite');
  assert.equal(repeatRes.isFirstTime, false);
  assert.equal(repeatRes.record.count, 3);

  const firstRes = book.record('plate');
  assert.equal(firstRes.isFirstTime, true);
  assert.equal(firstRes.totalCollected, 2);

  // 既存図鑑キーが一切書き換わっていないこと
  assert.equal(store.get(STORAGE_KEY), JSON.stringify([{ id: 'keep_me' }]));

  // 書込不可（容量不足等）になってもセッション内のスタンプが消えないこと
  failWrites = true;
  const offline1 = book.record('fern');
  assert.equal(offline1.ok, true);
  assert.equal(offline1.persisted, false);
  assert.equal(book.getCollectedCount(), 3);
  const offline2 = book.record('cold-plate');
  assert.equal(offline2.ok, true);
  assert.equal(Boolean(book.getRecord('fern')), true);
  assert.equal(Boolean(book.getRecord('cold-plate')), true);
  assert.equal(book.getCollectedCount(), 4);

  // 4. HTML / CSS / main.js 連携の検証
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  assert.match(html, /<button[\s\S]*?id="crystal-name-badge"[\s\S]*?aria-controls="stage-trivia-card"/);
  assert.match(html, /id="stage-trivia-card"[\s\S]*?hidden/);
  assert.match(html, /id="stamp-section"[\s\S]*?観測スタンプ帳/);
  assert.match(css, /body\.focus-mode\s+\.stamp-section/);
  assert.match(css, /body\.focus-mode\s+\.stage-trivia-card\s*\{[^}]*position:\s*absolute;/s);
  assert.match(
    css,
    /@media\s*\(max-width:\s*860px\)[\s\S]*?\.stamp-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s
  );
  assert.match(
    mainJs,
    /e\.key === 'Escape'[\s\S]*?if \(this\.isStageTriviaOpen\)[\s\S]*?this\.closeStageTrivia\(\)/
  );
  assert.match(
    mainJs,
    /growFromStamp\(stampId\)[\s\S]*?autoDriftMode:\s*'off'/
  );
  assert.match(mainJs, /this\.recordCurrentCrystalStamp\(\);/);
  assert.match(mainJs, /if\s*\(res\.isFirstTime\s*&&\s*!this\.isUndoToastVisible\)/);
});

test('#39 bug-audit修正の再発防止（CSS変数・一期一会名・タッチ縦スクロール・書き出し中ガード・0%進捗・図鑑null耐性・傾き境界）', async () => {
  const { getStampById } = await import('../src/stamps.js');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  // 1. style.css に未定義の CSS カスタムプロパティ参照がないこと
  const definedVars = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
  const usedVars = new Set([...css.matchAll(/var\((--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  const undefinedVars = [...usedVars].filter((v) => !definedVars.has(v));
  assert.deepEqual(undefinedVars, []);

  // 2. scheduleLoop の条件変化で activePresetId === 'random' を 'custom' へ上書きしないこと
  assert.match(
    mainJs,
    /this\.activePresetId !== 'custom'\s*&&\s*this\.activePresetId !== 'random'/
  );

  // 3. スマホ通常画面のタッチ縦スクロールでドラッグ誤判定しないガードがあること
  assert.match(mainJs, /touchScrollThresholdPx:\s*\d+/);
  assert.match(
    mainJs,
    /e\.pointerType === 'touch' && !this\.isFocusMode[\s\S]*?touchScrollThresholdPx[\s\S]*?Math\.abs\(totalX\) < Math\.abs\(totalY\)/
  );

  // 4. scheduleLoop が isExporting と document.hidden をガードすること
  assert.match(
    mainJs,
    /scheduleLoop\(\)\s*\{\s*if\s*\(this\.rafId !== null \|\| this\.isExporting \|\| document\.hidden \|\| !this\.needsAnimationLoop\(\)\)/
  );

  // 5. step 0 で getProgress() が正確に 0 を返し、1ステップ後は 0 より大きいこと
  const sim = new SnowCrystalSimulation();
  assert.equal(sim.getProgress(), 0);
  sim.step(1);
  assert.ok(sim.getProgress() > 0 && sim.getProgress() < 1);
  sim.reset({ temperature: -14.5, humidity: 76, seed: 2025 });
  assert.equal(sim.getProgress(), 0);

  // 6. スタンプのヒント文言が実際の判定条件と矛盾しないこと
  const plateStamp = getStampById('plate');
  const dendriteStamp = getStampById('dendrite');
  assert.match(plateStamp.hint, /−10〜−20℃/);
  assert.match(dendriteStamp.hint, /羊歯状/);

  // 7. CrystalGallery が null・空文字・boolean を 0 扱いせず既定値へフォールバックし、壊れた履歴を除外すること
  const prevWindow = globalThis.window;
  const mock = createStorageMock();
  globalThis.window = { localStorage: mock.localStorage };
  try {
    const corruptPayload = [
      {
        id: 'corrupt-1',
        name: 'テスト破損',
        temperature: null,
        humidity: '',
        initialTemperature: false,
        initialHumidity: '   ',
        seed: null,
        stepCount: '',
        conditionHistory: [
          { step: null, temperature: null, humidity: null },
          { step: '', temperature: -10, humidity: 60 },
          { step: 12, temperature: -14.5, humidity: 78 },
        ],
      },
    ];
    mock.localStorage.setItem(STORAGE_KEY, JSON.stringify(corruptPayload));
    const gallery = new CrystalGallery();
    const [loaded] = gallery.getAll();
    assert.equal(loaded.id, 'corrupt-1');
    assert.equal(loaded.temperature, -15);
    assert.equal(loaded.humidity, 84);
    assert.equal(loaded.initialTemperature, -15);
    assert.equal(loaded.initialHumidity, 84);
    assert.equal(loaded.seed, 15084);
    assert.equal(loaded.stepCount, 0);
    assert.deepEqual(loaded.conditionHistory, [{ step: 12, temperature: -14.5, humidity: 78 }]);
  } finally {
    globalThis.window = prevWindow;
  }

  // 8. 傾き連動タイムアウトが画面非表示で一時停止・復帰再開され、beta 差分が ±180° 折り返し正規化されること
  assert.match(mainJs, /document\.hidden\)[\s\S]*?this\.clearTiltTimeout\(\);/);
  assert.match(mainJs, /if\s*\(this\.isTiltEnabled && !this\.tiltReceived\)\s*\{\s*this\.scheduleTiltTimeout\(\);/);
  assert.match(mainJs, /function normalizeAngleDeltaDeg\(delta\)/);
  assert.match(mainJs, /normalizeAngleDeltaDeg\(beta - this\.tiltOrigin\.beta\)/);
});

test('#40 3D立体プレビュー（2D/3D切替・クォータニオン回転・テクスチャキャッシュ・非対応フォールバック・PNG/図鑑連携）が機能する', async () => {
  const {
    DEFAULT_3D_POSE,
    quatNormalize,
    quatMultiply,
    quatFromAxisAngle,
    quatFromEuler,
    quatToMat3,
    mat3Transpose,
    computeCrystal3DProfile,
    computeSafeExportSize,
    isWebGLSupported,
    SnowCrystalRenderer3D,
  } = await import('../src/renderer3d.js');

  // 1. クォータニオン＆3×3回転行列の直交性・異常値耐性
  assert.deepEqual(quatNormalize([0, 0, 0, 0]), [0, 0, 0, 1]);
  assert.deepEqual(quatNormalize([NaN, Infinity, -Infinity, NaN]), [0, 0, 0, 1]);

  const qBase = quatFromEuler(DEFAULT_3D_POSE.rotX, DEFAULT_3D_POSE.rotY, DEFAULT_3D_POSE.rotZ);
  const qSpin = quatMultiply(quatFromAxisAngle(0, 1, 0, Math.PI * 0.75), qBase);
  const rot = quatToMat3(qSpin);
  const inv = mat3Transpose(rot);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let dot = 0;
      for (let k = 0; k < 3; k++) {
        dot += rot[k * 3 + r] * inv[c * 3 + k];
      }
      const expected = r === c ? 1 : 0;
      assert.ok(
        Math.abs(dot - expected) < 1e-5,
        `回転行列とその転置の積が単位行列になること (${r},${c}: ${dot})`
      );
    }
  }

  // 2. 高精細PNG書き出しサイズのGPU上限クランプ
  assert.equal(
    computeSafeExportSize(1400, {
      maxTextureSize: 4096,
      maxViewportDim: 4096,
      maxRenderbufferSize: 4096,
    }),
    1400
  );
  assert.equal(
    computeSafeExportSize(1400, {
      maxTextureSize: 1024,
      maxViewportDim: 2048,
      maxRenderbufferSize: 2048,
    }),
    1024
  );
  assert.equal(computeSafeExportSize(NaN, { maxTextureSize: 128 }), 256);

  // 2b. 結晶タイプに応じた3D厚み・テラスプロファイル（六角板・複層星板 > 細星・扇状 > 樹枝 > 羊歯）
  const plateProf = computeCrystal3DProfile(-2.5, 36);
  const coldPlateProf = computeCrystal3DProfile(-22.5, 60);
  const needleProf = computeCrystal3DProfile(-7.5, 76);
  const dendriteProf = computeCrystal3DProfile(-14.5, 76);
  const fernProf = computeCrystal3DProfile(-16.0, 96);
  const fallbackProf = computeCrystal3DProfile(NaN, Infinity);
  assert.ok(plateProf.halfThick > coldPlateProf.halfThick, '六角板は複層星板以上に厚いこと');
  assert.ok(coldPlateProf.halfThick > dendriteProf.halfThick, '複層星板は樹枝状より厚いこと');
  assert.ok(needleProf.halfThick > dendriteProf.halfThick, '細星は同湿度の樹枝状より芯が厚いこと');
  assert.ok(dendriteProf.halfThick > fernProf.halfThick, '樹枝状は羊歯状より厚いこと');
  assert.ok(plateProf.terraceStrength > fernProf.terraceStrength, '六角板は底面テラス段差がより強いこと');
  assert.ok(
    fallbackProf.halfThick >= 0.025 && fallbackProf.halfThick <= 0.055 && fallbackProf.bevelK >= 0.003,
    '異常値入力でも安全な既定プロファイルに収まること'
  );

  // 3. 3Dレンダラーの姿勢操作・リセット・非ブラウザ環境での安全な非対応判定
  assert.equal(isWebGLSupported(), false);
  const r3d = new SnowCrystalRenderer3D();
  const initialPose = r3d.getPose();
  r3d.applyScreenDrag(80, -45);
  const draggedPose = r3d.getPose();
  assert.notDeepEqual(draggedPose.quat, initialPose.quat);
  assert.ok(Math.abs(draggedPose.lightElevation) <= 0.55 + 1e-9);
  r3d.resetPose();
  assert.deepEqual(r3d.getPose().quat, initialPose.quat);
  assert.equal(r3d.getPose().lightAzimuth, DEFAULT_3D_POSE.lightAzimuth);

  // 4. 2DレンダラーのGPU向け1/12格子テクスチャ生成・キャッシュ・再生成クリア・フォールバック委譲
  withMockCanvasDocument(() => {
    const sim = new SnowCrystalSimulation(48);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 4040 });
    sim.step(60);

    const canvas = globalThis.document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 160;
    const renderer = new SnowCrystalRenderer(canvas, 140);
    const tex1 = renderer.buildHexTextureData(sim);
    const tex1Cached = renderer.buildHexTextureData(sim);
    assert.equal(tex1.version, tex1Cached.version, '同一状態では1/12格子データをキャッシュ再利用すること');
    assert.equal(tex1.temperature, -14.5);
    assert.equal(tex1.humidity, 76);
    assert.equal(tex1Cached.temperature, -14.5);
    assert.equal(tex1Cached.humidity, 76);
    assert.equal(renderer.bufferSlots.size, 0, 'GPU向けデータ生成だけでCPU作業メモリを確保しないこと');

    let nonZeroFrozen = 0;
    for (let i = 3; i < tex1.data.length; i += 4) {
      if (tex1.data[i] === 255) nonZeroFrozen++;
    }
    assert.equal(nonZeroFrozen, sim.frozenCellCount, '育った結晶の氷セルが1/12格子データへ過不足なく格納されること');
    assert.ok(nonZeroFrozen > 10, `育った結晶の氷セルが1/12格子データに格納されること (${nonZeroFrozen}cells)`);

    sim.step(20);
    const tex2 = renderer.buildHexTextureData(sim);
    assert.equal(tex2.version, tex1.version + 1, '成長後は1/12格子データのversionが更新されること');

    sim.reset({ temperature: -14.5, humidity: 76, seed: 4041 });
    const texReset = renderer.buildHexTextureData(sim);
    let resetFrozen = 0;
    for (let i = 3; i < texReset.data.length; i += 4) {
      if (texReset.data[i] === 255) resetFrozen++;
    }
    assert.ok(resetFrozen < nonZeroFrozen, '再生成時に前回結晶の残像が1/12格子データに残らないこと');

    // renderOverride が true なら委譲、false なら2D描画へ安全フォールバックすること
    let overrideCalls = 0;
    renderer.setRenderOverride(() => {
      overrideCalls++;
      return true;
    });
    renderer.render(sim);
    assert.equal(overrideCalls, 1);

    renderer.setRenderOverride(() => {
      overrideCalls++;
      return false;
    });
    renderer.render(sim);
    assert.equal(overrideCalls, 2);
  });

  // 5. HTML / CSS / main.js / renderer3d.js のUI・スマホ1行保護・フォールバック・書き出し契約
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const renderer3dJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer3d.js'), 'utf8');

  assert.match(html, /class="canvas-frame"[\s\S]*?id="btn-toggle-3d"[^>]*class="canvas-3d-btn"[\s\S]*?3D立体/);
  assert.match(css, /\.canvas-3d-btn\s*\{[^}]*bottom:\s*10px;[^}]*left:\s*10px;/s);
  assert.match(css, /body\.focus-mode\s+\.canvas-expand-btn,\s*\nbody\.focus-mode\s+\.canvas-3d-btn\s*\{[^}]*display:\s*none;/s);
  assert.match(html, /id="focus-btn-3d"/);
  assert.match(html, /id="light-bar-hint"/);
  assert.match(css, /#crystal-canvas\.is-3d\s*\{[^}]*touch-action:\s*none;/s);
  assert.match(css, /body\.focus-mode\s+\.focus-dock\s*\{[^}]*width:\s*max-content;/s);
  assert.match(mainJs, /toggle3DMode\(\)/);
  assert.match(mainJs, /fallbackTo2D\(/);
  assert.match(mainJs, /this\.setExportControlsDisabled\(true\);/);
  assert.match(mainJs, /this\.els\.toggle3DBtn\.disabled\s*=\s*disabled;/);
  assert.match(mainJs, /this\.renderer3d\.captureThumbnail\(/);
  assert.match(mainJs, /this\.renderer3d\.exportHighResPngBlob\(/);
  assert.match(renderer3dJs, /webglcontextlost/);
  assert.match(renderer3dJs, /webglcontextrestored/);
  assert.match(renderer3dJs, /UNPACK_FLIP_Y_WEBGL/);
  assert.match(renderer3dJs, /float sMax\(/);
  assert.match(renderer3dJs, /smoothSignZ/);
  assert.match(renderer3dJs, /smoothstep\(0\.04,\s*0\.26,\s*NoV\)/);
  assert.match(renderer3dJs, /uniform float uHalfThick;/);
  assert.match(renderer3dJs, /float evalReliefShadow\(/);
  assert.match(renderer3dJs, /vec3 backP = hitP \+ lRefract \* travelDist;/);
  assert.doesNotMatch(renderer3dJs, /if\s*\(hitHalfH\s*<\s*0\.001\)/);
});

test('#41 UI/UX改善（スマホヒント折り返し・無効状態・タップ領域・豆知識外閉じ・空状態保存・角度戻し・鑑賞バー目印・ヘッダー早道）', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  // S1: スマホヒント文折り返し＆無効チップの見た目
  assert.match(css, /\.light-chip:hover:not\(:disabled\)/);
  assert.match(css, /\.light-chip:disabled\s*\{[^}]*opacity:/s);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.light-bar-hint\s*\{[^}]*white-space:\s*normal;/s);

  // S2: 小ボタンのタップ領域拡大＆豆知識カードの外側タップ閉じ
  assert.match(css, /\.crystal-name-badge\s*\{[^}]*min-height:\s*32px;/s);
  assert.match(css, /\.stage-trivia-close\s*\{[^}]*width:\s*36px;\s*height:\s*36px;/s);
  assert.match(css, /\.auto-drift-status\s*\{[^}]*min-height:\s*32px;/s);
  assert.match(css, /\.stamp-grow-btn\s*\{[^}]*min-height:\s*42px;/s);
  assert.match(
    mainJs,
    /document\.addEventListener\('pointerdown'[\s\S]*?isStageTriviaOpen[\s\S]*?closeStageTrivia\(\)/
  );

  // S3: ミニ図鑑0件の空状態から直接保存できるボタン
  assert.match(html, /id="gallery-empty"[\s\S]*?id="btn-empty-save"/);
  assert.match(mainJs, /this\.els\.emptySaveBtn\.addEventListener\('click',\s*\(\)\s*=>\s*this\.saveToGallery\(\)\)/);

  // M1: 角度を動かしたときだけ出る「角度を戻す」ワンタップボタン
  assert.match(html, /id="btn-reset-pose"[\s\S]*?hidden[\s\S]*?角度を戻す/);
  assert.match(mainJs, /isPoseModified\(\)/);
  assert.match(mainJs, /updateResetPoseButton\(\)/);

  // M2: スマホ鑑賞バーの横スクロール目印＆ヘッダー右端のスタンプ／図鑑ジャンプチップ
  assert.match(html, /id="light-bar-scroll"[\s\S]*?id="light-bar-actions"/);
  assert.match(css, /\.light-bar-scroll\.is-scrollable-right::after/);
  assert.match(mainJs, /updateLightScrollCue\(\)/);
  assert.match(html, /class="header-nav"[\s\S]*?id="btn-jump-stamps"[\s\S]*?id="btn-jump-gallery"/);
  assert.match(html, /id="gallery-section"/);
  const collectionUiJs = fs.readFileSync(path.join(ROOT_DIR, 'src/collection-ui.js'), 'utf8');
  assert.match(collectionUiJs, /els\.headerStampCount\.textContent/);
  assert.match(collectionUiJs, /els\.headerGalleryCount\.textContent/);
});

test('#42 ボタン全面整理（R1〜R6：ラベル統一・操作3ボタン＋保存メニュー・見え方3チップ・折りたたみ2段・全画面1段バー・3段階階層とアイコン）', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');

  // R1: 紛らわしいラベル統一（連続おまかせ・一期一会（1粒）・全画面・成長コース）
  assert.match(html, /id="btn-slideshow"[\s\S]*?light-chip-slideshow[\s\S]*?連続おまかせ/);
  assert.match(html, /id="focus-btn-slideshow"[\s\S]*?btn-slideshow-toggle[\s\S]*?連続再生[\s\S]*?toggle-dot/);
  assert.match(css, /\.btn-inline-action\s*\{[^}]*border-radius:\s*10px;/s);
  assert.match(css, /\.light-chip-slideshow\.is-active[\s\S]*?var\(--status-complete\)/);
  assert.match(html, /id="btn-focus-mode"[^>]*class="canvas-expand-btn"[\s\S]*?全画面/);
  assert.match(html, /成長コース（雲の旅）/);

  // R2: 操作バー3ボタン化＋保存ポップオーバーメニュー＆全画面ボタンのキャンバス隅配置
  assert.match(html, /class="canvas-frame"[\s\S]*?id="btn-focus-mode"/);
  assert.match(html, /id="btn-save-menu"[^>]*aria-haspopup="menu"[^>]*aria-controls="save-popover"/);
  assert.match(html, /id="save-popover"[^>]*role="menu"[^>]*hidden[\s\S]*?id="btn-save-gallery"[\s\S]*?id="btn-export-png"/);
  assert.match(mainJs, /toggleSaveMenu\('main'\)/);
  assert.match(mainJs, /closeSaveMenus\(\)/);
  assert.match(css, /body:not\(\.focus-mode\)\s+\.action-bar\s*\{[^}]*grid-template-columns:/s);

  // R3: 2D/3D切替はプレビュー左下へ配置、プレビュー下バーは連続おまかせを左端に3チップ厳選（自動回転・サウンド）
  const lightBarSection = html.slice(
    html.indexOf('id="light-bar-actions"'),
    html.indexOf('id="light-bar-hint"')
  );
  assert.equal(lightBarSection.includes('id="btn-toggle-3d"'), false);
  assert.match(lightBarSection, /id="btn-slideshow"[\s\S]*?連続おまかせ[\s\S]*?id="btn-auto-spin"[\s\S]*?自動回転[\s\S]*?id="btn-sound"/);
  assert.equal(lightBarSection.includes('id="btn-tilt-sensor"'), false);
  assert.equal(html.includes('きらめき回転'), false);
  assert.equal(mainJs.includes('きらめき回転'), false);
  assert.match(html, /id="panel-advanced"[\s\S]*?id="tilt-setting-row"[\s\S]*?id="btn-tilt-sensor"/);

  // R4 (案A): 右パネル折りたたみ2段＋現在値サマリー同期
  assert.match(html, /id="panel-presets"[\s\S]*?id="preset-drawer-summary"[\s\S]*?id="preset-list"[\s\S]*?id="auto-drift-group"/);
  assert.match(html, /id="panel-advanced"[\s\S]*?id="advanced-drawer-summary"[\s\S]*?data-speed="normal"[\s\S]*?id="theme-group"[\s\S]*?id="slider-temp"/);
  assert.match(mainJs, /updateDrawerSummaries\(\)/);

  // R5: 全画面モード1段バー化（light-bar非表示＋focus-dockに3D・おまかせ・保存メニュー統合）
  assert.match(css, /body\.focus-mode\s+\.light-bar\s*\{[^}]*display:\s*none;/s);
  assert.match(html, /class="focus-dock"[\s\S]*?id="focus-btn-play"[\s\S]*?id="focus-btn-reset"[\s\S]*?id="focus-btn-3d"[\s\S]*?id="focus-btn-slideshow"[\s\S]*?id="focus-btn-save-menu"[\s\S]*?id="focus-btn-exit"/);
  assert.match(html, /id="focus-save-popover"[^>]*role="menu"[^>]*hidden[\s\S]*?id="focus-btn-save"[\s\S]*?id="focus-btn-png"/);
  assert.match(mainJs, /syncToggleButton\(this\.els\.focus3DBtn,\s*this\.is3DMode\)/);
  assert.match(mainJs, /syncToggleButton\(this\.els\.focusSlideshowBtn,\s*this\.isSlideshowActive\)/);

  // R6: 3段階階層とアイコン・動的再生アイコン更新
  assert.match(css, /\.btn-chip-toggle\.is-active/);
  assert.match(css, /\.canvas-expand-btn/);
  assert.match(mainJs, /setPlayButtonState\(/);
  assert.match(mainJs, /setButtonLabel\(/);
});

test('#43 第2回隠れバグ監査修正（[hidden]適用・全画面保存メニュー中央配置・3Dフォールバック再描画・スタンプ保存失敗通知・再現中固定解除・書き出し中ガード・文言統一・ランダム移動起点・ハローpow(0)回避）', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const renderer3dJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer3d.js'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');

  // #1: [hidden] が .light-chip や .gallery-grid の display 指定に負けないこと
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);

  // #2: 全画面ドックの保存メニューが中央基準かつ画面幅内に収まること
  assert.match(
    css,
    /body\.focus-mode\s+\.focus-dock\s+\.save-menu-wrap\s*\{[^}]*position:\s*static;/s
  );
  assert.match(
    css,
    /body\.focus-mode\s+\.focus-dock\s+\.save-popover\s*\{[^}]*left:\s*50%;[^}]*right:\s*auto;[^}]*transform:\s*translateX\(-50%\);[^}]*max-width:\s*calc\(100vw\s*-\s*24px\);/s
  );

  // #3: 3Dサムネイル取得失敗時に2Dへフォールバック＆再描画してからキャプチャすること
  assert.match(
    mainJs,
    /thumbnail\s*=\s*this\.renderer3d\.captureThumbnail\(surface,\s*this\.renderer\.theme\);[\s\S]*?if\s*\(!thumbnail\)\s*\{[\s\S]*?this\.fallbackTo2D\(\);[\s\S]*?this\.renderer\.render\(this\.sim\);/
  );

  // #4: スタンプ保存失敗（!res.persisted）時にユーザーへ警告通知すること
  assert.match(mainJs, /this\.hasWarnedStampStorage/);
  assert.match(mainJs, /if\s*\(res\.persisted\)\s*\{[\s\S]*?ブラウザへ保存できませんでした/);

  // #5: 図鑑再現中に成長コース「固定（off）」を選んだら replayQueue が解除されて条件が変わらないこと
  const replaySim = new SnowCrystalSimulation();
  replaySim.reset({
    temperature: -4.0,
    humidity: 42,
    seed: 7777,
    conditionHistory: [
      { step: 10, temperature: -15.5, humidity: 90 },
      { step: 30, temperature: -6.0, humidity: 55 },
    ],
  });
  assert.equal(replaySim.replayQueue.length, 2);
  replaySim.setAutoDriftMode('off');
  assert.equal(replaySim.replayQueue.length, 0);
  assert.equal(replaySim.replayIndex, 0);
  for (let i = 0; i < 40; i += 1) {
    replaySim.step();
  }
  assert.equal(replaySim.temperature, -4.0);
  assert.equal(replaySim.humidity, 42);

  // #6: PNG書き出し中に resizeCanvas / setFocusMode が描画割り込みしないこと
  assert.match(mainJs, /resizeCanvas\(\)\s*\{\s*if\s*\(this\.isExporting\)\s*return;/);
  assert.match(
    mainJs,
    /setFocusMode\(enabled\)\s*\{\s*if\s*\(this\.isExporting\)\s*return;[\s\S]*?requestAnimationFrame\(\(\)\s*=>\s*\{\s*if\s*\(this\.isExporting\)\s*return;/
  );

  // #7: スタンプ帳ヒントと README.md が新UIラベルに統一されていること
  for (const courseId of ['plate-to-dendrite', 'dendrite-to-plate', 'cloud-descent']) {
    const stamp = STAMP_CATALOG.find((s) => s.id === courseId);
    assert.ok(stamp, `stamp ${courseId} exists`);
    assert.equal(stamp.hint.includes('成長中の自動変化'), false);
    assert.match(stamp.hint, /結晶を選ぶ・成長コース/);
  }
  assert.equal(readme.includes('成長中の自動変化'), false);
  assert.equal(readme.includes('鑑賞モード'), false);
  assert.equal(readme.includes('自動鑑賞'), false);
  assert.match(readme, /全画面モード/);
  assert.match(readme, /連続おまかせ/);
  assert.match(readme, /成長コース（雲の旅）/);

  // #8: 完了後のランダム移動が初期位置ではなく現在位置（this.sim.temperature / humidity）から始まること
  assert.match(
    mainJs,
    /if\s*\(mode\.id\s*===\s*'wander'\)\s*\{[\s\S]*?const base\s*=\s*this\.pendingConditions\s*\|\|\s*\{\s*temperature:\s*this\.sim\.temperature,\s*humidity:\s*this\.sim\.humidity,\s*\};/
  );

  // #9: 3D背景ハロー計算で pow(0.0, 2.2) が発生しないこと
  assert.equal(renderer3dJs.includes('pow(max(0.0, 1.0 - dist * 0.85), 2.2)'), false);
  assert.match(renderer3dJs, /float haloBase\s*=\s*1\.0\s*-\s*dist\s*\*\s*0\.85;\s*if\s*\(haloBase\s*>\s*0\.0\)/);
});

test('#44 スタンプ用SVGアイコン生成モジュールが全10種と未知IDを安全に描画できる', () => {
  const createMockDoc = () => ({
    createElementNS(ns, tag) {
      return {
        ns,
        tag,
        attrs: {},
        children: [],
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        },
      };
    },
  });

  const mockDoc = createMockDoc();
  for (const stamp of STAMP_CATALOG) {
    const svg = createStampIconSvg(stamp.id, mockDoc);
    assert.equal(svg.tag, 'svg', `${stamp.id} は svg 要素を返すこと`);
    assert.equal(svg.attrs.viewBox, '0 0 36 36');
    assert.equal(svg.attrs.class, 'stamp-icon');
    assert.ok(svg.children.length > 0, `${stamp.id} に幾何学図形が描画されること`);
  }

  const fallbackSvg = createStampIconSvg('unknown-stamp-id', mockDoc);
  assert.equal(fallbackSvg.tag, 'svg');
  assert.ok(fallbackSvg.children.length > 0);
});

test('#45 collection-ui.jsがスタンプ帳・豆知識・図鑑カードを安全に描画し操作イベントを正しく繋ぐ', () => {
  const createEl = (tag) => {
    const classes = new Set();
    const listeners = {};
    return {
      tag,
      className: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      dataset: {},
      attrs: {},
      children: [],
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        has: (c) => classes.has(c),
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        listeners[type] = fn;
      },
      click(evt = { stopPropagation() {} }) {
        if (listeners.click) listeners.click(evt);
      },
    };
  };
  const mockDoc = {
    createElement: (tag) => createEl(tag),
    createElementNS: (_ns, tag) => createEl(tag),
  };

  // 1. 図鑑カード：安全なサムネイルのみ<img>生成＆復元・削除ハンドラ呼び出し
  let restored = null;
  let deleted = null;
  let stopped = false;
  const safeCard = createGalleryCardElement(
    {
      id: 'g1',
      name: '樹枝状',
      temperature: -15,
      humidity: 84,
      wasModifiedMidGrowth: true,
      thumbnail: 'data:image/jpeg;base64,AAAA',
    },
    {
      onRestore: (item) => (restored = item.id),
      onDelete: (item) => (deleted = item.id),
    },
    mockDoc
  );
  const [loadBtn, delBtn] = safeCard.children;
  assert.equal(loadBtn.children[0].children.length, 1);
  assert.equal(loadBtn.children[0].children[0].tag, 'img');
  assert.equal(loadBtn.children[1].children[1].textContent, '-15.0℃ / 84% · 途中変化あり');
  loadBtn.click();
  delBtn.click({ stopPropagation: () => (stopped = true) });
  assert.equal(restored, 'g1');
  assert.equal(deleted, 'g1');
  assert.equal(stopped, true);

  const unsafeCard = createGalleryCardElement(
    {
      id: 'g2',
      name: 'テスト',
      temperature: -5,
      humidity: 60,
      wasModifiedMidGrowth: false,
      thumbnail: 'data:image/svg+xml,<svg onload=alert(1)>',
    },
    { onRestore() {}, onDelete() {} },
    mockDoc
  );
  assert.equal(unsafeCard.children[0].children[0].children.length, 0);

  // 2. 図鑑一覧：空状態と件数更新
  const galleryEls = {
    galleryCount: createEl('span'),
    headerGalleryCount: createEl('span'),
    galleryGrid: createEl('div'),
    galleryEmpty: createEl('div'),
  };
  renderGalleryView(galleryEls, [], { onRestore() {}, onDelete() {} }, mockDoc);
  assert.equal(galleryEls.galleryCount.textContent, '0 / 24');
  assert.equal(galleryEls.headerGalleryCount.textContent, '0');
  assert.equal(galleryEls.galleryEmpty.hidden, false);
  assert.equal(galleryEls.galleryGrid.hidden, true);

  // 3. スタンプ帳と豆知識の描画
  const mockStorage = createStorageMock();
  globalThis.window = { localStorage: mockStorage.localStorage };
  const book = new StampBook();
  book.record('dendrite');
  book.record('dendrite');

  const stampEls = {
    stampGrid: createEl('div'),
    stampCount: createEl('span'),
    headerStampCount: createEl('span'),
    stampDetailName: createEl('h3'),
    stampDetailStatus: createEl('span'),
    stampDetailCond: createEl('p'),
    stampDetailTrivia: createEl('p'),
    stampDetailHint: createEl('p'),
    stampGrowBtn: createEl('button'),
    stageTriviaTitle: createEl('h3'),
    stageTriviaStatus: createEl('span'),
    stageTriviaBody: createEl('p'),
    stageTriviaCond: createEl('p'),
  };
  let selectedId = null;
  renderStampBookView(stampEls, book, 'dendrite', (id) => (selectedId = id), mockDoc);
  assert.equal(stampEls.stampGrid.children.length, STAMP_CATALOG.length);
  assert.equal(stampEls.stampCount.textContent, `1 / ${STAMP_CATALOG.length}`);
  assert.equal(stampEls.headerStampCount.textContent, `1/${STAMP_CATALOG.length}`);
  assert.equal(stampEls.stampDetailStatus.textContent, '観測済み · 2回');
  assert.equal(stampEls.stampGrowBtn.textContent, 'もう一度育てる');
  stampEls.stampGrid.children[1].click();
  assert.equal(selectedId, STAMP_CATALOG[1].id);

  renderStageTriviaView(stampEls, STAMP_CATALOG[0], 2);
  assert.equal(stampEls.stageTriviaTitle.textContent, STAMP_CATALOG[0].name);
  assert.equal(stampEls.stageTriviaStatus.textContent, '観測済み · 2回');
});

test('#46 静かな氷のサウンド（初期OFF・音量サニタイズ・チャイム間隔＆完成和音・非同期競合＆裏タブ復帰・UI接続）が機能する', async () => {
  const {
    IceSoundEngine,
    SOUND_STORAGE_KEY,
    DEFAULT_VOLUME,
    MIN_VOLUME,
    MAX_VOLUME,
    sanitizeSoundVolume,
    computeCrystalChimeFreq,
  } = await import('../src/sound.js');

  // 1. 音量サニタイズ（下限5%・上限100%・異常値は45%へ補正）
  assert.equal(sanitizeSoundVolume(0), MIN_VOLUME);
  assert.equal(sanitizeSoundVolume(-20), MIN_VOLUME);
  assert.equal(sanitizeSoundVolume(150), MAX_VOLUME);
  assert.equal(sanitizeSoundVolume(62.6), 63);
  assert.equal(sanitizeSoundVolume(NaN), DEFAULT_VOLUME);
  assert.equal(sanitizeSoundVolume(''), DEFAULT_VOLUME);
  assert.equal(sanitizeSoundVolume(null), DEFAULT_VOLUME);
  assert.equal(sanitizeSoundVolume(true), DEFAULT_VOLUME);

  // 2. 気温・水蒸気による音程マッピング（低温ほど高音寄り・有限値）
  const warmFreq = computeCrystalChimeFreq(-2.5, 36, 0);
  const coldFreq = computeCrystalChimeFreq(-22.5, 60, 0);
  assert.ok(Number.isFinite(warmFreq) && Number.isFinite(coldFreq));
  assert.ok(coldFreq > warmFreq, `coldFreq(${coldFreq}) should be higher than warmFreq(${warmFreq})`);

  // 3. Web Audio モック生成ヘルパー
  function createMockAudioContext({ blockResume = false, deferredResume = null } = {}) {
    const startedOscillators = [];
    const createParam = (initial = 0) => ({
      value: initial,
      cancelScheduledValues() {},
      setValueAtTime(v) {
        this.value = v;
      },
      linearRampToValueAtTime(v) {
        this.value = v;
      },
      exponentialRampToValueAtTime(v) {
        this.value = v;
      },
    });
    const ctx = {
      state: 'suspended',
      currentTime: 1.0,
      sampleRate: 44100,
      destination: {},
      suspendCalls: 0,
      resumeCalls: 0,
      startedOscillators,
      createGain() {
        return {
          gain: createParam(1),
          connect() {},
          disconnect() {},
        };
      },
      createOscillator() {
        const osc = {
          type: 'sine',
          frequency: createParam(440),
          onended: null,
          connect() {},
          start(t) {
            startedOscillators.push({ freq: this.frequency.value, startTime: t ?? 0 });
          },
          stop() {},
        };
        return osc;
      },
      createBuffer(channels, length) {
        const buf = new Float32Array(length);
        return {
          getChannelData() {
            return buf;
          },
        };
      },
      createBufferSource() {
        return {
          buffer: null,
          loop: false,
          connect() {},
          start() {},
        };
      },
      createBiquadFilter() {
        return {
          type: 'bandpass',
          frequency: createParam(500),
          Q: createParam(1),
          connect() {},
        };
      },
      resume() {
        ctx.resumeCalls += 1;
        if (deferredResume) {
          return deferredResume.promise.then(() => {
            if (!ctx._blockResume) ctx.state = 'running';
          });
        }
        if (ctx._blockResume) {
          return Promise.resolve();
        }
        ctx.state = 'running';
        return Promise.resolve();
      },
      suspend() {
        ctx.suspendCalls += 1;
        ctx.state = 'suspended';
        return Promise.resolve();
      },
      _blockResume: blockResume,
    };
    return ctx;
  }

  // 4. 初期OFF・破損JSON耐性・音量のみ保存（既存図鑑/スタンプキーへ非干渉）
  const mockStorage = createStorageMock();
  mockStorage.localStorage.setItem(SOUND_STORAGE_KEY, '{broken json');
  let mockNow = 1000;
  let createdCtx = null;
  const engine = new IceSoundEngine({
    storage: mockStorage.localStorage,
    audioContextFactory: () => {
      createdCtx = createMockAudioContext();
      return createdCtx;
    },
    now: () => mockNow,
  });
  assert.equal(engine.isEnabled, false);
  assert.equal(engine.volume, DEFAULT_VOLUME);
  assert.equal(engine.setVolume(72), 72);

  // 新インスタンスでも音量は引き継がれ、ON/OFFは必ずOFF開始
  const engineReloaded = new IceSoundEngine({
    storage: mockStorage.localStorage,
    audioContextFactory: () => {
      createdCtx = createMockAudioContext();
      return createdCtx;
    },
    now: () => mockNow,
  });
  assert.equal(engineReloaded.isEnabled, false);
  assert.equal(engineReloaded.volume, 72);

  // 5. enable()・成長チャイムの時間間隔制御・完成和音（通常3音 vs 新スタンプ4音）
  const enabledRes = await engineReloaded.enable();
  assert.equal(enabledRes.ok, true);
  assert.equal(engineReloaded.isEnabled, true);
  assert.equal(createdCtx.state, 'running');

  // ON直後はクールダウン中で成長チャイムが連打されない
  assert.equal(
    engineReloaded.maybePlayGrowthChime({ temperature: -15, humidity: 80, progress: 0.2 }),
    false
  );
  mockNow += 2500;
  assert.equal(
    engineReloaded.maybePlayGrowthChime({ temperature: -15, humidity: 80, progress: 0.4 }),
    true
  );
  // 直後フレーム（fastモード想定）では再度クールダウンで抑止
  mockNow += 16;
  assert.equal(
    engineReloaded.maybePlayGrowthChime({ temperature: -15, humidity: 80, progress: 0.6 }),
    false
  );

  // 完成和音：通常は3音（各2オシレータ=6） / 新スタンプ時は4音（各2オシレータ=8）
  const beforeNormal = createdCtx.startedOscillators.length;
  assert.equal(
    engineReloaded.playCompleteChime({ temperature: -15, humidity: 76, isNewStamp: false }),
    true
  );
  assert.equal(createdCtx.startedOscillators.length - beforeNormal, 6);

  const beforeStamp = createdCtx.startedOscillators.length;
  assert.equal(
    engineReloaded.playCompleteChime({ temperature: -22, humidity: 60, isNewStamp: true }),
    true
  );
  assert.equal(createdCtx.startedOscillators.length - beforeStamp, 8);

  // 6. 裏タブ遷移→モバイル復帰ブロック時のユーザー操作での自動再開
  await engineReloaded.handleVisibilityChange(true);
  assert.equal(createdCtx.state, 'suspended');
  assert.equal(
    engineReloaded.maybePlayGrowthChime({ temperature: -15, humidity: 80, progress: 0.8 }),
    false
  );

  createdCtx._blockResume = true;
  await engineReloaded.handleVisibilityChange(false);
  assert.equal(engineReloaded.isEnabled, true);
  assert.equal(engineReloaded.needsUserGestureResume, true);

  createdCtx._blockResume = false;
  const recovered = await engineReloaded.resumeFromUserGesture();
  assert.equal(recovered, true);
  assert.equal(engineReloaded.needsUserGestureResume, false);
  assert.equal(createdCtx.state, 'running');

  // 7. 非同期resume解決前にdisable()しても意図せず鳴り出さない競合ガード
  let resolveDeferred;
  const deferred = {
    promise: new Promise((resolve) => {
      resolveDeferred = resolve;
    }),
  };
  let raceCtx = null;
  const raceEngine = new IceSoundEngine({
    storage: mockStorage.localStorage,
    audioContextFactory: () => {
      raceCtx = createMockAudioContext({ deferredResume: deferred });
      return raceCtx;
    },
    now: () => mockNow,
  });
  const enablePromise = raceEngine.enable();
  raceEngine.disable();
  resolveDeferred();
  const raceRes = await enablePromise;
  assert.equal(raceRes.cancelled, true);
  assert.equal(raceEngine.isEnabled, false);
  assert.equal(raceCtx.state, 'suspended');

  // 8. Web Audio 非対応環境での安全なフォールバック
  const unsupported = new IceSoundEngine({
    storage: null,
    audioContextFactory: null,
  });
  const failRes = await unsupported.enable();
  assert.equal(failRes.ok, false);
  assert.equal(unsupported.isEnabled, false);

  // 9. HTML・CSS・main.jsのUI接続契約チェック
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(html, /id="btn-sound"[^>]*aria-pressed="false"/);
  assert.match(html, /id="focus-btn-sound"[^>]*aria-pressed="false"/);
  assert.match(html, /id="slider-sound-volume"[^>]*min="5"[^>]*max="100"/);
  assert.match(mainJs, /new IceSoundEngine\(\)/);
  assert.match(mainJs, /e\.key === 'm' \|\| e\.key === 'M'/);
  assert.match(mainJs, /this\.sound\.handleVisibilityChange\(true\)/);
  assert.match(mainJs, /this\.sound\.playCompleteChime\(/);
  assert.match(mainJs, /this\.sound\.maybePlayGrowthChime\(/);

  // 後始末（disableタイマーを残さない）
  engineReloaded.disable();
  engineReloaded.clearSuspendTimer();
  raceEngine.clearSuspendTimer();
});

test('#47 第3回隠れバグ監査修正7件（ON連打無音化防止・OFF直後裏タブ停止・保留復帰＆interrupted回復・音量ランプ保持・ループ継ぎ目・複数タブ同期・closed再構築）', async () => {
  const { IceSoundEngine, SOUND_STORAGE_KEY } = await import('../src/sound.js');

  function makeAudioCtx(opts = {}) {
    const calls = [];
    const createParam = (initial = 0) => ({
      value: initial,
      cancelAndHoldAtTime: opts.supportsCancelAndHold
        ? (t) => calls.push({ op: 'cancelAndHold', t })
        : undefined,
      cancelScheduledValues(t) {
        calls.push({ op: 'cancelScheduled', t, valueAtCall: this.value });
        // 実Web Audio仕様を再現：cancel時に古い値へ戻る
        this.value = 0.0001;
      },
      setValueAtTime(v, t) {
        calls.push({ op: 'setValue', v, t });
        this.value = v;
      },
      linearRampToValueAtTime(v, t) {
        calls.push({ op: 'linearRamp', v, t });
        this.value = v;
      },
      exponentialRampToValueAtTime(v, t) {
        this.value = v;
      },
    });
    const resumeHandlers = opts.resumeHandlers || [];
    const ctx = {
      state: 'suspended',
      currentTime: 2.0,
      sampleRate: 44100,
      destination: {},
      suspendCalls: 0,
      calls,
      noiseData: null,
      createGain() {
        return { gain: createParam(1), connect() {}, disconnect() {} };
      },
      createOscillator() {
        return {
          type: 'sine',
          frequency: createParam(440),
          onended: null,
          connect() {},
          start() {},
          stop() {},
        };
      },
      createBuffer(_ch, len) {
        const buf = new Float32Array(len);
        ctx.noiseData = buf;
        return { getChannelData: () => buf };
      },
      createBufferSource() {
        return { buffer: null, loop: false, connect() {}, start() {} };
      },
      createBiquadFilter() {
        return { type: 'bandpass', frequency: createParam(500), Q: createParam(1), connect() {} };
      },
      resume() {
        if (resumeHandlers.length > 0) {
          return resumeHandlers.shift()(ctx);
        }
        ctx.state = 'running';
        return Promise.resolve();
      },
      suspend() {
        ctx.suspendCalls += 1;
        ctx.state = 'suspended';
        return Promise.resolve();
      },
    };
    return ctx;
  }

  // #1: ON -> OFF -> すぐON で1回目の古いresumeが後から完了しても最新ONが停止されない
  let resolveFirst;
  const ctx1 = makeAudioCtx({
    resumeHandlers: [
      (c) =>
        new Promise((resolve) => {
          resolveFirst = () => {
            c.state = 'running';
            resolve();
          };
        }),
      (c) => {
        c.state = 'running';
        return Promise.resolve();
      },
    ],
  });
  const e1 = new IceSoundEngine({ storage: null, audioContextFactory: () => ctx1 });
  const p1 = e1.enable();
  e1.disable();
  const res2 = await e1.enable();
  assert.equal(res2.ok, true);
  assert.equal(ctx1.state, 'running');
  resolveFirst();
  const res1 = await p1;
  assert.equal(res1.cancelled, true);
  assert.equal(e1.isEnabled, true);
  assert.equal(ctx1.state, 'running', '古いenable完了が最新ONを停止してはいけない');

  // #2: OFF直後（260ms以内）に裏タブへ移っても確実にsuspendが呼ばれる
  const suspendBefore = ctx1.suspendCalls;
  e1.disable();
  await e1.handleVisibilityChange(true);
  assert.equal(ctx1.suspendCalls, suspendBefore + 1);
  assert.equal(ctx1.state, 'suspended');
  e1.clearSuspendTimer();

  // #3: 裏タブ復帰のresumeが保留中でもタップで再開でき、iOS interruptedからも回復できる
  let pendingResolve;
  const ctx3 = makeAudioCtx({
    resumeHandlers: [
      (c) => {
        c.state = 'running';
        return Promise.resolve();
      },
      // 2回目（visibility復帰）は保留されたまま
      () =>
        new Promise((resolve) => {
          pendingResolve = resolve;
        }),
      // 3回目（ユーザー操作）で成功
      (c) => {
        c.state = 'running';
        return Promise.resolve();
      },
      // 4回目（interruptedからのユーザー操作）で成功
      (c) => {
        c.state = 'running';
        return Promise.resolve();
      },
    ],
  });
  const e3 = new IceSoundEngine({ storage: null, audioContextFactory: () => ctx3 });
  await e3.enable();
  await e3.handleVisibilityChange(true);
  const visPromise = e3.handleVisibilityChange(false);
  assert.equal(e3.needsUserGestureResume, true);
  const gestured = await e3.resumeFromUserGesture();
  assert.equal(gestured, true);
  assert.equal(ctx3.state, 'running');
  pendingResolve();
  await visPromise;

  // visibilitychange無しの iOS interrupted 遷移でもユーザー操作で復帰
  ctx3.state = 'interrupted';
  const recoveredInterrupted = await e3.resumeFromUserGesture();
  assert.equal(recoveredInterrupted, true);
  assert.equal(ctx3.state, 'running');
  e3.disable();
  e3.clearSuspendTimer();

  // #4: rampParamがcancelScheduledValuesの前に現在値を保持する（およびcancelAndHoldAtTime優先）
  const ctx4a = makeAudioCtx({ supportsCancelAndHold: false });
  const e4a = new IceSoundEngine({ storage: null, audioContextFactory: () => ctx4a });
  await e4a.enable();
  e4a.masterGain.gain.value = 0.25;
  ctx4a.calls.length = 0;
  e4a.rampParam(e4a.masterGain.gain, 0.35, 0.08);
  const setOp = ctx4a.calls.find((c) => c.op === 'setValue');
  assert.ok(setOp && Math.abs(setOp.v - 0.25) < 1e-6, 'キャンセル前の現在値0.25を引き継ぐこと');
  e4a.disable();
  e4a.clearSuspendTimer();

  const ctx4b = makeAudioCtx({ supportsCancelAndHold: true });
  const e4b = new IceSoundEngine({ storage: null, audioContextFactory: () => ctx4b });
  await e4b.enable();
  ctx4b.calls.length = 0;
  e4b.rampParam(e4b.masterGain.gain, 0.3, 0.08);
  assert.ok(ctx4b.calls.some((c) => c.op === 'cancelAndHold'));
  e4b.disable();
  e4b.clearSuspendTimer();

  // #5: 冬の空気音ループ継ぎ目が不連続ジャンプせず滑らか（先頭値と末尾値の差が極小）
  assert.ok(ctx1.noiseData && ctx1.noiseData.length > 4096);
  const seamDiff = Math.abs(ctx1.noiseData[0] - ctx1.noiseData[ctx1.noiseData.length - 1]);
  assert.ok(seamDiff < 0.08, `seamDiff(${seamDiff}) should be smooth across loop boundary`);

  // #6: 別タブ同期（syncVolumeFromStorage）＆ main.js storageイベント・即時UI反映
  const mockStorage = createStorageMock();
  const ctx6 = makeAudioCtx();
  const e6 = new IceSoundEngine({ storage: mockStorage.localStorage, audioContextFactory: () => ctx6 });
  await e6.enable();
  mockStorage.localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify({ volume: 85 }));
  assert.equal(e6.syncVolumeFromStorage(), 85);
  assert.equal(e6.volume, 85);
  e6.disable();
  e6.clearSuspendTimer();

  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(mainJs, /e\.key === SOUND_STORAGE_KEY \|\| e\.key === null/);
  assert.match(mainJs, /this\.sound\.syncVolumeFromStorage\(\)/);
  assert.match(mainJs, /const enablePromise = this\.sound\.enable\(\);\s*this\.updateLightControlsUI\(\);/);

  // #7: AudioContext が closed になったら再生成して復旧できる＆README記載あり
  let createdCount = 0;
  const e7 = new IceSoundEngine({
    storage: null,
    audioContextFactory: () => {
      createdCount += 1;
      return makeAudioCtx();
    },
  });
  await e7.enable();
  assert.equal(createdCount, 1);
  e7.ctx.state = 'closed';
  const reEnabled = await e7.enable();
  assert.equal(reEnabled.ok, true);
  assert.equal(createdCount, 2);
  e7.disable();
  e7.clearSuspendTimer();

  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  assert.match(readme, /サウンド音量/);
});

test('#47b 古いiPad向けパフォーマンス改善（2D/3D自動品質段階・キャッシュ再利用・時間ベース進行・UI差分更新）が機能する', async () => {
  const { compute3DQualityConfig } = await import('../src/renderer3d.js');

  // 1. 3D品質段階（0:標準高精細 > 1:自動軽量 > 2:自動超軽量）
  const q0 = compute3DQualityConfig(0);
  const q1 = compute3DQualityConfig(1);
  const q2 = compute3DQualityConfig(2);
  assert.equal(q0.maxRenderSize, 720);
  assert.equal(q0.marchSteps, 144);
  assert.ok(q1.maxRenderSize < q0.maxRenderSize && q2.maxRenderSize < q1.maxRenderSize);
  assert.ok(q1.marchSteps < q0.marchSteps && q2.marchSteps < q1.marchSteps);
  assert.deepEqual(compute3DQualityConfig(99), q2);
  assert.deepEqual(compute3DQualityConfig(-5), q0);

  // 2. 2Dレンダラーの品質段階切替・バッファキャッシュ再利用・3Dテクスチャ解像度切替・ゴーストなし
  withMockCanvasDocument(() => {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = 520;
    canvas.height = 520;
    const renderer = new SnowCrystalRenderer(canvas, 520);
    const sim = new SnowCrystalSimulation(64);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 4545 });
    sim.step(90);

    assert.equal(renderer.bufferSize, 520);
    assert.equal(renderer.getQualityTier(), 0);
    assert.equal(renderer.bufferSlots.size, 0, 'CPU描画前は作業メモリを遅延確保しないこと');

    // Tier 1 / Tier 2 へ段階的に縮小できること（GPU利用時など未描画の間はバッファ枠を増やさない）
    assert.equal(renderer.setQualityTier(1), true);
    const tier1Size = renderer.bufferSize;
    assert.ok(tier1Size < 520 && tier1Size >= 200, `Tier1サイズが縮小されること (${tier1Size})`);
    assert.equal(renderer.bufferSlots.size, 0, '品質段階切替だけではCPUバッファを確保しないこと');
    const hex1 = renderer.buildHexTextureData(sim);
    assert.equal(renderer.bufferSlots.size, 0, 'GPU向け1/12格子生成だけではCPUバッファを確保しないこと');
    assert.ok(hex1.version >= 1);
    renderer.renderFast(sim);
    assert.equal(renderer.bufferSlots.size, 1);

    assert.equal(renderer.setQualityTier(2), true);
    const tier2Size = renderer.bufferSize;
    assert.ok(tier2Size < tier1Size && tier2Size >= 200, `Tier2サイズがさらに縮小されること (${tier2Size})`);
    renderer.renderFast(sim);

    // 再び Tier 1 へ戻したとき既存のバッファ枠を再利用できること
    const slotCountAfterInit = renderer.bufferSlots.size;
    assert.equal(slotCountAfterInit, 2);
    renderer.setQualityTier(1);
    renderer.renderFast(sim);
    assert.equal(renderer.bufferSlots.size, 2);

    // Tier 0 へ戻すとフル解像度（520）に戻って描画できること
    renderer.setQualityTier(0);
    assert.equal(renderer.bufferSize, 520);
    renderer.render(sim);
    assert.equal(renderer.bufferSlots.size, 3);
    assert.equal(renderer.imageData.data[3], 255);
  });

  // 3. main.js / renderer3d.js / style.css の契約確認
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const renderer3dJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer3d.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');

  assert.match(renderer3dJs, /uniform float uMarchSteps;/);
  assert.match(renderer3dJs, /if\s*\(float\(i\)\s*>=\s*marchSteps\)\s*break;/);
  assert.match(mainJs, /recordFrameTiming\(/);
  assert.match(mainJs, /computeGrowthSteps\(/);
  assert.match(mainJs, /ensureCrispRender\(/);
  assert.match(mainJs, /btn\.dataset\.playIconKey === iconKey && btn\.dataset\.playLabel === label/);
  assert.match(css, /body\.perf-lite\s+\.canvas-expand-btn,\s*\nbody\.perf-lite\s+\.canvas-3d-btn\s*\{[^}]*backdrop-filter:\s*none;/s);
});

test('#48 連続おまかせ中の画面スリープ防止（Wake Lock取得・解放・裏タブ復帰再取得・非同期競合・非対応安全フォールバック）が機能する', async () => {
  const { ScreenWakeLockController } = await import('../src/wake-lock.js');

  function makeFakeSentinel() {
    const listeners = new Map();
    const sentinel = {
      released: false,
      releaseCalls: 0,
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type, fn) {
        if (listeners.get(type) === fn) listeners.delete(type);
      },
      async release() {
        this.releaseCalls += 1;
        this.released = true;
      },
      fireBrowserRelease() {
        this.released = true;
        const fn = listeners.get('release');
        if (fn) {
          listeners.delete('release');
          fn();
        }
      },
    };
    return sentinel;
  }

  // 1. 通常の取得・重複抑止・解放・裏タブ退避と表タブ復帰での再取得
  let hidden = false;
  let requestCount = 0;
  let lastSentinel = null;
  const ctrl = new ScreenWakeLockController({
    isDocumentHidden: () => hidden,
    wakeLockProvider: () => ({
      async request(type) {
        assert.equal(type, 'screen');
        requestCount += 1;
        lastSentinel = makeFakeSentinel();
        return lastSentinel;
      },
    }),
  });

  assert.equal(await ctrl.setActive(true), true);
  assert.equal(ctrl.isActive(), true);
  assert.equal(requestCount, 1);

  // 二重ONでも不要な再リクエストをしないこと
  assert.equal(await ctrl.setActive(true), true);
  assert.equal(requestCount, 1);

  // 裏タブ移行で解放され、表タブ復帰で自動再取得されること
  const firstSentinel = lastSentinel;
  hidden = true;
  await ctrl.handleVisibilityChange(true);
  assert.equal(ctrl.isActive(), false);
  assert.equal(firstSentinel.releaseCalls, 1);

  hidden = false;
  await ctrl.handleVisibilityChange(false);
  assert.equal(ctrl.isActive(), true);
  assert.equal(requestCount, 2);

  // ブラウザ側から自然解放されても、表タブ復帰時に再取得できること
  lastSentinel.fireBrowserRelease();
  assert.equal(ctrl.isActive(), false);
  await ctrl.handleVisibilityChange(false);
  assert.equal(ctrl.isActive(), true);
  assert.equal(requestCount, 3);

  // OFFで解放され、表タブ復帰しても再取得しないこと
  await ctrl.setActive(false);
  assert.equal(ctrl.isActive(), false);
  await ctrl.handleVisibilityChange(false);
  assert.equal(ctrl.isActive(), false);
  assert.equal(requestCount, 3);

  // 2. 非同期競合：取得完了前にOFFされたら取得直後のsentinelを即解放してリークしないこと
  let resolvePending = null;
  const leakedCandidate = makeFakeSentinel();
  const raceCtrl = new ScreenWakeLockController({
    isDocumentHidden: () => false,
    wakeLockProvider: () => ({
      request() {
        return new Promise((resolve) => {
          resolvePending = () => resolve(leakedCandidate);
        });
      },
    }),
  });
  const pendingReq = raceCtrl.setActive(true);
  await raceCtrl.setActive(false);
  resolvePending();
  assert.equal(await pendingReq, false);
  assert.equal(raceCtrl.isActive(), false);
  assert.equal(leakedCandidate.releaseCalls, 1, '競合キャンセルされたsentinelが即解放されること');

  // 3. 非対応環境・拒否エラーでも例外を出さず安全にfalseを返すこと
  const unsupported = new ScreenWakeLockController({ wakeLockProvider: () => null });
  assert.equal(await unsupported.setActive(true), false);

  const rejected = new ScreenWakeLockController({
    isDocumentHidden: () => false,
    wakeLockProvider: () => ({
      async request() {
        throw new Error('NotAllowedError');
      },
    }),
  });
  assert.equal(await rejected.setActive(true), false);
  assert.equal(rejected.isActive(), false);

  // 4. main.js への接続契約
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(mainJs, /new ScreenWakeLockController\(\)/);
  assert.match(mainJs, /this\.wakeLock\.setActive\(true\)/);
  assert.match(mainJs, /this\.wakeLock\.setActive\(false\)/);
  assert.match(mainJs, /this\.wakeLock\.handleVisibilityChange\(true\)/);
  assert.match(mainJs, /this\.wakeLock\.handleVisibilityChange\(false\)/);
  assert.match(mainJs, /pagehide[\s\S]*?this\.wakeLock\.release\(\)/);
});

test('#49 成長完了時の高精細仕上げ描画（静止Retina最大1024px・完了後自動回転の品質維持・3D高精細テクスチャ保持）が機能する', async () => {
  const { STILL_3D_QUALITY_CONFIG, compute3DQualityConfig } = await import('../src/renderer3d.js');

  // 1. 静止完了時3D品質設定が標準Tier 0より高解像度（1024px・144ステップ）であること
  const q0 = compute3DQualityConfig(0);
  assert.equal(STILL_3D_QUALITY_CONFIG.maxRenderSize, 1024);
  assert.equal(STILL_3D_QUALITY_CONFIG.marchSteps, 144);
  assert.equal(STILL_3D_QUALITY_CONFIG.smoothingQuality, 'high');
  assert.ok(STILL_3D_QUALITY_CONFIG.maxRenderSize > q0.maxRenderSize);

  // 2. 2Dレンダラー：軽量Tier中でも preferFullRes=true でフル解像度3Dテクスチャを返し、キャッシュ再利用＆元のTier維持されること
  withMockCanvasDocument(() => {
    const origCreateElement = globalThis.document.createElement;
    let lastThumbSource = null;
    globalThis.document.createElement = (tag) => {
      const el = origCreateElement(tag);
      const origGetCtx = el.getContext.bind(el);
      let cachedCtx = null;
      el.getContext = (type) => {
        if (cachedCtx) return cachedCtx;
        const ctx = origGetCtx(type);
        const origDraw = ctx.drawImage.bind(ctx);
        ctx.drawImage = (src, ...args) => {
          if (el.width === 280 && el.height === 280) {
            lastThumbSource = src;
          }
          return origDraw(src, ...args);
        };
        cachedCtx = ctx;
        return ctx;
      };
      el.toDataURL = (mime) => `data:${mime || 'image/png'};base64,MOCK`;
      return el;
    };

    const canvas = globalThis.document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 768;
    let lastDrawSourceWidth = 0;
    const canvasCtx = canvas.getContext('2d');
    const origCanvasDraw = canvasCtx.drawImage.bind(canvasCtx);
    canvasCtx.drawImage = (src, ...args) => {
      lastDrawSourceWidth = src?.width || 0;
      return origCanvasDraw(src, ...args);
    };

    const renderer = new SnowCrystalRenderer(canvas, 520);
    const sim = new SnowCrystalSimulation(64);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 4949 });
    sim.step(90);

    renderer.setQualityTier(2);
    const tier2Size = renderer.bufferSize;
    assert.ok(tier2Size < 520);

    const hex1 = renderer.buildHexTextureData(sim);
    assert.equal(renderer.bufferSize, tier2Size, '1/12格子データ生成後も元の軽量bufferSizeが維持されること');
    assert.equal(renderer.bufferSlots.size, 0, '1/12格子データ生成でCPU作業メモリを確保しないこと');

    const hex2 = renderer.buildHexTextureData(sim);
    assert.equal(hex2.version, hex1.version, '同一状態では1/12格子データをキャッシュ再利用すること');

    // 3. renderHighRes がキャンバス実解像度（768px）で描画し、サムネイルも高精細canvasから取得すること
    renderer.renderHighRes(sim, 1024);
    assert.equal(renderer.getQualityTier(), 0);
    assert.equal(renderer.lastRenderedHighRes, true);
    assert.equal(lastDrawSourceWidth, 768, 'キャンバス実解像度(768px)で高精細仕上げ描画されること');

    const thumb = renderer.captureThumbnail();
    assert.ok(thumb.startsWith('data:image/jpeg'));
    assert.equal(lastThumbSource, canvas, '高精細仕上げ後はcanvasからサムネイルを取得すること');

    renderer.render(sim);
    assert.equal(renderer.lastRenderedHighRes, false);
    renderer.captureThumbnail();
    assert.equal(lastThumbSource, renderer.offscreen, '通常描画後はoffscreenからサムネイルを取得すること');

    // 4. 3Dオーバーライド時、renderHighRes が { highResStill: true } を渡し、失敗時は2D高精細へフォールバックすること
    let receivedOpts = null;
    renderer.setRenderOverride((_sim, opts) => {
      receivedOpts = opts;
      return true;
    });
    renderer.renderHighRes(sim, 1024);
    assert.deepEqual(receivedOpts, { highResStill: true });
    assert.equal(renderer.lastRenderedHighRes, true);

    lastDrawSourceWidth = 0;
    renderer.setRenderOverride(() => false);
    renderer.renderHighRes(sim, 1024);
    assert.equal(lastDrawSourceWidth, 768, '3Dオーバーライド失敗時は2D高精細へフォールバックすること');
  });

  // 5. main.js / renderer3d.js の完了時品質制御契約
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const renderer3dJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer3d.js'), 'utf8');

  assert.match(renderer3dJs, /clamp\(Math\.round\(finiteOr\(renderOpts\?\.maxRenderSize,\s*720\)\),\s*256,\s*1024\)/);
  assert.match(mainJs, /STILL_3D_QUALITY_CONFIG/);
  assert.match(mainJs, /completedSpinTier/);
  assert.match(mainJs, /recordCompletedSpinTiming\(/);
  assert.match(mainJs, /canRenderHighResStill\(/);
  assert.match(mainJs, /renderCrispFinish\(/);
  assert.match(mainJs, /const isCompletedSpinOnly = !shouldGrow && shouldSpin && this\.sim\.isComplete;/);
  assert.match(mainJs, /const preferFullSurface = isHighResStill \|\| Boolean\(sim\?\.isComplete\);/);
});

test('#50 高解像度維持高速化（3D空空間スキップ・GPU直接表示・1/12生データ転送・2D高精細GPU描画）が機能する', async () => {
  const {
    SnowCrystalRenderer3D,
    compute2DGpuQualityConfig,
    STILL_2D_GPU_QUALITY_CONFIG,
  } = await import('../src/renderer3d.js');
  const {
    FRAGMENT_SHADER_2D_SRC,
    BAKE_SURFACE_FRAGMENT_SHADER_SRC,
  } = await import('../src/gpu-shaders.js');

  // 1. 2D GPU品質段階（Tier 0=1024px > Tier 1=768px > Tier 2=560px、静止時1200px）
  const g0 = compute2DGpuQualityConfig(0);
  const g1 = compute2DGpuQualityConfig(1);
  const g2 = compute2DGpuQualityConfig(2);
  assert.equal(g0.maxRenderSize, 1024);
  assert.equal(g1.maxRenderSize, 768);
  assert.equal(g2.maxRenderSize, 560);
  assert.equal(STILL_2D_GPU_QUALITY_CONFIG.maxRenderSize, 1200);
  assert.deepEqual(compute2DGpuQualityConfig(-10), g0);
  assert.deepEqual(compute2DGpuQualityConfig(99), g2);

  // 2. 3D空空間距離場＆有効半径＋1/12生データ16bitエンコード精度検証
  withMockCanvasDocument(() => {
    const sim = new SnowCrystalSimulation(64);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 5050 });
    sim.step(60);

    const canvas = globalThis.document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 240;
    const renderer = new SnowCrystalRenderer(canvas, 200);

    const earlyHex = renderer.buildHexTextureData(sim);
    assert.ok(earlyHex.activeRadius > 0.12 && earlyHex.activeRadius < 0.7, '序盤は3D有効半径が小さく絞られること');
    assert.ok(earlyHex.airDistScale > 0, '空空間スキップ係数が正の値で算出されること');

    const earlyHexCached = renderer.buildHexTextureData(sim);
    assert.equal(earlyHexCached.activeRadius, earlyHex.activeRadius);
    assert.equal(earlyHexCached.airDistScale, earlyHex.airDistScale);

    // 成長完了まで進めて空空間距離と16bit高さ往復精度を確認
    while (!sim.isComplete) sim.step(20);
    const hex1 = renderer.buildHexTextureData(sim);
    assert.ok(hex1.activeRadius > earlyHex.activeRadius && hex1.activeRadius <= 1.01);
    let airSkipCount = 0;
    for (let i = 0; i < sim.cellCount; i++) {
      const ptr = (sim.rCoords[i] * hex1.texSize + sim.qCoords[i]) * 4;
      if (!sim.attached[i] && hex1.data[ptr + 1] > 0) {
        airSkipCount++;
      }
    }
    assert.ok(airSkipCount > 200, '氷から離れた空気セルにスキップ距離が格納されること');

    const hex1Cached = renderer.buildHexTextureData(sim);
    assert.equal(hex1.version, hex1Cached.version, '同一状態では1/12生データをキャッシュ再利用すること');
    assert.equal(hex1.texSize & (hex1.texSize - 1), 0, 'テクスチャ幅が2のべき乗であること');
    assert.ok(hex1.texSize >= sim.stride);

    let maxErr = 0;
    for (let i = 0; i < sim.cellCount; i++) {
      const ptr = (sim.rCoords[i] * hex1.texSize + sim.qCoords[i]) * 4;
      if (sim.attached[i]) {
        assert.equal(hex1.data[ptr + 3], 255);
        const decoded =
          (((hex1.data[ptr] / 255) * 256 + hex1.data[ptr + 1] / 255) / 257) * 3.0 - 1.0;
        const err = Math.abs(decoded - renderer.heightBuf[i]);
        if (err > maxErr) maxErr = err;
      } else {
        assert.equal(hex1.data[ptr + 3], 0);
      }
    }
    assert.ok(maxErr < 0.0001, `16bit高さ往復誤差が極小であること (${maxErr})`);

    // 3. モックWebGLでGPU直接表示（drawImageコピーゼロ）・1/12テクスチャ転送・FBOベイクキャッシュを検証
    const glCalls = {
      drawArrays: 0,
      texImage2D: 0,
      texSubImage2D: 0,
      flipYValues: [],
      framebufferStatusChecks: 0,
      deletedResources: 0,
    };
    const mockGl = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      STATIC_DRAW: 6,
      TEXTURE_2D: 7,
      TEXTURE0: 8,
      TEXTURE_WRAP_S: 9,
      TEXTURE_WRAP_T: 10,
      TEXTURE_MIN_FILTER: 11,
      TEXTURE_MAG_FILTER: 12,
      CLAMP_TO_EDGE: 13,
      LINEAR: 14,
      NEAREST: 15,
      RGBA: 16,
      UNSIGNED_BYTE: 17,
      UNPACK_ALIGNMENT: 18,
      UNPACK_FLIP_Y_WEBGL: 19,
      FLOAT: 20,
      TRIANGLE_STRIP: 21,
      FRAMEBUFFER: 22,
      COLOR_ATTACHMENT0: 23,
      FRAMEBUFFER_COMPLETE: 24,
      MAX_TEXTURE_SIZE: 25,
      MAX_VIEWPORT_DIMS: 26,
      MAX_RENDERBUFFER_SIZE: 27,
      isContextLost: () => false,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      deleteShader: () => {},
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteProgram: () => { glCalls.deletedResources++; },
      getAttribLocation: () => 0,
      getUniformLocation: (_p, name) => ({ name }),
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      deleteBuffer: () => { glCalls.deletedResources++; },
      createTexture: () => ({}),
      bindTexture: () => {},
      activeTexture: () => {},
      texParameteri: () => {},
      deleteTexture: () => { glCalls.deletedResources++; },
      createFramebuffer: () => ({}),
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus: () => {
        glCalls.framebufferStatusChecks++;
        return 24;
      },
      deleteFramebuffer: () => { glCalls.deletedResources++; },
      pixelStorei: (pname, param) => {
        if (pname === 19) glCalls.flipYValues.push(param);
      },
      texImage2D: () => { glCalls.texImage2D++; },
      texSubImage2D: () => { glCalls.texSubImage2D++; },
      getParameter: (p) => (p === 26 ? [4096, 4096] : 4096),
      viewport: () => {},
      useProgram: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      uniform1i: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      uniform3f: () => {},
      uniform3fv: () => {},
      uniformMatrix3fv: () => {},
      drawArrays: () => { glCalls.drawArrays++; },
    };

    const glCanvas = {
      width: 600,
      height: 600,
      addEventListener: () => {},
      getContext: (type) => (type === 'webgl2' || type === 'webgl' ? mockGl : null),
    };
    let target2dDrawCalls = 0;
    const targetCanvas = {
      width: 800,
      height: 800,
      getContext: () => ({
        clearRect: () => {},
        drawImage: () => { target2dDrawCalls++; },
      }),
    };

    const r3d = new SnowCrystalRenderer3D({ canvas: glCanvas });
    assert.equal(r3d.supports2DGpu(), true);
    assert.equal(r3d.supportsHexBake(), true);

    // 2D GPU直接描画：drawImageコピー0回、Retina解像度(800px)で直接描画されること
    assert.equal(
      r3d.render2DToCanvas(targetCanvas, hex1, renderer.theme, renderer.getViewPose(), g0),
      true
    );
    assert.equal(target2dDrawCalls, 0, '直接GPU表示時は2DキャンバスへのdrawImageコピーを行わないこと');
    assert.equal(glCanvas.width, 800);
    assert.equal(glCalls.flipYValues.at(-1), 0, '1/12生データ転送はUNPACK_FLIP_Y_WEBGL=0で行うこと');

    // 3D GPUベイク描画：初回はFBOベイク＋3D描画の2回drawArrays、同バージョン2回目はベイクをキャッシュ再利用して1回のみ
    const drawsBefore3D = glCalls.drawArrays;
    assert.equal(
      r3d.render3DFromHex(targetCanvas, hex1, renderer.theme, { maxRenderSize: 720, marchSteps: 144, preferHighResBake: true }),
      true
    );
    assert.equal(glCalls.drawArrays - drawsBefore3D, 2);
    assert.equal(target2dDrawCalls, 0);

    const drawsBeforeSpin = glCalls.drawArrays;
    assert.equal(
      r3d.render3DFromHex(targetCanvas, hex1, renderer.theme, { maxRenderSize: 720, marchSteps: 144, preferHighResBake: true }),
      true
    );
    assert.equal(glCalls.drawArrays - drawsBeforeSpin, 1, '回転中（同バージョン）はFBOベイクを再実行しないこと');

    // 状態更新時はtexSubImage2Dで部分転送されること
    sim.reset({ temperature: -2.5, humidity: 36, seed: 5051 });
    sim.step(50);
    const hex2 = renderer.buildHexTextureData(sim);
    const subBefore = glCalls.texSubImage2D;
    assert.equal(
      r3d.render2DToCanvas(targetCanvas, hex2, renderer.theme, renderer.getViewPose(), g0),
      true
    );
    assert.equal(glCalls.texSubImage2D, subBefore + 1, '同サイズ更新時はtexSubImage2Dで軽量転送すること');

    r3d.disposeGlResources();
    assert.ok(glCalls.deletedResources >= 6, '全GLリソースが確実に破棄されること');
  });

  // 4. HTML / CSS / JS / GLSL の契約確認
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const renderer3dJs = fs.readFileSync(path.join(ROOT_DIR, 'src/renderer3d.js'), 'utf8');

  assert.match(html, /id="crystal-gl-canvas"[^>]*hidden/);
  assert.match(css, /\.crystal-gl-canvas\s*\{[^}]*pointer-events:\s*none;/s);
  assert.match(css, /#crystal-canvas\.is-fading\s*~\s*\.crystal-gl-canvas\s*\{[^}]*opacity:\s*0;/s);
  assert.match(renderer3dJs, /uniform float uActiveRadius;/);
  assert.match(renderer3dJs, /uniform float uAirDistScale;/);
  assert.match(renderer3dJs, /render2DToCanvas\(/);
  assert.match(renderer3dJs, /render3DFromHex\(/);
  assert.match(FRAGMENT_SHADER_2D_SRC, /decodeHeight16/);
  assert.match(BAKE_SURFACE_FRAGMENT_SHADER_SRC, /sampleHexSurface/);
  assert.match(mainJs, /initGpu2DAcceleration\(/);
  assert.match(mainJs, /render2DGpuFrame\(/);
  assert.match(mainJs, /syncGpuRenderOverride\(/);
  assert.match(mainJs, /exportHighResPngBlob2D\(/);
});

test('#51 フレッシュ視点隠れバグ監査の修正7件（GPU復帰FBO再生成・2D GPU自動復帰・書き出し中チラつき防止・横向き傾き補正・URL寿命延長・図鑑コース復元・README）が機能する', async () => {
  const { SnowCrystalRenderer3D } = await import('../src/renderer3d.js');
  const { mapTiltDeltaToScreen } = await import('../src/renderer.js');
  const { classifyCrystalStamp } = await import('../src/stamps.js');
  const { CrystalGallery, STORAGE_KEY } = await import('../src/gallery.js');

  // 1 & 2 & 3. GPU喪失→復帰後のFBO/テクスチャ再生成、onContextRestored通知、PNG書き出し中プレビュー即再描画
  await withMockCanvasDocument(async () => {
    let contextLost = false;
    let fboSeq = 0;
    let texSeq = 0;
    let lastDrawWidth = 0;
    let toBlobCapturedWidth = 0;
    let drawCallsDuringToBlobPending = 0;
    const listeners = new Map();

    const makeMockGl = () => ({
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      STATIC_DRAW: 6,
      TEXTURE_2D: 7,
      TEXTURE0: 8,
      TEXTURE_WRAP_S: 9,
      TEXTURE_WRAP_T: 10,
      TEXTURE_MIN_FILTER: 11,
      TEXTURE_MAG_FILTER: 12,
      CLAMP_TO_EDGE: 13,
      LINEAR: 14,
      NEAREST: 15,
      RGBA: 16,
      UNSIGNED_BYTE: 17,
      UNPACK_ALIGNMENT: 18,
      UNPACK_FLIP_Y_WEBGL: 19,
      FLOAT: 20,
      TRIANGLE_STRIP: 21,
      FRAMEBUFFER: 22,
      COLOR_ATTACHMENT0: 23,
      FRAMEBUFFER_COMPLETE: 24,
      MAX_TEXTURE_SIZE: 25,
      MAX_VIEWPORT_DIMS: 26,
      MAX_RENDERBUFFER_SIZE: 27,
      isContextLost: () => contextLost,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      deleteShader: () => {},
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteProgram: () => {},
      getAttribLocation: () => 0,
      getUniformLocation: () => ({}),
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      deleteBuffer: () => {},
      createTexture: () => ({ id: ++texSeq }),
      bindTexture: () => {},
      activeTexture: () => {},
      texParameteri: () => {},
      deleteTexture: () => {},
      createFramebuffer: () => ({ id: ++fboSeq }),
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus: () => 24,
      deleteFramebuffer: () => {},
      pixelStorei: () => {},
      texImage2D: () => {},
      texSubImage2D: () => {},
      getParameter: (p) => (p === 26 ? [4096, 4096] : 4096),
      viewport: (_x, _y, w) => {
        lastDrawWidth = w;
      },
      useProgram: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      uniform1i: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      uniform3f: () => {},
      uniform3fv: () => {},
      uniformMatrix3fv: () => {},
      drawArrays: () => {
        drawCallsDuringToBlobPending++;
      },
    });

    const mockGl = makeMockGl();
    const glCanvas = {
      width: 600,
      height: 600,
      addEventListener: (type, fn) => listeners.set(type, fn),
      getContext: (type) => (type === 'webgl2' || type === 'webgl' ? mockGl : null),
    };
    const origCreateElement = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      const el = origCreateElement(tag);
      el.toBlob = (cb) => {
        toBlobCapturedWidth = lastDrawWidth;
        cb({ size: 1234 });
      };
      return el;
    };

    const sim = new SnowCrystalSimulation(48);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 5151 });
    sim.step(60);
    const canvas2d = globalThis.document.createElement('canvas');
    canvas2d.width = 600;
    canvas2d.height = 600;
    const renderer = new SnowCrystalRenderer(canvas2d, 160);
    const hex = renderer.buildHexTextureData(sim);

    let restoredCount = 0;
    const r3d = new SnowCrystalRenderer3D({
      canvas: glCanvas,
      onContextRestored: () => {
        restoredCount++;
      },
    });
    assert.equal(r3d.render3DFromHex(canvas2d, hex, renderer.theme, { maxRenderSize: 600 }), true);
    const oldFbo = r3d.surfaceFbo;
    const oldFboTex = r3d.surfaceFboTex;
    assert.ok(oldFbo && oldFboTex);

    // 喪失中にensureContext()が呼ばれてthis.gl=nullになっても、復帰後に古いFBOを再利用しないこと
    contextLost = true;
    listeners.get('webglcontextlost')({ preventDefault: () => {} });
    assert.equal(r3d.ensureContext(), false);
    assert.equal(r3d.gl, null);

    contextLost = false;
    listeners.get('webglcontextrestored')();
    assert.equal(restoredCount, 1, 'webglcontextrestored時にonContextRestoredが呼ばれること');
    assert.equal(r3d.surfaceFbo, null, 'gl=null経由でも古いsurfaceFboが必ず破棄されること');
    assert.equal(r3d.surfaceFboTex, null, 'gl=null経由でも古いsurfaceFboTexが必ず破棄されること');

    assert.equal(r3d.render3DFromHex(canvas2d, hex, renderer.theme, { maxRenderSize: 600 }), true);
    assert.notEqual(r3d.surfaceFbo, oldFbo, '復帰後は新しいFBOハンドルが確保されること');
    assert.notEqual(r3d.surfaceFboTex, oldFboTex, '復帰後は新しいFBOテクスチャが確保されること');

    // 直接表示キャンバスで1400px PNG書き出し時、toBlob実行前に元サイズ(600px)へ即再描画されること
    drawCallsDuringToBlobPending = 0;
    const exported = await r3d.exportHighResPngBlob2D(hex, renderer.theme, 1400, renderer.getViewPose());
    assert.equal(exported.size, 1400);
    assert.equal(glCanvas.width, 600);
    assert.equal(toBlobCapturedWidth, 600, 'toBlob開始時点で直接表示キャンバスが元サイズで再描画済みであること');
    assert.equal(drawCallsDuringToBlobPending, 2, '1400px書き出し＋600pxプレビュー復帰の2回描画されること');
  });

  // 4. 画面向き（0/90/180/270/-90°）に応じた傾き軸変換
  assert.deepEqual(mapTiltDeltaToScreen(10, 20, 0), { screenX: 10, screenY: 20 });
  assert.deepEqual(mapTiltDeltaToScreen(10, 20, 90), { screenX: 20, screenY: -10 });
  assert.deepEqual(mapTiltDeltaToScreen(10, 20, 180), { screenX: -10, screenY: -20 });
  assert.deepEqual(mapTiltDeltaToScreen(10, 20, 270), { screenX: -20, screenY: 10 });
  assert.deepEqual(mapTiltDeltaToScreen(10, 20, -90), { screenX: -20, screenY: 10 });
  assert.deepEqual(mapTiltDeltaToScreen(NaN, Infinity, NaN), { screenX: 0, screenY: 0 });

  // 6. 図鑑のコース種別保存・サニタイズとリプレイ時スタンプ判定の維持
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'off',
      isAutoDriftSuspended: false,
      isReplay: true,
      replayCourseId: 'plate-to-dendrite',
      wasModifiedMidGrowth: true,
      temperature: -14.5,
      humidity: 76,
    }),
    'plate-to-dendrite'
  );
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: 'off',
      isAutoDriftSuspended: false,
      isReplay: true,
      replayCourseId: null,
      wasModifiedMidGrowth: true,
      temperature: -14.5,
      humidity: 76,
    }),
    'journey-hybrid'
  );

  const prevWindow = globalThis.window;
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    const gallery = new CrystalGallery();
    const added = gallery.add({
      name: '六角核→樹枝',
      temperature: -15,
      humidity: 84,
      seed: 5152,
      stepCount: 200,
      autoDriftMode: 'plate-to-dendrite',
      wasModifiedMidGrowth: true,
      conditionHistory: [{ step: 30, temperature: -15, humidity: 84 }],
      thumbnail: 'data:image/jpeg;base64,AAAA',
    });
    assert.equal(added.ok, true);
    assert.equal(added.item.autoDriftMode, 'plate-to-dendrite');

    const badAdded = gallery.add({
      name: '不正コース',
      temperature: -14,
      humidity: 70,
      seed: 5153,
      stepCount: 200,
      autoDriftMode: 'unknown-mode',
      thumbnail: 'data:image/jpeg;base64,BBBB',
    });
    assert.equal(badAdded.ok, true);
    assert.equal(badAdded.item.autoDriftMode, 'off', '未知のautoDriftModeは安全にoffへ正規化されること');
    assert.ok(store.has(STORAGE_KEY));
  } finally {
    globalThis.window = prevWindow;
  }

  // 5 & 7. main.js のObjectURL 60秒解放・pagehide解放・orientationchange・README.md 契約
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  assert.match(mainJs, /handleGpuContextRestored\(/);
  assert.match(mainJs, /addEventListener\('orientationchange'/);
  assert.match(mainJs, /revokeExportObjectUrl\(\)/);
  assert.match(mainJs, /60000/);
  assert.match(mainJs, /pagehide[\s\S]*?this\.revokeExportObjectUrl\(\)/);
  assert.match(mainJs, /this\.replayedCourseId\s*=\s*item\.autoDriftMode/);
  assert.match(readme, /gpu-shaders\.js/);
  assert.match(readme, /wake-lock\.js/);
});

test('#52 隠れバグ監査（第4回）の全4件の回帰防止（タブ復帰再描画・図鑑コース整合・FBO非対応2D維持・書き出し中スライダーロック）', async () => {
  const { SnowCrystalRenderer3D } = await import('../src/renderer3d.js');
  const { classifyCrystalStamp } = await import('../src/stamps.js');

  // 1. FBO非対応WebGL端末でも3Dベイク失敗後に2D GPU描画が正常継続できること
  await withMockCanvasDocument(() => {
    const glCanvas = globalThis.document.createElement('canvas');
    glCanvas.width = 600;
    glCanvas.height = 600;
    let draw2DCalls = 0;

    const fakeGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      NEAREST: 0x2600,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      UNPACK_ALIGNMENT: 0x0cf5,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      FLOAT: 0x1406,
      TRIANGLE_STRIP: 0x0005,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_VIEWPORT_DIMS: 0x0d3a,
      MAX_RENDERBUFFER_SIZE: 0x84e8,
      isContextLost: () => false,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteShader: () => {},
      deleteProgram: () => {},
      getAttribLocation: () => 0,
      getUniformLocation: () => ({}),
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      deleteBuffer: () => {},
      createTexture: () => ({}),
      activeTexture: () => {},
      bindTexture: () => {},
      texParameteri: () => {},
      pixelStorei: () => {},
      texImage2D: () => {},
      texSubImage2D: () => {},
      deleteTexture: () => {},
      createFramebuffer: () => ({}),
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      // 3D表面ベイク用FBOのみ非対応を模擬
      checkFramebufferStatus: () => 0,
      deleteFramebuffer: () => {},
      getParameter: (p) => (p === 0x0d3a ? [4096, 4096] : 4096),
      viewport: () => {},
      useProgram: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      uniform1i: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      uniform3f: () => {},
      uniform3fv: () => {},
      uniformMatrix3fv: () => {},
      drawArrays: () => {
        draw2DCalls++;
      },
      finish: () => {},
    };
    glCanvas.addEventListener = () => {};
    glCanvas.getContext = (type) => (type === 'webgl2' || type === 'webgl' ? fakeGl : null);

    const sim = new SnowCrystalSimulation(48);
    sim.reset({ temperature: -14.5, humidity: 76, seed: 5252 });
    sim.step(60);
    const canvas2d = globalThis.document.createElement('canvas');
    canvas2d.width = 600;
    canvas2d.height = 600;
    const renderer = new SnowCrystalRenderer(canvas2d, 160);
    const hex = renderer.buildHexTextureData(sim);

    const r3d = new SnowCrystalRenderer3D({ canvas: glCanvas });
    assert.equal(r3d.supports2DGpu(), true);
    assert.equal(r3d.supportsHexBake(), true);

    // 初回の3Dベイク試行でFBO非対応が判明してもコンテキストロストではないこと
    assert.equal(r3d.render3DFromHex(canvas2d, hex, renderer.theme, { maxRenderSize: 600 }), false);
    assert.equal(r3d.fboSupported, false);
    assert.equal(r3d.supportsHexBake(), false, '2回目以降は3D開始前に非対応判定できること');
    assert.equal(r3d.isContextLost, false);
    assert.equal(r3d.supports2DGpu(), true, '2D GPU描画能力は維持されること');

    // 2D GPU描画はその直後も正常に実行できること
    assert.equal(
      r3d.render2DToCanvas(canvas2d, hex, renderer.theme, renderer.getViewPose(), { maxRenderSize: 600 }),
      true
    );
    assert.equal(draw2DCalls, 1);
  });

  // 2. 雲の旅コース復元時の序盤保存（conditionHistory空）および「固定」切替でreplayQueueが空になること
  const sim = new SnowCrystalSimulation(48);
  sim.reset({
    temperature: -14.5,
    humidity: 76,
    seed: 5253,
    conditionHistory: [],
    autoDriftMode: 'off',
  });
  assert.equal(sim.replayQueue.length, 0);
  assert.equal(
    classifyCrystalStamp({
      activePresetId: 'custom',
      autoDriftMode: sim.autoDriftMode,
      isAutoDriftSuspended: sim.isAutoDriftSuspended,
      isReplay: sim.replayQueue.length > 0,
      replayCourseId: null,
      wasModifiedMidGrowth: sim.wasModifiedMidGrowth,
      temperature: sim.temperature,
      humidity: sim.humidity,
    }),
    'dendrite'
  );

  sim.reset({
    temperature: -14.5,
    humidity: 76,
    seed: 5254,
    conditionHistory: [{ step: 40, temperature: -6, humidity: 70 }],
    autoDriftMode: 'off',
  });
  assert.equal(sim.replayQueue.length, 1);
  sim.setAutoDriftMode('off');
  assert.equal(sim.replayQueue.length, 0, '固定切替でリプレイキューが確実に空になること');

  // 3. src/main.js の4件修正契約（タブ復帰再描画・コース整合・3D非対応2D維持・スライダーロック）
  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(
    mainJs,
    /addEventListener\('visibilitychange'[\s\S]*?if \(this\.needsAnimationLoop\(\)\) \{\s*this\.scheduleLoop\(\);\s*\} else if \(!this\.isExporting && \(this\.isGpu2DActive \|\| this\.is3DMode\)\) \{\s*this\.renderCurrentFrame\(\);\s*\}/,
    'タブ復帰時に停止中のGPU2D/3Dフレームが再描画されること'
  );
  assert.match(
    mainJs,
    /selectAutoDriftMode\(modeId\)[\s\S]*?this\.replayedCourseId = null;/,
    '成長コース切替（固定含む）でreplayedCourseIdがクリアされること'
  );
  assert.match(
    mainJs,
    /resolveEffectiveDriftMode\(\)\s*\{\s*if\s*\(\s*this\.sim\.replayQueue\.length > 0 &&\s*this\.replayedCourseId &&\s*isCourseAutoDriftMode\(this\.replayedCourseId\)/,
    'resolveEffectiveDriftModeがreplayQueue残数を参照してスタンプ判定と一致すること'
  );
  assert.match(
    mainJs,
    /restoreGalleryItem\(item\)[\s\S]*?if \(this\.sim\.replayQueue\.length > 0 && isCourseAutoDriftMode\(item\.autoDriftMode\)\)/,
    '履歴が空のコース図鑑復元ではreplayedCourseIdを設定しないこと'
  );
  assert.match(
    mainJs,
    /if \(!this\.ensureGpuEngine\(\) \|\| !this\.renderer3d\.supportsHexBake\(\)\) \{\s*this\.showToast\(WEBGL_UNAVAILABLE_MSG\);\s*return;\s*\}/,
    'toggle3DMode入口でsupportsHexBakeを確認すること'
  );
  assert.match(
    mainJs,
    /const lost = Boolean\(this\.renderer3d\.isContextLost \|\| this\.renderer3d\.gl\?\.isContextLost\(\)\);[\s\S]*?if \(!lost && this\.isGpu2DActive && this\.renderer3d\.supports2DGpu\(\)\) \{\s*this\.fallbackTo2D\(WEBGL_UNAVAILABLE_MSG\);\s*return this\.render2DGpuFrame\(sim, opts\);\s*\}/,
    '3Dベイク非対応時は2D GPU描画を維持したままWEBGL_UNAVAILABLE_MSGへ戻すこと'
  );
  assert.match(
    mainJs,
    /setExportControlsDisabled\(disabled\)[\s\S]*?this\.els\.tempSlider,[\s\S]*?this\.els\.humiditySlider,[\s\S]*?this\.els\.soundVolumeSlider,[\s\S]*?slider\.disabled = disabled;/,
    'PNG書き出し中に気温・水蒸気・音量の3スライダーが無効化されること'
  );
});
