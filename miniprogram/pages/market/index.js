// pages/market/index.js — 行情页：地区 + 品种切换的纯价格行情（天气统一在首页展示）
// 地区首项统一「我的位置（就近参考）」：数据源 = 统一地点 location.getCurrent()；
// 切换 18 产区仅浏览（不改 location），切回「我的位置」再按 location。
const config = require('../../config/index');
const tabbar = require('../../utils/tabbar');
const ui = require('../../utils/ui');
const loader = require('../home/loader');
const viewmodel = require('../home/viewmodel');
const fontScale = require('../../utils/font-scale');
const marketSvc = require('../../services/market');

// 定位卡片展示：统一位置的真实来源（不把参考产区伪装成设备定位）
function buildLocationCard(loc) {
  const l = loc && typeof loc === 'object' ? loc : {};
  const src = String(l.source || 'none');
  const title = (t, b, s) => ({ title: t, sub: b, badge: '定位来源', source: s, arrow: '›' });
  if (src === 'gps') {
    return title('我的位置：' + (l.address || l.city || l.regionName || '当前定位'), '按设备 GPS 定位就近匹配批发市场', src);
  }
  if (src === 'manual') {
    return title('我的位置：' + (l.address || l.regionName || l.city || '已选位置'), '按地图选点位置匹配批发市场（非 GPS 定位）', src);
  }
  if (src === 'plot') {
    return title('当前地块：' + (l.address || l.regionName || l.city || '地块位置'), '按当前果园地块位置匹配批发市场', src);
  }
  if (src === 'region') {
    return title('参考位置：' + (l.regionName || l.city || '预设产区'), '未使用设备定位，按所选参考产区匹配批发市场', src);
  }
  return title('尚未设置位置', '点击选择当前位置 / 地图选点 / 预设产区；行情会按位置匹配附近市场', 'none');
}

function safeLoc(loc) {
  return {
    source: loc && loc.source ? String(loc.source) : 'none',
    regionKey: loc && loc.regionKey ? String(loc.regionKey) : '',
    regionName: loc && loc.regionName ? String(loc.regionName) : '',
    city: loc && loc.city ? String(loc.city) : '',
    address: loc && loc.address ? String(loc.address) : '',
  };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    loading: true,
    ready: false,
    region: { key: config.DEFAULT_REGION, name: '', short: '' },
    regionIndex: 0,
    regionNames: [],
    regionOptions: [],
    regionMode: 'location',
    regionTitle: '',
    locationView: null,
    locationLabel: '',
    referenceBadge: '',
    referenceHint: '',
    varietyName: '',
    varietyIndex: 0,
    varietyNames: [],
    price: null,
    footer: null,
    voicePlaying: false,
    // 真实 CSV 行情（用户提供数据，仅展示真实记录）
    realMode: true,
    realLoading: false,
    realError: '',
    real: null,
    locationCard: buildLocationCard({ source: 'none' }),
    realVarietyName: '富士',
    realVarietyNames: [],
    realVarietyIndex: 0,
    realFilterTitle: '我的位置（就近参考）',
    sourceExpanded: false,
    // 最新行情：北京新发地公开报价（今日/最近一天，元/斤），与历史 xlsx 数据分开展示
    live: null,
    liveLoading: false,
    liveError: '',
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    const prefs = loader.loadPrefs();
    this._varietyKey = prefs.varietyKey;
    // '' = 自动（默认「我的位置」）；'location' = 我的位置（就近参考）；'region' = 浏览的预设产区
    this._mode = '';
    this._regionKey = '';
    this._unloaded = false;
    this._seq = 0;
    this._realVarietyName = '富士';
    this._realVarietyNames = [];
    this.loadRealMeta();
    this.loadLiveQuotes();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this._unloaded = false;
    if (!this._realVarietyNames || !this._realVarietyNames.length) this.loadRealMeta();
    if (!this.data.live && !this._liveLoading) this.loadLiveQuotes();
    tabbar.syncTabBar(this, 1);
    this.refresh({ loading: !this.data.ready });
  },

  onHide() {
    if (this.data.voicePlaying) this.stopVoice();
  },

  onUnload() {
    this._unloaded = true;
    this.stopVoice();
  },

  onPullDownRefresh() {
    const done = () => {
      if (typeof wx !== 'undefined' && wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    };
    this.refresh({ force: true }).then(done).catch(done);
    this.loadLiveQuotes(true);
  },

  // 解析本次展示的参考产区：我的位置（就近参考）→ location.regionKey（none 回退参考产区）；否则浏览的预设产区
  resolveSelection(location) {
    const mode = this._mode || 'location';
    const locationKey =
      location && loader.isValidRegionKey(location.regionKey)
        ? location.regionKey
        : loader.loadReferenceRegionKey();
    if (mode === 'location') return { mode: 'location', regionKey: locationKey };
    const key = loader.isValidRegionKey(this._regionKey) ? this._regionKey : locationKey;
    return { mode: 'region', regionKey: key };
  },

  // 仅取行情数据：地区 / 品种变化、onShow、下拉刷新共用（不请求天气）
  refresh(options) {
    const opt = options || {};
    const seq = (this._seq = (this._seq || 0) + 1);
    if (opt.loading) this.setData({ loading: true });

    const location = loader.loadCurrentLocation();
    const locationKey = loader.isValidRegionKey(location.regionKey)
      ? location.regionKey
      : loader.loadReferenceRegionKey();
    // 位置页/首页改了统一位置后：若正在浏览其他产区，回到「我的位置（就近参考）」跟随新位置
    if (this._lastLocationKey !== undefined && this._lastLocationKey !== locationKey && this._mode === 'region') {
      this._mode = 'location';
      this._regionKey = '';
    }
    this._lastLocationKey = locationKey;
    const picked = this.resolveSelection(location);
    const regionKey = picked.regionKey;
    const varietyKey = this._varietyKey || config.DEFAULT_VARIETY;

    // 真实 CSV 行情：与旧参考视图并行加载；页面以真实数据为主展示
    this.setData({ locationCard: buildLocationCard(location) });
    this.loadRealQuotes(picked.mode, regionKey, varietyKey, location);

    return loader
      .loadMarket(regionKey, varietyKey)
      .then((market) => {
        if (seq !== this._seq) return null;
        const view = viewmodel.buildMarketVM({
          regionKey: regionKey,
          varietyKey: varietyKey,
          market: market,
          location: location,
          regionMode: picked.mode,
        });
        this.setData(Object.assign({ loading: false, ready: true }, view));
        return view;
      })
      .catch(() => {
        if (seq !== this._seq) return null;
        this.setData({ loading: false, ready: true, price: null });
        return null;
      });
  },

  /* ---------------- 真实 CSV/XLSX 行情（位置 + 品种来自数据文件） ---------------- */

  // 最新行情（北京新发地公开报价，元/斤）：解决用户 xlsx 历史数据日期过旧的问题
  loadLiveQuotes(force) {
    if (this._liveLoading) return;
    this._liveLoading = true;
    if (!this.data.live || force) this.setData({ liveLoading: true, liveError: '' });
    marketSvc
      .getLive(!!force)
      .then((data) => {
        this._liveLoading = false;
        if (this._unloaded) return;
        const view = this.buildLiveView(data);
        this.setData({
          liveLoading: false,
          live: view,
          liveError: view ? '' : '新发地最新行情暂无苹果报价',
        });
      })
      .catch((err) => {
        this._liveLoading = false;
        if (this._unloaded) return;
        this.setData({
          liveLoading: false,
          live: null,
          liveError: (err && (err.message || err.reason)) || '新发地最新行情暂不可用',
        });
      });
  },

  buildLiveView(data) {
    if (!data || !Array.isArray(data.items) || !data.items.length) return null;
    const items = data.items.slice(0, 12).map((it, idx) => ({
      key: String(it.name || '') + '_' + String(it.spec || '') + '_' + idx,
      name: it.name || '',
      spec: it.spec || '',
      avgText: (Number(it.avg) || 0).toFixed(2),
      lowHighText:
        '最低 ' + (Number(it.low) || 0).toFixed(2) + ' / 最高 ' + (Number(it.high) || 0).toFixed(2),
      date: it.date || data.date || '',
    }));
    return {
      date: data.date || (items[0] && items[0].date) || '',
      sourceLabel: data.sourceLabel || '北京新发地官网',
      market: data.market || '北京新发地农产品批发市场',
      unit: data.unit || '元/斤',
      note: data.note || '',
      items: items,
      count: Number(data.count) || items.length,
    };
  },

  loadRealMeta() {
    marketSvc
      .getMeta()
      .then((meta) => {
        const list = ((meta && meta.available_varieties) || [])
          .map((item) => (item && item.name ? String(item.name) : ''))
          .filter(Boolean);
        if (!list.length) return;
        let name = this._realVarietyName || '富士';
        if (list.indexOf(name) < 0) name = list.indexOf('富士') >= 0 ? '富士' : list[0];
        this._realVarietyNames = list;
        this._realVarietyName = name;
        if (this._unloaded) return;
        this.setData({
          realVarietyNames: list,
          realVarietyName: name,
          realVarietyIndex: Math.max(0, list.indexOf(name)),
        });
      })
      .catch(() => {});
  },

  // 真实行情请求：行情页默认按设备/统一位置的真实城市匹配附近市场，不再回退到某个苹果参考县。
  loadRealQuotes(mode, regionKey, varietyKey, location) {
    const loc = safeLoc(location);
    const src = loc.source;
    let region = '';
    let city = '';
    let address = '';
    if (mode === 'region') {
      region = this._regionKey || regionKey || '';
    } else if (src === 'region') {
      region = loc.regionKey || regionKey || '';
    } else if (src === 'gps' || src === 'manual' || src === 'plot') {
      city = loc.city || '';
      address = loc.address || '';
      // “地址待确认/尚未选择位置”不是可用地址，不能当作定位城市去匹配
      if (address === '我的位置（地址待确认）' || address === '尚未选择位置' || address === '当前地块位置') {
        address = '';
      }
    }
    // src === 'none'：未设置位置 → 不硬套参考产区，后端按全国最新记录并明确提示

    let filterTitle = '我的位置（就近参考）';
    if (mode === 'region') {
      const r = config.REGIONS.filter((x) => x.key === region)[0];
      filterTitle = r ? r.name : '参考产区';
    } else if (src === 'region') {
      filterTitle = '参考位置：' + (loc.regionName || loc.city || this._regionNameOf(region));
    } else if (src === 'none') {
      filterTitle = '我的位置（未设置）';
    }

    const variety = this._realVarietyName || '富士';
    const seq = (this._realSeq = (this._realSeq || 0) + 1);
    this._lastRealCtx = { mode: mode, regionKey: regionKey, location: loc };
    this.setData({ realLoading: true, realError: '', realFilterTitle: filterTitle });

    const payload = { region: region, variety: variety, limit: 10 };
    if (city) payload.city = city;
    if (address) payload.address = address;

    return marketSvc
      .getQuotes(payload)
      .then((data) => {
        if (this._unloaded || seq !== this._realSeq) return;
        this.setData({ realLoading: false, realError: '', real: this.buildRealView(data) });
      })
      .catch((err) => {
        if (this._unloaded || seq !== this._realSeq) return;
        const reason =
          (err && (err.message || err.reason)) || '行情数据加载失败，请检查后端服务或稍后重试';
        this.setData({ realLoading: false, realError: reason, real: null });
      });
  },

  _regionNameOf(key) {
    const r = config.REGIONS.filter((x) => x.key === key)[0];
    return r ? r.name : '';
  },

  buildRealView(data) {
    const dataset = (data && data.dataset) || {};
    const warnings = (data && data.warnings) || [];
    const loc = (data && data.location) || {};
    const variety = (data && data.variety) || {};
    if (!data || !data.selected) {
      return {
        empty: true,
        emptyTitle: variety.supported === false ? '该品种暂无数据' : '暂无可用行情',
        reason: (data && data.reason) || '当前条件下暂无 CSV 记录',
        dataset: dataset,
        warnings: warnings,
        varietyName: variety.csv_name || variety.input || '',
        markets: [],
        chart: { history: [], labels: [] },
        stats: [],
      };
    }
    const s = data.selected;
    const latest = s.latest || {};
    const previous = s.previous || null;
    const change = s.change || { amount: 0, pct: 0 };
    const amount = Number(change.amount) || 0;
    const pct = Number(change.pct) || 0;
    const avg = Number(latest.avg) || 0;
    let dir = 'flat';
    if (previous && amount > 0.005) dir = 'up';
    if (previous && amount < -0.005) dir = 'down';
    const sign = amount > 0 ? '+' : '';
    let changeText = 'CSV 仅有一条/首条记录，暂无涨跌对比';
    if (previous) {
      changeText =
        amount === 0
          ? '较上一记录持平（0.00 元/公斤）'
          : '较上一记录 ' + sign + amount.toFixed(2) + ' 元/公斤（' + sign + pct.toFixed(1) + '%）';
    }
    const history = (s.history || []).map((p) => ({
      date: String(p.date || ''),
      avg: Number(p.avg) || 0,
      min: Number(p.min) || 0,
      max: Number(p.max) || 0,
    }));
    const chartHistory = history.map((p) => p.avg);
    const chartLabels = history.map((p) => p.date.slice(2));
    let avgSum = 0;
    let high = history.length ? history[0].max : 0;
    let low = history.length ? history[0].min : 0;
    history.forEach((p) => {
      avgSum += p.avg;
      if (p.max > high) high = p.max;
      if (p.min < low) low = p.min;
    });
    const avgOfHistory = history.length ? avgSum / history.length : 0;
    const stats = history.length
      ? [
          { label: '区间均价', value: avgOfHistory.toFixed(2) },
          { label: '区间最高', value: high.toFixed(2) },
          { label: '区间最低', value: low.toFixed(2) },
          { label: '记录天数', value: String(history.length) },
        ]
      : [];

    let matchNote = '';
    if (loc.match_level === 'city') {
      matchNote = '已按你的定位城市匹配：' + (loc.city || loc.label || '');
    } else if (loc.match_level === 'province') {
      matchNote =
        '已按所在省份匹配：' +
        (loc.province || '') +
        (loc.city ? '（' + loc.city + ' 在所提供数据中无对应市场，取省内最新记录）' : '');
    } else {
      matchNote = '未匹配到你的城市/省份，以下为全国数据中的最新记录（不是本地行情）';
    }

    const markets = ((data.markets) || []).map((m) => {
      const l = m.latest || {};
      return {
        name: m.market || '',
        place: [m.province, m.city].filter(Boolean).join(' ') || '地区未知',
        priceText: Number(l.avg || 0).toFixed(2),
        unit: l.unit || '元/公斤',
        date: l.date || '',
        isSelected: m.market === s.market,
      };
    });

    return {
      empty: false,
      dataset: dataset,
      warnings: warnings,
      varietyName: s.csv_name || variety.csv_name || '',
      selected: {
        market: s.market || '',
        place: [s.province, s.city].filter(Boolean).join(' ') || '地区未知',
        avgText: avg.toFixed(2),
        minText: (Number(latest.min) || 0).toFixed(2),
        maxText: (Number(latest.max) || 0).toFixed(2),
        date: latest.date || '',
        unit: latest.unit || '元/公斤',
        jinText: avg > 0 ? '批发价约 ' + (avg / 2).toFixed(2) + ' 元/斤（按 1 公斤 = 2 斤折算）' : '',
        changeText: changeText,
        changeClass: dir,
        matchNote: matchNote,
      },
      chart: { history: chartHistory, labels: chartLabels },
      hasChart: chartHistory.length >= 2,
      stats: stats,
      markets: markets,
    };
  },

  onRealVarietyChange(e) {
    const index = Number(e && e.detail ? e.detail.value : 0);
    const list = this._realVarietyNames || [];
    const name = list[index];
    if (!name || name === this._realVarietyName) return;
    this._realVarietyName = name;
    this.setData({ realVarietyName: name, realVarietyIndex: index });
    ui.haptic();
    const ctx = this._lastRealCtx;
    if (ctx) this.loadRealQuotes(ctx.mode, ctx.regionKey, '', ctx.location);
    else this.refresh({});
  },

  onRealRetry() {
    const ctx = this._lastRealCtx;
    if (ctx) this.loadRealQuotes(ctx.mode, ctx.regionKey, '', ctx.location);
    else this.refresh({ loading: true });
  },

  onOpenLocation() {
    try {
      wx.navigateTo({ url: '/pages/location/index' });
    } catch (e) {
      /* ignore */
    }
  },

  // 「数据来源与口径」默认折叠，避免长说明占据行情首屏；点击标题/摘要展开或收起
  onToggleSource() {
    this.setData({ sourceExpanded: !this.data.sourceExpanded });
  },

  onRegionChange(e) {
    const index = Number(e.detail.value);
    const options = this.data.regionOptions || [];
    const opt = options[index];
    if (!opt || !opt.kind) return;
    if (opt.kind === 'location') {
      if (this.data.regionMode === 'location') return;
      // 切回「我的位置（就近参考）」：按统一地点 location（不改 location）
      this._mode = 'location';
      ui.haptic();
      this.refresh({});
      return;
    }
    // 浏览 18 参考产区：仅本页浏览，不改 location
    if (this.data.regionMode === 'region' && this.data.region && this.data.region.key === opt.key) return;
    this._mode = 'region';
    this._regionKey = opt.key;
    ui.haptic();
    this.refresh({});
  },

  onVarietyChange(e) {
    const index = Number(e.detail.value);
    const variety = config.VARIETIES[index];
    if (!variety || variety.key === this._varietyKey) return;
    this._varietyKey = variety.key;
    loader.savePrefs({ varietyKey: variety.key });
    this.setData({ varietyIndex: index });
    ui.haptic();
    this.refresh({});
  },

  onRetry() {
    this.refresh({ loading: true });
  },

  // 中断播报并销毁当前音频
  stopVoice() {
    let voice = null;
    try {
      voice = require('../../services/voice');
    } catch (e) {
      voice = null;
    }
    if (voice && typeof voice.stop === 'function') {
      try {
        voice.stop();
      } catch (e) {
        /* ignore */
      }
    }
    if (!this._unloaded) this.setData({ voicePlaying: false });
  },

  // 播报：voice.speak 在真正播完（onEnded）/失败/停止/超时后才 resolve，voicePlaying 全程反映真实状态
  speakText(text, type) {
    if (this.data.voicePlaying) {
      this.stopVoice();
      return;
    }
    if (!text) return ui.toast('暂无可播报的内容');
    let voice = null;
    try {
      voice = require('../../services/voice');
    } catch (e) {
      voice = null;
    }
    if (!voice || typeof voice.speak !== 'function') return ui.toast('语音服务未就绪');
    const self = this;
    ui.toast('正在生成语音…');
    this.setData({ voicePlaying: true });
    voice
      .speak(text, { type: type || 'price', force: true })
      .then((res) => {
        if (self._unloaded) return;
        self.setData({ voicePlaying: false });
        if (!res || res.played) return;
        if (res.code === 'STOPPED') return;
        if (res.code === 'DISABLED') {
          ui.toast('请在「我的」打开语音播报');
          return;
        }
        ui.toast(res.message || res.reason || '语音服务暂不可用，请检查后端语音服务');
      })
      .catch(() => {
        if (!self._unloaded) self.setData({ voicePlaying: false });
        ui.toast('语音服务暂不可用，请检查后端语音服务');
      });
  },

  onSpeakPrice() {
    // 真实 CSV 行情优先：播报所选真实市场、品种、最新批发均价与数据日期，不播预测
    const r = this.data.real;
    if (this.data.realMode && r && !r.empty && r.selected) {
      const text =
        (r.selected.place ? r.selected.place + '，' : '') +
        r.selected.market +
        '，' +
        (r.varietyName || '苹果') +
        '批发均价每公斤' +
        r.selected.avgText +
        '元，数据日期' +
        r.selected.date +
        '，来自你提供的批发市场数据表，仅供参考。';
      ui.haptic();
      this.speakText(text.slice(0, 120), 'price');
      return;
    }
    const p = this.data.price;
    if (!p) return ui.toast('行情还没加载好');
    const prefix = this.data.referenceBadge ? '就近参考价，' : '';
    const text =
      prefix + p.varietyName + '当前批发价' + p.currentText + '元一斤，' + p.changeLine + '。' + p.trendText + '。';
    ui.haptic();
    this.speakText(text.slice(0, 120), 'price');
  },

  onSources() {
    wx.navigateTo({ url: '/pages/sources/index' });
  },

  onShareAppMessage() {
    return {
      title: config.APP.name + ' · ' + (this.data.regionTitle || this.data.region.name) + ' 苹果行情',
      path: '/pages/market/index',
    };
  },
});
