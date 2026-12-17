// data/price-fixtures.js — 确定性批发价示例数据（真实部署替换为价格 API）
// 单位：元/斤；数据为演示模拟，不作为真实行情依据。
const config = require('../config/index');
const fmt = require('../utils/format');

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

// 季节性系数：入库期（11~2 月）价格偏高，夏季偏低
function seasonFactor(month) {
  if (month === 11 || month === 12 || month <= 2) return 1.08;
  if (month <= 4) return 1.04;
  if (month <= 7) return 0.9;
  return 1.0;
}

/**
 * 生成地区 + 品种的行情
 * @param {string} regionKey
 * @param {string} varietyKey
 * @param {Date|string} [baseDate]
 */
function buildMarket(regionKey, varietyKey, baseDate) {
  const region = config.getRegion(regionKey);
  const variety = config.getVariety(varietyKey);
  const today = baseDate ? new Date(baseDate) : new Date();
  const month = today.getMonth() + 1;
  const rng = mulberry32(hashStr(region.key + '|' + variety.key + '|' + fmt.ymd(today)));
  const base = round2(variety.basePrice * region.priceFactor * seasonFactor(month));

  // 14 天历史随机游走
  const history = [];
  let price = round2(base * (0.96 + rng() * 0.05));
  for (let i = 13; i >= 0; i--) {
    const date = new Date(today.getTime() - i * 86400000);
    const drift = (rng() - 0.46) * 0.016;
    price = round2(Math.min(base * 1.18, Math.max(base * 0.84, price * (1 + drift))));
    history.push({ date: fmt.md(date), price: price });
  }
  // 未来 7 天预测：整体趋势 + 小幅噪声
  const weekTilt = (rng() - 0.42) * 0.05; // -2.1% ~ +2.9%
  const forecast = [];
  let fp = history[history.length - 1].price;
  for (let i = 1; i <= 7; i++) {
    const date = new Date(today.getTime() + i * 86400000);
    fp = round2(Math.max(base * 0.82, Math.min(base * 1.2, fp * (1 + weekTilt / 7 + (rng() - 0.5) * 0.008))));
    forecast.push({ date: fmt.md(date), price: fp });
  }

  const current = history[history.length - 1].price;
  const prev = history[history.length - 2].price;
  const changeAmount = round2(current - prev);
  const changePct = round2(((current - prev) / prev) * 100);
  const week = history.slice(-7).map((h) => h.price);
  const weekAvg = round2(week.reduce((s, v) => s + v, 0) / week.length);
  const sevenAgo = history[history.length - 8].price;
  const momPct = round2(((current - sevenAgo) / sevenAgo) * 100);

  // 周边市场对比（同地区 3 个收购/批发点）
  const markets = [
    { name: region.market, price: current, tag: '本地批发' },
    { name: region.short + '产地收购点', price: round2(current - 0.18), tag: '产地收购' },
    { name: region.short + '冷库出库价', price: round2(current + 0.22), tag: '冷库出库' },
  ];

  return {
    regionKey: region.key,
    regionName: region.name,
    varietyKey: variety.key,
    varietyName: variety.name,
    marketName: region.market,
    unit: '元/斤',
    current: current,
    changePct: changePct,
    changeAmount: changeAmount,
    updatedAt: fmt.mdhm(new Date()),
    source: config.DATA_SOURCE.price,
    history: history,
    forecast: forecast,
    summary: {
      weekAvg: weekAvg,
      weekHigh: round2(Math.max.apply(null, week)),
      weekLow: round2(Math.min.apply(null, week)),
      momPct: momPct,
    },
    markets: markets,
    weekTiltPct: round2(weekTilt * 100),
  };
}

module.exports = { buildMarket };
