// pages/records/index.js — 识别记录列表（tab 页）
// 用户记录（本机存储）与示例记录（只读演示）分区展示：示例不计入统计与地块筛选。
const recordsSvc = require('../../services/records');
const plotsSvc = require('../../services/plots');
const seed = require('../../data/seed');
const fmt = require('../../utils/format');
const { syncTabBar } = require('../../utils/tabbar');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
function decorate(rec) {
  const r = rec || {};
  const counts = r.counts || { unripe: 0, mature: 0, overripe: 0 };
  const total = Number(r.total) || (Number(counts.unripe) || 0) + (Number(counts.mature) || 0) + (Number(counts.overripe) || 0);
  const matureRatio = r.ratios && isFinite(Number(r.ratios.mature)) ? Number(r.ratios.mature) : total ? (Number(counts.mature) || 0) / total : 0;
  return Object.assign({}, r, {
    image: r.image || '',
    counts: counts,
    total: total,
    time: fmt.mdhm(r.createdAtTs),
    engineLabel: r.engineLabel || '演示数据',
    suitableText: fmt.percent(matureRatio),
    yieldText: fmt.kgText(r.yieldKg),
  });
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    loading: true,
    loaded: false,
    stats: { count: 0, totalApples: 0, avgSuitableText: '0.0%', yieldText: '0.0 kg' },
    chips: [],
    activePlotId: '',
    activePlotName: '全部地块',
    groups: [],
    hasAnyRecord: false,
    filteredEmpty: false,
    totalRecordCount: 0,
    demoRecords: [],
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refresh();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    syncTabBar(this, 3);
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh(true);
    wx.stopPullDownRefresh();
  },

  refresh(force) {
    if (!this.data.loaded) this.setData({ loading: true });
    let plotList = [];
    let allStats = null;
    try {
      // 用户统计只看本机用户记录（excludeDemo），示例记录来自 seed.buildDemo() 只读区
      allStats = recordsSvc.stats({ excludeDemo: true });
      plotList = plotsSvc.list().filter((p) => p && !seed.isDemoPlotId(p.id));
    } catch (e) {
      this.setData({ loading: false, loaded: true });
      ui.toast('记录读取失败，请稍后重试');
      return;
    }
    const countByPlot = {};
    (allStats.byPlot || []).forEach((p) => {
      countByPlot[p.plotId] = p.count;
    });
    let activePlotId = this.data.activePlotId;
    if (activePlotId && !plotList.some((p) => p.id === activePlotId)) activePlotId = '';
    const chips = [{ id: '', key: 'all', name: '全部', count: allStats.count }].concat(
      plotList.map((p) => ({ id: p.id, key: p.id, name: p.name, count: countByPlot[p.id] || 0 }))
    );
    const activePlotName = activePlotId ? (plotList.find((p) => p.id === activePlotId) || {}).name || '地块' : '全部地块';
    const currentStats = activePlotId ? recordsSvc.stats({ plotId: activePlotId, excludeDemo: true }) : allStats;
    const groups = recordsSvc
      .listByDate({ excludeDemo: true })
      .map((g) => ({
        label: g.label,
        items: g.items.filter((r) => !activePlotId || r.plotId === activePlotId).map(decorate),
      }))
      .filter((g) => g.items.length);
    let demoRecords = [];
    try {
      demoRecords = recordsSvc.demoList().map(decorate);
    } catch (e) {
      demoRecords = [];
    }
    this.setData({
      loading: false,
      loaded: true,
      stats: {
        count: currentStats.count,
        totalApples: currentStats.totalApples,
        avgSuitableText: fmt.percent(currentStats.avgSuitable),
        yieldText: fmt.kgText(currentStats.yieldKg),
      },
      chips: chips,
      activePlotId: activePlotId,
      activePlotName: activePlotName,
      groups: groups,
      hasAnyRecord: allStats.count > 0,
      filteredEmpty: activePlotId ? groups.length === 0 : false,
      totalRecordCount: allStats.count,
      demoRecords: demoRecords,
    });
  },

  onTapChip(e) {
    const id = e.currentTarget.dataset.id || '';
    if (id === this.data.activePlotId) return;
    this.setData({ activePlotId: id }, () => this.refresh());
  },

  onClearFilter() {
    this.setData({ activePlotId: '' }, () => this.refresh());
  },

  onOpenRecord(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/record-detail/index?id=' + id });
  },

  onOpenDemoRecord(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    // 示例记录只读：带 demo=1 进入详情，详情页从 seed.buildDemo() 读取，不写存储
    wx.navigateTo({ url: '/pages/record-detail/index?id=' + id + '&demo=1' });
  },

  onGoDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onGoOrchard() {
    wx.navigateTo({ url: '/pages/orchard/index' });
  },

  onShareAppMessage() {
    return {
      title: '果识 · 一拍识熟，记录每块果园的成熟度',
      path: '/pages/records/index',
    };
  },
});
