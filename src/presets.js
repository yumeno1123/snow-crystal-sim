export const PRESETS = [
  {
    id: 'dendrite',
    name: '樹枝状',
    subtitle: '王道の星形',
    description: '−15℃前後の湿った雲で育つ、鋭い60度の枝分かれが美しい定番の星形結晶です。',
    temperature: -14.5,
    humidity: 76,
    seed: 14576,
  },
  {
    id: 'plate',
    name: '六角板',
    subtitle: '宝石の角柱板',
    description: '水蒸気が控えめな環境でゆっくり育つ、透明な年輪模様を宿す六角板です。',
    temperature: -2.5,
    humidity: 36,
    seed: 2536,
  },
  {
    id: 'sectored',
    name: '扇状星板',
    subtitle: '花びらの彫刻',
    description: '六角の先端が宝石のように切り立った扇形に広がる、華やかな結晶です。',
    temperature: -12.5,
    humidity: 54,
    seed: 12554,
  },
  {
    id: 'needle-star',
    name: '細星',
    subtitle: '凛とした六花',
    description: '−7.5℃前後の空気で細く鋭く伸び、枝の間に深い余白が生まれる結晶です。',
    temperature: -7.5,
    humidity: 76,
    seed: 7576,
  },
  {
    id: 'fern',
    name: '羊歯状',
    subtitle: '緻密なレース',
    description: 'たっぷりの水蒸気で極細の副枝がびっしり広がる、繊細なシダ状の結晶です。',
    temperature: -16.0,
    humidity: 96,
    seed: 16096,
  },
  {
    id: 'cold-plate',
    name: '複層星板',
    subtitle: '年輪と星核',
    description: '−22℃の冷たい空で育つ、幾重もの六角段差と中心の星模様が輝く大型の板結晶です。',
    temperature: -22.5,
    humidity: 60,
    seed: 22560,
  },
];

export const AUTO_DRIFT_MODES = [
  {
    id: 'off',
    label: '固定',
    description: '今の条件に固定して育てます',
    waypoints: null,
  },
  {
    id: 'wander',
    label: 'ランダム移動',
    description: '今の位置から出発し、成長中にランダムに雲を旅します',
    waypoints: null,
  },
  {
    id: 'plate-to-dendrite',
    label: '六角核→樹枝',
    description: '透明な六角板から育ち、後半で華やかな樹枝が伸びます',
    waypoints: [
      { progress: 0.0, temperature: -4.0, humidity: 42 },
      { progress: 0.34, temperature: -11.5, humidity: 56 },
      { progress: 0.62, temperature: -14.5, humidity: 82 },
      { progress: 1.0, temperature: -15.5, humidity: 92 },
    ],
  },
  {
    id: 'dendrite-to-plate',
    label: '樹枝→六角縁',
    description: '鋭い星形の枝を伸ばしたあと、枝先に宝石のような六角板をまといます',
    waypoints: [
      { progress: 0.0, temperature: -15.0, humidity: 88 },
      { progress: 0.45, temperature: -14.5, humidity: 80 },
      { progress: 0.72, temperature: -12.0, humidity: 50 },
      { progress: 1.0, temperature: -3.5, humidity: 38 },
    ],
  },
  {
    id: 'cloud-descent',
    label: '寒気層めぐり',
    description: '低温の複層星板から樹枝帯・細星帯へ、雲の層を下るように変化します',
    waypoints: [
      { progress: 0.0, temperature: -22.5, humidity: 60 },
      { progress: 0.38, temperature: -15.0, humidity: 84 },
      { progress: 0.72, temperature: -8.0, humidity: 78 },
      { progress: 1.0, temperature: -12.5, humidity: 52 },
    ],
  },
];

export function getAutoDriftMode(modeId) {
  return AUTO_DRIFT_MODES.find((m) => m.id === modeId) || AUTO_DRIFT_MODES[0];
}

function hasCourseWaypoints(mode) {
  return Array.isArray(mode?.waypoints) && mode.waypoints.length >= 2;
}

export function isCourseAutoDriftMode(modeId) {
  return hasCourseWaypoints(getAutoDriftMode(modeId));
}

export const COURSE_DRIFT_MODES = AUTO_DRIFT_MODES.filter(hasCourseWaypoints);

export function pickNextSlideshowStep(stepIndex, courseOrder = COURSE_DRIFT_MODES) {
  const safeIndex = Math.max(0, Math.floor(Number(stepIndex) || 0));
  const courses =
    Array.isArray(courseOrder) && courseOrder.length > 0 ? courseOrder : COURSE_DRIFT_MODES;
  if (safeIndex % 3 === 2 && courses.length > 0) {
    const courseIdx = Math.floor(safeIndex / 3) % courses.length;
    return { kind: 'course', mode: courses[courseIdx] };
  }
  return { kind: 'random', mode: getAutoDriftMode('wander') };
}

export const BACKDROP_THEMES = [
  {
    id: 'indigo',
    label: '深藍',
    bgMode: 'radial',
    bgInner: '#12264d',
    bgOuter: '#060d1f',
    haloColor: [95, 165, 240],
    haloStrength: 0.05,
    iceBase: [96, 152, 226],
    iceMid: [210, 234, 255],
    iceBright: [255, 255, 255],
    darkRefractTint: [5, 14, 48],
    grooveShadow: [38, 30, 12],
    glassBaseOpacity: 0.018,
    refractStrength: 1.0,
    bevelShadowStrength: 0.58,
    vaporTint: [85, 150, 224],
  },
  {
    id: 'cobalt',
    label: '群青',
    bgMode: 'radial',
    bgInner: '#1a3fa0',
    bgOuter: '#0b2063',
    haloColor: [95, 158, 255],
    haloStrength: 0.04,
    iceBase: [110, 164, 240],
    iceMid: [224, 240, 255],
    iceBright: [255, 255, 255],
    darkRefractTint: [4, 16, 76],
    grooveShadow: [40, 32, 14],
    glassBaseOpacity: 0.015,
    refractStrength: 1.15,
    bevelShadowStrength: 0.68,
    vaporTint: [108, 168, 248],
  },
  {
    id: 'prism',
    label: '斜光',
    bgMode: 'diagonal',
    bgInner: '#d4d0de',
    bgMid: '#6873bc',
    bgOuter: '#051484',
    haloColor: [185, 198, 242],
    haloStrength: 0.0,
    iceBase: [132, 156, 226],
    iceMid: [236, 243, 255],
    iceBright: [255, 255, 255],
    darkRefractTint: [4, 14, 102],
    grooveShadow: [48, 42, 16],
    glassBaseOpacity: 0.012,
    refractStrength: 1.65,
    bevelShadowStrength: 0.78,
    vaporTint: [170, 185, 238],
  },
  {
    id: 'obsidian',
    label: '漆黒',
    bgMode: 'radial',
    bgInner: '#121826',
    bgOuter: '#04060b',
    haloColor: [115, 178, 242],
    haloStrength: 0.045,
    iceBase: [108, 158, 224],
    iceMid: [218, 238, 255],
    iceBright: [255, 255, 255],
    darkRefractTint: [3, 6, 18],
    grooveShadow: [42, 34, 16],
    glassBaseOpacity: 0.016,
    refractStrength: 1.0,
    bevelShadowStrength: 0.62,
    vaporTint: [98, 162, 228],
  },
  {
    id: 'frost',
    label: '薄氷',
    bgMode: 'radial',
    bgInner: '#243a56',
    bgOuter: '#101d2e',
    haloColor: [152, 202, 248],
    haloStrength: 0.045,
    iceBase: [110, 162, 228],
    iceMid: [222, 240, 255],
    iceBright: [255, 255, 255],
    darkRefractTint: [9, 22, 52],
    grooveShadow: [46, 36, 16],
    glassBaseOpacity: 0.028,
    refractStrength: 1.1,
    bevelShadowStrength: 0.60,
    vaporTint: [142, 194, 242],
  },
];

export function describeTemperature(temp) {
  if (temp >= -4.5) return '透明な六角板が育ちやすい温度帯';
  if (temp >= -10.0) return '細く鋭い星形・細星になりやすい温度帯';
  if (temp >= -19.5) return '王道の樹枝状・扇状星板が最も育つ温度帯';
  return '幾重もの段差を持つ複層星板・低温結晶の温度帯';
}

export function describeHumidity(humidity) {
  if (humidity < 45) return '穏やかに成長（くっきりした六角板・年輪）';
  if (humidity < 70) return 'バランスよく成長（扇状星板・幾何学装飾）';
  return '活発に成長（繊細な樹枝・シダ状の枝分かれ）';
}

export function createRandomSeed() {
  return Math.floor(10000 + Math.random() * 89999);
}

export function createRandomCondition() {
  const temperature = Math.round((-24 + Math.random() * 22.5) * 2) / 2;
  const humidity = Math.round(30 + Math.random() * 68);
  return { temperature, humidity, seed: createRandomSeed() };
}
