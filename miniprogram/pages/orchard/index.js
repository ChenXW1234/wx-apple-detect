// pages/orchard/index.js — 果园：汇总 + 地块列表 + 新增地块
const plotsSvc = require('../../services/plots');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const RING_COLORS = { unripe: '#7FA35C', mature: '#C94F45', overripe: '#8C6239' };

function areaText(areaMu) {
  const n = Number(areaMu) || 0;
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}

function ringSegments(latest) {
  if (!latest) return [];
  const c = latest.counts || { unripe: 0, mature: 0, overripe: 0 };
  const total = Number(latest.total) || (Number(c.unripe) || 0) + (Number(c.mature) || 0) + (Number(c.overripe) || 0);
  if (!total) return [];
  return [
    { value: (Number(c.unripe) || 0) / total, color: RING_COLORS.unripe },
    { value: (Number(c.mature) || 0) / total, color: RING_COLORS.mature },
    { value: (Number(c.overripe) || 0) / total, color: RING_COLORS.overripe },
  ];
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    loading: true,
    loaded: false,
    summary: {
      plotCount: 0,
      areaText: '0',
      treeCount: 0,
      avgSuitableText: '0%',
      yieldText: '0.0 kg',
      latestRecordAt: '',
    },
    plots: [],
    hasPlots: false,
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refresh();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh();
    wx.stopPullDownRefresh();
  },

  refresh() {
    if (!this.data.loaded) this.setData({ loading: true });
    let sum = null;
    let list = [];
    try {
      sum = plotsSvc.summary();
      list = plotsSvc.list();
    } catch (e) {
      this.setData({ loading: false, loaded: true });
      ui.toast('果园数据读取失败，请稍后重试');
      return;
    }

    const cards = list.map((p) => {
      const insights = plotsSvc.plotInsights(p.id);
      const latest = insights.latest;
      const matureRatio = latest && latest.ratios ? Number(latest.ratios.mature) || 0 : 0;
      const hasLocation = plotsSvc.hasLocation(p);
      return {
        id: p.id,
        name: p.name,
        metaText:
          p.varietyName + ' · ' + (Number(p.treeAge) || 0) + ' 年 · ' + areaText(p.areaMu) + ' 亩 · ' + (Number(p.treeCount) || 0) + ' 株',
        hasLocation: hasLocation,
        addressText: hasLocation ? p.address || p.city || plotsSvc.coordText(p) : '',
        hasRecord: !!latest,
        segments: ringSegments(latest),
        ringText: latest ? fmt.percent(matureRatio, 0) : '--',
        recordCount: insights.records.length,
        activityCount: insights.activityCount,
        yieldText: fmt.kgText(insights.yieldKg),
        latestText: latest ? '最近检测 ' + fmt.mdhm(latest.createdAtTs) : '暂无检测记录',
        note: p.note || '',
      };
    });

    this.setData({
      loading: false,
      loaded: true,
      summary: {
        plotCount: sum.plotCount,
        areaText: areaText(sum.areaMu),
        treeCount: sum.treeCount,
        avgSuitableText: fmt.percent(sum.avgSuitable, 0),
        yieldText: fmt.kgText(sum.yieldKg),
        latestRecordAt: sum.latestRecordAt || '—',
      },
      plots: cards,
      hasPlots: cards.length > 0,
    });
  },

  onOpenPlot(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/plot-detail/index?id=' + id });
  },

  onAddPlot() {
    wx.navigateTo({ url: '/pages/plot-edit/index' });
  },

  onDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onGoRecords() {
    wx.switchTab({ url: '/pages/records/index' });
  },

  onShareAppMessage() {
    return {
      title: '果识 · 我的果园成熟度概览',
      path: '/pages/orchard/index',
    };
  },
});
