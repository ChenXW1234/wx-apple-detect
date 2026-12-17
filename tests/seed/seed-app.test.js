// tests/seed/seed-app.test.js — seed 第五轮语义：ensureApp / 迁移清理 / reset / resetDemo / DEMO_IDS / buildDemo
// 运行：node tests/seed/seed-app.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const storage = require(path.join(MP, 'utils/storage'));
const config = require(path.join(MP, 'config/index'));
const seed = require(path.join(MP, 'data/seed'));
const plots = require(path.join(MP, 'services/plots'));
const records = require(path.join(MP, 'services/records'));

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message));
  }
}

function fresh() {
  storage.__resetMemory();
}
function getSettings() {
  return storage.get('settings', {});
}
function addUserPlot() {
  return plots.save({ name: '我的自建园', varietyKey: 'fuji', treeAge: 7, areaMu: 6.5, treeCount: 240, regionKey: 'yantai', note: '自建' });
}
function addUserRecord(plotId) {
  return records.save({ counts: { unripe: 1, mature: 7, overripe: 2 }, total: 10, image: '/images/samples/orchard_ripe.jpg', engine: 'cloud' }, { plotId: plotId });
}

console.log('\n[seed 第五轮语义单测] ' + new Date().toISOString());

// ---------- 1. 常量与兼容 ----------
test('APP_VERSION=5、config.SEED_VERSION 不变、DEMO_IDS 结构完整', () => {
  assert.strictEqual(seed.APP_VERSION, 5);
  assert.strictEqual(config.SEED_VERSION, 4, 'config.SEED_VERSION 不应被改动');
  assert.deepStrictEqual(seed.DEMO_IDS.plots, ['plot_1', 'plot_2', 'plot_3']);
  assert.deepStrictEqual(seed.DEMO_IDS.records, ['rec_demo_1', 'rec_demo_2', 'rec_demo_3', 'rec_demo_4']);
  assert.strictEqual(seed.DEMO_IDS.recordPrefix, 'rec_demo_');
  assert.strictEqual(seed.DEMO_IDS.activities.length, 8);
  seed.DEMO_IDS.activities.forEach((id, i) => assert.strictEqual(id, 'act_' + (i + 1)));
  assert.strictEqual(seed.isDemoRecordId('rec_demo_9'), true, '前缀匹配');
  assert.strictEqual(seed.isDemoRecordId('rec_abc123'), false);
  assert.strictEqual(seed.isDemoPlotId('plot_1'), true);
  assert.strictEqual(seed.isDemoPlotId('plot_abc'), false);
  assert.strictEqual(seed.isDemoActivityId('act_8'), true);
});

// ---------- 2. ensure() 示例种子语义保持不变 ----------
test('ensure()：示例种子仍写入 3 地块 / 4 记录 / 8 农事，seedVersion 兼容，重复调用返回 false', () => {
  fresh();
  assert.strictEqual(seed.ensure(), true);
  assert.strictEqual(storage.get('plots', []).length, 3);
  assert.strictEqual(storage.get('records', []).length, 4);
  assert.strictEqual(storage.get('activities', []).length, 8);
  assert.strictEqual(storage.get('records', [])[0].id, 'rec_demo_1');
  assert.strictEqual(storage.get('seedVersion', 0), config.SEED_VERSION);
  const settings = getSettings();
  assert.strictEqual(settings.nickname, '果农');
  assert.strictEqual(settings.activePlotId, 'plot_1', 'ensure 示例种子保留 activePlotId=plot_1');
  assert.strictEqual(seed.ensure(), false, '重复 ensure 不应重播种');
});

// ---------- 3. ensureApp() 新装空数据 ----------
test('ensureApp() 新装：plots/records/activities 为空、settings 默认 activePlotId=""、昵称「果农」', () => {
  fresh();
  assert.strictEqual(seed.ensureApp(), true);
  assert.deepStrictEqual(storage.get('plots', []), []);
  assert.deepStrictEqual(storage.get('records', []), []);
  assert.deepStrictEqual(storage.get('activities', []), []);
  const settings = getSettings();
  assert.strictEqual(settings.activePlotId, '');
  assert.strictEqual(settings.nickname, '果农');
  assert.strictEqual(settings.regionKey, config.DEFAULT_REGION);
  assert.strictEqual(settings.varietyKey, config.DEFAULT_VARIETY);
  assert.ok(settings.subscription && settings.subscription.harvest === true && settings.subscription.weather === true);
  assert.strictEqual(storage.get('seedAppVersion', 0), 5);
  assert.strictEqual(storage.get('seedVersion', 0), config.SEED_VERSION, '写入 seedVersion 兼容标记');
  assert.deepStrictEqual(storage.get('agentHistory', null), []);
});

test('ensureApp() 幂等：再次调用返回 false，不覆盖已有用户数据与偏好', () => {
  fresh();
  seed.ensureApp();
  const plot = addUserPlot();
  const rec = addUserRecord(plot.id);
  const act = plots.addActivity(plot.id, { type: 'spray', date: '2026-12-15', title: '自建喷药' });
  const settings = getSettings();
  storage.set('settings', Object.assign({}, settings, { fontScale: 'large', nickname: '老张果园', activePlotId: plot.id }));
  const before = {
    plots: JSON.stringify(storage.get('plots', [])),
    records: JSON.stringify(storage.get('records', [])),
    activities: JSON.stringify(storage.get('activities', [])),
    settings: JSON.stringify(storage.get('settings', {})),
  };
  assert.strictEqual(seed.ensureApp(), false);
  assert.strictEqual(JSON.stringify(storage.get('plots', [])), before.plots);
  assert.strictEqual(JSON.stringify(storage.get('records', [])), before.records);
  assert.strictEqual(JSON.stringify(storage.get('activities', [])), before.activities);
  assert.strictEqual(JSON.stringify(storage.get('settings', {})), before.settings);
  assert.ok(records.get(rec.id));
  assert.ok(plots.activities(plot.id).some((a) => a.id === act.id));
  assert.strictEqual(storage.get('seedAppVersion', 0), 5);
});

test('ensureApp() 之后旧 ensure() 不会再写入示例数据（兼容标记生效）', () => {
  fresh();
  seed.ensureApp();
  assert.strictEqual(seed.ensure(), false, 'ensure 不应在空用户存储上重播种示例');
  assert.strictEqual(storage.get('plots', []).length, 0);
  assert.strictEqual(storage.get('records', []).length, 0);
  assert.strictEqual(storage.get('settings', {}).activePlotId, '');
});

// ---------- 4. 旧版示例数据迁移 ----------
test('迁移：只删示例 plot_1..3 / rec_demo_* / act_1..8 与指向示例地块的数据，保留自建数据', () => {
  fresh();
  seed.ensure(); // 旧版示例数据
  // 用户自建数据
  const myPlot = addUserPlot();
  const myRec = addUserRecord(myPlot.id);
  const myAct = plots.addActivity(myPlot.id, { type: 'prune', date: '2026-12-14', title: '我的修剪', note: '保留' });
  // 用户曾用示例地块保存过记录/农事（应按规则移除）
  const recOnDemo = addUserRecord('plot_1');
  const actOnDemo = plots.addActivity('plot_1', { type: 'spray', date: '2026-12-14', title: '示例地上的农事' });
  // 旧设置：示例地块为当前地块 + 自定义昵称/偏好
  const oldSettings = getSettings();
  storage.set(
    'settings',
    Object.assign({}, oldSettings, {
      nickname: '老张果园',
      regionKey: 'luochuan',
      varietyKey: 'gala',
      fontScale: 'large',
      activePlotId: 'plot_1',
      subscription: { harvest: false, weather: true, price: true },
    })
  );

  assert.strictEqual(seed.ensureApp(), true);
  // 用户自建数据保留
  assert.ok(plots.get(myPlot.id), '自建地块应保留');
  assert.ok(records.get(myRec.id), '自建记录应保留');
  assert.ok(plots.activities(myPlot.id).some((a) => a.id === myAct.id), '自建农事应保留');
  // 示例数据全部清理
  const keepPlots = storage.get('plots', []);
  const keepRecords = storage.get('records', []);
  const keepActs = storage.get('activities', []);
  assert.strictEqual(keepPlots.length, 1);
  assert.strictEqual(keepPlots[0].id, myPlot.id);
  assert.ok(keepPlots.every((p) => !seed.isDemoPlotId(p.id)), '不应残留示例地块');
  assert.strictEqual(keepRecords.length, 1, '示例记录与指向示例地块的记录应移除');
  assert.strictEqual(keepRecords[0].id, myRec.id);
  assert.ok(keepRecords.every((r) => !seed.isDemoRecordId(r.id) && !seed.isDemoPlotId(r.plotId)));
  assert.strictEqual(keepActs.length, 1, '示例农事与指向示例地块的农事应移除');
  assert.strictEqual(keepActs[0].id, myAct.id);
  assert.ok(!records.get(recOnDemo.id), '指向示例地块的用户记录应移除');
  assert.ok(!plots.activities('plot_1').some((a) => a.id === actOnDemo.id));
  // 设置迁移
  const settings = getSettings();
  assert.strictEqual(settings.nickname, '老张果园', '自定义昵称保留');
  assert.strictEqual(settings.regionKey, 'luochuan', '用户地区偏好保留');
  assert.strictEqual(settings.varietyKey, 'gala', '用户品种偏好保留');
  assert.strictEqual(settings.fontScale, 'large', '设备字号偏好保留');
  assert.strictEqual(settings.subscription.harvest, false, '订阅偏好保留');
  assert.strictEqual(settings.subscription.price, true);
  assert.strictEqual(settings.activePlotId, myPlot.id, 'activePlotId 从示例地块回退到第一块自建地');
  assert.strictEqual(storage.get('seedAppVersion', 0), 5);
  assert.strictEqual(storage.get('seedVersion', 0), config.SEED_VERSION);
});

test('迁移：只有示例数据时清空为空用户；activePlotId 置空；再次 ensureApp 幂等', () => {
  fresh();
  seed.ensure();
  assert.strictEqual(seed.ensureApp(), true);
  assert.strictEqual(storage.get('plots', []).length, 0);
  assert.strictEqual(storage.get('records', []).length, 0);
  assert.strictEqual(storage.get('activities', []).length, 0);
  const settings = getSettings();
  assert.strictEqual(settings.activePlotId, '', '指向已删示例地块且无自建地时应置空');
  assert.strictEqual(settings.nickname, '果农');
  assert.strictEqual(seed.ensureApp(), false);
});

test('迁移：activePlotId 有效自建地保留；旧默认昵称「栖霞果农」迁移为「果农」', () => {
  fresh();
  seed.ensure();
  const p1 = plots.save({ name: '甲园', varietyKey: 'fuji', treeAge: 6, areaMu: 3, treeCount: 100, regionKey: 'yantai' });
  const p2 = plots.save({ name: '乙园', varietyKey: 'gala', treeAge: 5, areaMu: 2, treeCount: 80, regionKey: 'yantai' });
  storage.set('settings', Object.assign({}, getSettings(), { nickname: '栖霞果农', activePlotId: p2.id }));
  seed.ensureApp();
  const settings = getSettings();
  assert.strictEqual(settings.activePlotId, p2.id, '有效的自建 activePlotId 应保留');
  assert.strictEqual(settings.nickname, '果农', '旧默认昵称应迁移');
  assert.ok(plots.get(p1.id) && plots.get(p2.id));
});

test('迁移：空/缺失昵称回退「果农」，自定义昵称保留；设备偏好保留（无 plots 但有 settings）', () => {
  fresh();
  storage.set('settings', { fontScale: 'small', nickname: '' });
  assert.strictEqual(seed.ensureApp(), true);
  let settings = getSettings();
  assert.strictEqual(settings.nickname, '果农');
  assert.strictEqual(settings.fontScale, 'small', '仅字号偏好时也应保留');
  assert.strictEqual(settings.activePlotId, '');
  assert.strictEqual(settings.regionKey, config.DEFAULT_REGION);
  assert.deepStrictEqual(storage.get('plots', []), []);

  fresh();
  storage.set('settings', { nickname: '老李果园', fontScale: 'large', voiceEnabled: true });
  seed.ensureApp();
  settings = getSettings();
  assert.strictEqual(settings.nickname, '老李果园');
  assert.strictEqual(settings.fontScale, 'large');
  assert.strictEqual(settings.voiceEnabled, true, '未知设备偏好字段保留');
});

test('迁移：用户记录保留未知字段（lat/lon 等自建字段不丢）', () => {
  fresh();
  seed.ensure();
  const myPlot = plots.save({
    name: '带坐标园',
    varietyKey: 'fuji',
    treeAge: 6,
    areaMu: 4,
    treeCount: 160,
    regionKey: 'yantai',
    lat: 37.123,
    lon: 120.456,
    address: '某地某村',
  });
  seed.ensureApp();
  const kept = plots.get(myPlot.id);
  assert.ok(kept);
  assert.strictEqual(kept.lat, 37.123);
  assert.strictEqual(kept.lon, 120.456);
  assert.strictEqual(kept.address, '某地某村');
});

// ---------- 5. reset / resetApp / resetDemo ----------
test('reset()：清空本机数据并回到空用户状态（保留示例只读内容）', () => {
  fresh();
  seed.ensure();
  const plot = addUserPlot();
  addUserRecord(plot.id);
  plots.addActivity(plot.id, { type: 'spray', date: '2026-12-14', title: 'x' });
  storage.set('settings', Object.assign({}, getSettings(), { nickname: '老张', fontScale: 'large', activePlotId: plot.id }));
  assert.strictEqual(seed.reset(), true);
  assert.deepStrictEqual(storage.get('plots', []), []);
  assert.deepStrictEqual(storage.get('records', []), []);
  assert.deepStrictEqual(storage.get('activities', []), []);
  const settings = getSettings();
  assert.strictEqual(settings.nickname, '果农');
  assert.strictEqual(settings.activePlotId, '');
  assert.strictEqual(settings.fontScale, undefined, '清空本机数据后回到默认设置');
  assert.strictEqual(storage.get('seedAppVersion', 0), 5);
  // 示例仍可只读获取
  assert.strictEqual(seed.buildDemo().records.length, 4);
  assert.strictEqual(seed.ensure(), false, '清空后旧 ensure 不应再写入示例');
});

test('resetApp() 与 reset() 同义：清空 + ensureApp（空）', () => {
  fresh();
  seed.ensure();
  assert.strictEqual(typeof seed.resetApp, 'function');
  assert.strictEqual(seed.resetApp(), true);
  assert.strictEqual(storage.get('plots', []).length, 0);
  assert.strictEqual(storage.get('records', []).length, 0);
  assert.strictEqual(storage.get('settings', {}).activePlotId, '');
  assert.strictEqual(storage.get('seedAppVersion', 0), 5);
});

test('resetDemo()：清空 + ensure() 写入示例数据（供测试用）', () => {
  fresh();
  seed.ensureApp();
  const plot = addUserPlot();
  storage.set('settings', Object.assign({}, getSettings(), { nickname: '老张' }));
  assert.strictEqual(seed.resetDemo(), true);
  assert.strictEqual(storage.get('plots', []).length, 3);
  assert.strictEqual(storage.get('records', []).length, 4);
  assert.strictEqual(storage.get('activities', []).length, 8);
  assert.strictEqual(storage.get('settings', {}).activePlotId, 'plot_1');
  assert.strictEqual(storage.get('settings', {}).nickname, '果农');
  assert.strictEqual(storage.get('seedVersion', 0), config.SEED_VERSION);
  assert.strictEqual(Number(storage.get('seedAppVersion', 0)) || 0, 0, 'resetDemo 不写 seedAppVersion');
  assert.ok(!plots.get(plot.id), 'resetDemo 会清空之前的用户地块');
});

// ---------- 6. buildDemo() ----------
test('buildDemo()：返回 4 条示例记录（rec_demo_1..4）+ 3 示例地块 + 8 农事，图片为包内路径且文件存在', () => {
  fresh();
  const demo = seed.buildDemo();
  assert.strictEqual(demo.plots.length, 3);
  assert.strictEqual(demo.records.length, 4);
  assert.strictEqual(demo.activities.length, 8);
  assert.deepStrictEqual(demo.records.map((r) => r.id), seed.DEMO_IDS.records);
  assert.deepStrictEqual(demo.plots.map((p) => p.id), seed.DEMO_IDS.plots);
  assert.deepStrictEqual(demo.activities.map((a) => a.id), seed.DEMO_IDS.activities);
  demo.records.forEach((r) => {
    assert.ok(r.image.indexOf('/images/samples/') === 0, '示例记录图片应为包内示例图路径：' + r.image);
    assert.ok(fs.existsSync(path.join(MP, r.image.slice(1))), '示例图片不存在：' + r.image);
    assert.ok(r.counts && r.total > 0);
    assert.ok(r.advice && r.advice.title);
    assert.strictEqual(r.engineLabel, '演示数据');
    assert.ok(Array.isArray(r.detections) && r.detections.length === r.total);
  });
});

test('buildDemo()：只读不写存储（空存储调用后仍为空，settings/版本标记均不产生）', () => {
  fresh();
  const demo = seed.buildDemo();
  assert.strictEqual(demo.records.length, 4);
  assert.strictEqual(storage.get('plots', null), null, 'buildDemo 不应写 plots');
  assert.strictEqual(storage.get('records', null), null, 'buildDemo 不应写 records');
  assert.strictEqual(storage.get('activities', null), null, 'buildDemo 不应写 activities');
  assert.strictEqual(storage.get('settings', null), null, 'buildDemo 不应写 settings');
  assert.strictEqual(storage.get('seedVersion', 0), 0);
  assert.strictEqual(storage.get('seedAppVersion', 0), 0);
});

test('buildDemo()：每次返回独立副本，修改不影响下一次调用', () => {
  fresh();
  const a = seed.buildDemo();
  a.plots[0].name = '被改名';
  a.records[0].id = 'rec_hack';
  a.activities[0].title = '被改标题';
  const b = seed.buildDemo();
  assert.strictEqual(b.plots[0].name, '东坡 3 号园');
  assert.strictEqual(b.records[0].id, 'rec_demo_1');
  assert.strictEqual(b.activities[0].title, '冬季修剪');
});

test('buildDemo() 与 ensureApp 空存储互不影响：空用户下示例齐全且存储仍为空', () => {
  fresh();
  seed.ensureApp();
  const demo = seed.buildDemo();
  assert.strictEqual(demo.records.length, 4);
  assert.strictEqual(storage.get('records', []).length, 0);
  assert.strictEqual(storage.get('plots', []).length, 0);
  assert.strictEqual(records.list().length, 0);
  assert.strictEqual(records.demoList().length, 4);
  assert.strictEqual(records.demoGet('rec_demo_2').id, 'rec_demo_2');
  assert.strictEqual(records.demoGet('rec_missing'), null);
});

// ---------- 7. records 服务示例方法 ----------
test('records.demoList() 倒序返回 4 条示例；demoGet() 命中；示例 id 不会被 save 复用', () => {
  fresh();
  seed.ensureApp();
  const list = records.demoList();
  assert.strictEqual(list.length, 4);
  for (let i = 0; i < list.length - 1; i++) assert.ok(list[i].createdAtTs >= list[i + 1].createdAtTs, '示例记录应倒序');
  assert.strictEqual(records.demoGet('rec_demo_4').plotName, '河滩试验园');
  // 即使传入 rec_demo_1 作为 id，也按新记录生成 rec_ 随机 id，不覆盖示例
  const saved = records.save({ id: 'rec_demo_1', counts: { unripe: 1, mature: 1, overripe: 0 }, total: 2, image: '/x.jpg' });
  assert.ok(saved.id.indexOf('rec_demo_') !== 0, '不能生成示例 id：' + saved.id);
  assert.ok(/^rec_/.test(saved.id));
  assert.strictEqual(records.list().length, 1);
  // 示例只读：demoGet 仍返回原始示例
  assert.strictEqual(records.demoGet('rec_demo_1').total, 26);
});

test('records：excludeDemo 让示例记录不计入 list/stats/listByDate（默认行为不变）', () => {
  fresh();
  seed.resetDemo(); // 旧版示例数据在存储中
  // 默认（示例种子模式）保持原语义，旧测试可继续把示例当数据
  assert.strictEqual(records.list().length, 4);
  assert.strictEqual(records.stats().count, 4);
  // 记录页口径：示例不计入
  assert.strictEqual(records.list({ excludeDemo: true }).length, 0);
  assert.strictEqual(records.stats({ excludeDemo: true }).count, 0);
  assert.strictEqual(records.stats({ excludeDemo: true }).totalApples, 0);
  assert.deepStrictEqual(records.listByDate({ excludeDemo: true }), []);
  // 加入用户记录后只统计用户记录
  const plot = plots.save({ name: '口径园', varietyKey: 'fuji', treeAge: 6, areaMu: 3, treeCount: 120, regionKey: 'yantai' });
  const rec = addUserRecord(plot.id);
  const st = records.stats({ excludeDemo: true });
  assert.strictEqual(st.count, 1);
  assert.strictEqual(st.totalApples, 10);
  assert.strictEqual(st.byPlot.length, 1);
  assert.strictEqual(st.byPlot[0].plotId, plot.id);
  assert.deepStrictEqual(records.list({ excludeDemo: true }).map((r) => r.id), [rec.id]);
  const groups = records.listByDate({ excludeDemo: true });
  assert.strictEqual(groups.reduce((s, g) => s + g.items.length, 0), 1);
  assert.strictEqual(groups[0].items[0].id, rec.id);
  // 按地块筛选同样排除示例
  assert.strictEqual(records.list({ plotId: 'plot_1', excludeDemo: true }).length, 0);
  assert.strictEqual(records.stats({ plotId: plot.id, excludeDemo: true }).count, 1);
});

// ---------- 汇总 ----------
console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
if (failures.length) {
  failures.forEach((f) => {
    console.log('\n[' + f.name + ']');
    console.log(f.error && f.error.stack);
  });
  process.exit(1);
}
