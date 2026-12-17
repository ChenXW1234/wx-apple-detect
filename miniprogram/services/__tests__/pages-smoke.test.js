// services/__tests__/pages-smoke.test.js — 页面逻辑无头冒烟测试（Node 环境模拟 wx/Page）
// 运行：node miniprogram/services/__tests__/pages-smoke.test.js
// 目的：在不启动微信开发者工具的前提下，验证 5 个页面 onLoad/onShow/交互回调的数据与跳转。
const assert = require('assert');
const config = require('../../config/index');
const storage = require('../../utils/storage');
const seed = require('../../data/seed');
const records = require('../records');
const plots = require('../plots');

const navStack = [];
const tabStack = [];
const previewCalls = [];
const modalTexts = [];
const toastTitles = [];
let modalConfirm = false;

global.wx = {
  showToast(opt) {
    toastTitles.push(opt && opt.title);
  },
  showModal(opt) {
    modalTexts.push(opt && opt.content);
    setTimeout(() => {
      if (opt && opt.success) opt.success({ confirm: modalConfirm, cancel: !modalConfirm });
    }, 0);
  },
  showLoading() {},
  hideLoading() {},
  vibrateShort() {},
  setNavigationBarTitle() {},
  navigateTo(opt) {
    navStack.push(opt.url);
  },
  switchTab(opt) {
    tabStack.push(opt.url);
  },
  navigateBack() {
    navStack.push('back');
  },
  redirectTo(opt) {
    navStack.push(opt.url);
  },
  previewImage(opt) {
    previewCalls.push(opt);
  },
  stopPullDownRefresh() {},
};

function setByPath(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function createPage(relPath) {
  let cfg = null;
  const prev = global.Page;
  global.Page = (opts) => {
    cfg = opts;
  };
  const abs = require.resolve('../../pages/' + relPath);
  delete require.cache[abs];
  require(abs);
  global.Page = prev;
  if (!cfg) throw new Error('页面未调用 Page(): ' + relPath);
  const page = {};
  Object.keys(cfg).forEach((k) => {
    page[k] = cfg[k];
  });
  page.data = JSON.parse(JSON.stringify(cfg.data || {}));
  page.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => setByPath(this.data, k, patch[k]));
    if (cb) cb.call(this);
  };
  page.getTabBar = function () {
    return {
      data: { selected: -1 },
      setData(p) {
        this.data.selected = p.selected;
      },
    };
  };
  return page;
}

function fresh() {
  storage.__resetMemory();
  seed.ensure();
}

// 第五轮：新用户空数据（ensureApp），记录/详情页测试用自建数据
function freshUser() {
  storage.__resetMemory();
  seed.ensureApp();
}

function addPlot(name) {
  return plots.save({ name: name, varietyKey: 'fuji', treeAge: 6, areaMu: 3, treeCount: 120, regionKey: 'yantai' });
}

function addRecord(plot, counts, engine) {
  const c = counts || { unripe: 2, mature: 6, overripe: 2 };
  const total = (Number(c.unripe) || 0) + (Number(c.mature) || 0) + (Number(c.overripe) || 0);
  return records.save(
    {
      counts: c,
      total: total,
      image: '/images/samples/orchard_ripe.jpg',
      source: 'camera',
      engine: engine || 'cloud',
      advice: {
        code: 'trial',
        title: '可以试采',
        summary: '适熟比例处于试采区间，先采着色好的果。',
        daysToPick: 2,
        suitableRatio: total ? c.mature / total : 0,
        confidence: 0.8,
        evidence: ['适熟比例测试数据'],
        risks: [],
        actions: [{ text: '先采适熟果', deadline: '2 天内' }],
      },
    },
    { plotId: plot ? plot.id : '' }
  );
}

function fmtYmdhm(ts) {
  const d = new Date(ts);
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function backdateRecord(id, daysAgo) {
  const ts = Date.now() - daysAgo * 86400000;
  const list = storage.get('records', []).map((r) => (r && r.id === id ? Object.assign({}, r, { createdAtTs: ts, createdAt: fmtYmdhm(ts) }) : r));
  storage.set('records', list);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
const failures = [];

async function test(name, fn) {
  navStack.length = 0;
  tabStack.length = 0;
  previewCalls.length = 0;
  modalTexts.length = 0;
  toastTitles.length = 0;
  modalConfirm = false;
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message));
  }
}

const tests = [];
function define(name, fn) {
  tests.push({ name: name, fn: fn });
}

// ======================= pages/records =======================
define('pages/records：统计卡 / 地块 chips / 日期分组（仅用户记录）', async () => {
  freshUser();
  const plot = addPlot('我的测试园');
  addRecord(plot);
  const r2 = addRecord(plot, { unripe: 1, mature: 3, overripe: 1 });
  backdateRecord(r2.id, 3);
  const page = createPage('records/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.stats.count, 2);
  assert.strictEqual(page.data.totalRecordCount, 2);
  assert.strictEqual(page.data.stats.totalApples, 15);
  assert.strictEqual(page.data.chips.length, 2, '仅 全部 + 用户地块');
  assert.ok(page.data.chips.every((c) => c.id !== 'plot_1' && !seed.isDemoPlotId(c.id)));
  assert.deepStrictEqual(page.data.groups.map((g) => g.label), ['今天', '最近 7 天']);
  assert.strictEqual(page.data.groups.reduce((s, g) => s + g.items.length, 0), 2);
  const first = page.data.groups[0].items[0];
  assert.ok(first.time && first.suitableText.indexOf('%') >= 0, '记录展示字段缺失');
  assert.ok(first.counts && first.total > 0);
  assert.strictEqual(page.data.hasAnyRecord, true);
  // 示例只读区常驻且不计入统计
  assert.strictEqual(page.data.demoRecords.length, 4);
  assert.deepStrictEqual(page.data.demoRecords.map((d) => d.id), seed.DEMO_IDS.records);
  assert.strictEqual(page.data.demoRecords[0].image.indexOf('/images/samples/'), 0);
  assert.ok(page.data.demoRecords[0].suitableText.indexOf('%') >= 0);
});

define('pages/records：地块筛选 / 清除筛选 / 跳转（示例不计入筛选）', async () => {
  freshUser();
  const plotA = addPlot('A 园');
  const plotB = addPlot('B 园');
  const plotC = addPlot('C 园');
  addRecord(plotA);
  const recA2 = addRecord(plotA);
  addRecord(plotC);
  const page = createPage('records/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.chips.length, 4);
  assert.strictEqual(page.data.groups.reduce((s, g) => s + g.items.length, 0), 3);
  page.onTapChip({ currentTarget: { dataset: { id: plotA.id } } });
  assert.strictEqual(page.data.activePlotId, plotA.id);
  assert.strictEqual(page.data.stats.count, 2);
  assert.strictEqual(page.data.groups.reduce((s, g) => s + g.items.length, 0), 2);
  assert.strictEqual(page.data.demoRecords.length, 4, '示例区不随筛选变化');
  const chipA = page.data.chips.filter((c) => c.id === plotA.id)[0];
  assert.strictEqual(chipA.count, 2);
  page.onTapChip({ currentTarget: { dataset: { id: plotB.id } } });
  assert.strictEqual(page.data.stats.count, 0);
  assert.strictEqual(page.data.filteredEmpty, true);
  assert.strictEqual(page.data.groups.length, 0);
  assert.strictEqual(page.data.demoRecords.length, 4);
  page.onClearFilter();
  assert.strictEqual(page.data.activePlotId, '');
  assert.strictEqual(page.data.stats.count, 3);
  page.onOpenRecord({ currentTarget: { dataset: { id: recA2.id } } });
  assert.ok(navStack.some((u) => u.indexOf('/pages/record-detail/index?id=' + recA2.id) >= 0));
  page.onOpenDemoRecord({ currentTarget: { dataset: { id: 'rec_demo_2' } } });
  assert.ok(navStack.some((u) => u.indexOf('/pages/record-detail/index?id=rec_demo_2&demo=1') >= 0));
  page.onGoDetect();
  assert.ok(tabStack.some((u) => u.indexOf('/pages/detect/index') >= 0));
  page.onGoOrchard();
  assert.ok(navStack.some((u) => u.indexOf('/pages/orchard/index') >= 0));
  page.onPullDownRefresh();
  const share = page.onShareAppMessage();
  assert.ok(share.path.indexOf('/pages/records/index') >= 0);
});

define('pages/records：空用户展示空态 + 常驻 4 条示例（不计入统计）', async () => {
  freshUser();
  const page = createPage('records/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.hasAnyRecord, false);
  assert.deepStrictEqual(page.data.groups, []);
  assert.strictEqual(page.data.stats.count, 0);
  assert.strictEqual(page.data.totalRecordCount, 0);
  assert.strictEqual(page.data.demoRecords.length, 4);
  assert.deepStrictEqual(page.data.demoRecords.map((d) => d.id), seed.DEMO_IDS.records);
  assert.ok(page.data.demoRecords.every((d) => d.image && d.image.indexOf('/images/samples/') === 0));
  assert.strictEqual(records.list().length, 0);
});

define('pages/records：存储里混入旧示例数据时也不计入用户统计/筛选', async () => {
  storage.__resetMemory();
  seed.resetDemo(); // 旧版示例数据在存储里
  const plot = plots.save({ name: '自建园', varietyKey: 'fuji', treeAge: 5, areaMu: 2, treeCount: 90, regionKey: 'yantai' });
  const rec = records.save({ counts: { unripe: 1, mature: 4, overripe: 0 }, total: 5, image: '/x.jpg', engine: 'cloud' }, { plotId: plot.id });
  const page = createPage('records/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.stats.count, 1, '示例记录不应计入用户统计');
  assert.strictEqual(page.data.totalRecordCount, 1);
  assert.strictEqual(page.data.chips.length, 2, '示例地块不应出现在筛选中');
  assert.ok(page.data.chips.every((c) => !seed.isDemoPlotId(c.id)));
  assert.strictEqual(page.data.groups.reduce((s, g) => s + g.items.length, 0), 1);
  assert.strictEqual(page.data.groups[0].items[0].id, rec.id);
  assert.strictEqual(page.data.demoRecords.length, 4);
  assert.strictEqual(page.data.demoRecords[0].id, 'rec_demo_1');
});

// ======================= pages/orchard =======================
define('pages/orchard：汇总卡 / 地块卡片 / 跳转', async () => {
  fresh();
  const page = createPage('orchard/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.hasPlots, true);
  assert.strictEqual(page.data.plots.length, 3);
  assert.strictEqual(page.data.summary.plotCount, 3);
  assert.strictEqual(page.data.summary.areaText, '25.5');
  assert.strictEqual(page.data.summary.treeCount, 860);
  assert.strictEqual(page.data.summary.yieldText, '49.80 吨');
  const p1 = page.data.plots.filter((p) => p.id === 'plot_1')[0];
  assert.strictEqual(p1.hasRecord, true);
  assert.strictEqual(p1.recordCount, 2);
  assert.strictEqual(p1.activityCount, 4);
  assert.strictEqual(p1.segments.length, 3);
  assert.strictEqual(p1.ringText, '50%');
  page.onOpenPlot({ currentTarget: { dataset: { id: 'plot_2' } } });
  assert.ok(navStack.some((u) => u.indexOf('/pages/plot-detail/index?id=plot_2') >= 0));
  page.onAddPlot();
  assert.ok(navStack.some((u) => u.indexOf('/pages/plot-edit/index') >= 0));
  page.onDetect();
  assert.ok(tabStack.some((u) => u.indexOf('/pages/detect/index') >= 0));
  page.onGoRecords();
  assert.ok(tabStack.some((u) => u.indexOf('/pages/records/index') >= 0));
  page.onPullDownRefresh();
});

define('pages/orchard：无地块展示空态', async () => {
  storage.__resetMemory();
  const page = createPage('orchard/index.js');
  page.onLoad({});
  page.onShow();
  assert.strictEqual(page.data.hasPlots, false);
  assert.strictEqual(page.data.summary.plotCount, 0);
});

// ======================= pages/plot-edit =======================
define('pages/plot-edit：新增表单校验与保存', async () => {
  fresh();
  const page = createPage('plot-edit/index.js');
  page.onLoad({});
  assert.strictEqual(page.data.mode, 'create');
  assert.strictEqual(page.data.varietyName, configVarietyName());
  assert.strictEqual(page.validate(), false);
  assert.ok(page.data.errors.name);
  page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '西坡试验园' } });
  page.onInput({ currentTarget: { dataset: { field: 'treeAge' } }, detail: { value: '99' } });
  assert.strictEqual(page.validate(), false);
  assert.ok(page.data.errors.treeAge);
  page.onInput({ currentTarget: { dataset: { field: 'treeAge' } }, detail: { value: '6' } });
  page.onInput({ currentTarget: { dataset: { field: 'areaMu' } }, detail: { value: '3.5' } });
  page.onInput({ currentTarget: { dataset: { field: 'treeCount' } }, detail: { value: '200' } });
  assert.ok(page.data.yieldText.length > 0, '库存量预览未计算');
  assert.strictEqual(page.data.errors.treeAge, '');
  page.onVarietyChange({ detail: { value: 1 } });
  // 第五轮起地区 picker 首项为「不指定」，产区索引需 +1；名称必填 + 位置/地址至少一项
  page.onRegionChange({ detail: { value: config.REGIONS.findIndex((r) => r.key === 'luochuan') + 1 } });
  assert.strictEqual(page.data.varietyName, '嘎啦');
  assert.strictEqual(page.data.regionName, config.REGIONS.find((r) => r.key === 'luochuan').name);
  assert.strictEqual(page.validate(), false, '未绑定位置/地址时不可保存');
  page.onLocFieldInput({ currentTarget: { dataset: { field: 'address' } }, detail: { value: '山东省烟台市栖霞市测试村' } });
  assert.strictEqual(page.validate(), true);
  page.onSubmit();
  assert.strictEqual(plots.list().length, 4);
  const created = plots.list().filter((p) => p.name === '西坡试验园')[0];
  assert.ok(created, '地块未保存');
  assert.strictEqual(created.varietyKey, 'gala');
  assert.strictEqual(created.treeCount, 200);
  assert.strictEqual(created.treeAge, 6);
  assert.strictEqual(created.address, '山东省烟台市栖霞市测试村');
});

define('pages/plot-edit：编辑模式加载 / 保存 / 删除并提示记录保留', async () => {
  fresh();
  const page = createPage('plot-edit/index.js');
  page.onLoad({ id: 'plot_1' });
  assert.strictEqual(page.data.mode, 'edit');
  assert.strictEqual(page.data.form.name, '东坡 3 号园');
  assert.strictEqual(page.data.recordCount, 2);
  page.onInput({ currentTarget: { dataset: { field: 'treeCount' } }, detail: { value: '500' } });
  page.onSubmit();
  assert.strictEqual(plots.get('plot_1').treeCount, 500);
  modalConfirm = true;
  page.onDelete();
  await delay(30);
  assert.strictEqual(plots.get('plot_1'), null);
  assert.strictEqual(records.list({ plotId: 'plot_1' }).length, 2, '删除地块后识别记录应保留');
  assert.ok(
    modalTexts.some((t) => t && t.indexOf('保留') >= 0),
    '删除确认文案应提示记录保留'
  );
  assert.ok(toastTitles.some((t) => t === '地块已删除'));
});

function configVarietyName() {
  const config = require('../../config/index');
  return config.getVariety(config.DEFAULT_VARIETY).name;
}

// ======================= pages/plot-detail =======================
define('pages/plot-detail：趋势 / 最近记录 / 农事时间线', async () => {
  fresh();
  const page = createPage('plot-detail/index.js');
  page.onLoad({ id: 'plot_1' });
  page.onShow();
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.plot.name, '东坡 3 号园');
  assert.strictEqual(page.data.hasTrend, true);
  assert.strictEqual(page.data.trendValues.length, 2);
  assert.strictEqual(page.data.trendLabels.length, 2);
  assert.strictEqual(page.data.recent.length, 2);
  assert.strictEqual(page.data.activities.length, 4);
  assert.strictEqual(page.data.activityCount, 4);
  assert.ok(page.data.recordCount >= 2);
  assert.ok(page.data.latestSuitableText.indexOf('%') >= 0);
  page.onOpenRecord({ currentTarget: { dataset: { id: 'rec_demo_3' } } });
  assert.ok(navStack.some((u) => u.indexOf('record-detail') >= 0));
  page.onEdit();
  assert.ok(navStack.some((u) => u.indexOf('plot-edit/index?id=plot_1') >= 0));
  page.onDetect();
  assert.ok(tabStack.some((u) => u.indexOf('detect') >= 0));
  page.onGoRecords();
  assert.ok(tabStack.some((u) => u.indexOf('records') >= 0));
});

define('pages/plot-detail：农事弹层新增与删除', async () => {
  fresh();
  const page = createPage('plot-detail/index.js');
  page.onLoad({ id: 'plot_1' });
  page.onShow();
  page.onOpenActivity();
  assert.strictEqual(page.data.showActivity, true);
  assert.ok(page.data.activityForm.date, '默认日期为空');
  page.onActivityTypeChange({ detail: { value: 1 } });
  assert.strictEqual(page.data.activityTypeName, '喷药');
  page.onActivityTitleInput({ detail: { value: '测试喷药' } });
  page.onActivityNoteInput({ detail: { value: '叶面均匀' } });
  page.onSubmitActivity();
  assert.strictEqual(page.data.showActivity, false);
  assert.strictEqual(page.data.activities.length, 5);
  const added = plots.activities('plot_1').filter((a) => a.title === '测试喷药')[0];
  assert.ok(added, '农事记录未写入');
  modalConfirm = true;
  page.onDeleteActivity({ currentTarget: { dataset: { id: added.id } } });
  await delay(30);
  assert.strictEqual(plots.activities('plot_1').length, 4);
});

define('pages/plot-detail：无记录地块展示空态', async () => {
  fresh();
  const np = plots.save({ name: '空记录园', varietyKey: 'fuji', treeAge: 5, areaMu: 2, treeCount: 80, regionKey: 'yantai' });
  const page = createPage('plot-detail/index.js');
  page.onLoad({ id: np.id });
  page.onShow();
  assert.strictEqual(page.data.hasTrend, false);
  assert.ok(page.data.trendHint.indexOf('还没有识别记录') >= 0);
  assert.deepStrictEqual(page.data.recent, []);
  assert.deepStrictEqual(page.data.activities, []);
});

// ======================= pages/record-detail =======================
define('pages/record-detail：用户记录加载 / 叠加框切换 / 预览 / 跳转', async () => {
  freshUser();
  const plot = addPlot('我的详情园');
  const rec = addRecord(plot);
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: rec.id });
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.isDemo, false);
  assert.strictEqual(page.data.record.id, rec.id);
  assert.strictEqual(page.data.showOverlay, true);
  assert.strictEqual(page.data.hasAdvice, true);
  assert.ok(page.data.evidence.length > 0);
  assert.ok(page.data.matureText.indexOf('%') >= 0);
  assert.ok(page.data.plot);
  assert.strictEqual(page.data.plot.name, '我的详情园');
  page.onToggleOverlay();
  assert.strictEqual(page.data.showOverlay, false);
  page.onPreviewImage();
  assert.strictEqual(previewCalls.length, 1);
  page.onAskAgent();
  assert.ok(navStack.some((u) => u.indexOf('/pages/agent/index?recordId=' + rec.id) >= 0));
  page.onSharePoster();
  assert.ok(navStack.some((u) => u.indexOf('/pages/poster/index?recordId=' + rec.id) >= 0));
  page.onOpenPlot();
  assert.ok(navStack.some((u) => u.indexOf('/pages/plot-detail/index?id=' + plot.id) >= 0));
  page.onReDetect();
  assert.ok(tabStack.some((u) => u.indexOf('/pages/detect/index') >= 0));
  const share = page.onShareAppMessage();
  assert.ok(share.title.indexOf('我的详情园') >= 0);
  assert.strictEqual(share.path.indexOf('&demo=1'), -1);
});

define('pages/record-detail：删除用户记录二次确认后返回', async () => {
  freshUser();
  const plot = addPlot('删除测试园');
  const keep = addRecord(plot);
  const rec = addRecord(plot);
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: rec.id });
  modalConfirm = true;
  page.onDelete();
  await delay(560);
  assert.strictEqual(records.get(rec.id), null);
  assert.ok(records.get(keep.id));
  assert.strictEqual(records.list().length, 1);
  assert.ok(navStack.indexOf('back') >= 0);
});

define('pages/record-detail：记录不存在时兜底提示', async () => {
  freshUser();
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: 'rec_missing' });
  assert.strictEqual(page.data.loaded, false);
  assert.ok(toastTitles.some((t) => t && t.indexOf('不存在') >= 0));
});

define('pages/record-detail：未关联地块的用户记录兜底', async () => {
  freshUser();
  const rec = records.save({ counts: { unripe: 1, mature: 1, overripe: 0 }, total: 2, image: '/x.jpg' });
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: rec.id });
  assert.strictEqual(page.data.record.id, rec.id);
  assert.strictEqual(page.data.isDemo, false);
  assert.strictEqual(page.data.plot, null);
  page.onOpenPlot();
  assert.ok(toastTitles.some((t) => t && t.indexOf('未关联地块') >= 0));
});

define('pages/record-detail：demo=1 示例记录只读（不写存储、隐藏删除/海报、问 Appily 可用）', async () => {
  freshUser();
  const before = {
    plots: JSON.stringify(storage.get('plots', [])),
    records: JSON.stringify(storage.get('records', [])),
    settings: JSON.stringify(storage.get('settings', {})),
  };
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: 'rec_demo_1', demo: '1' });
  assert.strictEqual(page.data.loaded, true);
  assert.strictEqual(page.data.isDemo, true);
  assert.strictEqual(page.data.record.id, 'rec_demo_1');
  assert.strictEqual(page.data.plot.name, '东坡 3 号园');
  assert.ok(page.data.matureText.indexOf('%') >= 0);
  assert.strictEqual(page.data.hasAdvice, true);
  page.onDelete();
  await delay(30);
  assert.strictEqual(modalTexts.length, 0, '示例记录不应弹出删除确认');
  assert.ok(toastTitles.some((t) => t && t.indexOf('只读') >= 0));
  page.onSharePoster();
  assert.strictEqual(navStack.filter((u) => u.indexOf('/pages/poster/index') >= 0).length, 0, '示例记录不应进入海报页');
  page.onOpenPlot();
  assert.strictEqual(navStack.filter((u) => u.indexOf('/pages/plot-detail/index') >= 0).length, 0);
  page.onAskAgent();
  assert.ok(navStack.some((u) => u.indexOf('/pages/agent/index?recordId=rec_demo_1') >= 0));
  page.onReDetect();
  assert.ok(tabStack.some((u) => u.indexOf('/pages/detect/index') >= 0));
  page.onToggleOverlay();
  page.onPreviewImage();
  assert.strictEqual(previewCalls.length, 1);
  const share = page.onShareAppMessage();
  assert.ok(share.path.indexOf('id=rec_demo_1&demo=1') >= 0);
  assert.strictEqual(JSON.stringify(storage.get('plots', [])), before.plots, '示例详情不应改动地块');
  assert.strictEqual(JSON.stringify(storage.get('records', [])), before.records, '示例详情不应改动记录');
  assert.strictEqual(JSON.stringify(storage.get('settings', {})), before.settings, '示例详情不应改动设置');
  assert.strictEqual(records.list().length, 0);
});

define('pages/record-detail：示例 id 不带 demo=1 也按只读示例处理', async () => {
  freshUser();
  const page = createPage('record-detail/index.js');
  page.onLoad({ id: 'rec_demo_3' });
  assert.strictEqual(page.data.isDemo, true);
  assert.strictEqual(page.data.record.id, 'rec_demo_3');
  assert.strictEqual(records.list().length, 0);
});

// ======================= 静态自检：JSON / WXML 结构 / 依赖组件 =======================
const fs = require('fs');
const path = require('path');

const MP_ROOT = path.join(__dirname, '..', '..');
const OWN_PAGES = ['records', 'record-detail', 'orchard', 'plot-edit', 'plot-detail'];

function checkWxmlBalance(file) {
  const src = fs.readFileSync(file, 'utf8');
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  const stack = [];
  let m;
  while ((m = re.exec(src))) {
    const closing = m[1] === '/';
    const name = m[2];
    const selfClose = m[4] === '/';
    if (closing) {
      const top = stack.pop();
      assert.strictEqual(top, name, file + ' 标签不匹配：</' + name + '>，期望 </' + top + '>');
    } else if (!selfClose) {
      stack.push(name);
    }
  }
  assert.deepStrictEqual(stack, [], file + ' 存在未闭合标签：' + stack.join(','));
}

define('静态自检：5 个页面四件套齐全、JSON 可解析、WXML 标签闭合', async () => {
  OWN_PAGES.forEach((name) => {
    const dir = path.join(MP_ROOT, 'pages', name);
    ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
      assert.ok(fs.existsSync(path.join(dir, f)), '缺少文件：pages/' + name + '/' + f);
    });
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    assert.ok(json.navigationBarTitleText, 'pages/' + name + '/index.json 缺少 navigationBarTitleText');
    const comps = json.usingComponents || {};
    Object.keys(comps).forEach((key) => {
      const suffix = comps[key].indexOf('/') === 0 ? comps[key].slice(1) : comps[key];
      assert.ok(fs.existsSync(path.join(MP_ROOT, suffix + '.js')), 'pages/' + name + ' 引用组件不存在：' + comps[key]);
    });
    checkWxmlBalance(path.join(dir, 'index.wxml'));
  });
});

define('静态自检：服务契约方法全部导出', async () => {
  ['list', 'get', 'save', 'remove', 'stats', 'listByDate'].forEach((k) => {
    assert.strictEqual(typeof records[k], 'function', 'records 缺少 ' + k);
  });
  ['list', 'get', 'save', 'remove', 'activities', 'addActivity', 'removeActivity', 'summary', 'plotInsights'].forEach((k) => {
    assert.strictEqual(typeof plots[k], 'function', 'plots 缺少 ' + k);
  });
});

// ======================= run =======================
(async () => {
  console.log('\n[页面冒烟测试] ' + new Date().toISOString());
  for (const t of tests) {
    await test(t.name, t.fn);
  }
  console.log('\n结果：通过 ' + passed + ' / ' + tests.length + '，失败 ' + failures.length);
  if (failures.length) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']');
      console.log(f.error && f.error.stack);
    });
    process.exit(1);
  }
})();
