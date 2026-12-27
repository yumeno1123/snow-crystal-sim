import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRESETS } from '../src/presets.js';
import { SnowCrystalSimulation } from '../src/simulation.js';
import { CrystalGallery, STORAGE_KEY } from '../src/gallery.js';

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

test('#1 横長画面でも結晶フレームが正方形を維持するCSS制約がある', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.match(css, /\.canvas-frame\s*\{[^}]*width:\s*min\(100%,\s*70vh\)/s);
  assert.match(css, /body\.focus-mode\s+\.canvas-frame\s*\{[^}]*width:\s*min\(100%,\s*80vh\)/s);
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
  assert.deepEqual(Array.from(replayed.mass), Array.from(original.mass));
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

  const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const cardStart = mainJs.indexOf('  createGalleryCard(item) {');
  const cardEnd = mainJs.indexOf('  renderGallery() {', cardStart);
  assert.ok(cardStart !== -1 && cardEnd > cardStart);
  const cardFn = mainJs.slice(cardStart, cardEnd);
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
  assert.match(mainJs, /if \(this\.isPlaying && !this\.sim\.isComplete\) \{\s*this\.scheduleLoop\(\);/s);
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
