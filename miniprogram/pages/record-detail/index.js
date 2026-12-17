// pages/record-detail/index.js — 单条识别记录详情
// 支持 ?demo=1：从 seed.buildDemo() 读取内置示例记录（只读、不写存储、不计入用户统计）；
// 示例记录隐藏删除/分享海报，保留问 Appily；用户记录行为不变。
const recordsSvc = require('../../services/records');
const plotsSvc = require('../../services/plots');
const seed = require('../../data/seed');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const SOURCE_TEXT = { camera: '拍照', album: '相册', sample: '示例照片' };

// 关闭返回：正常返回上一页；从分享链接直接进入时回退到记录 tab
function backToList() {
  wx.navigateBack({
    delta: 1,
    fail() {
      wx.switchTab({ url: '/pages/records/index' });
    },
  });
}

function ratioOf(rec) {
  const counts = (rec && rec.counts) || { unripe: 0, mature: 0, overripe: 0 };
  const total =
    Number(rec && rec.total) || (Number(counts.unripe) || 0) + (Number(counts.mature) || 0) + (Number(counts.overripe) || 0);
  const mature =
    rec && rec.ratios && isFinite(Number(rec.ratios.mature)) ? Number(rec.ratios.mature) : total ? (Number(counts.mature) || 0) / total : 0;
  return { total: total, mature: mature };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    id: '',
    isDemo: false,
    loading: true,
    loaded: false,
    record: null,
    plot: null,
    showOverlay: true,
    ringSegments: [],
    matureText: '0%',
    totalText: 0,
    yieldText: '0.0 kg',
    avgWeightText: '--',
    timeText: '',
    engineText: '',
    sourceText: '',
    elapsedText: '',
    confidenceText: '',
    adviceTitle: '',
    adviceSummary: '',
    adviceDays: '',
    hasAdvice: false,
    evidence: [],
    risks: [],
    actions: [],
    plotAreaText: '0',
    plotYieldText: '0.0 kg',
  },

  onLoad(options) {
    const opt = options || {};
    const rawId = opt.id ? String(opt.id) : '';
    const demoFlag = opt.demo === '1' || opt.demo === 1 || opt.demo === true;
    // demo=1 或 id 为示例 id（rec_demo_*）统一按只读示例处理
    const isDemo = demoFlag || seed.isDemoRecordId(rawId);
    this.setData({ pageMetaStyle: fontScale.style(), id: rawId, isDemo: isDemo });
    this.load();
  },

  load() {
    const id = this.data.id;
    if (!id) {
      ui.toast('缺少记录参数');
      setTimeout(backToList, 700);
      return;
    }
    const isDemo = !!this.data.isDemo;
    let record = null;
    let plot = null;
    if (isDemo) {
      // 只读示例：从 seed.buildDemo() 读取，不读写用户存储
      let demoData = null;
      try {
        demoData = seed.buildDemo();
      } catch (e) {
        demoData = null;
      }
      const demoRecords = (demoData && demoData.records) || [];
      for (let i = 0; i < demoRecords.length; i++) {
        if (demoRecords[i] && demoRecords[i].id === id) {
          record = demoRecords[i];
          break;
        }
      }
      if (!record) {
        ui.toast('示例记录不存在');
        setTimeout(backToList, 700);
        return;
      }
      const demoPlots = (demoData && demoData.plots) || [];
      for (let j = 0; j < demoPlots.length; j++) {
        if (demoPlots[j] && demoPlots[j].id === record.plotId) {
          plot = demoPlots[j];
          break;
        }
      }
    } else {
      try {
        record = recordsSvc.get(id);
      } catch (e) {
        record = null;
      }
      if (!record) {
        ui.toast('记录不存在或已删除');
        setTimeout(backToList, 700);
        return;
      }
      if (record.plotId) {
        try {
          plot = plotsSvc.get(record.plotId);
        } catch (e) {
          plot = null;
        }
      }
    }
    const counts = record.counts || { unripe: 0, mature: 0, overripe: 0 };
    const info = ratioOf(record);
    const advice = record.advice || null;
    const days = advice ? Number(advice.daysToPick) : NaN;
    const ringTotal = info.total || 1;
    const areaMu = plot ? Number(plot.areaMu) || 0 : 0;

    this.setData({
      loading: false,
      loaded: true,
      isDemo: isDemo,
      record: record,
      plot: plot,
      ringSegments: [
        { value: (Number(counts.unripe) || 0) / ringTotal, color: '#7FA35C' },
        { value: (Number(counts.mature) || 0) / ringTotal, color: '#C94F45' },
        { value: (Number(counts.overripe) || 0) / ringTotal, color: '#8C6239' },
      ],
      matureText: fmt.percent(info.mature, 0),
      totalText: info.total,
      yieldText: fmt.kgText(record.yieldKg),
      avgWeightText: (Number(record.avgWeightG) || 220) + ' g',
      timeText: record.createdAt || fmt.ymdhm(record.createdAtTs),
      engineText: record.engineLabel || '演示数据',
      sourceText: SOURCE_TEXT[record.source] || '拍照',
      elapsedText: record.elapsedMs ? '耗时 ' + (Number(record.elapsedMs) / 1000).toFixed(1) + ' 秒' : '',
      confidenceText: advice && isFinite(Number(advice.confidence)) ? Math.round(Number(advice.confidence) * 100) + '%' : '',
      adviceTitle: advice ? advice.title || '' : '',
      adviceSummary: advice ? advice.summary || '' : '',
      adviceDays: advice && isFinite(days) ? (days <= 0 ? '现在可采' : '约 ' + days + ' 天内') : '',
      hasAdvice: !!advice,
      evidence: (advice && advice.evidence) || [],
      risks: (advice && advice.risks) || [],
      actions: (advice && advice.actions) || [],
      plotAreaText: areaMu % 1 === 0 ? String(areaMu) : areaMu.toFixed(1),
      plotYieldText: fmt.kgText(plot ? plotsSvc.expectedYield(plot) : 0),
    });
    wx.setNavigationBarTitle({ title: record.plotName || '识别记录' });
  },

  onToggleOverlay() {
    this.setData({ showOverlay: !this.data.showOverlay });
  },

  onPreviewImage() {
    const record = this.data.record;
    if (!record || !record.image) {
      ui.toast('暂无原图');
      return;
    }
    wx.previewImage({ urls: [record.image], current: record.image });
  },

  onAskAgent() {
    // 示例记录同样可用：传 recordId（rec_demo_x）给 Appily，由智能体按示例记录取上下文
    wx.navigateTo({ url: '/pages/agent/index?recordId=' + this.data.id });
  },

  onSharePoster() {
    if (this.data.isDemo) {
      ui.toast('示例记录只读，不支持生成海报');
      return;
    }
    wx.navigateTo({ url: '/pages/poster/index?recordId=' + this.data.id });
  },

  onOpenPlot() {
    const record = this.data.record;
    if (this.data.isDemo) {
      ui.toast('示例地块仅供演示，去创建我的地块吧');
      return;
    }
    if (!record || !record.plotId) {
      ui.toast('该记录未关联地块');
      return;
    }
    if (!this.data.plot) {
      ui.toast('地块已删除，记录仍保留');
      return;
    }
    wx.navigateTo({ url: '/pages/plot-detail/index?id=' + record.plotId });
  },

  onGoOrchard() {
    wx.navigateTo({ url: '/pages/orchard/index' });
  },

  onReDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onDelete() {
    const record = this.data.record;
    if (!record) return;
    if (this.data.isDemo) {
      ui.toast('示例记录只读，不能删除');
      return;
    }
    ui.confirm({
      title: '删除记录',
      content: '删除后不可恢复，地块的统计与趋势也会同步更新。确定删除这条识别记录？',
      confirmText: '删除',
    }).then((ok) => {
      if (!ok) return;
      try {
        recordsSvc.remove(record.id);
        ui.toast('记录已删除');
        setTimeout(backToList, 450);
      } catch (e) {
        ui.toast('删除失败，请重试');
      }
    });
  },

  onShareAppMessage() {
    const record = this.data.record;
    const isDemo = this.data.isDemo;
    return {
      title: record
        ? (isDemo ? '果识 · 示例记录 · ' : '果识 · ') + record.plotName + ' 适熟 ' + this.data.matureText
        : '果识 · 苹果成熟度识别',
      path: '/pages/record-detail/index?id=' + this.data.id + (isDemo ? '&demo=1' : ''),
      imageUrl: record && record.image && record.image.indexOf('/') === 0 ? record.image : '',
    };
  },
});
