// services/agent.js — Appily 农事助手服务
// 职责：上下文问候 / 结构化问答（结论·依据·风险·下一步）/ 推荐问题 / 历史持久化。
// 回答内容统一由 services/decision.js 的 buildAgentAnswer 生成，本文件只做上下文整理与消息封装。
// 用户可见的自称统一为 Appily（config.AGENT.name）；references/四段结构/意图逻辑保持不变。
// 注意：wx 只在 utils/storage 内部按需调用，本模块可直接在 Node 下 require 单测。
const config = require('../config/index');
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const id = require('../utils/id');
const decision = require('./decision');

const HISTORY_KEY = 'agentHistory';
const HISTORY_LIMIT = 60;
// 模拟「正在输入」的思考延迟（300~500ms）
const TYPING_DELAY_MS = 380;

const ALLOWED_INTENTS = ['harvest', 'sell', 'weather', 'manage', 'summary', 'channel', 'recordSummary', 'stats', 'knowledge', 'brief'];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasDetection(context) {
  const c = context || {};
  return !!(c.detection || c.record);
}

function detectionOf(context) {
  const c = context || {};
  return c.detection || c.record || null;
}

function ratioOf(detection, key) {
  const d = detection || {};
  const total = Number(d.total) || 0;
  const counts = d.counts || {};
  const ratios = d.ratios || {};
  if (isFinite(Number(ratios[key]))) return Math.max(0, Math.min(1, Number(ratios[key])));
  if (total > 0) return Math.max(0, Math.min(1, (Number(counts[key]) || 0) / total));
  return 0;
}

/** 当前上下文说明（欢迎语与无识别记录提示复用） */
function contextLines(context) {
  const c = context || {};
  const detection = detectionOf(c);
  const lines = [];
  if (c.plot) {
    lines.push('当前地块：' + c.plot.name + ' · ' + c.plot.varietyName + '（' + (c.plot.regionName || '') + '）');
  }
  if (detection) {
    lines.push(
      '最近识别：' +
        (detection.plotName || (c.plot && c.plot.name) || '未命名地块') +
        ' 共 ' +
        (Number(detection.total) || 0) +
        ' 个果，适熟 ' +
        fmt.percent(ratioOf(detection, 'mature')) +
        (detection.createdAt ? '（' + detection.createdAt + '）' : '')
    );
  } else {
    lines.push('最近识别：暂无记录，先拍一张果树照片，成熟度判断会更准');
  }
  if (c.weather && c.weather.daily && c.weather.daily.length) {
    const d = c.weather.daily[0];
    lines.push('天气：' + d.text + ' ' + d.tempMin + '~' + d.tempMax + '℃ · ' + d.windDir + d.windLevel + '级');
  }
  if (c.market) {
    lines.push('行情：' + c.market.varietyName + ' ' + c.market.current + ' 元/斤 · ' + fmt.signedPct(c.market.changePct));
  }
  return lines;
}

function buildReferences(context) {
  const c = context || {};
  const refs = [];
  if (hasDetection(c)) refs.push('识别结果');
  if (c.weather && c.weather.daily && c.weather.daily.length) refs.push('未来 7 天天气');
  if (c.market) refs.push('当地批发价');
  if (c.plot) refs.push('地块档案');
  return refs;
}

function makeMessage(answer, question, kind) {
  const now = Date.now();
  return {
    id: id.uid('msg'),
    role: 'assistant',
    type: 'structured',
    kind: kind || 'answer',
    answer: answer,
    ts: now,
    question: question || '',
  };
}

/**
 * 欢迎语（每次进入对话页展示，不写入历史）
 * @param {Object} context { record|detection, plot, weather, market }
 * @returns {Object} AgentMessage
 */
function getGreeting(context) {
  const c = context || {};
  const answer = {
    intent: 'summary',
    conclusion: config.AGENT.greeting || '我是 Appily，果识的农事智能助手。',
    evidence: contextLines(c),
    risks: [],
    actions: [
      { text: '点下方推荐问题快速提问，或直接输入你的问题', deadline: '' },
      { text: '还没有识别记录也能量天气、看行情；先识别一次，判断会更准', deadline: '' },
    ],
    references: buildReferences(c),
    confidence: 0.9,
    generatedAt: fmt.mdhm(new Date()),
  };
  return makeMessage(answer, '', 'greeting');
}

function fallbackAnswer(question, error) {
  return {
    intent: 'summary',
    conclusion: 'Appily 这次没能生成完整建议，请稍后再问一次；也可以先看「识别」与「行情」页的数据。',
    evidence: [
      '问题：' + (question || '（空）'),
      '原因：' + ((error && (error.message || error.errMsg)) || '上下文数据暂时不可用'),
    ],
    risks: ['当前回答未结合完整上下文，请勿直接作为农事决策依据'],
    actions: [
      { text: '重新发送问题，或换一种问法', deadline: '现在' },
      { text: '到「识别」页拍照，补充最新成熟度数据', deadline: '今天' },
    ],
    references: [],
    confidence: 0.5,
    generatedAt: fmt.mdhm(new Date()),
  };
}

/**
 * 提问：调用决策引擎生成结构化回答，模拟打字延迟后写入历史
 * @param {string} question
 * @param {Object} context { record|detection, plot, weather, market }
 * @returns {Promise<Object>} AgentMessage
 */
function ask(question, context) {
  const q = String(question == null ? '' : question).trim() || '当前果园该怎么安排？';
  let answer = null;
  try {
    answer = decision.buildAgentAnswer(q, context || {});
  } catch (e) {
    answer = fallbackAnswer(q, e);
  }
  if (!answer || typeof answer.conclusion !== 'string' || !answer.conclusion) {
    answer = fallbackAnswer(q, null);
  }
  if (ALLOWED_INTENTS.indexOf(answer.intent) === -1) answer.intent = 'summary';
  const msg = makeMessage(answer, q, 'answer');
  return delay(TYPING_DELAY_MS).then(() => {
    append(msg);
    return msg;
  });
}

/**
 * 推荐问题：基础问题 + 按上下文动态补充
 * @param {Object} context
 * @returns {string[]}
 */
function suggestions(context) {
  const c = context || {};
  const detection = detectionOf(c);
  const list = (config.AGENT.suggestions || []).slice();
  const dynamic = [];
  if (detection) {
    dynamic.push('这批果什么时候采最合适？');
  } else {
    dynamic.push('没有识别记录，怎么判断能不能摘？');
  }
  if (c.weather && c.weather.alerts && c.weather.alerts.length) {
    dynamic.push('预警期间果园要做什么防护？');
  } else if (c.weather && c.weather.daily && c.weather.daily.length) {
    dynamic.push('未来三天适合采摘吗？');
  }
  if (c.market) dynamic.push('价格还会涨吗？');
  list.push.apply(list, dynamic);
  if (list.indexOf('采后怎么储存更耐放？') === -1) list.push('采后怎么储存更耐放？');
  const seen = {};
  const out = [];
  for (let i = 0; i < list.length && out.length < 5; i++) {
    const s = String(list[i] || '').trim();
    if (!s || seen[s]) continue;
    seen[s] = true;
    out.push(s);
  }
  return out;
}

/**
 * 全部对话历史（含用户消息与助手回答）
 * @returns {Array}
 */
function history() {
  const list = storage.get(HISTORY_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
}

/**
 * 追加一条消息（用户消息由页面写入，助手回答由 ask 自动写入）
 * @param {Object} message
 * @returns {Array} 追加后的历史
 */
function append(message) {
  if (!message || typeof message !== 'object' || !message.role) return history();
  const list = history();
  if (message.id) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === message.id) return list;
    }
  }
  list.push(message);
  const trimmed = list.slice(-HISTORY_LIMIT);
  storage.set(HISTORY_KEY, trimmed);
  return trimmed;
}

/** 清空历史 */
function clear() {
  storage.set(HISTORY_KEY, []);
  return [];
}

/** 上下文摘要 chips（委托 decision.pickContextSummary，页面顶部展示） */
function contextSummary(context) {
  try {
    return decision.pickContextSummary(context || {});
  } catch (e) {
    return { chips: [], hasDetection: false, hasWeather: false, hasMarket: false, hasPlot: false };
  }
}

module.exports = {
  TYPING_DELAY_MS,
  getGreeting,
  ask,
  suggestions,
  history,
  append,
  clear,
  contextSummary,
  // 供页面/测试复用的纯函数
  contextLines,
  hasDetection,
};
