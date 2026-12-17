#!/usr/bin/env node
/**
 * 智能体扩展能力单测：新意图 / 今日提示 / 巡检简报 / 知识库
 * 运行：node tests/agent-decision.test.js
 */
const assert = require('assert');
const path = require('path');
const MP = path.resolve(__dirname, '../miniprogram');
const storage = require(path.join(MP, 'utils/storage'));
const seed = require(path.join(MP, 'data/seed'));
const decision = require(path.join(MP, 'services/decision'));
const weatherFixtures = require(path.join(MP, 'data/weather-fixtures'));
const priceFixtures = require(path.join(MP, 'data/price-fixtures'));
const knowledge = require(path.join(MP, 'data/knowledge'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

storage.__resetMemory();
seed.ensure();
const plots = storage.get('plots');
const records = storage.get('records');
const plot = plots[0];
const weather = weatherFixtures.buildWeather(plot.regionKey, new Date(2026, 11, 14));
const market = priceFixtures.buildMarket(plot.regionKey, plot.varietyKey, new Date(2026, 11, 14));
const stats = { plotCount: 3, areaMu: 25.5, treeCount: 860, avgSuitable: 0.5, yieldKg: 49800 };
const pois = [
  { name: '栖霞果品批发市场', distanceM: 1200, address: '栖霞市庄园路', reference: false, tag: '批发市场' },
  { name: '桃村苹果收购点', distanceM: 2400, address: '栖霞市桃村镇', reference: false, tag: '苹果收购' },
];
const ctx = { detection: records[0], record: records[0], weather, market, plot, records, stats, pois, engine: 'cloud', now: new Date(2026, 11, 14, 10, 0) };

function assertFour(answer, label) {
  assert.ok(answer.conclusion && answer.conclusion.length >= 6, label + ' 结论');
  assert.ok(Array.isArray(answer.evidence) && answer.evidence.length >= 1, label + ' 依据');
  assert.ok(Array.isArray(answer.risks), label + ' 风险数组');
  assert.ok(Array.isArray(answer.actions) && answer.actions.length >= 1, label + ' 行动');
  assert.ok(answer.voiceText && answer.voiceText.length > 0 && answer.voiceText.length <= 121, label + ' 语音文本');
  assert.ok(['harvest', 'sell', 'weather', 'manage', 'summary', 'channel', 'recordSummary', 'stats', 'knowledge', 'brief'].indexOf(answer.intent) >= 0);
}

test('意图识别覆盖新能力', () => {
  assert.strictEqual(decision.detectIntent('这周能不能摘？'), 'harvest');
  assert.strictEqual(decision.detectIntent('现在卖还是再等等？'), 'sell');
  assert.strictEqual(decision.detectIntent('附近哪里收苹果？'), 'channel');
  assert.strictEqual(decision.detectIntent('东坡 3 号园这一个月成熟情况怎么样？'), 'recordSummary');
  assert.strictEqual(decision.detectIntent('预估产量多少？'), 'stats');
  assert.strictEqual(decision.detectIntent('苹果摘下来怎么存放？'), 'knowledge');
  assert.strictEqual(decision.detectIntent('生成巡检简报'), 'brief');
});

test('今日个性化提示：绑定识别 + 天气 + 行情 + 物候', () => {
  const tip = decision.buildDailyTip(ctx);
  assert.ok(tip.title.indexOf('东坡') >= 0);
  assert.ok(tip.items.length >= 3);
  assert.ok(tip.phenology.length > 0);
  assert.ok(tip.voiceText.length > 0 && tip.voiceText.length <= 121);
  assert.ok(tip.tags.length >= 1);
  const kinds = tip.items.map((i) => i.level);
  assert.ok(kinds.indexOf('warn') >= 0, '霜冻/降雨等风险应给出 warn 级提示');
});

test('巡检简报：四段内容 + 可朗读文本', () => {
  const brief = decision.buildInspectionBrief(ctx);
  assert.ok(brief.title.indexOf('巡检简报') >= 0);
  const labels = brief.sections.map((s) => s.label);
  ['识别结果', '采摘建议', '天气与风险', '行情与销售'].forEach((l) => assert.ok(labels.indexOf(l) >= 0, '缺少 ' + l));
  assert.ok(brief.voiceText.length > 0 && brief.voiceText.length <= 121);
  assert.ok(brief.conclusion.length > 0);
});

test('知识库：命中/未命中 + 不含病虫害识别内容', () => {
  assert.ok(knowledge.length >= 8);
  const a = decision.searchKnowledge('苹果摘下来之后怎么存放');
  assert.ok(a.matched && a.entry && a.entry.answer.indexOf('预冷') >= 0);
  const b = decision.searchKnowledge('今天午饭吃什么');
  assert.strictEqual(b.matched, false);
  const joined = knowledge.map((k) => k.title + k.answer).join('');
  assert.ok(joined.indexOf('无需看图识别病害') < 0);
});

test('渠道推荐：使用附近收购点 + 行情', () => {
  const a = decision.buildAgentAnswer('附近哪里收苹果？', ctx);
  assert.strictEqual(a.intent, 'channel');
  assertFour(a, 'channel');
  assert.ok(a.conclusion.indexOf('公里') >= 0);
  assert.ok(a.evidence.some((e) => e.indexOf('栖霞果品批发市场') >= 0));
});

test('台账总结：读取地块历史识别记录', () => {
  const a = decision.buildAgentAnswer('东坡 3 号园这一个月成熟情况怎么样？', ctx);
  assert.strictEqual(a.intent, 'recordSummary');
  assertFour(a, 'recordSummary');
  assert.ok(a.conclusion.indexOf('次识别') >= 0);
});

test('产量统计：地块信息 + 经验口径', () => {
  const a = decision.buildAgentAnswer('预估产量多少？', ctx);
  assert.strictEqual(a.intent, 'stats');
  assertFour(a, 'stats');
  assert.ok(a.conclusion.indexOf('吨') >= 0 || a.conclusion.indexOf('kg') >= 0);
  assert.ok(a.risks.some((r) => r.indexOf('经验') >= 0 || r.indexOf('抽样') >= 0));
});

test('知识问答：返回常识并声明不识别病虫害', () => {
  const a = decision.buildAgentAnswer('苹果摘下来怎么存放？', ctx);
  assert.strictEqual(a.intent, 'knowledge');
  assertFour(a, 'knowledge');
  assert.ok(a.conclusion.indexOf('预冷') >= 0 || a.conclusion.indexOf('贮藏') >= 0);
  assert.ok(a.evidence.some((e) => e.indexOf('病虫') < 0));
});

test('巡检简报问答：可生成简报并朗读', () => {
  const a = decision.buildAgentAnswer('生成巡检简报', ctx);
  assert.strictEqual(a.intent, 'brief');
  assertFour(a, 'brief');
  assert.ok(a.evidence.length >= 3);
});

test('行情/天气回答包含解读与真实预警字段', () => {
  const sell = decision.buildAgentAnswer('现在卖还是再等等？', ctx);
  assertFour(sell, 'sell');
  assert.ok(sell.evidence.some((e) => e.indexOf('行情解读') >= 0));
  const risk = decision.buildAgentAnswer('有霜冻吗？', ctx);
  assertFour(risk, 'weather');
  assert.ok(risk.actions.some((x) => x.text.indexOf('防冻') >= 0 || x.text.indexOf('抢收') >= 0));
});

test('无上下文/无地块时不崩溃', () => {
  ['附近哪里收苹果？', '预估产量多少？', '生成巡检简报', '苹果怎么储存？'].forEach((q) => {
    const a = decision.buildAgentAnswer(q, {});
    assertFour(a, q);
  });
});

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
      console.log('  ✗ ' + t.name + '：' + (e && e.message));
    }
  }
  console.log('\n智能体扩展单测：' + passed + '/' + tests.length + ' 通过');
  if (failed.length) {
    failed.forEach((f) => console.log('\n[' + f.name + ']\n' + (f.error && f.error.stack)));
    process.exit(1);
  }
})();
