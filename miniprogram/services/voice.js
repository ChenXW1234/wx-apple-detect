// services/voice.js — 适老化语音播报 / 语音提问前端服务
// 契约见 docs/ELDERLY_VOICE.md §1.3：
//   - 合成：GET {API.baseUrl}/api/tts?text=...（后端 Windows SAPI，返回 WAV）
//   - 识别：wx.getRecorderManager 录音（wav / 16k / 单声道）→ wx.uploadFile POST /api/asr
//   - 所有 wx / 网络失败都静默降级（resolve 而不是 reject），不阻塞识别、智能体等主流程。
// 本文件无页面依赖，Node 环境（mock wx）可直接 require 单测。
const config = require('../config/index');
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const api = require('./api');

const CONFIG_KEY = 'voiceConfig';
const TTS_PATH = (config.API && config.API.ttsPath) || '/api/tts';
const ASR_PATH = (config.API && config.API.asrPath) || '/api/asr';
const INTEGRATIONS_PATH = (config.API && config.API.integrationsPath) || '/api/integrations';
const AVAILABLE_TTL = 30000;

const VOICE_TYPES = ['detect', 'weather', 'price'];
const TYPE_LABELS = {
  detect: '识别完成自动播报',
  weather: '天气预警播报',
  price: '行情播报',
};
const DEFAULTS = { detect: true, weather: true, price: false };
// 播报文本控制在 120 字以内（长音频会让老人失去耐心），TTS 请求最多 200 字
const MAX_SPEECH_CHARS = 120;
const MAX_TTS_CHARS = 200;
// 播放兜底超时：长播报可能超过 8 秒，改为 60 秒（onPlay 后不会提前结束）
const PLAY_TIMEOUT_MS = 60000;

/* ---------------- 小工具 ---------------- */
function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

function hasAudioApi() {
  return hasWx() && typeof wx.createInnerAudioContext === 'function';
}

function strOr(v, fallback) {
  return v === undefined || v === null || v === '' ? fallback : String(v);
}

function numOr(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

function percentText(ratio) {
  const n = Number(ratio);
  if (!isFinite(n)) return '';
  return Math.round(Math.max(0, Math.min(1, n)) * 100) + '%';
}

// 按句子截断，保证不超长且尽量不把一句话截成半句
function limitSpeech(text, max) {
  const full = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!full) return '';
  if (full.length <= max) return full;
  const parts = full.split('。');
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i] ? parts[i] + '。' : '';
    if (!seg) continue;
    if ((out + seg).length > max) break;
    out += seg;
  }
  if (out) return out;
  return full.slice(0, Math.max(1, max - 1)) + '。';
}

// 语音合成前把符号换成口语说法（℃ → 摄氏度），数字与 % 由 SAPI 直接读
function speakable(text) {
  return String(text || '')
    .replace(/℃/g, '摄氏度')
    .replace(/～/g, '到')
    .replace(/~/g, '到')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ---------------- 开关配置（gs:voiceConfig） ---------------- */
function readRawConfig() {
  const saved = storage.get(CONFIG_KEY, null);
  return saved && typeof saved === 'object' ? saved : {};
}

/** @returns {{detect:boolean, weather:boolean, price:boolean, enabled:boolean}} */
function getConfig() {
  const raw = readRawConfig();
  const result = {};
  VOICE_TYPES.forEach((key) => {
    result[key] = raw[key] === undefined ? DEFAULTS[key] : !!raw[key];
  });
  result.enabled = result.detect || result.weather || result.price;
  return result;
}

/** 设置单项开关并持久化；返回最新配置 */
function setEnabled(key, value) {
  if (VOICE_TYPES.indexOf(key) < 0) return getConfig();
  const raw = readRawConfig();
  raw[key] = !!value;
  storage.set(CONFIG_KEY, raw);
  return getConfig();
}

/** 批量设置（兼容未来页面需要），patch 仅取 detect/weather/price */
function setConfig(patch) {
  const p = patch || {};
  const raw = readRawConfig();
  VOICE_TYPES.forEach((key) => {
    if (p[key] !== undefined) raw[key] = !!p[key];
  });
  storage.set(CONFIG_KEY, raw);
  return getConfig();
}

/* ---------------- 能力探测（/api/integrations → /api/health） ---------------- */
let availabilityCache = { at: 0, value: null, pending: null };

function stateOk(v) {
  if (v === true) return true;
  if (v === false || v === undefined || v === null) return false;
  if (typeof v === 'string') return /^(ok|ready|available|enabled|true|yes)$/i.test(v.trim());
  if (typeof v === 'object') {
    if (typeof v.ok === 'boolean') return v.ok;
    if (v.status !== undefined) return stateOk(v.status);
    if (v.state !== undefined) return stateOk(v.state);
  }
  return false;
}

function pickVoice(data) {
  const d = data || {};
  if (d.voice && typeof d.voice === 'object') return d.voice;
  if (d.integrations && d.integrations.voice && typeof d.integrations.voice === 'object') {
    return d.integrations.voice;
  }
  if (d.tts !== undefined || d.asr !== undefined || d.stt !== undefined) return d;
  return null;
}

function unavailable(reason) {
  return { tts: false, asr: false, reason: reason || '语音服务不可用', languages: [], checkedAt: Date.now() };
}

function normalizeAvailability(data) {
  const voice = pickVoice(data);
  if (!voice) {
    return unavailable('后端未提供语音能力（Windows SAPI 未启用）');
  }
  const tts = stateOk(voice.tts);
  const asr = stateOk(voice.asr) || stateOk(voice.stt);
  let reason = '';
  if (!tts) {
    reason = strOr(voice.reason, '') || strOr(voice.ttsReason, '') || '后端未启用语音合成（需 Windows SAPI）';
  } else if (!asr) {
    reason = '语音合成可用，语音识别暂不可用';
  }
  return {
    tts: tts,
    asr: asr,
    reason: reason,
    languages: Array.isArray(voice.languages) ? voice.languages : [],
    checkedAt: Date.now(),
  };
}

function checkAvailability() {
  if (!api.isBackendEnabled()) {
    return Promise.resolve(unavailable('后端服务未启用，语音播报已跳过'));
  }
  return api
    .request({ path: INTEGRATIONS_PATH, timeout: 2500 })
    .then((data) => normalizeAvailability(data))
    .catch(() =>
      api
        .getHealth(true)
        .then((health) => normalizeAvailability(health))
        .catch(() => unavailable('未连接后端服务，语音播报已跳过'))
    );
}

/**
 * 探测语音能力（30 秒缓存，并发复用同一请求；绝不 reject）
 * @param {boolean} [force] 忽略缓存强制重新探测
 * @returns {Promise<{tts:boolean, asr:boolean, reason:string}>}
 */
function isAvailable(force) {
  const now = Date.now();
  if (!force && availabilityCache.value && now - availabilityCache.at < AVAILABLE_TTL) {
    return Promise.resolve(availabilityCache.value);
  }
  if (!force && availabilityCache.pending) return availabilityCache.pending;
  const pending = checkAvailability()
    .then((result) => {
      availabilityCache = { at: Date.now(), value: result, pending: null };
      return result;
    })
    .catch(() => {
      const result = unavailable('语音服务检测失败');
      availabilityCache = { at: Date.now(), value: result, pending: null };
      return result;
    });
  availabilityCache.pending = pending;
  return pending;
}

function resetAvailabilityCache() {
  availabilityCache = { at: 0, value: null, pending: null };
}

/* ---------------- 语音合成播放（TTS） ---------------- */
let activeAudio = null;
let activeSettle = null;
let lastResult = null;
let lastSpokenText = '';

function destroyAudio(audio) {
  if (!audio) return;
  try {
    if (typeof audio.stop === 'function') audio.stop();
  } catch (e) {
    /* ignore */
  }
  try {
    if (typeof audio.destroy === 'function') audio.destroy();
  } catch (e) {
    /* ignore */
  }
}

/** 停止当前播报（没有播放时也安全） */
function stop() {
  const audio = activeAudio;
  const settle = activeSettle;
  activeAudio = null;
  activeSettle = null;
  if (audio) destroyAudio(audio);
  if (settle) {
    settle({ played: false, playing: false, reason: '已停止播报', code: 'STOPPED', message: '已停止播报' });
  }
}

// 播放前统一设置：静音键也播报、可与其他音频混播（失败忽略，兼容旧基础库）
function callSetInnerAudioOption() {
  if (!hasWx() || typeof wx.setInnerAudioOption !== 'function') return;
  try {
    wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true });
  } catch (e) {
    /* ignore */
  }
}

function playUrl(url, text, timeoutMs) {
  return new Promise((resolve) => {
    callSetInnerAudioOption();
    let audio = null;
    try {
      audio = wx.createInnerAudioContext();
    } catch (e) {
      audio = null;
    }
    if (!audio) {
      lastResult = {
        played: false,
        playing: false,
        reason: '当前环境不支持音频播放',
        message: '当前环境不支持音频播放',
        code: 'UNSUPPORTED',
      };
      return resolve(lastResult);
    }
    let settled = false;
    let timer = null;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const finalResult = Object.assign({ playing: false }, result);
      const current = activeAudio;
      activeAudio = null;
      activeSettle = null;
      // 只在真正结束/失败/停止时销毁音频；onPlay 阶段绝不销毁（否则会无声）
      if (current) destroyAudio(current);
      lastResult = finalResult;
      resolve(finalResult);
    };
    activeAudio = audio;
    activeSettle = settle;
    lastSpokenText = text;
    try {
      audio.obeyMuteSwitch = false; // 适老化：静音键也播报
      audio.volume = 1;
    } catch (e) {
      /* 部分基础库不支持，忽略 */
    }
    // onPlay 只更新状态（playing:true），不 settle、不销毁；等 onEnded 才结束
    const onPlay = () => {
      lastResult = { played: true, playing: true, reason: '', code: 'OK', message: '' };
    };
    const onEnded = () =>
      settle({ played: true, playing: false, reason: '', code: 'OK', message: '' });
    const onError = () =>
      settle({
        played: false,
        playing: false,
        reason: '语音播放失败：后端语音合成不可用或音频无法解码',
        message: '语音服务不可用：请从普通桌面终端启动后端后重试',
        code: 'PLAY_ERROR',
      });
    try {
      if (typeof audio.onPlay === 'function') audio.onPlay(onPlay);
      if (typeof audio.onEnded === 'function') audio.onEnded(onEnded);
      if (typeof audio.onError === 'function') audio.onError(onError);
    } catch (e) {
      /* ignore */
    }
    // 兜底：长播报可能超过 60 秒，超时才放弃；可用 options.timeoutMs 覆盖（测试用）
    const waitMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : PLAY_TIMEOUT_MS;
    timer = setTimeout(
      () =>
        settle({
          played: false,
          playing: false,
          reason: '语音播报超时，请重试',
          message: '语音播报超时，请检查后端语音服务后重试',
          code: 'TIMEOUT',
        }),
      waitMs
    );
    try {
      audio.src = url;
      if (typeof audio.play === 'function') audio.play();
    } catch (e) {
      settle({
        played: false,
        playing: false,
        reason: '语音播放失败',
        message: '语音服务不可用：请从普通桌面终端启动后端后重试',
        code: 'PLAY_ERROR',
      });
    }
  });
}

/**
 * 播报一段文本
 * @param {string} text 中文口语文本（建议先用 buildXxxText 生成，≤120 字）
 * @param {Object} [options] { type:'detect'|'weather'|'price', force:boolean, timeoutMs:number(测试用) }
 * @returns {Promise<{played:boolean, playing:boolean, reason:string, code:string, message:string}>} 永不 reject；
 *           Promise 在播报真正结束（onEnded）/失败/停止/超时后才 resolve（onPlay 不会提前 resolve）
 */
function speak(text, options) {
  const opt = options || {};
  const type = opt.type || '';
  const force = !!opt.force;
  const content = speakable(String(text || '')).slice(0, MAX_TTS_CHARS);
  if (!content) {
    return Promise.resolve({
      played: false,
      playing: false,
      reason: '没有可播报的内容',
      message: '没有可播报的内容',
      code: 'EMPTY',
    });
  }
  const cfg = getConfig();
  if (!force) {
    if (type) {
      if (cfg[type] === false) {
        return Promise.resolve({
          played: false,
          playing: false,
          reason: 'disabled',
          code: 'DISABLED',
          message: '该类型播报已关闭，可在「我的」中开启',
        });
      }
      if (VOICE_TYPES.indexOf(type) < 0 && !cfg.enabled) {
        return Promise.resolve({
          played: false,
          playing: false,
          reason: 'disabled',
          code: 'DISABLED',
          message: '语音播报已关闭，可在「我的」中开启',
        });
      }
    } else if (!cfg.enabled) {
      return Promise.resolve({
        played: false,
        playing: false,
        reason: 'disabled',
        code: 'DISABLED',
        message: '语音播报已关闭，可在「我的」中开启',
      });
    }
  }
  if (!api.isBackendEnabled()) {
    return Promise.resolve({
      played: false,
      playing: false,
      reason: '语音服务未启用，已跳过播报',
      message: '语音服务未启用，请在「我的」检查服务状态或从普通桌面终端启动后端',
      code: 'BACKEND_DISABLED',
    });
  }
  if (!hasAudioApi()) {
    return Promise.resolve({
      played: false,
      playing: false,
      reason: '当前环境不支持音频播放',
      message: '当前环境不支持音频播放',
      code: 'UNSUPPORTED',
    });
  }
  // 同一时刻只播一条：先停掉旧的
  stop();
  const url = api.baseUrl() + TTS_PATH + '?text=' + encodeURIComponent(content);
  return playUrl(url, content, opt.timeoutMs);
}

/** 最近一次播报结果 / 文本（便于页面或排查展示） */
function getLastResult() {
  return {
    result: lastResult,
    text: lastSpokenText,
  };
}

/* ---------------- 录音 + 语音识别（ASR） ---------------- */
let recorderManager = null;
let recorderHooked = false;
let recordState = null; // { active, error, resolve, timer, startedAt }

function recordErrorReason(err) {
  const msg = String((err && (err.errMsg || err.message)) || '');
  if (/auth|deny|denied|权限/i.test(msg)) return '没有麦克风权限，请在设置中允许录音';
  if (/cancel/i.test(msg)) return '录音已取消';
  return '录音失败，请重试';
}

function getRecorderManager() {
  if (recorderManager) return recorderManager;
  if (!hasWx() || typeof wx.getRecorderManager !== 'function') return null;
  try {
    recorderManager = wx.getRecorderManager();
  } catch (e) {
    recorderManager = null;
  }
  return recorderManager;
}

function ensureRecorderHooks(manager) {
  if (!manager || recorderHooked) return;
  recorderHooked = true;
  const onStop = (res) => {
    const session = recordState;
    recordState = null;
    if (!session || !session.resolve) return;
    if (session.timer) clearTimeout(session.timer);
    const filePath = res && res.tempFilePath;
    if (filePath) {
      session.resolve({ ok: true, filePath: filePath, duration: numOr(res.duration, 0) });
    } else {
      session.resolve({ ok: false, reason: '没有录到声音，请重试', code: 'NO_AUDIO' });
    }
  };
  const onError = (err) => {
    const session = recordState;
    recordState = null;
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    const reason = recordErrorReason(err);
    if (session.resolve) {
      session.resolve({ ok: false, reason: reason, code: 'RECORD_ERROR' });
    } else {
      // 还在录音中出错：先记住，等 stopRecord 时返回
      recordState = { active: false, error: reason, resolve: null, timer: null };
    }
  };
  try {
    if (typeof manager.onStop === 'function') manager.onStop(onStop);
    if (typeof manager.onError === 'function') manager.onError(onError);
  } catch (e) {
    recorderHooked = false;
  }
}

/** 开始录音（wav / 16k / 单声道） */
function startRecord() {
  return new Promise((resolve) => {
    const manager = getRecorderManager();
    if (!manager) {
      return resolve({ ok: false, reason: '当前环境不支持录音', code: 'UNSUPPORTED' });
    }
    ensureRecorderHooks(manager);
    if (recordState && recordState.active) {
      return resolve({ ok: false, reason: '正在录音中', code: 'BUSY' });
    }
    try {
      manager.start({
        duration: 60000,
        sampleRate: 16000,
        numberOfChannels: 1,
        encodeBitRate: 48000,
        format: 'wav',
        frameSize: 50,
      });
    } catch (e) {
      return resolve({ ok: false, reason: '录音启动失败，请重试', code: 'RECORD_ERROR' });
    }
    recordState = { active: true, error: '', resolve: null, timer: null, startedAt: Date.now() };
    resolve({ ok: true, reason: '' });
  });
}

/** 结束录音，返回 {ok, filePath, duration} */
function stopRecord() {
  return new Promise((resolve) => {
    const manager = getRecorderManager();
    if (!manager) return resolve({ ok: false, reason: '当前环境不支持录音', code: 'UNSUPPORTED' });
    if (!recordState || (!recordState.active && !recordState.error)) {
      return resolve({ ok: false, reason: '当前没有在录音', code: 'NOT_RECORDING' });
    }
    if (!recordState.active && recordState.error) {
      const reason = recordState.error;
      recordState = null;
      return resolve({ ok: false, reason: reason, code: 'RECORD_ERROR' });
    }
    const session = recordState;
    session.resolve = resolve;
    session.timer = setTimeout(() => {
      if (recordState === session) recordState = null;
      resolve({ ok: false, reason: '录音结束超时，请重试', code: 'TIMEOUT' });
    }, 4000);
    try {
      manager.stop();
    } catch (e) {
      clearTimeout(session.timer);
      recordState = null;
      resolve({ ok: false, reason: '录音结束失败，请重试', code: 'RECORD_ERROR' });
    }
  });
}

/**
 * 上传录音做语音识别
 * @param {string} filePath 录音临时文件
 * @param {string[]|string} [hints] 提示词（提升农事问题识别率）
 * @returns {Promise<{ok:boolean,text?:string,confidence?:number,reason?:string,code?:string}>} 永不 reject
 */
function transcribe(filePath, hints) {
  return new Promise((resolve) => {
    if (!filePath) {
      return resolve({ ok: false, reason: '没有录音文件，请重试', code: 'NO_AUDIO' });
    }
    if (!hasWx() || typeof wx.uploadFile !== 'function' || !api.isBackendEnabled()) {
      return resolve({ ok: false, reason: '语音识别服务未连接，请手动输入', code: 'DISABLED' });
    }
    let formData = {};
    if (Array.isArray(hints) && hints.length) {
      formData.hints = JSON.stringify(hints);
    } else if (typeof hints === 'string' && hints) {
      formData.hints = hints;
    }
    wx.uploadFile({
      url: api.baseUrl() + ASR_PATH,
      filePath: filePath,
      name: 'audio',
      formData: formData,
      timeout: 20000,
      success(res) {
        let data = res && res.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            return resolve({ ok: false, reason: '语音识别返回格式异常', code: 'BAD_JSON' });
          }
        }
        const status = res && res.statusCode;
        if (status >= 200 && status < 300 && data && data.ok && data.text) {
          resolve({
            ok: true,
            text: String(data.text).trim(),
            confidence: numOr(data.confidence, 0),
            engine: strOr(data.engine, ''),
            code: 'OK',
          });
        } else {
          resolve({
            ok: false,
            reason: strOr(data && data.reason, '没有听清，请再说一遍'),
            code: 'UPSTREAM',
          });
        }
      },
      fail(err) {
        const msg = String((err && err.errMsg) || '');
        if (/timeout|超时/i.test(msg)) {
          return resolve({ ok: false, reason: '语音识别超时，请重试', code: 'TIMEOUT' });
        }
        resolve({ ok: false, reason: '无法连接语音识别服务，请手动输入', code: 'NETWORK' });
      },
    });
  });
}

/* ---------------- 播报文本模板（docs/ELDERLY_VOICE.md §1.4） ---------------- */
function fallbackAdviceTitle(matureRatio, overripeRatio) {
  if (overripeRatio >= 0.12) return '优先采下过熟果单独存放，成熟果分批采摘';
  if (matureRatio >= 0.6) return '成熟比例已到开摘线，按成熟度分批采摘';
  if (matureRatio >= 0.4) return '可以先试采着色好的果，三天后再复检';
  return '暂缓整园采摘，等上色增糖后再复检';
}

function alertActionOf(type) {
  if (type === 'frost') return '霜冻前采完成熟果，幼树主干包裹、夜间熏烟防冻。';
  if (type === 'rain') return '雨前抢收成熟果，清理排水沟，采后及时预冷。';
  if (type === 'wind') return '暂停喷药和高处作业，注意落果。';
  if (type === 'snow') return '及时采收成熟果，做好防冻。';
  return '注意天气变化，提前安排采摘和农事。';
}

function shortDetail(text, max) {
  const t = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  const first = t.split(/[。；;]/)[0] || t;
  const cut = first.length > (max || 60) ? first.slice(0, max || 60) : first;
  return cut + (/[。！!？]$/.test(cut) ? '' : '。');
}

/**
 * 识别完成播报文本
 * @param {Object} result DetectResult / Record
 * @param {Object} [plot] 地块（可选，用于加上地块名）
 */
function buildDetectionText(result, plot) {
  const r = result || {};
  const counts = r.counts || {};
  const mature = numOr(counts.mature, 0);
  const unripe = numOr(counts.unripe, 0);
  const overripe = numOr(counts.overripe, 0);
  const total = numOr(r.total, mature + unripe + overripe);
  const ratios = r.ratios || {};
  const matureRatio = total
    ? numOr(ratios.mature, mature / total)
    : numOr(ratios.mature, 0);
  const overripeRatio = total
    ? numOr(ratios.overripe, overripe / total)
    : numOr(ratios.overripe, 0);
  const plotName = (plot && plot.name) || r.plotName || '';
  const adviceTitle =
    (r.advice && r.advice.title) || fallbackAdviceTitle(matureRatio, overripeRatio);
  const pieces = [];
  pieces.push(
    (plotName ? plotName + '，' : '') +
      '本次巡检，一共检出苹果 ' +
      total +
      ' 个，成熟果 ' +
      mature +
      ' 个，未成熟果 ' +
      unripe +
      ' 个，过熟果 ' +
      overripe +
      ' 个。'
  );
  pieces.push('成熟比例约 ' + percentText(matureRatio) + '。');
  pieces.push('建议：' + adviceTitle + '。');
  if (overripeRatio >= 0.12) {
    pieces.push('过熟果偏多，请优先单独采摘和存放。');
  } else if (overripe > 0) {
    pieces.push('过熟果请单独装筐，尽快处理。');
  }
  return limitSpeech(pieces.join(''), MAX_SPEECH_CHARS);
}

/**
 * 天气 / 预警播报文本
 * @param {Object} weather Weather v2
 * @param {Object} [plot]
 */
function buildWeatherText(weather, plot) {
  const w = weather || {};
  const plotName = (plot && plot.name) || '';
  const prefix = plotName ? plotName + '，' : '';
  const alerts = Array.isArray(w.alerts) ? w.alerts : [];
  const days = Array.isArray(w.daily) ? w.daily : [];
  if (alerts.length) {
    const first = alerts[0] || {};
    const title = strOr(first.title, '天气提醒');
    const detail = shortDetail(first.detail, 56);
    return limitSpeech(
      prefix + title + '：' + detail + '建议' + alertActionOf(first.type),
      MAX_SPEECH_CHARS
    );
  }
  if (!days.length) {
    return limitSpeech(prefix + '天气数据暂时不可用，请以当地气象台预报为准。', MAX_SPEECH_CHARS);
  }
  const d0 = days[0] || {};
  const now = w.now || {};
  let todaySentence = '';
  if (d0.tempMin !== undefined && d0.tempMax !== undefined) {
    todaySentence =
      '今天' + strOr(d0.text, '') + '，气温 ' + d0.tempMin + ' 到 ' + d0.tempMax + ' 摄氏度。';
  } else if (now.temp !== undefined) {
    todaySentence = '现在' + strOr(now.text, '') + '，气温 ' + now.temp + ' 摄氏度。';
  }
  const slice = days.slice(0, 3);
  const frost = slice.filter((d) => numOr(d.tempMin, 99) <= 0)[0];
  const rain = slice.filter((d) => numOr(d.rainProb, 0) >= 60 || numOr(d.rainMm, 0) >= 10)[0];
  const wind = slice.filter((d) => numOr(d.windLevel, 0) >= 6)[0];
  let advice = '未来三天没有霜冻和强降雨，可以按成熟度安排采摘。';
  if (frost) {
    advice = '未来三天有霜冻风险，霜冻前优先采完成熟果，幼树主干包裹、夜间熏烟。';
  } else if (rain) {
    advice = '未来三天有降雨，雨前抢收成熟果，清理排水沟。';
  } else if (wind) {
    advice = '未来三天有大风，暂停喷药和高处作业，注意落果。';
  }
  return limitSpeech(prefix + todaySentence + advice, MAX_SPEECH_CHARS);
}

/**
 * 行情播报文本
 * @param {Object} market Market
 */
function buildPriceText(market) {
  const m = market || {};
  const variety = strOr(m.varietyName, '苹果');
  const current = Number(m.current);
  if (!isFinite(current)) {
    return limitSpeech('暂时没有获取到当地行情，可以按果商到园报价参考，随采随卖。', MAX_SPEECH_CHARS);
  }
  const changePct = Number(m.changePct);
  let changeSentence = '比昨天基本持平。';
  if (isFinite(changePct) && changePct > 0.05) {
    changeSentence = '比昨天上涨 ' + changePct.toFixed(1) + '%。';
  } else if (isFinite(changePct) && changePct < -0.05) {
    changeSentence = '比昨天下降 ' + Math.abs(changePct).toFixed(1) + '%。';
  }
  const forecast = Array.isArray(m.forecast) ? m.forecast : [];
  const lastPrice = forecast.length ? Number(forecast[forecast.length - 1].price) : current;
  const forecastPct = current && isFinite(lastPrice) ? ((lastPrice - current) / current) * 100 : 0;
  let trend = '未来一周价格平稳，建议随采随卖，关注周内波动。';
  if (forecastPct >= 3) {
    trend = '未来一周预计上涨 ' + forecastPct.toFixed(1) + '%，可以等两三天再卖。';
  } else if (forecastPct <= -3) {
    trend = '未来一周预计回落，建议尽早出货。';
  }
  return limitSpeech(
    variety + '当前批发价 ' + current.toFixed(2) + ' 元一斤，' + changeSentence + trend,
    MAX_SPEECH_CHARS
  );
}

/**
 * 巡检简报播报文本
 * @param {Object|string} brief { plot, detection|record, total, mature, advice, dateText }
 */
function buildBriefText(brief) {
  if (typeof brief === 'string') {
    const raw = brief.replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    return limitSpeech(/[。！!？]$/.test(raw) ? raw : raw + '。', MAX_SPEECH_CHARS);
  }
  const b = brief || {};
  const detection = b.detection || b.record || b.result || null;
  const plot = b.plot || null;
  const counts = (detection && detection.counts) || b.counts || {};
  const mature = numOr(b.mature, numOr(counts.mature, 0));
  const unripe = numOr(counts.unripe, 0);
  const overripe = numOr(counts.overripe, 0);
  const total = numOr(b.total, detection ? numOr(detection.total, mature + unripe + overripe) : mature + unripe + overripe);
  const ratios = (detection && detection.ratios) || {};
  const matureRatio = total ? numOr(ratios.mature, mature / total) : numOr(ratios.mature, 0);
  const plotName =
    (plot && plot.name) || b.plotName || (detection && detection.plotName) || '当前地块';
  const dateText = strOr(b.dateText, strOr(b.date, detection && detection.createdAt ? detection.createdAt : fmt.md(new Date())));
  const adviceCandidate =
    (b.advice && b.advice.title) ||
    b.adviceText ||
    b.summary ||
    (detection && detection.advice && detection.advice.title) ||
    fallbackAdviceTitle(matureRatio, total ? numOr(ratios.overripe, overripe / total) : 0);
  const advice = typeof adviceCandidate === 'string' ? adviceCandidate : '';
  const text =
    plotName +
    '，' +
    dateText +
    '巡检：共 ' +
    total +
    ' 个果，成熟 ' +
    mature +
    ' 个，成熟比例约 ' +
    percentText(matureRatio) +
    '%。' +
    advice +
    (/[。！!？]$/.test(advice) || !advice ? '' : '。');
  return limitSpeech(text, MAX_SPEECH_CHARS);
}

module.exports = {
  // 开关
  getConfig,
  setEnabled,
  setConfig,
  // 能力
  isAvailable,
  resetAvailabilityCache,
  // 播报
  speak,
  stop,
  getLastResult,
  // 录音 / 识别
  startRecord,
  stopRecord,
  transcribe,
  // 文本模板
  buildDetectionText,
  buildWeatherText,
  buildPriceText,
  buildBriefText,
  // 常量
  VOICE_TYPES,
  TYPE_LABELS,
  DEFAULTS,
  MAX_SPEECH_CHARS,
  PLAY_TIMEOUT_MS,
  _internal: { limitSpeech, speakable, percentText, stateOk, pickVoice, normalizeAvailability, PLAY_TIMEOUT_MS },
};
