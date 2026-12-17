#!/usr/bin/env node
/**
 * 果识核心逻辑单测（Node 环境，无需微信开发者工具）
 * 运行：node tools/tests/core.test.js
 */
const assert = require('assert');
const path = require('path');

const MP = path.resolve(__dirname, '../../miniprogram');
const fmt = require(path.join(MP, 'utils/format.js'));
const storage = require(path.join(MP, 'utils/storage.js'));
const weatherFixtures = require(path.join(MP, 'data/weather-fixtures.js'));
const priceFixtures = require(path.join(MP, 'data/price-fixtures.js'));
const decision = require(path.join(MP, 'services/decision.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const demo = require(path.join(MP, 'data/demo-detections.js'));
const config = require(path.join(MP, 'config/index.js'));

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ---------- format ----------
test('percent / signedPct / money / kgText', () => {
  assert.strictEqual(fmt.percent(0.5432), '54.3%');
  assert.strictEqual(fmt.percent(1, 0), '100%');
  assert.strictEqual(fmt.signedPct(2.14), '+2.1%');
  assert.strictEqual(fmt.signedPct(-3), '-3.0%');
  assert.strictEqual(fmt.money(3.6), '3.60');
  assert.strictEqual(fmt.kgText(5.72), '5.7 kg');
  assert.strictEqual(fmt.kgText(1200), '1.20 吨');
  assert.strictEqual(fmt.pad2(3), '03');
});

test('relativeDay / ymd / weekday', () => {
  const base = new Date(2026, 11, 14, 10, 0);
  assert.strictEqual(fmt.relativeDay(new Date(2026, 11, 14), base), '今天');
  assert.strictEqual(fmt.relativeDay(new Date(2026, 11, 15), base), '明天');
  assert.strictEqual(fmt.relativeDay(new Date(2026, 11, 16), base), '后天');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(fmt.ymd(base)));
  assert.ok(fmt.weekdayCN(base).indexOf('周') === 0);
});

// ---------- weather ----------
test('weather 确定性：同地区同日期结果一致', () => {
  const a = weatherFixtures.buildWeather('yantai', new Date(2026, 11, 14));
  const b = weatherFixtures.buildWeather('yantai', new Date(2026, 11, 14));
  assert.deepStrictEqual(a.daily, b.daily);
});

test('weather 结构：7 天、日期连续、温度合理、预警与低温一致', () => {
  const w = weatherFixtures.buildWeather('yantai', new Date(2026, 11, 14));
  assert.strictEqual(w.daily.length, 7);
  assert.strictEqual(w.daily[0].date, '2026-12-14');
  assert.strictEqual(w.daily[6].date, '2026-12-20');
  w.daily.forEach((d) => {
    assert.ok(d.tempMax > d.tempMin, '温度上下限');
    assert.ok(d.rainProb >= 0 && d.rainProb <= 100);
    assert.ok(d.rainMm >= 0);
    assert.ok(d.windLevel >= 1);
    assert.ok(d.dateLabel);
  });
  const hasFrost = w.daily.some((d) => d.tempMin <= 0);
  const frostAlert = w.alerts.some((a) => a.type === 'frost');
  assert.strictEqual(frostAlert, hasFrost, '霜冻预警应与最低温一致');
  w.alerts.forEach((a) => {
    assert.ok(a.title && a.detail && a.level && a.date);
  });
});

test('weather 不同地区不同气候', () => {
  const y = weatherFixtures.buildWeather('yantai', new Date(2026, 11, 14));
  const a = weatherFixtures.buildWeather('aksu', new Date(2026, 11, 14));
  assert.notDeepStrictEqual(y.daily, a.daily);
  assert.ok(y.now && y.now.temp >= -20 && y.now.temp <= 20);
});

// ---------- market ----------
test('market 结构：14 天历史 + 7 天预测 + 汇总', () => {
  const m = priceFixtures.buildMarket('yantai', 'fuji', new Date(2026, 11, 14));
  assert.strictEqual(m.history.length, 14);
  assert.strictEqual(m.forecast.length, 7);
  assert.strictEqual(m.history[13].price, m.current);
  assert.ok(m.current > 0);
  assert.ok(m.summary.weekHigh >= m.summary.weekLow);
  assert.ok(Math.abs(m.changePct) < 20);
  assert.strictEqual(m.unit, '元/斤');
  assert.ok(m.markets.length === 3);
});

test('market 确定性 + 品种差异', () => {
  const a = priceFixtures.buildMarket('yantai', 'fuji', new Date(2026, 11, 14));
  const b = priceFixtures.buildMarket('yantai', 'fuji', new Date(2026, 11, 14));
  assert.deepStrictEqual(a.history, b.history);
  const gala = priceFixtures.buildMarket('yantai', 'gala', new Date(2026, 11, 14));
  assert.notStrictEqual(a.current, gala.current);
});

// ---------- decision ----------
function fakeWeather(opts) {
  const o = opts || {};
  return {
    daily: [
      { date: '2026-12-14', dateLabel: '今天', tempMin: o.min0 === undefined ? 5 : o.min0, tempMax: o.max0 || 15, rainProb: o.rainProb || 0, rainMm: o.rainMm || 0, windLevel: o.windLevel || 2, text: '晴' },
      { date: '2026-12-15', dateLabel: '明天', tempMin: o.min1 === undefined ? 4 : o.min1, tempMax: 14, rainProb: o.rainProb1 || 0, rainMm: o.rainMm1 || 0, windLevel: 2, text: '晴' },
      { date: '2026-12-16', dateLabel: '后天', tempMin: 3, tempMax: 13, rainProb: 0, rainMm: 0, windLevel: 2, text: '多云' },
    ],
    now: { temp: 10, text: '晴' },
    alerts: [],
  };
}

const det = (u, m, o) => ({ counts: { unripe: u, mature: m, overripe: o }, total: u + m + o });

test('decision：适熟 ≥60% → 可开摘', () => {
  const a = decision.buildDetectionAdvice(det(5, 20, 5), { weather: fakeWeather(), market: null, engine: 'cloud', now: '2026-12-14T09:00:00' });
  assert.strictEqual(a.code, 'harvest_now');
  assert.ok(a.title.indexOf('采') >= 0);
  assert.ok(a.suitableRatio > 0.6);
  assert.ok(a.confidence >= 0.5 && a.confidence <= 0.95);
  assert.ok(a.actions.length >= 2);
  assert.ok(a.evidence.length >= 2);
});

test('decision：40%~60% → 试采；<40% → 暂缓', () => {
  const trial = decision.buildDetectionAdvice(det(10, 12, 2), { weather: fakeWeather(), market: null, engine: 'cloud' });
  assert.strictEqual(trial.code, 'trial');
  const wait = decision.buildDetectionAdvice(det(20, 6, 1), { weather: fakeWeather(), market: null, engine: 'cloud' });
  assert.strictEqual(wait.code, 'wait');
  assert.ok(wait.daysToPick >= 1);
});

test('decision：霜冻窗口 → 抢收且 daysToPick ≤1', () => {
  const a = decision.buildDetectionAdvice(det(6, 16, 4), {
    weather: fakeWeather({ min0: 6, min1: -3 }),
    market: null,
    engine: 'cloud',
    now: '2026-12-14T09:00:00',
  });
  assert.strictEqual(a.code, 'harvest_urgent');
  assert.ok(a.daysToPick <= 1);
  assert.ok(a.summary.indexOf('霜冻') >= 0 || a.summary.indexOf('冻') >= 0);
  assert.ok(a.risks.some((r) => r.indexOf('冻') >= 0));
});

test('decision：降雨窗口 → 雨前抢收', () => {
  const a = decision.buildDetectionAdvice(det(8, 14, 2), {
    weather: fakeWeather({ min0: 8, min1: 6, rainProb1: 80, rainMm1: 12 }),
    market: null,
    engine: 'cloud',
  });
  assert.strictEqual(a.code, 'harvest_before_rain');
  assert.ok(a.daysToPick <= 1);
});

test('decision：过熟占比高 → 风险提示 + 尽快卖', () => {
  const a = decision.buildDetectionAdvice(det(5, 10, 8), { weather: fakeWeather(), market: null, engine: 'cloud' });
  assert.ok(a.risks.some((r) => r.indexOf('过熟') >= 0));
});

test('decision：价格预测涨 → hold；跌 → sell_now', () => {
  const up = { current: 3, varietyName: '红富士', regionName: '烟台', summary: { momPct: 1, weekAvg: 3 }, forecast: [{ price: 3.2 }, { price: 3.3 }, { price: 3.35 }] };
  const down = { current: 3, varietyName: '红富士', regionName: '烟台', summary: { momPct: -1, weekAvg: 3 }, forecast: [{ price: 2.95 }, { price: 2.9 }, { price: 2.85 }] };
  assert.strictEqual(decision.buildMarketAdvice(up, 0.5).code, 'hold');
  assert.strictEqual(decision.buildMarketAdvice(down, 0.5).code, 'sell_now');
  assert.strictEqual(decision.buildMarketAdvice(down, 0).code, 'sell_now');
});

test('decision：空输入不崩溃', () => {
  const a = decision.buildDetectionAdvice(null, {});
  assert.ok(a.title && a.summary);
  assert.ok(Array.isArray(a.risks));
});

test('agent：四段结构完整 + 意图识别', () => {
  const weather = fakeWeather();
  const market = priceFixtures.buildMarket('yantai', 'fuji', new Date(2026, 11, 14));
  const record = { counts: { unripe: 11, mature: 13, overripe: 2 }, total: 26, createdAt: '2026-12-12 09:20' };
  const ctx = { detection: record, weather, market, plot: { name: '东坡 3 号园' } };
  ['这周能不能摘？', '现在卖还是再等等？', '雨天前要注意什么？', '清园怎么安排？', '给我个总结'].forEach((q) => {
    const a = decision.buildAgentAnswer(q, ctx);
    assert.ok(a.conclusion && a.conclusion.length > 4, q + ' 结论');
    assert.ok(Array.isArray(a.evidence) && a.evidence.length > 0, q + ' 依据');
    assert.ok(Array.isArray(a.risks), q + ' 风险');
    assert.ok(Array.isArray(a.actions) && a.actions.length > 0, q + ' 行动');
    assert.ok(a.confidence > 0 && a.confidence <= 1);
    assert.ok(a.references.length > 0);
  });
  assert.strictEqual(decision.buildAgentAnswer('这周能不能摘？', ctx).intent, 'harvest');
  assert.strictEqual(decision.buildAgentAnswer('现在卖还是再等等？', ctx).intent, 'sell');
});

test('agent：无识别结果仍可回答并提示先识别', () => {
  const a = decision.buildAgentAnswer('这周能不能摘？', { weather: fakeWeather(), market: null });
  assert.ok(a.conclusion.indexOf('识别') >= 0 || a.actions.length > 0);
  assert.ok(a.risks.some((r) => r.indexOf('识别') >= 0));
});

test('contextSummary chips 完整', () => {
  const weather = weatherFixtures.buildWeather('yantai', new Date(2026, 11, 14));
  const market = priceFixtures.buildMarket('yantai', 'fuji', new Date(2026, 11, 14));
  const s = decision.pickContextSummary({ detection: { counts: { unripe: 1, mature: 2, overripe: 0 }, total: 3 }, weather, market, plot: { name: 'A', varietyName: '红富士' } });
  assert.ok(s.chips.length >= 3);
  assert.ok(s.hasDetection && s.hasWeather && s.hasMarket && s.hasPlot);
});

// ---------- seed / storage ----------
test('storage 内存模式 + seed 演示数据', () => {
  storage.__resetMemory();
  const created = seed.ensure();
  assert.strictEqual(created, true);
  const plots = storage.get('plots');
  const records = storage.get('records');
  assert.strictEqual(plots.length, 3);
  assert.strictEqual(records.length, 4);
  records.forEach((r) => {
    assert.ok(r.id && r.plotId && r.image && r.counts);
    assert.strictEqual(r.counts.unripe + r.counts.mature + r.counts.overripe, r.total);
    const sum = r.ratios.unripe + r.ratios.mature + r.ratios.overripe;
    assert.ok(Math.abs(sum - 1) < 1e-6);
    assert.ok(r.advice && r.advice.title);
    assert.ok(r.detections.length === r.total);
    r.detections.forEach((d) => {
      assert.ok(d.x >= 0 && d.x + d.w <= 1.001);
      assert.ok(d.y >= 0 && d.y + d.h <= 1.001);
      assert.ok(d.conf > 0 && d.conf <= 1);
    });
  });
  for (let i = 1; i < records.length; i++) {
    assert.ok(records[i - 1].createdAtTs >= records[i].createdAtTs, '记录应按时间倒序');
  }
  const again = seed.ensure();
  assert.strictEqual(again, false, '重复 ensure 不应重复写入');
});

test('demo-detections 图像文件存在', () => {
  const fs = require('fs');
  Object.keys(demo).forEach((k) => {
    const sample = demo[k];
    assert.ok(sample.image.indexOf('/images/samples/') === 0);
    const p = path.join(MP, sample.image.replace(/^\//, ''));
    assert.ok(fs.existsSync(p), '样例图不存在：' + p);
    assert.strictEqual(sample.detections.length, sample.total);
    const counts = { unripe: 0, mature: 0, overripe: 0 };
    sample.detections.forEach((d) => {
      assert.ok(['unripe', 'mature', 'overripe'].indexOf(d.label) >= 0);
      counts[d.label] += 1;
    });
    assert.deepStrictEqual(counts, sample.counts);
  });
});

test('config 字典完整', () => {
  assert.ok(config.REGIONS.length >= 4);
  assert.ok(config.VARIETIES.length >= 4);
  config.REGIONS.forEach((r) => {
    assert.strictEqual(r.monthlyMean.length, 12);
    assert.ok(r.market);
  });
  assert.ok(config.APP.name === '果识');
  assert.ok(config.API.baseUrl.indexOf('http') === 0);
});

// ---------- runner ----------
(async () => {
  let passed = 0;
  const failed = [];
  for (const t of tests) {
    try {
      await t.fn();
      passed += 1;
      console.log('  ✓ ' + t.name);
    } catch (e) {
      failed.push({ name: t.name, error: e });
      console.log('  ✗ ' + t.name);
      console.log('      ' + (e && e.message));
    }
  }
  console.log('\n核心逻辑单测：' + passed + '/' + tests.length + ' 通过');
  if (failed.length) {
    failed.forEach((f) => {
      console.log('\n[' + f.name + ']\n' + (f.error && f.error.stack));
    });
    process.exit(1);
  }
})();
