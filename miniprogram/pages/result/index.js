// pages/result/index.js — 识别结果详情：叠加框 / 三档占比 / 决策建议 / 天气影响 / 吸底操作
const config = require('../../config/index');
const detectService = require('../../services/detect');
const decision = require('../../services/decision');
const weatherService = require('../../services/weather');
const voiceService = require('../../services/voice');
const fmt = require('../../utils/format');
const storage = require('../../utils/storage');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const PENDING_KEY = 'gs:pendingResult';

const WEATHER_ICONS = {
  sunny: '☀️',
  cloudy: '⛅',
  overcast: '☁️',
  'light-rain': '🌦️',
  rain: '🌧️',
  'heavy-rain': '🌧️',
  thunder: '⛈️',
  snow: '❄️',
  sleet: '🌨️',
  windy: '🌬️',
  fog: '🌫️',
};

const GRADES = [
  {
    key: 'unripe',
    name: '未熟',
    color: '#7FA35C',
    hint: '留树',
    desc: '果面偏青、糖度低，留树继续上色增糖，暂不整园采摘。',
  },
  {
    key: 'mature',
    name: '适熟',
    color: '#C94F45',
    hint: '可采',
    desc: '着色好、果柄易离层，按成熟度分批采摘，采后分级入库或出货。',
  },
  {
    key: 'overripe',
    name: '过熟',
    color: '#8C6239',
    hint: '先采',
    desc: '易落果、耐储性差，优先采下单独装筐，尽快处理减少损耗。',
  },
];

function tryRequire(path) {
  try {
    return require(path);
  } catch (e) {
    return null;
  }
}

function sourceLabel(source) {
  if (source === 'camera') return '相机拍摄';
  if (source === 'album') return '相册照片';
  if (source === 'sample') return '示例照片';
  return '识别照片';
}

function gradeCards(counts, ratios) {
  return GRADES.map((g) => ({
    key: g.key,
    name: g.name,
    color: g.color,
    hint: g.hint,
    desc: g.desc,
    count: Number(counts[g.key]) || 0,
    pct: fmt.percent(Number(ratios[g.key]) || 0, 1),
  }));
}

function elapsedText(ms) {
  const n = Number(ms) || 0;
  if (n >= 1000) return (n / 1000).toFixed(1) + ' 秒';
  return n + ' 毫秒';
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    loading: true,
    empty: false,
    result: null,
    counts: { unripe: 0, mature: 0, overripe: 0 },
    total: 0,
    maturePct: '0%',
    grades: [],
    ringSegments: [],
    ringCenter: '--',
    yieldKg: 0,
    yieldText: '0 kg',
    avgWeightG: config.AVG_APPLE_WEIGHT_G,
    plotName: '未关联地块',
    sourceText: '',
    dateText: '',
    engineLabel: '',
    elapsedText: '',
    engineFallbackReason: '',
    isDemo: false,
    modelNote: '',
    disclaimer: config.DATA_SOURCE.disclaimer,
    advice: null,
    adviceDays: '',
    adviceConfidence: '',
    marketLine: '',
    weatherDays: [],
    weatherImpact: '',
    weatherSource: '',
    saved: false,
    saving: false,
    posterLoading: false,
    savedRecordId: '',
    voicePlaying: false,
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    const opt = options || {};
    this._autoSpeakTimer = null;
    this._autoSpokenKey = '';
    let result = null;
    try {
      result = wx.getStorageSync(PENDING_KEY) || null;
      if (result) wx.removeStorageSync(PENDING_KEY);
    } catch (e) {
      result = null;
    }
    let fromRecord = false;
    if (!result && opt.recordId) {
      result = this.findRecord(opt.recordId);
      fromRecord = !!result;
    }
    if (!result) {
      this.setData({ loading: false, empty: true });
      return;
    }
    this.render(result, fromRecord);
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    if (this.data.empty) return;
    this.updateUnloadAlert();
  },

  onUnload() {
    if (this.data.voicePlaying) this.setData({ voicePlaying: false });
    this._unloaded = true;
    this.clearAutoSpeakTimer();
    // 离开页面立即中断播报并销毁音频（避免继续出声/占用音频实例）
    voiceService.stop();
    this.disableUnloadAlert();
  },

  findRecord(id) {
    const service = tryRequire('../../services/records');
    if (service && typeof service.get === 'function') {
      try {
        const record = service.get(id);
        if (record) return record;
      } catch (e) {
        /* 记录服务不可用时回退本地存储 */
      }
    }
    const list = storage.get('records', []) || [];
    return list.find((r) => r && r.id === id) || null;
  },

  render(result, fromRecord) {
    const counts = result.counts || { unripe: 0, mature: 0, overripe: 0 };
    const total = Number(result.total) || counts.unripe + counts.mature + counts.overripe || 0;
    const ratios = result.ratios || {
      unripe: total ? counts.unripe / total : 0,
      mature: total ? counts.mature / total : 0,
      overripe: total ? counts.overripe / total : 0,
    };
    const advice = result.advice || null;
    const matureRatio = Number(ratios.mature) || 0;
    const ringSegments =
      total > 0
        ? [
            { value: matureRatio, color: '#C94F45' },
            { value: Number(ratios.unripe) || 0, color: '#7FA35C' },
            { value: Number(ratios.overripe) || 0, color: '#8C6239' },
          ]
        : [{ value: 1, color: '#F0EEE5' }];
    const yieldKg = Number(result.yieldKg) || Math.round(total * (config.AVG_APPLE_WEIGHT_G / 1000) * 10) / 10;
    this.setData({
      loading: false,
      empty: false,
      result: result,
      counts: counts,
      total: total,
      maturePct: fmt.percent(matureRatio, 1),
      grades: gradeCards(counts, ratios),
      ringSegments: ringSegments,
      ringCenter: total > 0 ? fmt.percent(matureRatio, 0) : '--',
      yieldKg: yieldKg,
      yieldText: fmt.kgText(yieldKg),
      plotName: result.plotName || '未关联地块',
      sourceText: sourceLabel(result.source),
      dateText: result.createdAt || fmt.ymdhm(result.createdAtTs || Date.now()),
      engineLabel: result.engineLabel || detectService.ENGINE_LABELS[result.engine] || '识别',
      elapsedText: elapsedText(result.elapsedMs),
      engineFallbackReason: result.engineFallbackReason || '',
      isDemo: !!result.isDemo || result.engine === 'demo',
      modelNote: config.DATA_SOURCE.model,
      advice: advice,
      adviceDays: advice ? (advice.daysToPick > 0 ? advice.daysToPick + ' 天内' : '1 天内') : '',
      adviceConfidence: advice ? fmt.percent(advice.confidence, 0) : '',
      marketLine: advice && advice.market ? advice.market.title : '',
      saved: !!fromRecord,
      savedRecordId: fromRecord ? result.id : '',
    });
    this.loadWeather(result);
    this.updateUnloadAlert();
    this.scheduleAutoSpeak(result);
  },

  /* ---------------- 语音播报（适老化） ---------------- */

  clearAutoSpeakTimer() {
    if (this._autoSpeakTimer) {
      clearTimeout(this._autoSpeakTimer);
      this._autoSpeakTimer = null;
    }
  },

  // 首次展示结果后延迟 600ms 自动播报一次；同一结果不重复，换新结果可再播
  scheduleAutoSpeak(result) {
    this.clearAutoSpeakTimer();
    if (!result) return;
    let cfg = null;
    try {
      cfg = voiceService.getConfig();
    } catch (e) {
      cfg = null;
    }
    if (!cfg || !cfg.detect) return;
    const key = String(result.id || result.createdAtTs || result.image || 'current');
    if (key && this._autoSpokenKey === key) return;
    this._autoSpokenKey = key;
    const self = this;
    const text = voiceService.buildDetectionText(result, {
      name: result.plotName || '',
    });
    this._autoSpeakTimer = setTimeout(() => {
      self._autoSpeakTimer = null;
      self.speakText(text, { type: 'detect' });
    }, 600);
  },

  speakText(text, options) {
    const self = this;
    const opt = options || {};
    if (!text) return Promise.resolve({ played: false, reason: '' });
    // voice.speak 在真正播完（onEnded）/失败/停止后才 resolve：voicePlaying 全程保持真实「播报中」
    if (!this._unloaded) this.setData({ voicePlaying: true });
    return voiceService
      .speak(text, opt)
      .then((res) => {
        if (!self._unloaded) self.setData({ voicePlaying: false });
        if (
          opt.manual &&
          res &&
          !res.played &&
          res.code !== 'STOPPED' &&
          res.code !== 'DISABLED' &&
          res.code !== 'UNSUPPORTED'
        ) {
          ui.toast(res.message || res.reason || '语音服务暂不可用，已跳过播报');
        }
        return res;
      })
      .catch(() => {
        if (!self._unloaded) self.setData({ voicePlaying: false });
        return { played: false, reason: '' };
      });
  },

  onSpeakVoice() {
    if (this.data.voicePlaying) {
      voiceService.stop();
      this.setData({ voicePlaying: false });
      return;
    }
    const result = this.data.result;
    if (!result) return;
    const text = voiceService.buildDetectionText(result, {
      name: result.plotName || '',
    });
    this.speakText(text, { type: 'detect', force: true, manual: true });
  },

  loadWeather(result) {
    const self = this;
    weatherService
      .getForecast(result.regionKey)
      .then((weather) => {
        if (!weather) return;
        const days = (weather.daily || []).slice(0, 3).map((d) => ({
          date: d.date,
          dayLabel: d.dateLabel || d.weekday,
          weekday: d.weekday,
          glyph: WEATHER_ICONS[d.icon] || '⛅',
          text: d.text,
          tempText: d.tempMin + '~' + d.tempMax + '℃',
          rainText: d.rainProb >= 60 || d.rainMm >= 10 ? '降水 ' + d.rainMm + 'mm' : '降水 ' + d.rainProb + '%',
          frost: d.frostRisk,
          tone: d.frostRisk ? 'frost' : d.rainProb >= 60 ? 'rain' : d.windLevel >= 6 ? 'wind' : 'calm',
        }));
        self.setData({
          weatherDays: days,
          weatherImpact: decision.describeWeatherImpact(weather, result),
          weatherSource: weather.sourceLabel || weather.source || '',
        });
      })
      .catch(() => {
        self.setData({ weatherDays: [], weatherImpact: '天气数据暂不可用，建议以当地气象台预报为准。' });
      });
  },

  updateUnloadAlert() {
    if (this.data.saved || this.data.empty) {
      this.disableUnloadAlert();
      return;
    }
    if (typeof wx === 'undefined' || typeof wx.enableAlertBeforeUnload !== 'function') return;
    try {
      wx.enableAlertBeforeUnload({ message: '识别结果还没有保存，确定要离开吗？' });
      this._alertEnabled = true;
    } catch (e) {
      /* 基础库不支持时忽略 */
    }
  },

  disableUnloadAlert() {
    if (!this._alertEnabled) return;
    this._alertEnabled = false;
    if (typeof wx === 'undefined' || typeof wx.disableAlertBeforeUnload !== 'function') return;
    try {
      wx.disableAlertBeforeUnload();
    } catch (e) {
      /* ignore */
    }
  },

  onPreviewImage() {
    const image = this.data.result && this.data.result.image;
    if (!image) return;
    wx.previewImage({
      urls: [image],
      current: image,
      fail() {
        ui.toast('照片预览失败，请重试');
      },
    });
  },

  onSave() {
    if (this.data.saved) {
      ui.toast('这条记录已经保存过了');
      return;
    }
    if (this.data.saving) return;
    const self = this;
    const result = this.data.result;
    if (!result) return;
    this.setData({ saving: true });
    detectService
      .saveTempImage(result.image)
      .then((persistentPath) => {
        const next = Object.assign({}, result, { image: persistentPath || result.image });
        let record = null;
        let fallback = false;
        const service = tryRequire('../../services/records');
        if (service && typeof service.save === 'function') {
          try {
            record = service.save(next, { plotId: next.plotId });
          } catch (e) {
            record = null;
          }
        }
        if (!record) {
          record = self.fallbackSave(next);
          fallback = true;
        }
        self.setData({
          saving: false,
          saved: true,
          savedRecordId: (record && record.id) || next.id || '',
          result: next,
          engineFallbackReason: next.engineFallbackReason || '',
        });
        self.disableUnloadAlert();
        ui.toast(fallback ? '已保存到本机记录' : '已保存到识别记录');
        if (self._afterSave) {
          const nextAction = self._afterSave;
          self._afterSave = null;
          setTimeout(nextAction, 240);
        }
      })
      .catch(() => {
        self._afterSave = null;
        self.setData({ saving: false });
        ui.toast('保存失败，请重试');
      });
  },

  fallbackSave(result) {
    const record = Object.assign({}, result);
    record.id = record.id || 'rec_' + Date.now();
    const list = storage.get('records', []) || [];
    const next = [record].concat(list.filter((r) => r && r.id !== record.id)).slice(0, 200);
    storage.set('records', next);
    return record;
  },

  saveAndThen(action) {
    if (this.data.saved) {
      action();
      return;
    }
    this._afterSave = action;
    this.onSave();
  },

  onAskAgent() {
    this.saveAndThen(() => {
      wx.navigateTo({ url: '/pages/agent/index' });
      ui.toast('已保存，可直接向智能体提问');
    });
  },

  onPoster() {
    if (this.data.posterLoading) return;
    const self = this;
    this.saveAndThen(() => {
      self.setData({ posterLoading: true });
      const id = self.data.savedRecordId;
      const url = '/pages/poster/index' + (id ? '?recordId=' + encodeURIComponent(id) : '');
      wx.navigateTo({
        url: url,
        complete() {
          self.setData({ posterLoading: false });
        },
      });
    });
  },

  onRedetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onGoDetect() {
    wx.switchTab({ url: '/pages/detect/index' });
  },

  onShareAppMessage() {
    const result = this.data.result;
    if (!result) {
      return { title: '果识 · 一拍识熟，知天卖果', path: '/pages/detect/index' };
    }
    return {
      title: '识别到 ' + this.data.total + ' 颗果，适熟 ' + this.data.maturePct + '，果识给了采摘建议',
      path: '/pages/detect/index',
    };
  },
});
