// pages/agent/index.js — Appily 农事助手
// 上下文 chips（地块 picker + 识别/天气/行情摘要）+ 结构化对话 + 推荐问题 + 历史持久化
const config = require('../../config/index');
const storage = require('../../utils/storage');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');
const seed = require('../../data/seed');
const weatherSvc = require('../../services/weather');
const marketSvc = require('../../services/market');
const agentSvc = require('../../services/agent');
const decision = require('../../services/decision');
const plotsSvc = require('../../services/plots');
const geoSvc = require('../../services/geo');

const fontScale = require('../../utils/font-scale');
function loadVoice() {
  try {
    return require('../../services/voice');
  } catch (e) {
    return null;
  }
}

// 新用户空数据：只做应用初始化/迁移，绝不写入示例地块/记录（示例只读内容由 seed.buildDemo() 提供）
function ensureAppData() {
  try {
    if (typeof seed.ensureApp === 'function') seed.ensureApp();
  } catch (e) {
    /* 容错：seed 未就绪时直接用存储兜底 */
  }
}

function latestRecord(records) {
  const list = (records || []).filter((r) => r && Number(r.createdAtTs));
  if (!list.length) return (records && records[0]) || null;
  return list.sort((a, b) => Number(b.createdAtTs) - Number(a.createdAtTs))[0];
}

function safeArray(v) {
  return Array.isArray(v) ? v : [];
}

function compactAnswer(answer) {
  const a = answer || {};
  const confidence = Number(a.confidence);
  return {
    conclusion: a.conclusion || '本次没有生成结论，请换个问法再试。',
    evidence: safeArray(a.evidence)
      .map((t) => String(t))
      .filter(Boolean),
    risks: safeArray(a.risks)
      .map((t) => String(t))
      .filter(Boolean),
    actions: safeArray(a.actions)
      .filter((x) => x && x.text)
      .map((x) => ({ text: String(x.text), deadline: x.deadline ? String(x.deadline) : '' })),
    refsText: safeArray(a.references).join(' · '),
    confText: isFinite(confidence) ? Math.round(confidence * 100) + '%' : '--',
    intent: a.intent || 'summary',
    generatedAt: a.generatedAt || '',
  };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    plotNames: [],
    plotIndex: 0,
    plotLabel: '选择地块',
    chips: [],
    greeting: null,
    messages: [],
    suggestions: [],
    hasDetection: false,
    input: '',
    typing: false,
    scrollInto: '',
    recording: false,
    voiceBusy: false,
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    const opt = options || {};
    this._options = opt;
    this._launchRecordId = '';
    this._prefs = { regionKey: '', varietyKey: '' };
    try {
      if (opt.recordId) this._launchRecordId = decodeURIComponent(String(opt.recordId));
      if (opt.regionKey) this._prefs.regionKey = decodeURIComponent(String(opt.regionKey));
      if (opt.varietyKey) this._prefs.varietyKey = decodeURIComponent(String(opt.varietyKey));
    } catch (e) {
      this._launchRecordId = String(opt.recordId || '');
    }
    // 从首页进入时带地区/品种偏好：首次加载按偏好取天气与行情，用户切换地块后以地块为准
    this._prefsActiveRegion = !!this._prefs.regionKey;
    ensureAppData();
    this._context = { record: null, plot: null, weather: null, market: null };
    this._plots = [];
    this._launchDemoRecord = null;
    this._booted = false;
    this._ctxToken = 0;
    this._msgToken = 0;
    this.restoreHistory();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    if (!this._booted) {
      this._booted = true;
      this.bootstrap();
    } else {
      this.refreshContext();
    }
  },

  /* ---------------- 上下文 ---------------- */

  restoreHistory() {
    let list = [];
    try {
      list = agentSvc.history();
    } catch (e) {
      list = [];
    }
    const messages = list.map((m) => this.toViewModel(m)).filter(Boolean);
    this.setData({ messages: messages });
  },

  toViewModel(message) {
    if (!message || !message.role) return null;
    if (message.role === 'user') {
      return {
        id: message.id || 'u_' + Math.random().toString(36).slice(2),
        role: 'user',
        kind: 'user',
        text: String(message.text || ''),
        time: fmt.mdhm(message.ts || Date.now()),
      };
    }
    const compact = compactAnswer(message.answer);
    return {
      id: message.id || 'a_' + Math.random().toString(36).slice(2),
      role: 'assistant',
      kind: 'answer',
      conclusion: compact.conclusion,
      evidence: compact.evidence,
      risks: compact.risks,
      actions: compact.actions,
      refsText: compact.refsText,
      confText: compact.confText,
      time: fmt.mdhm(message.ts || Date.now()),
    };
  },

  bootstrap() {
    let plots = storage.get('plots', null);
    if (!Array.isArray(plots)) {
      ensureAppData();
      plots = storage.get('plots', []) || [];
    }
    this._plots = Array.isArray(plots) ? plots : [];
    const settings = storage.get('settings', {}) || {};
    const records = storage.get('records', []) || [];
    let launchRecord = null;
    let launchDemo = false;
    if (this._launchRecordId) {
      launchRecord = records.filter((r) => r && r.id === this._launchRecordId)[0] || null;
      if (!launchRecord && typeof seed.buildDemo === 'function') {
        // 示例记录（record-detail?demo=1 的「问 Appily」）：只读兜底，不写入 storage
        try {
          const demo = seed.buildDemo() || {};
          launchRecord = (demo.records || []).filter((r) => r && r.id === this._launchRecordId)[0] || null;
          launchDemo = !!launchRecord;
        } catch (e) {
          launchRecord = null;
        }
      }
    }
    const focus = launchRecord || latestRecord(records);
    let index = -1;
    if (focus && focus.plotId) {
      index = this._plots.findIndex((p) => p && p.id === focus.plotId);
    }
    if (index < 0 && settings.lastPlotId) {
      index = this._plots.findIndex((p) => p && p.id === settings.lastPlotId);
    }
    if (index < 0) index = 0;
    const plotNames = this._plots.map((p) => p.name + ' · ' + p.varietyName);
    this.setData({ plotNames: plotNames, plotIndex: index });
    if (launchDemo) {
      this._launchDemoRecord = launchRecord;
      this.loadContext(null, launchRecord);
      return;
    }
    this.loadContext(this._plots[index] || null, launchRecord);
  },

  refreshContext() {
    // 示例记录（只读）上下文：返回页面时继续保持示例记录，不被用户地块覆盖
    if (this._launchDemoRecord) {
      this.loadContext(null, this._launchDemoRecord);
      return;
    }
    const plots = storage.get('plots', []);
    if (Array.isArray(plots) && plots.length) {
      this._plots = plots;
      const plotNames = this._plots.map((p) => p.name + ' · ' + p.varietyName);
      let index = this.data.plotIndex;
      if (!isFinite(index) || index < 0 || index >= this._plots.length) index = 0;
      this.setData({ plotNames: plotNames, plotIndex: index });
    }
    const plot = this._plots[this.data.plotIndex] || null;
    this.loadContext(plot);
  },

  loadContext(plot, forcedRecord) {
    const token = (this._ctxToken || 0) + 1;
    this._ctxToken = token;
    const settings = storage.get('settings', {}) || {};
    const prefs = this._prefs || {};
    const regionKey =
      (this._prefsActiveRegion && prefs.regionKey) ||
      (plot && plot.regionKey) ||
      (forcedRecord && forcedRecord.regionKey) ||
      settings.regionKey ||
      config.DEFAULT_REGION;
    const varietyKey =
      (forcedRecord && forcedRecord.varietyKey) ||
      (plot && plot.varietyKey) ||
      prefs.varietyKey ||
      settings.varietyKey ||
      config.DEFAULT_VARIETY;
    const records = storage.get('records', []) || [];
    const scoped = plot ? records.filter((r) => r && r.plotId === plot.id) : records;
    const record = forcedRecord || latestRecord(scoped);
    let stats = null;
    try {
      stats = plotsSvc.summary();
    } catch (e) {
      stats = null;
    }
    let poiPromise = Promise.resolve(null);
    if (plot && isFinite(Number(plot.lat)) && isFinite(Number(plot.lon))) {
      poiPromise = geoSvc
        .getNearbyPoi({ lat: Number(plot.lat), lon: Number(plot.lon), radiusMeters: config.GEO.defaultRadiusMeters })
        .catch(() => null);
    }

    Promise.all([
      weatherSvc.getForecast({ regionKey: regionKey, lat: plot && plot.lat, lon: plot && plot.lon, city: plot && plot.city }).catch(() => null),
      marketSvc.getPrice(regionKey, varietyKey).catch(() => null),
      poiPromise,
    ])
      .then((arr) => {
        if (token !== this._ctxToken) return;
        const poiRes = arr[2];
        const context = {
          record: record,
          detection: record,
          plot: plot,
          weather: arr[0],
          market: arr[1],
          records: scoped,
          stats: stats,
          pois: poiRes && Array.isArray(poiRes.pois) ? poiRes.pois : [],
          poiSource: poiRes || null,
        };
        this._context = context;
        const summary = decision.pickContextSummary(context);
        const plotChip = summary.chips.filter((c) => c.type === 'plot')[0];
        let greeting = null;
        try {
          const raw = agentSvc.getGreeting(context);
          const compact = compactAnswer(raw.answer);
          greeting = {
            conclusion: compact.conclusion,
            evidence: compact.evidence,
            tips: compact.actions.map((a) => a.text).slice(0, 2),
            refsText: compact.refsText,
          };
        } catch (e) {
          greeting = null;
        }
        const suggestions = agentSvc.suggestions(context);
        this.setData({
          chips: summary.chips.filter((c) => c.type !== 'plot'),
          plotLabel: plot
            ? plot.name
            : this._launchDemoRecord
              ? '示例记录 · 只读'
              : plotChip
                ? '未命名地块'
                : '选择地块',
          hasDetection: !!summary.hasDetection,
          suggestions: suggestions,
          greeting: greeting,
        });
        this.scrollToEnd();
      })
      .catch(() => {
        if (token !== this._ctxToken) return;
        this.setData({
          hasDetection: false,
          chips: [],
          plotLabel: plot ? plot.name : '选择地块',
          suggestions: agentSvc.suggestions({}),
        });
      });
  },

  onPlotChange(e) {
    const index = Number(e.detail.value);
    if (!isFinite(index) || index < 0 || index >= this._plots.length || index === this.data.plotIndex) return;
    const plot = this._plots[index];
    this._launchRecordId = '';
    this._launchDemoRecord = null;
    this._prefsActiveRegion = false;
    this.setData({ plotIndex: index, plotLabel: plot.name });
    try {
      const settings = storage.get('settings', {}) || {};
      settings.lastPlotId = plot.id;
      storage.set('settings', settings);
    } catch (err) {
      /* ignore */
    }
    this.loadContext(plot);
  },

  /* ---------------- 发送与交互 ---------------- */

  onInput(e) {
    this.setData({ input: e.detail.value || '' });
  },

  onBriefTap() {
    if (this.data.typing) {
      ui.toast('我正在思考，请稍等一下');
      return;
    }
    ui.haptic();
    this.send('生成巡检简报');
  },

  onVoiceTap() {
    if (this.data.typing) {
      ui.toast('我正在思考，请稍等一下');
      return;
    }
    const voice = loadVoice();
    if (!voice || typeof voice.startRecord !== 'function') {
      ui.toast('语音提问需后端语音服务，请检查服务状态');
      return;
    }
    if (this.data.recording) {
      this.stopVoice();
      return;
    }
    if (this.data.voiceBusy) return;
    this.setData({ recording: true });
    ui.toast('请说话，说完再点一次');
    voice.startRecord().catch(() => {
      this.setData({ recording: false });
      ui.toast('录音启动失败，请检查麦克风权限');
    });
  },

  stopVoice() {
    const voice = loadVoice();
    if (!voice || typeof voice.stopRecord !== 'function') {
      this.setData({ recording: false });
      return;
    }
    this.setData({ recording: false, voiceBusy: true });
    ui.loading('正在识别语音');
    voice
      .stopRecord()
      .then((rec) => {
        if (!rec || !rec.filePath) throw new Error('no audio');
        return voice.transcribe(rec.filePath, config.AGENT.suggestions || []);
      })
      .then((res) => {
        ui.hideLoading();
        this.setData({ voiceBusy: false });
        if (res && res.ok && res.text) {
          this.setData({ input: res.text });
          ui.toast('已识别：' + res.text.slice(0, 12));
          this.send(res.text);
        } else {
          ui.toast((res && res.reason) || '没有听清，请再说一次');
        }
      })
      .catch(() => {
        ui.hideLoading();
        this.setData({ voiceBusy: false });
        ui.toast('语音识别失败，请改用文字输入');
      });
  },

  onSpeakAnswer(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = this.data.messages || [];
    if (!(index >= 0 && index < list.length)) return;
    const msg = list[index];
    const text = (msg && msg.voiceText) || (msg && msg.conclusion) || '';
    if (!text) return;
    const voice = loadVoice();
    if (!voice || typeof voice.speak !== 'function') {
      ui.toast('语音服务未就绪');
      return;
    }
    ui.haptic();
    voice.speak(text, { force: true }).then((res) => {
      if (!res || !res.played) ui.toast('语音暂不可用，请检查后端语音服务');
    });
  },

  onSuggestionTap(e) {
    const question = e.currentTarget.dataset.q;
    if (!question) return;
    this.setData({ input: '' });
    this.send(question);
  },

  onSend() {
    const question = String(this.data.input || '').trim();
    if (!question) {
      ui.toast('先输入你想问的问题');
      return;
    }
    this.setData({ input: '' });
    this.send(question);
  },

  send(question) {
    if (this.data.typing) {
      ui.toast('我正在思考，请稍等一下');
      return;
    }
    this.pushUser(question);
    this.setData({ typing: true });
    this.scrollToEnd();
    try {
      ui.haptic();
    } catch (e) {
      /* ignore */
    }
    const token = this._msgToken;
    agentSvc
      .ask(question, this._context || {})
      .then((msg) => {
        if (token !== this._msgToken) {
          // 提问期间用户清空了对话：丢弃这次迟到回答，保持界面干净
          try {
            agentSvc.clear();
          } catch (e) {
            /* ignore */
          }
          return;
        }
        const vm = this.toViewModel(msg);
        this.setData({ messages: this.data.messages.concat(vm ? [vm] : []), typing: false });
        this.scrollToEnd();
      })
      .catch(() => {
        if (token !== this._msgToken) return;
        const fallback = {
          id: 'err_' + Date.now(),
          role: 'assistant',
          kind: 'answer',
          conclusion: '这次没连上 Appily，请稍后再问一次。',
          evidence: ['问题已保留在本机，可重新发送'],
          risks: ['未结合上下文，请勿直接作为农事决策依据'],
          actions: [{ text: '重新发送问题', deadline: '现在' }],
          refsText: '',
          confText: '--',
          time: fmt.mdhm(Date.now()),
        };
        this.setData({ messages: this.data.messages.concat([fallback]), typing: false });
        this.scrollToEnd();
      });
  },

  pushUser(question) {
    const message = {
      id: 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      role: 'user',
      kind: 'user',
      text: question,
      ts: Date.now(),
    };
    try {
      agentSvc.append(message);
    } catch (e) {
      /* ignore */
    }
    const vm = this.toViewModel(message);
    this.setData({ messages: this.data.messages.concat([vm]) });
  },

  onClear() {
    if (!this.data.messages.length) {
      ui.toast('对话已经是空的');
      return;
    }
    ui.confirm({ title: '清空对话', content: '将删除本机保存的全部对话历史，确定清空？' }).then((ok) => {
      if (!ok) return;
      this._msgToken += 1;
      try {
        agentSvc.clear();
      } catch (e) {
        /* ignore */
      }
      this.setData({ messages: [], typing: false });
      ui.toast('已清空对话');
    });
  },

  scrollToEnd() {
    // scroll-into-view 只在值变化时生效，先清空再设置，保证每条新消息都滚到底部
    this.setData({ scrollInto: '' }, () => {
      const apply = () => this.setData({ scrollInto: 'msg-end' });
      if (typeof wx !== 'undefined' && wx && typeof wx.nextTick === 'function') {
        wx.nextTick(apply);
      } else {
        setTimeout(apply, 30);
      }
    });
  },

  onShareAppMessage() {
    return {
      title: 'Appily 农事助手 · 一拍识熟 · 知天卖果',
      path: '/pages/agent/index',
    };
  },
});
