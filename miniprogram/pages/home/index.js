// pages/home/index.js — 首页：定位天气 / 预警 / 今日个性提示 / 农事决策 / 地块概览 / 快捷入口（行情在行情 tab）
const config = require('../../config/index');
const tabbar = require('../../utils/tabbar');
const ui = require('../../utils/ui');
const loader = require('./loader');
const viewmodel = require('./viewmodel');

const fontScale = require('../../utils/font-scale');

function isDevtools() {
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getSystemInfoSync === 'function') {
      return String((wx.getSystemInfoSync() || {}).platform || '') === 'devtools';
    }
  } catch (e) {
    /* ignore */
  }
  return false;
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    loading: true,
    ready: false,
    error: '',
    devMockLocation: false,
    region: { key: config.DEFAULT_REGION, name: '', short: '' },
    regionIndex: 0,
    regionNames: [],
    dateLine: '',
    alertCount: 0,
    weather: null,
    alerts: [],
    decision: null,
    plots: null,
    quickLinks: [],
    footer: null,
    voicePlaying: false,
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    const prefs = loader.loadPrefs();
    this._varietyKey = prefs.varietyKey;
    this._effectiveRegionKey = '';
    this._location = null;
    this._locationPrompted = false; // 本页会话只自动询问一次定位
    this._unloaded = false;
    this._seq = 0;
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this._unloaded = false;
    tabbar.syncTabBar(this, 0);
    // 从位置设置页/其他页面返回时重新读取统一地点并刷新天气
    this.refresh({ loading: !this.data.ready });
    // 进入程序首次提示是否允许访问地理信息；允许后刷新天气（每页会话一次，location 内部按应用会话去重）
    this.promptLocationOnce();
  },

  onHide() {
    // 切页时中断播报并销毁音频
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
    // 下拉刷新：清空天气缓存并强制重新取数（后端恢复后立即显示「和风天气」）
    this.refresh({ force: true }).then(done).catch(done);
  },

  /* ---------------- 定位授权 ---------------- */

  promptLocationOnce() {
    if (this._locationPrompted) return;
    this._locationPrompted = true;
    const self = this;
    loader
      .ensureLocationPrompt({})
      .then((res) => {
        if (!res) return;
        if (res.allowed) {
          // 允许定位：按新的统一地点刷新天气与页面
          self.refresh({});
          return;
        }
        // 拒绝 / 失败：保持当前地点，非阻塞提示（location 内部已弹窗/引导）
        if (res.message && res.reason !== 'unavailable') ui.toast(res.message);
      })
      .catch(() => {});
  },

  // 打开位置设置页（预设产区 / 地图选点 / 当前定位）
  onOpenLocation() {
    ui.haptic();
    wx.navigateTo({ url: '/pages/location/index' });
  },

  // 重新定位 / 使用当前定位（快捷入口；完整位置设置见 /pages/location/index）
  onRelocate() {
    ui.haptic();
    const self = this;
    loader
      .ensureLocationPrompt({ force: true })
      .then((res) => {
        if (res && res.allowed) {
          self.refresh({});
          ui.toast('已更新为当前定位');
          return;
        }
        ui.toast((res && res.message) || '未获取到定位，继续使用当前地点');
      })
      .catch(() => ui.toast('定位失败，继续使用当前地点'));
  },

  // 取数 + 组装 viewModel（地点变化、onShow、下拉刷新共用；首页不再请求行情）
  refresh(options) {
    const opt = options || {};
    const seq = (this._seq = (this._seq || 0) + 1);
    if (opt.loading) this.setData({ loading: true, error: '' });

    // 天气与地点统一以 location.getCurrent() 为准（有坐标按坐标，无坐标按参考产区）
    const location = loader.loadCurrentLocation();
    this._location = location;
    this._effectiveRegionKey = location.regionKey;
    const activePlot = loader.loadActivePlot();
    const plots = loader.loadPlots();
    const records = loader.loadRecords();
    const plotSummary = loader.loadPlotsSummary();

    return loader
      .loadWeatherForLocation(location, { force: !!opt.force })
      .then((weather) => {
        if (seq !== this._seq) return null;
        const view = viewmodel.buildHomeVM({
          regionKey: location.regionKey,
          weather: weather,
          records: records,
          plots: plots,
          plotSummary: plotSummary,
          activePlot: activePlot,
          location: location,
        });
        // 微信开发者工具的 wx.getLocation 是模拟定位（常见默认广东省广州市），
        // 不是手机真实定位；明确提示，避免用户把模拟位置当成自己所在地。
        view.devMockLocation = isDevtools() && view.locationView && view.locationView.source === 'gps';
        this.setData(Object.assign({ loading: false, ready: true, error: '' }, view));
        return view;
      })
      .catch(() => {
        if (seq !== this._seq) return null;
        this.setData({ loading: false, ready: true, error: '数据加载失败，请下拉刷新重试' });
        return null;
      });
  },

  // 一键把当前地块的真实位置设为统一位置（用于“我明明选了地块，首页还是旧定位”的场景）
  onUsePlotLocation() {
    const plot = loader.loadActivePlot();
    if (!plot || !plot.id) {
      ui.toast('还没有保存地块');
      return;
    }
    if (plot.lat === undefined || plot.lat === null || plot.lon === undefined || plot.lon === null) {
      ui.toast('该地块还没有坐标，请先编辑地块绑定位置');
      return;
    }
    try {
      const locationSvc = require('../../services/location');
      locationSvc.setFromPlot(plot, { applyToActivePlot: false });
      ui.toast('已使用当前地块位置');
      this.refresh({ force: true });
    } catch (e) {
      ui.toast('位置同步失败，请到位置设置页手动选择');
    }
  },

  onRegionChange(e) {
    const index = Number(e.detail.value);
    const region = config.REGIONS[index];
    if (!region) return;
    // 当前已是该预设参考产区时无需重复写入；GPS / 自定义位置 / 地块 / 未设置 → 切换为预设参考产区
    const src = this._location && this._location.source;
    if (this._effectiveRegionKey === region.key && (src === 'region' || src === 'reference')) return;
    // 选择预设参考产区 → 全站同步（location.useRegion 写 gs:location + settings.regionKey）
    loader.useRegion(region.key);
    ui.haptic();
    this.refresh({});
  },

  // 快捷入口 / 底部跳转
  onQuickTap(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'detect') return wx.switchTab({ url: '/pages/detect/index' });
    if (key === 'records') return wx.switchTab({ url: '/pages/records/index' });
    if (key === 'nearby') return wx.navigateTo({ url: '/pages/nearby/index' });
    if (key === 'agent') return wx.navigateTo({ url: '/pages/agent/index' });
    if (key === 'orchard') return wx.navigateTo({ url: '/pages/orchard/index' });
    if (key === 'poster') return wx.navigateTo({ url: '/pages/poster/index' });
    return null;
  },

  onGoDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onAskAgent() {
    const query =
      '?regionKey=' +
      encodeURIComponent(this._effectiveRegionKey || this._regionKey || config.DEFAULT_REGION) +
      '&varietyKey=' +
      encodeURIComponent(this._varietyKey || config.DEFAULT_VARIETY);
    wx.navigateTo({ url: '/pages/agent/index' + query });
  },

  onOrchard() {
    wx.navigateTo({ url: '/pages/orchard/index' });
  },

  onSources() {
    wx.navigateTo({ url: '/pages/sources/index' });
  },

  onPlotTap(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/plot-detail/index?id=' + encodeURIComponent(id) });
  },

  onPlotDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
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
    if (!text) {
      ui.toast('暂无可播报的内容');
      return;
    }
    let voice = null;
    try {
      voice = require('../../services/voice');
    } catch (e) {
      voice = null;
    }
    if (!voice || typeof voice.speak !== 'function') {
      ui.toast('语音服务未就绪，请稍后再试');
      return;
    }
    const self = this;
    ui.toast('正在生成语音…');
    this.setData({ voicePlaying: true });
    voice
      .speak(text, { type: type || 'weather', force: true })
      .then((res) => {
        if (self._unloaded) return;
        self.setData({ voicePlaying: false });
        if (!res || res.played) return;
        if (res.code === 'STOPPED') return;
        if (res.code === 'DISABLED') {
          ui.toast('请在「我的」打开语音播报');
          return;
        }
        // TTS 不可用 / 播放失败 / 超时：给出可读提示（后端需从普通桌面终端启动）
        ui.toast(res.message || res.reason || '语音服务暂不可用，请检查后端语音服务');
      })
      .catch(() => {
        if (!self._unloaded) self.setData({ voicePlaying: false });
        ui.toast('语音服务暂不可用，请检查后端语音服务');
      });
  },

  onSpeakDailyTip() {
    const tip = this.data.dailyTip;
    if (!tip) {
      ui.toast('今日提示还没生成');
      return;
    }
    ui.haptic();
    this.speakText(tip.voiceText, 'weather');
  },

  onSpeakWeather() {
    const w = this.data.weather || {};
    const alerts = this.data.alerts || [];
    let text = '';
    if (w.now || w.tempMin !== undefined) {
      text =
        '今天' +
        (w.now && w.now.text ? w.now.text + '，' : '') +
        (w.tempMin !== undefined && w.tempMax !== undefined
          ? '气温 ' + w.tempMin + ' 到 ' + w.tempMax + ' 摄氏度。'
          : '天气信息暂缺。');
    } else {
      text = '天气信息暂缺。';
    }
    if (alerts.length) {
      text += alerts[0].title + '：' + (alerts[0].detail || '') + '。';
    } else {
      text += '未来三天没有极端天气预警，可按成熟度安排采摘。';
    }
    ui.haptic();
    this.speakText(text.slice(0, 120), 'weather');
  },

  onRetry() {
    this.refresh({ loading: true });
  },

  onShareAppMessage() {
    return {
      title: config.APP.name + ' · ' + config.APP.slogan,
      path: '/pages/home/index',
    };
  },
});
