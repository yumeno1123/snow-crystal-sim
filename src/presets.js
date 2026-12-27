export const PRESETS = [
  {
    id: 'dendrite',
    name: '樹枝状',
    subtitle: '王道の星形',
    description: '−15℃前後の湿った雲で育つ、枝分かれ豊かな定番の星形結晶です。',
    temperature: -15.0,
    humidity: 84,
    seed: 15084,
  },
  {
    id: 'plate',
    name: '六角板',
    subtitle: '宝石のような板',
    description: '水蒸気が控えめな環境でゆっくり育つ、幾何学模様の美しい六角板です。',
    temperature: -2.5,
    humidity: 36,
    seed: 2536,
  },
  {
    id: 'sectored',
    name: '扇状星板',
    subtitle: '華やかな花形',
    description: '六角の先端が花びらや扇のように広がる、装飾性の高い結晶です。',
    temperature: -12.5,
    humidity: 60,
    seed: 12560,
  },
  {
    id: 'needle-star',
    name: '細星',
    subtitle: '凛とした六花',
    description: '−7℃前後の空気で鋭く伸びる、細身で繊細な6本線の結晶です。',
    temperature: -7.5,
    humidity: 72,
    seed: 7572,
  },
  {
    id: 'fern',
    name: '羊歯状',
    subtitle: '緻密な枝ぶり',
    description: 'たっぷりの水蒸気で小さな副枝が次々と広がる、繊細なレース状の結晶です。',
    temperature: -16.5,
    humidity: 93,
    seed: 16593,
  },
];

export const BACKDROP_THEMES = [
  {
    id: 'indigo',
    label: '深藍',
    bgInner: '#101d32',
    bgOuter: '#060b14',
    haloColor: [110, 185, 245],
    iceDeep: [96, 174, 232],
    iceMid: [192, 230, 252],
    iceBright: [248, 252, 255],
    vaporTint: [95, 165, 228],
  },
  {
    id: 'obsidian',
    label: '漆黒',
    bgInner: '#10141c',
    bgOuter: '#040609',
    haloColor: [130, 195, 248],
    iceDeep: [115, 186, 238],
    iceMid: [206, 236, 253],
    iceBright: [252, 254, 255],
    vaporTint: [110, 175, 230],
  },
  {
    id: 'frost',
    label: '薄氷',
    bgInner: '#24354a',
    bgOuter: '#121c29',
    haloColor: [170, 215, 250],
    iceDeep: [130, 196, 242],
    iceMid: [215, 240, 255],
    iceBright: [255, 255, 255],
    vaporTint: [155, 206, 245],
  },
];

export function describeTemperature(temp) {
  if (temp >= -4.0) return '平たい六角板が育ちやすい温度帯';
  if (temp >= -10.0) return '鋭く細長い星・針形になりやすい温度帯';
  if (temp >= -20.0) return '美しい星形・樹枝状が最も育つ温度帯';
  return '幾何学的な複層板・低温結晶の温度帯';
}

export function describeHumidity(humidity) {
  if (humidity < 42) return '穏やかに成長（シンプルな輪郭）';
  if (humidity < 70) return 'バランスよく成長（扇・装飾模様）';
  return '活発に成長（繊細な枝分かれ）';
}

export function createRandomSeed() {
  return Math.floor(10000 + Math.random() * 89999);
}

export function createRandomCondition() {
  const temperature = Math.round((-24 + Math.random() * 22.5) * 2) / 2;
  const humidity = Math.round(30 + Math.random() * 68);
  return { temperature, humidity, seed: createRandomSeed() };
}
