// tests/mp-records-orchard/records-demo.test.js — 第五轮：新用户空数据 + 示例记录只读保留（记录页/详情页/果园页）
// 运行：node tests/mp-records-orchard/records-demo.test.js
// 无头模拟 wx/Page：不启动微信开发者工具；storage 在 Node 下走内存实现。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const storage = require(path.join(MP, 'utils/storage'));
const seed = require(path.join(MP, 'data/seed'));
const records = require(path.join(MP, 'services/records'));
const plots = require(path.join(MP, 'services/plots'));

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

function setByPath(obj, p, value) {
  const parts = p.split('.');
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
  const abs = path.join(MP, 'pages', relPath);
  delete require.cache[require.resolve(abs)];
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

function freshUser() {
  storage.__resetMemory();
  seed.ensureApp();
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function addUserPlot(name) {
  return plots.save({ name: name, varietyKey: 'fuji', treeAge: 6, areaMu: 3, treeCount: 120, regionKey: 'yantai' });
}

function addUserRecord(plot, counts) {
  const c = counts || { unripe: 2, mature: 6, overripe: 2 };
  const total = c.unripe + c.mature + c.overripe;
  return records.save(
    {
      counts: c,
      total: total,
      image: '/images/samples/orchard_ripe.jpg',
      source: 'camera',
      engine: 'cloud',
      advice: {
        code: 'trial',
        title: '可以试采',
        summary: '适熟比例处于试采区间。',
        daysToPick: 2,
        suitableRatio: total ? c.mature / total : 0,
        confidence: 0.8,
        evidence: ['适熟比例测试'],
        risks: [],
        actions: [{ text: '先采适熟果', deadline: '2 天内' }],
      },
    },
    { plotId: plot ? plot.id : '' }
  );
}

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

(async () => {
  console.log('\n[records/orchard 第五轮：空数据 + 示例只读] ' + new Date().toISOString());

  // ======================= pages/records =======================
  await test('records：新用户空数据 → 统计为 0、空态；常驻 4 条示例（rec_demo_1..4）', async () => {
    freshUser();
    const page = createPage('records/index.js');
    page.onLoad({});
    page.onShow();
    assert.strictEqual(page.data.loaded, true);
    assert.strictEqual(page.data.hasAnyRecord, false);
    assert.strictEqual(page.data.stats.count, 0);
    assert.strictEqual(page.data.stats.totalApples, 0);
    assert.strictEqual(page.data.totalRecordCount, 0);
    assert.deepStrictEqual(page.data.groups, []);
    assert.strictEqual(page.data.chips.length, 1, '无自建地块时只有「全部」');
    assert.strictEqual(page.data.chips[0].count, 0);
    assert.strictEqual(page.data.demoRecords.length, 4);
    assert.deepStrictEqual(page.data.demoRecords.map((d) => d.id), seed.DEMO_IDS.records);
    page.data.demoRecords.forEach((d) => {
      assert.ok(d.image.indexOf('/images/samples/') === 0, '示例图应为包内路径');
      assert.ok(d.plotName && d.counts && d.total > 0);
      assert.ok(d.suitableText.indexOf('%') >= 0);
      assert.ok(d.time && d.time.length > 0);
    });
    assert.strictEqual(records.list().length, 0, '示例不应写入存储');
  });

  await test('records：用户记录统计/分组/筛选只算用户记录，示例区始终 4 条', async () => {
    freshUser();
    const plot = addUserPlot('我的园');
    const rec = addUserRecord(plot);
    const page = createPage('records/index.js');
    page.onLoad({});
    page.onShow();
    assert.strictEqual(page.data.stats.count, 1);
    assert.strictEqual(page.data.stats.totalApples, 10);
    assert.strictEqual(page.data.chips.length, 2);
    assert.strictEqual(page.data.chips[1].id, plot.id);
    assert.strictEqual(page.data.chips[1].name, '我的园');
    assert.strictEqual(page.data.chips[1].count, 1);
    assert.strictEqual(page.data.groups.length, 1);
    assert.strictEqual(page.data.groups[0].label, '今天');
    assert.strictEqual(page.data.groups[0].items[0].id, rec.id);
    assert.strictEqual(page.data.demoRecords.length, 4);
    assert.ok(page.data.demoRecords.every((d) => d.id.indexOf('rec_demo_') === 0));
    // 筛选：示例区不受影响
    page.onTapChip({ currentTarget: { dataset: { id: plot.id } } });
    assert.strictEqual(page.data.stats.count, 1);
    assert.strictEqual(page.data.demoRecords.length, 4);
    page.onTapChip({ currentTarget: { dataset: { id: '' } } });
    assert.strictEqual(page.data.activePlotId, '');
  });

  await test('records：存储里混入旧示例数据时，示例不计入统计/筛选，也不进用户列表', async () => {
    storage.__resetMemory();
    seed.resetDemo(); // 旧版示例数据写入存储
    const plot = addUserPlot('自建园');
    const rec = addUserRecord(plot);
    const page = createPage('records/index.js');
    page.onLoad({});
    page.onShow();
    assert.strictEqual(page.data.stats.count, 1);
    assert.strictEqual(page.data.totalRecordCount, 1);
    assert.strictEqual(page.data.chips.length, 2);
    assert.ok(page.data.chips.every((c) => !seed.isDemoPlotId(c.id)), '示例地块不能出现在筛选');
    const ids = page.data.groups.reduce((s, g) => s.concat(g.items.map((i) => i.id)), []);
    assert.deepStrictEqual(ids, [rec.id]);
    assert.strictEqual(page.data.demoRecords.length, 4);
    assert.strictEqual(page.data.demoRecords[0].id, 'rec_demo_1');
  });

  await test('records：用户记录点击不带 demo=1；示例点击带 demo=1；去识别/果园跳转正常', async () => {
    freshUser();
    const plot = addUserPlot('跳转园');
    const rec = addUserRecord(plot);
    const page = createPage('records/index.js');
    page.onLoad({});
    page.onShow();
    page.onOpenRecord({ currentTarget: { dataset: { id: rec.id } } });
    assert.ok(navStack.some((u) => u === '/pages/record-detail/index?id=' + rec.id));
    page.onOpenDemoRecord({ currentTarget: { dataset: { id: 'rec_demo_2' } } });
    assert.ok(navStack.some((u) => u === '/pages/record-detail/index?id=rec_demo_2&demo=1'));
    page.onGoDetect();
    assert.ok(tabStack.indexOf('/pages/detect/index') >= 0);
    page.onGoOrchard();
    assert.ok(navStack.indexOf('/pages/orchard/index') >= 0);
    const share = page.onShareAppMessage();
    assert.ok(share.path.indexOf('/pages/records/index') === 0);
    // 示例区点击全部 4 条均带 demo=1
    ['rec_demo_1', 'rec_demo_2', 'rec_demo_3', 'rec_demo_4'].forEach((id) => page.onOpenDemoRecord({ currentTarget: { dataset: { id: id } } }));
    assert.strictEqual(navStack.filter((u) => u.indexOf('&demo=1') >= 0).length, 5);
  });

  // ======================= pages/record-detail =======================
  await test('record-detail：demo=1 逐条加载 4 条示例，只读不写存储，地块信息来自 buildDemo', async () => {
    freshUser();
    for (let i = 1; i <= 4; i++) {
      const id = 'rec_demo_' + i;
      const page = createPage('record-detail/index.js');
      page.onLoad({ id: id, demo: '1' });
      assert.strictEqual(page.data.loaded, true, id + ' 未加载');
      assert.strictEqual(page.data.isDemo, true);
      assert.strictEqual(page.data.record.id, id);
      assert.ok(page.data.plot, id + ' 应显示示例地块信息');
      assert.ok(page.data.matureText.indexOf('%') >= 0);
      assert.strictEqual(page.data.hasAdvice, true);
      assert.ok(page.data.record.image.indexOf('/images/samples/') === 0);
      assert.strictEqual(page.data.plot.name, page.data.record.plotName);
    }
    assert.strictEqual(storage.get('records', []).length, 0, '示例详情不应写记录');
    assert.strictEqual(storage.get('plots', []).length, 0, '示例详情不应写地块');
    assert.strictEqual(records.list().length, 0);
  });

  await test('record-detail：demo=1 隐藏删除/海报（调用也被拦截），问 Appily 可用，返回/再识别正常', async () => {
    freshUser();
    const page = createPage('record-detail/index.js');
    page.onLoad({ id: 'rec_demo_1', demo: '1' });
    const settingsBefore = JSON.stringify(storage.get('settings', {}));
    // 删除：不弹确认、不写存储
    modalConfirm = true;
    page.onDelete();
    await delay(30);
    assert.strictEqual(modalTexts.length, 0, '示例记录不应弹删除确认');
    assert.ok(toastTitles.some((t) => t && t.indexOf('只读') >= 0), '应提示只读');
    assert.strictEqual(storage.get('records', []).length, 0);
    // 海报：不跳转
    page.onSharePoster();
    assert.strictEqual(navStack.filter((u) => u.indexOf('/pages/poster/index') >= 0).length, 0, '示例记录不应进入海报页');
    // 地块：不跳用户地块页
    page.onOpenPlot();
    assert.strictEqual(navStack.filter((u) => u.indexOf('/pages/plot-detail/index') >= 0).length, 0);
    // 问 Appily 可用，带 recordId=rec_demo_1
    page.onAskAgent();
    assert.ok(navStack.indexOf('/pages/agent/index?recordId=rec_demo_1') >= 0);
    // 再识别 → 识别 tab
    page.onReDetect();
    assert.ok(tabStack.indexOf('/pages/detect/index') >= 0);
    // 叠加框/原图/分享配置
    page.onToggleOverlay();
    assert.strictEqual(page.data.showOverlay, false);
    page.onPreviewImage();
    assert.strictEqual(previewCalls.length, 1);
    assert.strictEqual(previewCalls[0].urls[0], '/images/samples/orchard_ripe.jpg');
    const share = page.onShareAppMessage();
    assert.ok(share.path.indexOf('id=rec_demo_1&demo=1') >= 0, '示例分享应带 demo=1');
    assert.ok(share.title.indexOf('示例记录') >= 0);
    assert.strictEqual(JSON.stringify(storage.get('settings', {})), settingsBefore, '示例详情不应改设置');
    assert.strictEqual(storage.get('records', []).length, 0);
  });

  await test('record-detail：示例 id 不带 demo=1 也按只读示例处理（旧链接兼容）', async () => {
    freshUser();
    const page = createPage('record-detail/index.js');
    page.onLoad({ id: 'rec_demo_3' });
    assert.strictEqual(page.data.isDemo, true);
    assert.strictEqual(page.data.record.id, 'rec_demo_3');
    assert.strictEqual(storage.get('records', []).length, 0);
  });

  await test('record-detail：demo=1 但示例 id 不存在 → 提示并返回，不写存储', async () => {
    freshUser();
    const page = createPage('record-detail/index.js');
    page.onLoad({ id: 'rec_demo_99', demo: '1' });
    assert.strictEqual(page.data.loaded, false);
    assert.ok(toastTitles.some((t) => t && t.indexOf('示例记录不存在') >= 0));
    await delay(760);
    assert.ok(navStack.indexOf('back') >= 0, '应返回上一页');
    assert.strictEqual(storage.get('records', []).length, 0);
  });

  await test('record-detail：示例详情不影响已有用户记录（统计仍只算用户记录）', async () => {
    freshUser();
    const plot = addUserPlot('用户园');
    const rec = addUserRecord(plot);
    const page = createPage('record-detail/index.js');
    page.onLoad({ id: 'rec_demo_2', demo: '1' });
    page.onDelete();
    page.onSharePoster();
    page.onOpenPlot();
    await delay(30);
    assert.ok(records.get(rec.id), '用户记录不受影响');
    assert.strictEqual(records.list().length, 1);
    // 记录页：用户统计仍为 1，示例区仍为 4
    const listPage = createPage('records/index.js');
    listPage.onLoad({});
    listPage.onShow();
    assert.strictEqual(listPage.data.stats.count, 1);
    assert.strictEqual(listPage.data.demoRecords.length, 4);
    assert.strictEqual(listPage.data.demoRecords[1].counts?.['mature'] > 0, true);
  });

  await test('record-detail：用户记录仍可删除/分享海报/跳地块（行为不回归）', async () => {
    freshUser();
    const plot = addUserPlot('用户详情园');
    const rec = addUserRecord(plot);
    const page = createPage('record-detail/index.js');
    page.onLoad({ id: rec.id });
    assert.strictEqual(page.data.isDemo, false);
    assert.strictEqual(page.data.plot.name, '用户详情园');
    page.onAskAgent();
    assert.ok(navStack.indexOf('/pages/agent/index?recordId=' + rec.id) >= 0);
    page.onSharePoster();
    assert.ok(navStack.indexOf('/pages/poster/index?recordId=' + rec.id) >= 0);
    page.onOpenPlot();
    assert.ok(navStack.indexOf('/pages/plot-detail/index?id=' + plot.id) >= 0);
    const share = page.onShareAppMessage();
    assert.strictEqual(share.path.indexOf('&demo=1'), -1);
    modalConfirm = true;
    page.onDelete();
    await delay(560);
    assert.strictEqual(records.get(rec.id), null);
    assert.strictEqual(records.list().length, 0);
  });

  // ======================= pages/orchard =======================
  await test('orchard：新用户空态友好（去建第一块果园），不显示示例地块，引导可跳转', async () => {
    freshUser();
    const page = createPage('orchard/index.js');
    page.onLoad({});
    page.onShow();
    assert.strictEqual(page.data.loaded, true);
    assert.strictEqual(page.data.hasPlots, false);
    assert.strictEqual(page.data.plots.length, 0);
    assert.strictEqual(page.data.summary.plotCount, 0);
    assert.strictEqual(page.data.summary.latestRecordAt, '—');
    page.onAddPlot();
    assert.ok(navStack.indexOf('/pages/plot-edit/index') >= 0, '新增按钮应进入地块编辑');
    page.onGoRecords();
    assert.ok(tabStack.indexOf('/pages/records/index') >= 0, '空态可去记录页看示例');
    // WXML 文案：友好空态，不误导为示例地块
    const wxml = fs.readFileSync(path.join(MP, 'pages/orchard/index.wxml'), 'utf8');
    assert.ok(wxml.indexOf('还没有地块，去添加第一块果园') >= 0, '空态标题文案缺失');
    assert.ok(wxml.indexOf('添加第一块果园') >= 0, '空态新增按钮文案缺失');
    assert.ok(wxml.indexOf('示例地块') < 0 && wxml.indexOf('演示地块') < 0, '不应出现示例/演示地块误导文案');
  });

  await test('orchard：有自建地块时只展示自建地块与汇总（不含示例地块）', async () => {
    freshUser();
    addUserPlot('我的第一块地');
    const page = createPage('orchard/index.js');
    page.onLoad({});
    page.onShow();
    assert.strictEqual(page.data.hasPlots, true);
    assert.strictEqual(page.data.plots.length, 1);
    assert.strictEqual(page.data.plots[0].name, '我的第一块地');
    assert.strictEqual(page.data.summary.plotCount, 1);
    page.onOpenPlot({ currentTarget: { dataset: { id: page.data.plots[0].id } } });
    assert.ok(navStack.some((u) => u.indexOf('/pages/plot-detail/index?id=') === 0));
  });

  // ======================= 静态检查：示例只读文案与结构 =======================
  await test('静态：记录页含「示例记录（演示）」只读区；详情页含「示例记录 · 只读」与只读守卫', async () => {
    const listWxml = fs.readFileSync(path.join(MP, 'pages/records/index.wxml'), 'utf8');
    assert.ok(listWxml.indexOf('示例记录（演示）') >= 0);
    assert.ok(listWxml.indexOf('onOpenDemoRecord') >= 0);
    assert.ok(listWxml.indexOf('只读') >= 0);
    assert.ok(listWxml.indexOf('<page-meta') === 0, 'WXML 首节点应为 page-meta');
    const detailWxml = fs.readFileSync(path.join(MP, 'pages/record-detail/index.wxml'), 'utf8');
    assert.ok(detailWxml.indexOf('示例记录 · 只读') >= 0);
    assert.ok(detailWxml.indexOf('!isDemo') >= 0, '示例只读分支应存在');
    assert.ok(detailWxml.indexOf('onAskAgent') >= 0, '示例记录仍应可问 Appily');
    assert.ok(detailWxml.indexOf('<page-meta') === 0, 'WXML 首节点应为 page-meta');
    const detailJs = fs.readFileSync(path.join(MP, 'pages/record-detail/index.js'), 'utf8');
    assert.ok(detailJs.indexOf('buildDemo') >= 0, '详情页应从 buildDemo 读取示例');
    assert.ok(detailJs.indexOf('isDemo') >= 0);
  });

  // ======================= 汇总 =======================
  console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
  if (failures.length) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']');
      console.log(f.error && f.error.stack);
    });
    process.exit(1);
  }
})();
