// services/__tests__/storage-services.test.js — records/plots 服务 Node 单测
// 运行：node miniprogram/services/__tests__/storage-services.test.js
// utils/storage 在 Node 环境自动使用内存实现，用 __resetMemory() 隔离用例。
const assert = require('assert');
const storage = require('../../utils/storage');
const fmt = require('../../utils/format');
const config = require('../../config/index');
const seed = require('../../data/seed');
const records = require('../records');
const plots = require('../plots');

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
  seed.ensure();
}

function approx(a, b, eps) {
  return Math.abs(Number(a) - Number(b)) < (eps || 1e-9);
}

console.log('\n[records/plots 服务单测] ' + new Date().toISOString());

// ---------- 1. seed 数据与读取 ----------
test('seed 写入 3 块地块 / 4 条记录，记录按 createdAtTs 倒序', () => {
  fresh();
  assert.strictEqual(plots.list().length, 3);
  const list = records.list();
  assert.strictEqual(list.length, 4);
  assert.strictEqual(list[0].id, 'rec_demo_1');
  for (let i = 0; i < list.length - 1; i++) {
    assert.ok(list[i].createdAtTs >= list[i + 1].createdAtTs, '记录未按时间倒序');
  }
});

test('get 命中与未命中', () => {
  fresh();
  assert.ok(records.get('rec_demo_1'));
  assert.strictEqual(records.get('rec_missing'), null);
  assert.ok(plots.get('plot_1'));
  assert.strictEqual(plots.get('plot_missing'), null);
});

test('list({plotId}) 地块筛选', () => {
  fresh();
  assert.strictEqual(records.list({ plotId: 'plot_1' }).length, 2);
  assert.strictEqual(records.list({ plotId: 'plot_2' }).length, 1);
  assert.strictEqual(records.list({ plotId: 'plot_3' }).length, 1);
  assert.strictEqual(records.list({ plotId: 'plot_none' }).length, 0);
});

// ---------- 2. 保存记录 ----------
test('save 生成 rec_ id、补全 ratios/yieldKg/engineLabel，并置顶 + 刷新地块 updatedAt', () => {
  fresh();
  const before = plots.get('plot_2').updatedAt;
  const saved = records.save({
    plotId: 'plot_2',
    image: '/images/samples/orchard_ripe.jpg',
    imageWidth: 720,
    imageHeight: 405,
    source: 'camera',
    engine: 'cloud',
    counts: { unripe: 2, mature: 6, overripe: 2 },
    total: 10,
    detections: [{ id: 0, cls: 1, label: 'mature', conf: 0.9, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }],
  });
  assert.ok(/^rec_/.test(saved.id), 'id 未生成 rec_ 前缀');
  assert.strictEqual(saved.total, 10);
  assert.ok(approx(saved.ratios.mature, 0.6), 'ratios 未按 counts/total 计算');
  assert.ok(approx(saved.yieldKg, 2.2), 'yieldKg 未按 10 果 × 220g 计算');
  assert.strictEqual(saved.engine, 'cloud');
  assert.strictEqual(saved.engineLabel, '云端识别');
  assert.strictEqual(saved.plotName, '南岭 1 号园');
  assert.ok(saved.createdAtTs > 0 && saved.createdAt, '未写 createdAt/createdAtTs');
  assert.strictEqual(records.list()[0].id, saved.id, '新记录未置顶');
  assert.notStrictEqual(plots.get('plot_2').updatedAt, before, '地块 updatedAt 未刷新');
  assert.strictEqual(records.list().length, 5);
});

test('save 无 plotId 时记录为「未关联地块」，engine 缺省为 demo', () => {
  fresh();
  const rec = records.save({ counts: { unripe: 1, mature: 1, overripe: 0 }, total: 2, image: '/x.jpg' });
  assert.strictEqual(rec.plotId, '');
  assert.strictEqual(rec.plotName, '未关联地块');
  assert.strictEqual(rec.engine, 'demo');
  assert.strictEqual(rec.engineLabel, '演示数据');
});

// ---------- 3. 删除记录 ----------
test('remove 删除记录且不影响地块', () => {
  fresh();
  const target = records.list()[0];
  records.remove(target.id);
  assert.strictEqual(records.get(target.id), null);
  assert.strictEqual(records.list().length, 3);
  assert.strictEqual(plots.get('plot_1') !== null, true);
});

// ---------- 4. 分组 ----------
test('listByDate 用 relativeGroup 分组（seed 记录落在最近 7 天/更早）', () => {
  fresh();
  const groups = records.listByDate();
  assert.deepStrictEqual(groups.map((g) => g.label), ['最近 7 天', '更早']);
  assert.strictEqual(groups.reduce((s, g) => s + g.items.length, 0), 4);
});

test('listByDate 保存后出现「今天」分组', () => {
  fresh();
  const rec = records.save({ counts: { unripe: 0, mature: 3, overripe: 0 }, total: 3, image: '/x.jpg' }, { plotId: 'plot_1' });
  const groups = records.listByDate();
  assert.strictEqual(groups[0].label, '今天');
  assert.strictEqual(groups[0].items[0].id, rec.id);
});

// ---------- 5. 统计聚合 ----------
test('stats 计算次数/累计果实/加权平均适熟/累计估重/按地块聚合', () => {
  fresh();
  const st = records.stats();
  const list = records.list();
  assert.strictEqual(st.count, 4);
  assert.strictEqual(st.totalApples, list.reduce((s, r) => s + r.total, 0));
  assert.strictEqual(st.totalApples, st.byPlot.reduce((s, p) => s + p.totalApples, 0));
  const matureSum = list.reduce((s, r) => s + r.counts.mature, 0);
  assert.ok(approx(st.avgSuitable, matureSum / st.totalApples), '平均适熟未按加权口径');
  assert.ok(st.yieldKg > 0, '累计估重应大于 0');
  assert.strictEqual(st.byPlot.length, 3);
  const p1 = st.byPlot.find((p) => p.plotId === 'plot_1');
  assert.strictEqual(p1.plotName, '东坡 3 号园');
  assert.strictEqual(p1.count, 2);
});

test('stats({plotId}) 支持按地块过滤（契约扩展参数）', () => {
  fresh();
  const st = records.stats({ plotId: 'plot_1' });
  assert.strictEqual(st.count, 2);
  assert.strictEqual(st.byPlot.length, 1);
  assert.strictEqual(st.byPlot[0].plotName, '东坡 3 号园');
  assert.strictEqual(st.byPlot[0].totalApples, records.list({ plotId: 'plot_1' }).reduce((s, r) => s + r.total, 0));
});

// ---------- 6. 空数据 ----------
test('空存储下各聚合接口返回空值而非报错', () => {
  storage.__resetMemory();
  assert.deepStrictEqual(plots.list(), []);
  assert.deepStrictEqual(records.list(), []);
  assert.deepStrictEqual(records.listByDate(), []);
  assert.strictEqual(records.stats().count, 0);
  assert.strictEqual(records.stats().avgSuitable, 0);
  assert.strictEqual(records.stats().yieldKg, 0);
  const sum = plots.summary();
  assert.strictEqual(sum.plotCount, 0);
  assert.strictEqual(sum.areaMu, 0);
  assert.strictEqual(sum.treeCount, 0);
  assert.strictEqual(sum.latestRecordAt, '');
  assert.deepStrictEqual(plots.plotInsights('plot_1').records, []);
  assert.strictEqual(plots.plotInsights('plot_1').latest, null);
});

// ---------- 7. 地块保存 / 编辑 / 校验 ----------
test('plots.save 新增：生成 plot_ id、补全品种/地区名、写创建与更新时间', () => {
  fresh();
  const created = plots.save({
    name: '测试园',
    varietyKey: 'gala',
    treeAge: 6,
    areaMu: 3.5,
    treeCount: 200,
    regionKey: 'luochuan',
    note: '单测地块',
  });
  assert.ok(/^plot_/.test(created.id));
  assert.strictEqual(created.name, '测试园');
  assert.strictEqual(created.varietyName, '嘎啦');
  assert.strictEqual(created.regionName, config.getRegion('luochuan').name);
  assert.strictEqual(created.treeAge, 6);
  assert.strictEqual(created.areaMu, 3.5);
  assert.strictEqual(created.treeCount, 200);
  assert.ok(created.createdAt && created.createdAt === created.updatedAt);
  assert.strictEqual(plots.list().length, 4);
});

test('plots.save 编辑：保持 id/createdAt，更新品种与更新时间', () => {
  fresh();
  const created = plots.save({ name: '编辑前', varietyKey: 'gala', treeAge: 6, areaMu: 3, treeCount: 150, regionKey: 'yantai' });
  const edited = plots.save({ id: created.id, name: '编辑后', varietyKey: 'venus', treeAge: 7, areaMu: 4, treeCount: 220, regionKey: 'yantai' });
  assert.strictEqual(edited.id, created.id);
  assert.strictEqual(edited.createdAt, created.createdAt);
  assert.strictEqual(edited.name, '编辑后');
  assert.strictEqual(edited.varietyName, '维纳斯黄金');
  assert.strictEqual(plots.get(created.id).name, '编辑后');
  assert.strictEqual(plots.list().length, 4);
});

test('plots.save 名称必填校验', () => {
  fresh();
  assert.throws(() => plots.save({ name: '   ' }), /地块名称不能为空/);
  assert.throws(() => plots.save({}), /地块名称不能为空/);
});

// ---------- 8. 农事记录 ----------
test('activities 按日期倒序；addActivity/removeActivity 生效', () => {
  fresh();
  const before = plots.activities('plot_1');
  assert.strictEqual(before.length, 4);
  for (let i = 0; i < before.length - 1; i++) {
    assert.ok(String(before[i].date) >= String(before[i + 1].date), '农事记录未按日期倒序');
  }
  const act = plots.addActivity('plot_1', { type: 'spray', date: '2026-12-10', title: '测试喷药', note: '叶面均匀' });
  assert.ok(/^act_/.test(act.id));
  assert.strictEqual(act.plotId, 'plot_1');
  assert.strictEqual(act.type, 'spray');
  assert.strictEqual(act.typeName, '喷药');
  assert.strictEqual(act.title, '测试喷药');
  assert.strictEqual(plots.activities('plot_1').length, 5);
  plots.removeActivity(act.id);
  assert.strictEqual(plots.activities('plot_1').length, 4);
  assert.throws(() => plots.addActivity('', { type: 'spray' }), /缺少地块/);
});

test('addActivity 缺省标题用类型名、缺省日期为今天', () => {
  fresh();
  const act = plots.addActivity('plot_2', { type: 'fertilize' });
  assert.strictEqual(act.title, '施肥');
  assert.strictEqual(act.typeName, '施肥');
  assert.strictEqual(act.date, fmt.ymd(new Date()));
});

// ---------- 9. 删除地块 ----------
test('remove 地块：农事记录一并清理，识别记录保留并返回保留条数', () => {
  fresh();
  const np = plots.save({ name: '待删园', varietyKey: 'fuji', treeAge: 8, areaMu: 2, treeCount: 100, regionKey: 'yantai' });
  const rec = records.save({ counts: { unripe: 0, mature: 1, overripe: 0 }, total: 1, image: '/x.jpg' }, { plotId: np.id });
  plots.addActivity(np.id, { type: 'spray', date: fmt.ymd(new Date()), title: '喷药' });
  assert.strictEqual(plots.activities(np.id).length, 1);
  const kept = plots.remove(np.id);
  assert.strictEqual(kept, 1);
  assert.strictEqual(plots.get(np.id), null);
  assert.ok(records.get(rec.id), '地块删除后记录应保留');
  assert.strictEqual(records.list({ plotId: np.id }).length, 1);
  assert.strictEqual(plots.activities(np.id).length, 0);
});

// ---------- 10. 汇总与洞察 ----------
test('summary 汇总地块数/总面积/总树数/加权平均适熟/预计产量/最近记录时间', () => {
  fresh();
  const sum = plots.summary();
  assert.strictEqual(sum.plotCount, 3);
  assert.strictEqual(sum.areaMu, 25.5);
  assert.strictEqual(sum.treeCount, 860);
  // 420 × min(15+8×5,110) + 260 × min(15+12×5,110) + 180 × min(15+5×5,110)
  assert.strictEqual(sum.yieldKg, 420 * 55 + 260 * 75 + 180 * 40);
  const st = records.stats();
  assert.ok(approx(sum.avgSuitable, st.avgSuitable), 'summary 平均适熟应与记录统计一致');
  assert.strictEqual(sum.latestRecordAt, records.list()[0].createdAt);
});

test('plotInsights 返回记录/趋势/最新/平均适熟/预计产量/农事数', () => {
  fresh();
  const ins = plots.plotInsights('plot_1');
  const desc = records.list({ plotId: 'plot_1' });
  assert.strictEqual(ins.records.length, 2);
  assert.strictEqual(ins.latest.id, desc[0].id);
  assert.strictEqual(ins.trend.length, 2);
  const asc = desc.slice().reverse();
  assert.deepStrictEqual(ins.trend.map((t) => t.date), asc.map((r) => fmt.md(r.createdAtTs)));
  ins.trend.forEach((t) => assert.ok(t.suitable >= 0 && t.suitable <= 100, 'trend.suitable 应为 0~100 百分数'));
  assert.strictEqual(ins.activityCount, 4);
  assert.strictEqual(ins.yieldKg, 420 * 55);
  const mature = desc.reduce((s, r) => s + r.counts.mature, 0);
  const total = desc.reduce((s, r) => s + r.total, 0);
  assert.ok(approx(ins.avgSuitable, mature / total));
});

test('plotInsights 对无记录地块返回空结构且不报错', () => {
  fresh();
  const np = plots.save({ name: '无记录园', varietyKey: 'fuji', treeAge: 4, areaMu: 1.2, treeCount: 60, regionKey: 'yantai' });
  const ins = plots.plotInsights(np.id);
  assert.deepStrictEqual(ins.records, []);
  assert.deepStrictEqual(ins.trend, []);
  assert.strictEqual(ins.latest, null);
  assert.strictEqual(ins.avgSuitable, 0);
  assert.strictEqual(ins.yieldKg, 60 * 35); // 15 + 4×5 = 35 kg/株
  assert.strictEqual(ins.activityCount, 0);
});

// ---------- 11. 地块位置 / 当前地块 ----------
test('plots.save 兼容 lat/lon/address/city：新增写入、编辑保留、显式 null 清除', () => {
  fresh();
  const created = plots.save({
    name: '定位测试园',
    varietyKey: 'fuji',
    treeCount: 120,
    treeAge: 7,
    regionKey: 'yantai',
    lat: 37.3052,
    lon: 120.8421,
    address: '山东省烟台市栖霞市桃村镇东坡村',
    city: '烟台市',
  });
  assert.strictEqual(created.lat, 37.3052);
  assert.strictEqual(created.lon, 120.8421);
  assert.strictEqual(created.address, '山东省烟台市栖霞市桃村镇东坡村');
  assert.strictEqual(created.city, '烟台市');
  assert.strictEqual(plots.hasLocation(created), true);
  assert.strictEqual(plots.coordText(created), '37.3052, 120.8421');

  // 编辑时不传坐标字段 → 保留原坐标
  const edited = plots.save({ id: created.id, name: '定位测试园改', treeCount: 150 });
  assert.strictEqual(edited.lat, 37.3052);
  assert.strictEqual(edited.address, '山东省烟台市栖霞市桃村镇东坡村');

  // 显式 null / '' → 清除位置
  const cleared = plots.save({ id: created.id, name: '定位测试园改', lat: null, lon: null, address: '', city: '' });
  assert.strictEqual(cleared.lat, undefined);
  assert.strictEqual(cleared.lon, undefined);
  assert.strictEqual(cleared.address, undefined);
  assert.strictEqual(cleared.city, undefined);
  assert.strictEqual(plots.hasLocation(plots.get(created.id)), false);
});

test('plots 历史无坐标地块：hasLocation/coordText/locationText 安全返回', () => {
  fresh();
  const np = plots.save({ name: '无坐标历史园', varietyKey: 'fuji', treeCount: 80, treeAge: 6 });
  assert.strictEqual(plots.hasLocation(np), false);
  assert.strictEqual(plots.coordText(np), '');
  assert.strictEqual(plots.locationText(np), '');
  assert.strictEqual(plots.hasLocation(null), false);
  assert.strictEqual(plots.locationText(null), '');
});

test('getActiveId/setActiveId/getActive：读写 storage gs:settings 并回退第一块地', () => {
  fresh();
  assert.strictEqual(plots.getActiveId(), 'plot_1');
  assert.strictEqual(plots.getActive().name, '东坡 3 号园');
  plots.setActiveId('plot_2');
  assert.strictEqual(storage.get('settings', {}).activePlotId, 'plot_2');
  assert.strictEqual(plots.getActiveId(), 'plot_2');
  assert.strictEqual(plots.getActive().name, '南岭 1 号园');
  plots.setActiveId('');
  assert.strictEqual(storage.get('settings', {}).activePlotId, undefined);
  assert.strictEqual(plots.getActiveId(), plots.list()[0].id);
});

test('getActiveId：当前地块被删除后回退，空数据返回空串/null', () => {
  fresh();
  plots.setActiveId('plot_3');
  plots.remove('plot_3');
  assert.strictEqual(storage.get('settings', {}).activePlotId, undefined);
  assert.ok(plots.getActiveId());
  storage.__resetMemory();
  assert.strictEqual(plots.getActiveId(), '');
  assert.strictEqual(plots.getActive(), null);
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
