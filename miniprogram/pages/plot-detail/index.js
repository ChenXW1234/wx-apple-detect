// pages/plot-detail/index.js — 地块详情：位置 / 附近收购点 / 成熟度趋势 / 最近记录 / 农事时间线
const plotsSvc = require('../../services/plots');
const geo = require('../../services/geo');
const locationSvc = require('../../services/location');
const config = require('../../config/index');
const fmt = require('../../utils/format');
const seed = require('../../data/seed');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const ACTIVITY_TYPES = seed.ACTIVITY_TYPES;
const ACTIVITY_TYPE_NAMES = ACTIVITY_TYPES.map((t) => t.name);
const TYPE_CLASS = {
  prune: '',
  spray: 'pill--orange',
  fertilize: 'pill--gold',
  irrigate: 'pill--blue',
  harvest: 'pill--red',
  other: 'pill--line',
};

// 详情页只展示前 3 条，更多去附近收购点页
const PREVIEW_POI = 3;

function areaText(areaMu) {
  const n = Number(areaMu) || 0;
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}

function distanceText(meters) {
  const n = Number(meters);
  if (!isFinite(n) || n < 0) return '';
  if (n < 1000) return Math.round(n) + ' m';
  return (n / 1000).toFixed(1) + ' km';
}

function decoratePoi(poi) {
  const p = poi || {};
  return {
    id: p.id,
    name: p.name || '收购点',
    address: p.address || '',
    tag: p.tag || '其他',
    tel: p.tel || '',
    hasTel: !!p.tel,
    lat: p.lat,
    lon: p.lon,
    distanceText: distanceText(p.distanceM),
    quoteText: p.quote === null || p.quote === undefined ? '暂无报价' : p.quote + ' 元/斤',
  };
}

// 关闭返回：正常返回上一页；从分享链接直接进入时回退到果园页
function backToOrchard() {
  wx.navigateBack({
    delta: 1,
    fail() {
      wx.redirectTo({
        url: '/pages/orchard/index',
        fail() {
          /* 极端情况：返回与重定向都失败时保持当前页 */
        },
      });
    },
  });
}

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
    id: '',
    loading: true,
    loaded: false,
    plot: null,
    infoRows: [],
    avgSuitableText: '0%',
    yieldText: '0.0 kg',
    activityCount: 0,
    recordCount: 0,
    latestText: '',
    latestSuitableText: '--',
    trendValues: [],
    trendLabels: [],
    hasTrend: false,
    trendHint: '',
    recent: [],
    activities: [],
    activityTypes: ACTIVITY_TYPES,
    activityTypeNames: ACTIVITY_TYPE_NAMES,
    activityTypeName: ACTIVITY_TYPE_NAMES[0],
    today: '',
    showActivity: false,
    activityForm: { typeIndex: 0, date: '', title: '', note: '' },
    // 位置 / 参考产区 / 附近收购点
    hasLocation: false,
    locationText: '',
    coordText: '',
    regionSource: '',
    regionLabel: '',
    metaRegionText: '',
    locationSourceText: '',
    poiLoading: false,
    poiLoaded: false,
    poiList: [],
    poiCount: 0,
    poiSource: '',
    poiSourceLabel: '',
    poiSourceHint: '',
    poiError: '',
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.setData({ id: (options && options.id) || '', today: fmt.ymd(new Date()) });
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.load();
  },

  load() {
    const id = this.data.id;
    if (!id) {
      ui.toast('缺少地块参数');
      setTimeout(backToOrchard, 700);
      return;
    }
    let plot = null;
    try {
      plot = plotsSvc.get(id);
    } catch (e) {
      plot = null;
    }
    if (!plot) {
      ui.toast('地块不存在或已删除');
      setTimeout(backToOrchard, 700);
      return;
    }
    const insights = plotsSvc.plotInsights(id);
    const trend = insights.trend || [];
    const latest = insights.latest;
    const hasLocation = plotsSvc.hasLocation(plot);
    // 兼容统一地点 location：地块坐标与统一地点一致但地块没写地址时，借用统一地点的真实地址显示
    let unified = null;
    if (hasLocation) {
      try {
        const u = locationSvc.getCurrent();
        if (
          u &&
          u.lat !== null &&
          u.lon !== null &&
          Math.abs(Number(u.lat) - Number(plot.lat)) < 1e-4 &&
          Math.abs(Number(u.lon) - Number(plot.lon)) < 1e-4
        ) {
          unified = u;
        }
      } catch (e) {
        unified = null;
      }
    }
    const plotHasAddr = !!(String(plot.address || '').trim() || String(plot.city || '').trim());
    let displayLocationText = plotsSvc.locationText(plot);
    // 地块只有坐标、没写地址，且统一地点就是同一个坐标：借用统一地点的真实地址显示
    if (!plotHasAddr && unified && !unified.fromPlot && unified.address) displayLocationText = unified.address;
    // 自定义位置兼容：regionSource=nearest 时 regionKey 只是就近参考产区，regionName 是真实城市/地址
    const regionSource = plot.regionSource || '';
    const regionKey = plot.regionKey || (unified && !unified.fromPlot && unified.regionKey) || '';
    const refRegion = regionKey ? config.getRegion(regionKey) : null;
    let regionLabel = '';
    if (regionSource === 'manual') {
      regionLabel = plot.regionName || (refRegion ? refRegion.name : '');
    } else if (regionSource === 'nearest') {
      regionLabel = refRegion ? '就近参考 · ' + (refRegion.short || refRegion.name) : '就近参考 · 未匹配';
    } else {
      regionLabel = plot.regionName || (refRegion ? refRegion.name : '');
      // 无参考产区且未手动选择（如仅手填地址）：不把地址冒充成参考产区
      if (!regionKey) regionLabel = '未指定';
    }
    const metaRegionText = plot.regionName || (unified && !unified.fromPlot && unified.regionName) || regionLabel || '未填写';
    const locationSourceText =
      plot.locationSource ||
      (unified && !unified.fromPlot && (unified.source === 'gps' || unified.source === 'plot' || unified.source === 'manual')
        ? locationSvc.sourceLabel(unified.source)
        : '');
    const infoRows = [
      { label: '树龄', value: (Number(plot.treeAge) || 0) + ' 年' },
      { label: '面积', value: areaText(plot.areaMu) + ' 亩' },
      { label: '株数', value: (Number(plot.treeCount) || 0) + ' 株' },
      { label: '参考产区', value: regionLabel || '未指定' },
      { label: '创建', value: plot.createdAt || '—' },
      { label: '更新', value: plot.updatedAt || '—' },
    ];
    if (locationSourceText) infoRows.push({ label: '位置来源', value: locationSourceText });
    const recent = (insights.records || []).slice(0, 5).map(decorate);
    const activities = plotsSvc.activities(id).map((a) =>
      Object.assign({}, a, {
        typeClass: TYPE_CLASS[a.type] === undefined ? 'pill--line' : TYPE_CLASS[a.type],
        note: a.note || '',
      })
    );
    let trendHint = '还没有识别记录，识别后可看到这块地的成熟度变化。';
    if (trend.length === 1) trendHint = '已有 1 次识别，再拍一次即可看到成熟度趋势曲线。';

    this.setData({
      loading: false,
      loaded: true,
      plot: plot,
      infoRows: infoRows,
      avgSuitableText: fmt.percent(insights.avgSuitable, 0),
      yieldText: fmt.kgText(insights.yieldKg),
      activityCount: insights.activityCount,
      recordCount: (insights.records || []).length,
      latestText: latest ? '最近检测 ' + fmt.mdhm(latest.createdAtTs) : '暂无检测',
      latestSuitableText: latest
        ? fmt.percent(latest.ratios && latest.ratios.mature ? latest.ratios.mature : 0)
        : '--',
      trendValues: trend.map((t) => t.suitable),
      trendLabels: trend.map((t) => t.date),
      hasTrend: trend.length >= 2,
      trendHint: trendHint,
      recent: recent,
      activities: activities,
      hasLocation: hasLocation,
      locationText: displayLocationText,
      coordText: plotsSvc.coordText(plot),
      regionSource: regionSource,
      regionLabel: regionLabel,
      metaRegionText: metaRegionText,
      locationSourceText: locationSourceText,
    });
    wx.setNavigationBarTitle({
      title: plot.name || '地块详情',
      fail() {
        /* 标题设置失败不影响功能 */
      },
    });
    this.loadPoi(plot);
  },

  // ---------- 附近收购点 ----------
  loadPoi(plot) {
    if (!plot || !plotsSvc.hasLocation(plot)) {
      this.setData({ poiLoading: false, poiLoaded: true, poiList: [], poiError: '', poiSource: '', poiSourceLabel: '' });
      return;
    }
    if (this._poiLoading) return;
    this._poiLoading = true;
    this.setData({ poiLoading: true, poiError: '' });
    geo
      .getNearbyPoi({
        lat: plot.lat,
        lon: plot.lon,
        radiusMeters: config.GEO.defaultRadiusMeters,
      })
      .then((res) => {
        this._poiLoading = false;
        const source = res && res.source;
        const all = (res && res.pois) || [];
        if (source !== 'amap') {
          // 未连接 / 查询失败：显示原因，不展示任何参考市场/模拟点
          this.setData({
            poiLoading: false,
            poiLoaded: true,
            poiList: [],
            poiCount: 0,
            poiSource: 'none',
            poiSourceLabel: (res && res.sourceLabel) || '查询失败',
            poiSourceHint: '',
            poiError: (res && res.reason) || '暂时无法获取附近收购点，请稍后重试',
          });
          return;
        }
        this.setData({
          poiLoading: false,
          poiLoaded: true,
          poiList: all.slice(0, PREVIEW_POI).map(decoratePoi),
          poiCount: all.length,
          poiSource: 'amap',
          poiSourceLabel: (res && res.sourceLabel) || '高德地图',
          poiSourceHint: '',
          poiError: '',
        });
      })
      .catch(() => {
        this._poiLoading = false;
        this.setData({
          poiLoading: false,
          poiLoaded: true,
          poiList: [],
          poiCount: 0,
          poiSource: 'none',
          poiSourceLabel: '未连接',
          poiSourceHint: '',
          poiError: '附近收购点加载失败：无法连接后端服务，请检查网络后重试',
        });
      });
  },

  onRetryPoi() {
    const plot = this.data.plot;
    if (!plot) return;
    this._poiLoading = false;
    this.loadPoi(plot);
  },

  onNavigatePoi(e) {
    const index = Number(e.currentTarget.dataset.index);
    const poi = this.data.poiList[index || 0];
    if (!poi) return;
    if (!isFinite(Number(poi.lat)) || !isFinite(Number(poi.lon))) {
      ui.toast('该收购点缺少坐标，无法导航');
      return;
    }
    wx.openLocation({
      latitude: Number(poi.lat),
      longitude: Number(poi.lon),
      name: poi.name,
      address: poi.address || '',
      scale: 16,
      fail() {
        ui.toast('打开地图失败，请稍后重试');
      },
    });
  },

  onOpenNearby() {
    wx.navigateTo({
      url: '/pages/nearby/index?plotId=' + this.data.id,
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onOpenMap() {
    const plot = this.data.plot;
    if (!plot || !plotsSvc.hasLocation(plot)) {
      ui.toast('还没有绑定位置');
      return;
    }
    wx.openLocation({
      latitude: Number(plot.lat),
      longitude: Number(plot.lon),
      name: plot.name || '我的果园',
      address: plotsSvc.locationText(plot),
      scale: 15,
      fail() {
        ui.toast('打开地图失败，请稍后重试');
      },
    });
  },

  onBindLocation() {
    wx.navigateTo({
      url: '/pages/plot-edit/index?id=' + this.data.id,
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  // ---------- 跳转 ----------
  onOpenRecord(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({
      url: '/pages/record-detail/index?id=' + id,
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onEdit() {
    wx.navigateTo({
      url: '/pages/plot-edit/index?id=' + this.data.id,
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onDetect() {
    wx.switchTab({
      url: '/pages/detect/index',
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onGoRecords() {
    wx.switchTab({
      url: '/pages/records/index',
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  noop() {},

  // ---------- 农事弹层 ----------
  onOpenActivity() {
    this.setData({
      showActivity: true,
      activityTypeName: ACTIVITY_TYPE_NAMES[0],
      activityForm: { typeIndex: 0, date: this.data.today || fmt.ymd(new Date()), title: '', note: '' },
    });
  },

  onCloseActivity() {
    this.setData({ showActivity: false });
  },

  onActivityTypeChange(e) {
    const idx = Number(e.detail.value) || 0;
    this.setData({
      'activityForm.typeIndex': idx,
      activityTypeName: ACTIVITY_TYPE_NAMES[idx] || ACTIVITY_TYPE_NAMES[0],
    });
  },

  onActivityDateChange(e) {
    this.setData({ 'activityForm.date': e.detail.value });
  },

  onActivityTitleInput(e) {
    this.setData({ 'activityForm.title': e.detail.value });
  },

  onActivityNoteInput(e) {
    this.setData({ 'activityForm.note': e.detail.value });
  },

  onSubmitActivity() {
    const form = this.data.activityForm;
    const type = ACTIVITY_TYPES[form.typeIndex] || ACTIVITY_TYPES[ACTIVITY_TYPES.length - 1];
    const date = form.date || this.data.today || fmt.ymd(new Date());
    try {
      plotsSvc.addActivity(this.data.id, {
        type: type.key,
        date: date,
        title: String(form.title || '').trim(),
        note: String(form.note || '').trim(),
      });
      this.setData({ showActivity: false });
      ui.toast('农事记录已保存', 'success');
      this.load();
    } catch (e) {
      ui.toast((e && e.message) || '保存失败，请重试');
    }
  },

  onDeleteActivity(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    ui.confirm({ title: '删除农事记录', content: '删除后不可恢复，确定删除这条农事记录？', confirmText: '删除' }).then((ok) => {
      if (!ok) return;
      plotsSvc.removeActivity(id);
      ui.toast('农事记录已删除');
      this.load();
    });
  },

  onShareAppMessage() {
    const name = this.data.plot ? this.data.plot.name : '我的果园';
    return {
      title: '果识 · ' + name + ' 成熟度趋势',
      path: '/pages/plot-detail/index?id=' + this.data.id,
    };
  },
});
