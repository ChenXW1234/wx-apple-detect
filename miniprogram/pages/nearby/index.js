// pages/nearby/index.js — 附近收购点（真实高德 POI；指定地块 / 统一位置为查询中心；绝不显示模拟点）
const plotsSvc = require('../../services/plots');
const geo = require('../../services/geo');
const location = require('../../services/location');
const config = require('../../config/index');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const RADIUS_OPTIONS = (config.GEO.radiusOptions || [5000, 10000, 20000]).map((m) => ({
  value: m,
  label: Math.round(Number(m) / 1000) + ' km',
}));
const MAX_RADIUS = Math.max.apply(null, RADIUS_OPTIONS.map((o) => o.value));

function defaultRadiusIndex() {
  const target = Number(config.GEO.defaultRadiusMeters) || 8000;
  let best = 0;
  let bestDelta = Infinity;
  RADIUS_OPTIONS.forEach((opt, index) => {
    const delta = Math.abs(opt.value - target);
    if (delta < bestDelta) {
      best = index;
      bestDelta = delta;
    }
  });
  return best;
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

Page({
  data: {
    pageMetaStyle: '--fs:1',
    plotId: '',
    plot: null,
    hasPlot: false,
    plotName: '',
    plotAddress: '',
    coordText: '',
    hasLocation: false,
    plotOptions: [],
    plotIndex: 0,
    // 当前查询位置
    centerSource: 'none', // 'plot' | 'mine' | 'region' | 'none'（兼容旧字段）
    centerKind: 'none', // 'plot' | 'gps' | 'manual' | 'region' | 'none'
    centerLabel: '未设置',
    centerAddress: '',
    centerCoordText: '',
    centerIsReference: false,
    centerCanSetPlot: false,
    centerHint: '',
    myLocating: false,
    hasMine: false,
    radiusOptions: RADIUS_OPTIONS,
    radiusIndex: 0,
    radiusMeters: RADIUS_OPTIONS[defaultRadiusIndex()].value,
    radiusLabel: RADIUS_OPTIONS[defaultRadiusIndex()].label,
    loading: true,
    loaded: false,
    error: '',
    errorCode: '',
    pois: [],
    source: '',
    sourceLabel: '',
    sourceHint: '',
    emptyType: '', // 'no-plot' | 'no-location' | 'no-result'
    emptyTitle: '',
    emptyDesc: '',
    emptyAction: '',
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    const radiusIndex = defaultRadiusIndex();
    const radius = RADIUS_OPTIONS[radiusIndex];
    const plotIdParam = (options && options.plotId) || '';
    this.setData({
      radiusIndex: radiusIndex,
      radiusMeters: radius.value,
      radiusLabel: radius.label,
      plotId: plotIdParam,
    });
    this._inited = true;
    this._plotScoped = !!plotIdParam; // 指定地块：默认以该地块坐标为准（不改统一位置）
    this._centerOverride = null;
    this.resolvePlot(plotIdParam);
    this._locSig = this.locationSignature();
    this.refresh();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    if (!this._inited) return;
    // 从位置设置页/地块编辑页返回：位置或地块变化后刷新
    const changed = this.resolvePlot(this.data.plotId);
    const locSig = this.locationSignature();
    const locChanged = locSig !== this._locSig;
    this._locSig = locSig;
    // 统一位置被明确更新（如位置设置页/重新定位）→ 查询中心跟随统一位置
    if (locChanged) {
      this._centerOverride = 'mine';
      this._plotScoped = false;
    }
    this.applyCenterView();
    if ((changed || locChanged) && this.currentCenter()) this.refresh();
    else if (!this.currentCenter()) this.applyEmptyState();
  },

  onPullDownRefresh() {
    this.resolvePlot(this.data.plotId);
    this.applyCenterView();
    if (!this.currentCenter()) {
      this.applyEmptyState();
      wx.stopPullDownRefresh();
      return;
    }
    this.fetchPoi(true).then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh());
  },

  locationSignature() {
    try {
      const l = location.getCurrent();
      return l ? [l.source, l.lat, l.lon, l.address || '', l.regionKey || ''].join('|') : '';
    } catch (e) {
      return '';
    }
  },

  /** 解析当前地块（?plotId= 指定 → active plot → 第一块地；仅用于地块标签/设为地块位置，不自动作为查询中心） */
  resolvePlot(preferredId) {
    const list = plotsSvc.list();
    const plotOptions = list.map((p) => ({ id: p.id, name: p.name }));
    let plot = null;
    if (preferredId) plot = plotsSvc.get(preferredId);
    if (!plot && preferredId) ui.toast('地块不存在，已切换到当前地块');
    if (!plot) plot = plotsSvc.getActive();
    if (!plot && list.length) plot = list[0];
    let plotIndex = plot ? plotOptions.findIndex((o) => o.id === plot.id) : -1;
    if (plotIndex < 0) plotIndex = 0;
    const hasLocation = !!plot && plotsSvc.hasLocation(plot);
    const sig = plot ? plot.id + '@' + (hasLocation ? plot.lat + ',' + plot.lon : 'noloc') : 'none';
    const changed = this._plotSig === undefined || sig !== this._plotSig;
    this._plotSig = sig;
    this.setData({
      plot: plot,
      hasPlot: !!plot,
      plotId: plot ? plot.id : '',
      plotName: plot ? plot.name : '',
      plotAddress: plot ? plotsSvc.locationText(plot) : '',
      coordText: plot ? plotsSvc.coordText(plot) : '',
      hasLocation: hasLocation,
      plotOptions: plotOptions,
      plotIndex: plotIndex,
    });
    this.applyCenterView();
    return changed;
  },

  // ---------- 查询中心 ----------
  /**
   * 解析查询中心：
   * - 指定地块（?plotId= 或用户手动切换地块）且该地块有坐标 → 地块坐标（徽标「当前地块」，不改统一位置）
   * - 否则 → 统一位置 location.getCurrent()（gps 我的位置 / manual 自定义位置 / region 预设产区 / plot 当前地块）
   * - 统一位置为 none（未选择）→ 返回 null（提示先选择位置，不强行用活动地块）
   */
  resolveCenter() {
    const plot = this.data.plot;
    const plotHas = !!plot && plotsSvc.hasLocation(plot);
    const usePlot = plotHas && (this._centerOverride === 'plot' || (this._plotScoped && this._centerOverride !== 'mine'));
    if (usePlot) {
      return {
        kind: 'plot',
        centerSource: 'plot',
        label: '当前地块',
        lat: Number(plot.lat),
        lon: Number(plot.lon),
        address: plot.address || '',
        city: plot.city || '',
        addressText: plotsSvc.locationText(plot) || '',
        coordText: plotsSvc.coordText(plot),
        regionKey: plot.regionKey || '',
        regionName: plot.regionName || '',
        source: 'plot',
        isReference: false,
        canSetPlot: false,
        fromPlot: true,
      };
    }
    let loc = null;
    try {
      loc = location.getCurrent();
    } catch (e) {
      loc = null;
    }
    if (!loc || loc.source === 'none' || !location.hasCoords(loc)) return null;
    const source = loc.source;
    const isRegion = source === 'region';
    const isGps = source === 'gps';
    const isManual = source === 'manual';
    const fromPlot = !!loc.fromPlot; // 统一位置回退自活动地块坐标（无 gs:location 时）
    let addressText = '';
    if (isRegion) addressText = '参考位置（预设产区中心，非实时定位）';
    else addressText = loc.address || loc.city || '';
    return {
      kind: source,
      centerSource: fromPlot ? 'plot' : isRegion ? 'region' : 'mine',
      label: location.sourceLabel(source), // plot 当前地块 / gps 我的位置 / manual 自定义位置 / region 预设产区
      lat: Number(loc.lat),
      lon: Number(loc.lon),
      address: loc.address || '',
      city: loc.city || '',
      addressText: addressText,
      coordText: location.coordText(loc.lat, loc.lon) || '',
      regionKey: loc.regionKey || '',
      regionName: loc.regionName || '',
      source: source,
      isReference: isRegion,
      canSetPlot: (isGps || isManual) && !fromPlot,
      fromPlot: fromPlot,
    };
  },

  currentCenter() {
    return this.resolveCenter();
  },

  applyCenterView() {
    const c = this.resolveCenter();
    this._center = c;
    const has = !!c;
    let hint = '';
    if (c && c.isReference) {
      hint = '当前为预设产区「' + (c.regionName || '') + '」的参考位置（非实时定位）；点「重新定位」或「更换位置」可改为你的真实位置。';
    } else if (!c) {
      hint = '尚未选择位置：点「更换位置」选择当前位置（GPS / 地图选点 / 预设产区），再查看附近收购点。';
    }
    this.setData({
      centerSource: has ? c.centerSource : 'none',
      centerKind: has ? c.kind : 'none',
      centerLabel: has ? c.label : '未设置',
      centerAddress: has ? c.addressText || '' : '',
      centerCoordText: has ? c.coordText || '' : '',
      centerIsReference: !!(has && c.isReference),
      centerCanSetPlot: !!(has && c.canSetPlot),
      centerHint: hint,
      hasMine: has ? c.centerSource === 'mine' : false,
    });
    return c;
  },

  /** 用当前地块坐标作为查询中心（仅本页视角，不改统一位置；指定地块/从地块详情进入时默认如此） */
  onUsePlotCenter() {
    if (!this.data.hasLocation) {
      ui.toast('当前地块还没有绑定位置，可用「重新定位」或「更换位置」');
      return;
    }
    if (this.data.centerSource === 'plot' && this._centerOverride !== 'mine') return;
    ui.haptic();
    this._centerOverride = 'plot';
    this._plotScoped = true;
    this.applyCenterView();
    this.refresh();
  },

  /** 重新定位：GPS → 统一位置（applyToActivePlot:false，不改地块）→ 以该坐标查询 */
  onUseMyLocation() {
    if (this.data.myLocating) return;
    if (!location || typeof location.locate !== 'function') {
      ui.toast('当前环境不支持定位，可使用「更换位置」在地图上选点');
      return;
    }
    this.setData({ myLocating: true });
    ui.loading('定位中');
    Promise.resolve(location.locate({ applyToActivePlot: false }))
      .then((res) => {
        ui.hideLoading();
        this.setData({ myLocating: false });
        if (!res || !res.allowed || !res.location) {
          const reason = res && res.reason;
          if (reason === 'failed' || reason === 'openSetting_fail') ui.toast('定位失败，请稍后重试或改用「更换位置」');
          else if (reason === 'unsupported') ui.toast('当前环境不支持定位，可使用「更换位置」');
          return;
        }
        this._centerOverride = 'mine';
        this._plotScoped = false;
        this._locSig = this.locationSignature();
        this.applyCenterView();
        this.refresh();
        if (res.location.source === 'manual') ui.toast('已用地图确认位置');
        else if (
          res.addressPending ||
          res.location.regionName === (location.PENDING_ADDRESS_NAME || '我的位置（地址待确认）')
        ) {
          ui.toast('已使用当前位置（地址待确认，可到「更换位置」地图确认）');
        } else {
          ui.toast('已使用当前定位');
        }
      })
      .catch(() => {
        ui.hideLoading();
        this.setData({ myLocating: false });
        ui.toast('定位失败，请稍后重试或改用「更换位置」');
      });
  },

  /** 更换位置 → 位置设置页（GPS / 地图选点 / 预设产区） */
  onChangeLocation() {
    wx.navigateTo({
      url: '/pages/location/index',
      fail() {
        ui.toast('位置设置页打开失败，请重试');
      },
    });
  },

  /** 设为地块位置：二次确认后写回该地块 + 统一位置（applyToActivePlot:true） */
  onSetPlotLocation() {
    const center = this.currentCenter();
    if (!this.data.hasPlot || !this.data.plotId) {
      ui.confirm({
        title: '还没有地块',
        content: '先把当前位置绑定到一块地，之后的天气与收购点都会按它来。现在去创建地块吗？',
        confirmText: '去创建',
        cancelText: '稍后',
      }).then((ok) => {
        if (!ok) return;
        wx.navigateTo({
          url: '/pages/plot-edit/index',
          fail() {
            ui.toast('页面打开失败，请重试');
          },
        });
      });
      return;
    }
    if (!center || !center.canSetPlot) {
      if (center && center.isReference) ui.toast('预设产区只是参考位置，请先重新定位或地图选点');
      else if (center && (center.kind === 'plot' || center.fromPlot)) ui.toast('当前位置已经是这块地的位置');
      else ui.toast('请先选择位置（重新定位或更换位置），再设为地块位置');
      return;
    }
    const plot = this.data.plot || {};
    const where = center.addressText || center.address || center.city || center.coordText;
    ui.confirm({
      title: '设为地块位置',
      content: '把「' + (plot.name || '当前地块') + '」的位置更新为当前查询位置（' + where + '）？天气与附近收购点将使用新坐标。',
      confirmText: '设为位置',
      cancelText: '取消',
    }).then((ok) => {
      if (!ok) return;
      try {
        // 目标地块设为当前地块，再由统一位置（applyToActivePlot）写回该地块（保留其他字段）
        if (plotsSvc.getActiveId() !== plot.id) plotsSvc.setActiveId(plot.id);
        const source = center.kind === 'gps' ? 'gps' : 'manual';
        const realName = center.address || center.addressText || center.city || center.regionName || center.coordText || '';
        location.setCurrent(
          {
            lat: center.lat,
            lon: center.lon,
            address: center.address || '',
            city: center.city || '',
            regionKey: center.regionKey || '',
            regionName: realName,
            source: source,
          },
          { source: source, applyToActivePlot: true, locationLabel: source === 'gps' ? '当前定位' : '地图选点' }
        );
        this._centerOverride = 'plot';
        this._plotScoped = true;
        this._plotSig = undefined;
        this.resolvePlot(plot.id);
        this._locSig = this.locationSignature();
        this.applyCenterView();
        ui.toast('已设为地块位置', 'success');
      } catch (e) {
        ui.toast((e && e.message) || '保存失败，请重试');
      }
    });
  },

  // ---------- 查询与空态 ----------
  refresh() {
    if (!this.currentCenter()) {
      this.applyEmptyState();
      return Promise.resolve();
    }
    this.setData({ emptyType: '' });
    return this.fetchPoi();
  },

  applyEmptyState() {
    const hasPlot = this.data.hasPlot;
    const hasCenter = !!this.currentCenter();
    let emptyType = '';
    let emptyTitle = '';
    let emptyDesc = '';
    let emptyAction = '';
    if (!hasCenter) {
      emptyType = hasPlot ? 'no-location' : 'no-plot';
      emptyTitle = '尚未选择位置';
      emptyDesc = '先通过「更换位置」选择当前位置（GPS / 地图选点 / 预设产区），再查看附近的苹果收购点。';
      emptyAction = '去选择位置';
    } else {
      emptyType = 'no-result';
      emptyTitle = '附近没有找到收购点';
      emptyDesc = '高德地图返回 0 条结果：当前 ' + this.data.radiusLabel + ' 内没有匹配的苹果收购点，可扩大搜索半径或更换位置。';
      emptyAction = this.data.radiusMeters >= MAX_RADIUS ? '重新搜索' : '扩大到 20 km';
    }
    this.setData({
      loading: false,
      loaded: true,
      pois: [],
      error: '',
      errorCode: '',
      emptyType: emptyType,
      emptyTitle: emptyTitle,
      emptyDesc: emptyDesc,
      emptyAction: emptyAction,
    });
  },

  /** 拉取附近收购点（高德真实数据；失败/未连接显示错误态，绝不伪造数据） */
  fetchPoi(silent) {
    if (this._fetching) return Promise.resolve();
    const center = this.currentCenter();
    if (!center) return Promise.resolve();
    this._fetching = true;
    if (!silent) this.setData({ loading: true, loaded: false, error: '', errorCode: '' });
    return geo
      .getNearbyPoi({
        lat: center.lat,
        lon: center.lon,
        radiusMeters: this.data.radiusMeters,
      })
      .then((res) => {
        this._fetching = false;
        const source = res && res.source;
        const pois = ((res && res.pois) || []).map(decoratePoi);
        if (source === 'amap') {
          const patch = {
            loading: false,
            loaded: true,
            error: '',
            errorCode: '',
            pois: pois,
            source: 'amap',
            sourceLabel: (res && res.sourceLabel) || '高德地图',
            sourceHint: '',
            emptyType: '',
          };
          this.setData(patch, () => {
            if (!pois.length) this.applyEmptyState();
          });
          return;
        }
        // 未连接 / 查询失败：显示错误态 + 原因，不展示任何模拟/占位数据
        this.setData({
          loading: false,
          loaded: true,
          error: (res && res.reason) || '暂时无法获取附近收购点，请稍后重试',
          errorCode: (res && res.reasonCode) || '',
          pois: [],
          source: 'none',
          sourceLabel: (res && res.sourceLabel) || '查询失败',
          sourceHint: '',
          emptyType: '',
        });
      })
      .catch(() => {
        this._fetching = false;
        this.setData({
          loading: false,
          loaded: true,
          error: '附近收购点加载失败：无法连接后端服务，请检查网络后重试',
          errorCode: 'NETWORK',
          pois: [],
          source: 'none',
          sourceLabel: '未连接',
          sourceHint: '',
          emptyType: '',
        });
      });
  },

  // ---------- 交互 ----------
  onTapRadius(e) {
    const index = Number(e.currentTarget.dataset.index);
    const option = this.data.radiusOptions[index];
    if (!option || this.data.radiusIndex === index) return;
    ui.haptic();
    this.setData({ radiusIndex: index, radiusMeters: option.value, radiusLabel: option.label }, () => this.refresh());
  },

  onPlotChange(e) {
    const index = Number(e.detail && e.detail.value);
    const option = this.data.plotOptions[index];
    if (!option || option.id === this.data.plotId) return;
    plotsSvc.setActiveId(option.id);
    // 用户主动切换地块：以该地块位置为准（不改统一位置）
    this._plotScoped = true;
    this._centerOverride = 'plot';
    this._plotSig = undefined;
    this.resolvePlot(option.id);
    this._locSig = this.locationSignature();
    this.applyCenterView();
    this.refresh();
    ui.haptic();
  },

  onRetry() {
    if (this.currentCenter()) this.fetchPoi();
    else this.refresh();
  },

  onGoSettings() {
    wx.switchTab({
      url: '/pages/mine/index',
      fail() {
        ui.toast('请到「我的」页面检查服务器地址与网络');
      },
    });
  },

  onEmptyAction() {
    const type = this.data.emptyType;
    if (type === 'no-plot' || type === 'no-location') {
      this.onChangeLocation();
      return;
    }
    if (type === 'no-result') {
      if (this.data.radiusMeters < MAX_RADIUS) {
        const idx = this.data.radiusOptions.findIndex((o) => o.value === MAX_RADIUS);
        this.onTapRadius({ currentTarget: { dataset: { index: idx < 0 ? this.data.radiusOptions.length - 1 : idx } } });
      } else {
        this.fetchPoi();
      }
    }
  },

  onNavigate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const poi = this.data.pois[index || 0];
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

  onCall(e) {
    const index = Number(e.currentTarget.dataset.index);
    const poi = this.data.pois[index || 0];
    if (!poi || !poi.tel) {
      ui.toast('这个收购点没有留电话');
      return;
    }
    if (typeof wx.makePhoneCall !== 'function') {
      ui.toast('当前环境不支持拨打电话');
      return;
    }
    wx.makePhoneCall({
      phoneNumber: String(poi.tel),
      fail() {
        ui.toast('拨号失败，请手动联系');
      },
    });
  },

  onGoEditPlot() {
    const id = this.data.plotId;
    wx.navigateTo({
      url: '/pages/plot-edit/index' + (id ? '?id=' + id : ''),
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onShareAppMessage() {
    return {
      title: '果识 · 附近苹果收购点',
      path: '/pages/nearby/index' + (this.data.plotId ? '?plotId=' + this.data.plotId : ''),
    };
  },
});
