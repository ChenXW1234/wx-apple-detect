// services/decision.js — 核心农事决策引擎（纯函数，无 wx 依赖，可 Node 单测）
// 输入：识别统计 + 天气 + 行情 + 地块；输出：结论 / 依据 / 风险 / 下一步行动。
const fmt = require('../utils/format');
const knowledge = require('../data/knowledge');

const RULES = {
  // 适熟比例阈值
  HARVEST_READY: 0.6, // ≥60% 可开摘
  TRIAL_READY: 0.4, // 40%~60% 试采
  TARGET_RATIO: 0.75, // 建议采摘窗口目标适熟比例
  OVERRIPE_ALERT: 0.12, // 过熟占比警戒线
  PRICE_HOLD_PCT: 3, // 预测涨幅 ≥3% 可等待
  PRICE_SELL_PCT: -3, // 预测跌幅 ≤ -3% 建议出货
  RAIN_PROB: 60,
  RAIN_MM: 10,
  FROST_TEMP: 0,
  WIND_LEVEL: 6,
};

function safeRatio(part, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(1, part / total));
}

function normalizeCounts(detection) {
  const d = detection || {};
  const counts = d.counts || { unripe: 0, mature: 0, overripe: 0 };
  const total = d.total || counts.unripe + counts.mature + counts.overripe || 0;
  const ratios = d.ratios || {
    unripe: safeRatio(counts.unripe, total),
    mature: safeRatio(counts.mature, total),
    overripe: safeRatio(counts.overripe, total),
  };
  return { counts: counts, total: total, ratios: ratios };
}

function dayMeanTemp(day) {
  return (Number(day.tempMax) + Number(day.tempMin)) / 2;
}

function avgTemp(weather, days) {
  if (!weather || !weather.daily || !weather.daily.length) return 15;
  const slice = weather.daily.slice(0, days || 3);
  const sum = slice.reduce((s, d) => s + dayMeanTemp(d), 0);
  return sum / slice.length;
}

function addDays(base, n) {
  const d = new Date(base.getTime() + n * 86400000);
  return fmt.md(d);
}

function findFrost(weather, days) {
  if (!weather || !weather.daily) return null;
  const slice = weather.daily.slice(0, days || 3);
  for (let i = 0; i < slice.length; i++) {
    if (Number(slice[i].tempMin) <= RULES.FROST_TEMP) return slice[i];
  }
  return null;
}

function findRain(weather, days) {
  if (!weather || !weather.daily) return null;
  const slice = weather.daily.slice(0, days || 3);
  for (let i = 0; i < slice.length; i++) {
    const d = slice[i];
    if (Number(d.rainProb) >= RULES.RAIN_PROB || Number(d.rainMm) >= RULES.RAIN_MM) return d;
  }
  return null;
}

function findWind(weather, days) {
  if (!weather || !weather.daily) return null;
  const slice = weather.daily.slice(0, days || 3);
  for (let i = 0; i < slice.length; i++) {
    if (Number(slice[i].windLevel) >= RULES.WIND_LEVEL) return slice[i];
  }
  return null;
}

function weatherSummary(weather) {
  if (!weather || !weather.daily || !weather.daily.length) return '暂无天气数据';
  const d = weather.daily[0];
  return d.text + ' ' + d.tempMin + '~' + d.tempMax + '℃，' + d.windDir + d.windLevel + '级';
}

/**
 * 采摘建议
 * @param {Object} detection { counts, ratios, total }
 * @param {Object} ctx { weather, market, plot, engine, now }
 * @returns {Object} advice
 */
function buildDetectionAdvice(detection, ctx) {
  const c = ctx || {};
  const n = normalizeCounts(detection);
  const weather = c.weather;
  const market = c.market;
  const now = c.now ? new Date(c.now) : new Date();
  const mature = n.ratios.mature;
  const overripe = n.ratios.overripe;
  const unripe = n.ratios.unripe;
  const total = n.total;
  const temp = avgTemp(weather, 3);
  // 每日上色增糖速率（适熟比例百分点/天）
  const ratePct = Math.max(0.4, 0.9 + Math.max(0, temp - 12) * 0.1);
  const target = RULES.TARGET_RATIO;
  const rawDays = mature >= target ? 0 : Math.ceil(((target - mature) * 100) / ratePct);
  let daysToPick = Math.max(0, Math.min(10, rawDays));

  const frost = findFrost(weather, 3);
  const rain = findRain(weather, 3);
  const wind = findWind(weather, 3);

  let code = 'wait';
  let level = 'wait';
  let title = '';
  let summary = '';
  const evidence = [];
  const risks = [];
  const actions = [];

  evidence.push(
    '适熟 ' + fmt.percent(mature) + '（' + n.counts.mature + '/' + total + '），未熟 ' +
      fmt.percent(unripe) + '，过熟 ' + fmt.percent(overripe)
  );
  if (weather && weather.daily && weather.daily.length) {
    evidence.push(
      '未来 3 天日均温约 ' + Math.round(temp) + '℃，预计成熟速度约 ' + ratePct.toFixed(1) + ' 个百分点/天'
    );
  }

  // 1) 成熟度主判定
  if (mature >= RULES.HARVEST_READY) {
    code = 'harvest_now';
    level = 'go';
    title = '建议 ' + Math.max(1, Math.min(daysToPick || 2, 3)) + ' 天内采第一批';
    summary =
      '适熟比例 ' + fmt.percent(mature) + '，已到开摘线，按成熟度分批采，先采适熟与过熟果。';
  } else if (mature >= RULES.TRIAL_READY) {
    code = 'trial';
    level = 'trial';
    title = daysToPick > 0 ? '建议 ' + daysToPick + ' 天后开摘，可先试采' : '可以试采';
    summary =
      '适熟比例 ' + fmt.percent(mature) + '，处于试采区间：先采着色好、果柄易离层的果，3 天后再复检。';
  } else {
    code = 'wait';
    level = 'wait';
    title = daysToPick > 0 ? '暂缓采摘，' + daysToPick + ' 天后再看' : '暂缓采摘';
    summary =
      '适熟比例仅 ' + fmt.percent(mature) + '，未熟占 ' + fmt.percent(unripe) + '，继续上色增糖，暂不整园采摘。';
  }

  // 2) 天气修正（霜冻/降雨优先）
  if (frost && (code === 'harvest_now' || code === 'trial' || mature >= 0.3)) {
    code = 'harvest_urgent';
    level = 'urgent';
    daysToPick = Math.min(daysToPick, 1);
    title = '霜冻前抢收成熟果';
    summary =
      '未来 3 天最低温 ' + frost.tempMin + '℃（' + frost.dateLabel + '），成熟果有冻伤风险，建议 ' +
      addDays(now, 1) + ' 前采完适熟果。';
  } else if (rain && mature >= 0.3 && code !== 'harvest_urgent') {
    code = 'harvest_before_rain';
    level = 'urgent';
    daysToPick = Math.min(daysToPick, 1);
    title = '雨前抢收适熟果';
    summary =
      '预计 ' + rain.dateLabel + '(' + fmt.md(rain.date) + ') 降雨 ' + rain.rainMm + ' mm，建议雨前采完适熟果，采后及时预冷。';
  }

  // 3) 过熟风险
  if (overripe >= RULES.OVERRIPE_ALERT) {
    risks.push(
      '过熟占比 ' + fmt.percent(overripe) + '，落果、腐烂与日灼风险升高，应优先采摘过熟果单独存放'
    );
  }
  if (mature < RULES.HARVEST_READY && overripe < 0.05 && (code === 'wait' || code === 'trial')) {
    risks.push('当前适熟比例不足，过早整园采摘会降低糖度与商品率');
  }
  if (frost) risks.push('霜冻会导致果面冻伤、贮藏期褐变，受冻果不耐储运');
  if (rain) risks.push('雨前未采的适熟果易裂果、着色不均，采后需及时预冷摊晾');
  if (wind) risks.push('大风 ' + wind.windLevel + ' 级，注意落果与喷药漂移，暂停高处作业');
  if (n.total < 10) risks.push('画面果实数量较少，样本代表性有限，建议多拍几个角度或增加抽样');

  // 4) 价格建议并入
  const marketAdvice = buildMarketAdvice(market, mature);
  evidence.push('行情：' + marketAdvice.title);

  // 5) 行动清单
  if (code === 'harvest_urgent' || code === 'harvest_before_rain') {
    actions.push({ text: '优先采摘适熟与过熟果，过熟果单独装筐', deadline: addDays(now, 1) + ' 前' });
    actions.push({ text: '采后 24 小时内预冷并入库，避免露天堆放', deadline: addDays(now, 2) });
    if (code === 'harvest_urgent') {
      actions.push({ text: '幼树主干包裹、果园熏烟防霜，关注夜间低温', deadline: frost.dateLabel });
    } else {
      actions.push({ text: '雨前清理排水沟，检查果园支架与防雹网', deadline: addDays(now, 1) });
    }
  } else if (code === 'harvest_now' || code === 'trial') {
    actions.push({ text: '按「先熟先采」分批采摘，轻拿轻放避免碰伤', deadline: addDays(now, Math.max(1, daysToPick || 2)) });
    actions.push({ text: '采后分级：适熟果入库/出货，未熟果留树', deadline: addDays(now, 2) });
    actions.push({ text: '3 天内再拍一次复检，观察适熟比例变化', deadline: addDays(now, 3) });
    if (marketAdvice.code === 'hold') {
      actions.push({ text: '等价格回升再出货，先入库保鲜', deadline: marketAdvice.actionDeadline || addDays(now, 2) });
    }
  } else {
    actions.push({ text: '暂不整园采摘，7 天后再拍一次照片复检', deadline: addDays(now, 7) });
    actions.push({ text: '摘除病果、落果，保持树冠通风透光', deadline: addDays(now, 3) });
    actions.push({ text: '关注天气与行情，成熟度达标后再定采摘计划', deadline: addDays(now, 7) });
  }

  const engine = c.engine || 'cloud';
  const engineScore = engine === 'cloud' ? 0.85 : engine === 'device' ? 0.8 : 0.55;
  const sampleScore = Math.min(1, total / 120);
  const confidence = fmt.clamp(
    0.5 + sampleScore * 0.15 + (mature >= 0.4 ? 0.12 : 0.06) + (weather ? 0.06 : 0) + (market ? 0.04 : 0) + (engineScore - 0.8) * 0.2,
    0.5,
    0.95
  );

  return {
    code: code,
    level: level,
    title: title,
    summary: summary,
    daysToPick: daysToPick,
    suitableRatio: mature,
    overripeRatio: overripe,
    confidence: Number(confidence.toFixed(2)),
    evidence: evidence,
    risks: risks,
    actions: actions,
    market: marketAdvice,
    weatherLine: weatherSummary(weather),
    frostDate: frost ? fmt.md(frost.date) : '',
    rainDate: rain ? fmt.md(rain.date) : '',
    engine: engine,
  };
}

/**
 * 销售建议
 * @param {Object} market
 * @param {number} matureRatio
 */
function buildMarketAdvice(market, matureRatio) {
  if (!market) {
    return {
      code: 'unknown',
      title: '暂无行情数据，随采随卖',
      summary: '未接入当地行情，建议参考果商报价，随采随卖降低损耗。',
      evidence: [],
      risks: [],
      actions: [],
    };
  }
  const current = Number(market.current);
  const forecast = market.forecast || [];
  const lastForecast = forecast.length ? Number(forecast[forecast.length - 1].price) : current;
  const forecastPct = current ? ((lastForecast - current) / current) * 100 : 0;
  const momPct = Number((market.summary && market.summary.momPct) || 0);
  const overripeRisk = Number(matureRatio || 0) >= 0.65;

  let code = 'watch';
  let title = '';
  let summary = '';
  if (forecastPct >= RULES.PRICE_HOLD_PCT && !overripeRisk) {
    code = 'hold';
    title = '价格后市看涨（7 日预测 ' + fmt.signedPct(forecastPct) + '），可等 2~3 天再卖';
    summary = '当地批发价 ' + current + ' 元/斤，未来一周预测走强，适熟果入库后可择机出货。';
  } else if (forecastPct <= RULES.PRICE_SELL_PCT || overripeRisk) {
    code = 'sell_now';
    title = overripeRisk
      ? '适熟比例偏高，建议尽快出货'
      : '价格偏弱（7 日预测 ' + fmt.signedPct(forecastPct) + '），建议当前价位出货';
    summary = '当地批发价 ' + current + ' 元/斤，' + (overripeRisk ? '过熟风险大，' : '后市偏弱，') + '尽早销售减少损耗。';
  } else {
    title = '价格平稳，随采随卖，关注周内波动';
    summary = '当地批发价 ' + current + ' 元/斤，较 7 天前 ' + fmt.signedPct(momPct) + '，价格平稳。';
  }

  const evidence = [
    '当前批发价 ' + current + ' 元/斤（' + market.varietyName + '，' + market.regionName + '）',
    '近 7 天均价 ' + (market.summary ? market.summary.weekAvg : current) + ' 元/斤，7 日预测 ' + fmt.signedPct(forecastPct),
  ];
  const risks = [];
  if (overripeRisk) risks.push('适熟/过熟比例偏高，压货增加腐烂风险');
  if (forecastPct <= RULES.PRICE_SELL_PCT) risks.push('预测价格走弱，囤货可能压缩利润');
  if (forecastPct >= RULES.PRICE_HOLD_PCT) risks.push('预测仅供参考，需关注集中上市导致的价格回落');

  return {
    code: code,
    title: title,
    summary: summary,
    evidence: evidence,
    risks: risks,
    actions: [],
    current: current,
    forecastPct: Number(forecastPct.toFixed(2)),
    momPct: momPct,
    actionDeadline: addDays(new Date(), 3),
  };
}

function detectIntent(question) {
  const q = String(question || '');
  if (/简报|小结|总结一下|巡检总结|生成简报/.test(q)) return 'brief';
  if (/附近|哪里收|收苹果|收购点|收购站|渠道|果商|贩子/.test(q)) return 'channel';
  if (/成熟情况|台账|这一个月|最近.*(识别|记录)|趋势怎么样|变化怎么样/.test(q)) return 'recordSummary';
  if (/产量|收成|预估|能收多少|多少斤|多少吨|总产/.test(q)) return 'stats';
  if (/存放|储存|贮藏|保鲜|套袋|摘袋|预冷|分级|品种.*成熟|成熟期|冻害|连阴雨|常识|怎么存/.test(q)) return 'knowledge';
  if (/卖|价格|行情|出货|涨|跌/.test(q)) return 'sell';
  if (/摘|采|能不能摘|什么时候摘/.test(q)) return 'harvest';
  if (/雨|霜|风|天气|降温|防冻|排水/.test(q)) return 'weather';
  if (/施肥|修剪|喷药|清园|管理/.test(q)) return 'manage';
  return 'summary';
}

function phenologyOf(month) {
  if (month >= 3 && month <= 4) return '花期/幼果期';
  if (month >= 5 && month <= 6) return '幼果膨大/套袋期';
  if (month >= 7 && month <= 8) return '果实膨大期';
  if (month === 9) return '中晚熟着色/早熟采收期';
  if (month >= 10 && month <= 11) return '晚熟采收期';
  return '休眠/贮藏销售期';
}

function monthTip(month) {
  if (month === 12 || month <= 2) return '重点做好清园、冬剪与贮藏果销售，关注冷库温湿度。';
  if (month <= 4) return '关注花期天气，做好防冻与授粉，及时抹芽。';
  if (month <= 6) return '幼果膨大期注意水肥与套袋，防日灼。';
  if (month <= 8) return '果实膨大期保持水分均衡，防裂果，促花芽分化。';
  if (month === 9) return '早熟品种陆续采收，中晚熟品种开始摘袋着色。';
  return '晚熟品种分批采收，采后及时预冷入库。';
}

function truncateText(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const limit = max || 120;
  return t.length > limit ? t.slice(0, limit - 1) + '…' : t;
}

function searchKnowledge(question) {
  const q = String(question || '');
  let best = null;
  let bestLen = 0;
  (knowledge || []).forEach((item) => {
    (item.keywords || []).forEach((kw) => {
      if (kw && q.indexOf(kw) >= 0 && kw.length > bestLen) {
        best = item;
        bestLen = kw.length;
      }
    });
  });
  return { matched: !!best, entry: best };
}

/**
 * 今日个性化提示（版本 2：成熟度 + 天气 + 月份物候 + 行情组合，不是通用科普）
 * @param {Object} context { detection|record, weather, market, plot, now }
 */
function buildDailyTip(context) {
  const c = context || {};
  const detection = c.detection || c.record || null;
  const weather = c.weather || null;
  const market = c.market || null;
  const plot = c.plot || null;
  const now = c.now ? new Date(c.now) : new Date();
  const month = now.getMonth() + 1;
  const n = detection ? normalizeCounts(detection) : null;
  const mature = n ? n.ratios.mature : null;
  const hasWeather = !!(weather && weather.daily && weather.daily.length);
  const frost = hasWeather ? findFrost(weather, 3) : null;
  const rain = hasWeather ? findRain(weather, 3) : null;
  const wind = hasWeather ? findWind(weather, 3) : null;
  const items = [];
  const tags = [];

  if (n) {
    tags.push('适熟 ' + fmt.percent(mature));
    if (mature >= RULES.HARVEST_READY) {
      items.push({ level: 'good', text: '成熟度较高（适熟 ' + fmt.percent(mature) + '），近期天气适宜时建议分批采收，先采适熟与过熟果，轻拿轻放。' });
    } else if (mature >= RULES.TRIAL_READY) {
      items.push({ level: 'info', text: '成熟度处于试采区间（适熟 ' + fmt.percent(mature) + '），可先采着色好的果，3 天后再复检。' });
    } else {
      items.push({ level: 'info', text: '成熟度偏低（适熟 ' + fmt.percent(mature) + '），暂缓整园采摘，继续上色增糖。' });
    }
  } else {
    items.push({ level: 'info', text: '还没有识别记录，建议先拍一张果园照片，今日提示会更贴合这块果园。' });
  }

  if (hasWeather) {
    if (frost) {
      items.push({ level: 'warn', text: '未来 3 天最低温 ' + frost.tempMin + '℃（' + fmt.md(frost.date) + '），夜间有霜冻风险，做好防冻并优先采成熟果。' });
      tags.push('霜冻风险');
    } else if (rain) {
      items.push({ level: 'warn', text: '预计 ' + fmt.md(rain.date) + ' 有降雨（' + rain.rainMm + ' mm），雨前抢收成熟果，提前清理排水沟。' });
      tags.push('降雨');
    } else if (wind) {
      items.push({ level: 'warn', text: '未来 3 天有大风 ' + wind.windLevel + ' 级，暂停喷药与高处作业，注意落果。' });
      tags.push('大风');
    } else {
      items.push({ level: 'good', text: '未来 3 天天气平稳（' + weatherSummary(weather) + '），可按成熟度安排采摘。' });
    }
  }

  items.push({ level: 'info', text: '当前是' + phenologyOf(month) + '（' + month + ' 月）：' + monthTip(month) });

  if (market) {
    const ma = buildMarketAdvice(market, mature);
    const level = ma.code === 'hold' ? 'good' : ma.code === 'sell_now' ? 'warn' : 'info';
    items.push({ level: level, text: '行情：' + ma.title + '。' });
    tags.push('行情 ' + market.current + ' 元/斤');
  }

  const voiceText = truncateText(
    items
      .filter((i) => i.level !== 'info')
      .concat(items.filter((i) => i.level === 'info'))
      .slice(0, 3)
      .map((i) => i.text)
      .join(''),
    120
  );
  return {
    title: (plot ? plot.name : '果园') + ' · 今日个性化提示',
    items: items,
    tags: tags,
    voiceText: voiceText,
    month: month,
    phenology: phenologyOf(month),
    generatedAt: nowText(now),
  };
}

/**
 * 巡检简报
 * @param {Object} context { detection|record, weather, market, plot, records, now }
 */
function buildInspectionBrief(context) {
  const c = context || {};
  const detection = c.detection || c.record || null;
  const weather = c.weather || null;
  const market = c.market || null;
  const plot = c.plot || null;
  const now = c.now ? new Date(c.now) : new Date();
  const n = detection ? normalizeCounts(detection) : null;
  const mature = n ? n.ratios.mature : null;
  const hasWeather = !!(weather && weather.daily && weather.daily.length);
  const sections = [];

  if (n) {
    sections.push({ label: '识别结果', text: '共 ' + n.total + ' 个果：未熟 ' + n.counts.unripe + '、适熟 ' + n.counts.mature + '、过熟 ' + n.counts.overripe + '，适熟比例 ' + fmt.percent(mature) + '。' });
  } else {
    sections.push({ label: '识别结果', text: '本次未包含识别结果，建议先拍照识别。' });
  }

  let advice = null;
  if (n) {
    advice = buildDetectionAdvice(detection, { weather: weather, market: market, plot: plot, engine: c.engine || 'cloud', now: now });
    sections.push({ label: '采摘建议', text: advice.title + '。' + advice.summary });
  }

  if (hasWeather) {
    const alerts = (weather.alerts || []).slice(0, 2).map((a) => a.title + '（' + (a.date || '') + '）');
    sections.push({
      label: '天气与风险',
      text: weatherSummary(weather) + (alerts.length ? '；预警：' + alerts.join('、') : '；未来 3 天无明显极端天气预警') + '。',
    });
  }

  if (market) {
    const ma = buildMarketAdvice(market, mature);
    sections.push({ label: '行情与销售', text: market.varietyName + ' ' + market.current + ' 元/斤（' + market.regionName + '），' + ma.title + '。' });
  }

  const conclusion = advice ? advice.title : '建议先完成一次识别，再生成完整巡检简报';
  const voiceText = truncateText(
    (plot ? plot.name : '果园') + fmt.md(now) + '巡检：' + (n ? '共' + n.total + '个果，适熟' + fmt.percent(mature) + '。' : '暂无识别结果。') + conclusion,
    120
  );
  return {
    title: (plot ? plot.name : '果园') + ' 巡检简报',
    date: fmt.md(now),
    sections: sections,
    conclusion: conclusion,
    voiceText: voiceText,
    generatedAt: nowText(now),
  };
}

function nowText(now) {
  const d = now ? new Date(now) : new Date();
  return fmt.mdhm(d);
}

/**
 * 农事智能体：结构化回答
 * @param {string} question
 * @param {Object} context { detection|record, weather, market, plot, engine, now }
 */
function buildAgentAnswer(question, context) {
  const c = context || {};
  const detection = c.detection || c.record || null;
  const weather = c.weather || null;
  const market = c.market || null;
  const plot = c.plot || null;
  const intent = detectIntent(question);
  const now = c.now ? new Date(c.now) : new Date();
  const n = detection ? normalizeCounts(detection) : null;
  const mature = n ? n.ratios.mature : null;
  const hasWeather = !!(weather && weather.daily && weather.daily.length);
  const temp3 = hasWeather ? avgTemp(weather, 3) : 15;
  const frost = hasWeather ? findFrost(weather, 3) : null;
  const rain = hasWeather ? findRain(weather, 3) : null;
  const wind = hasWeather ? findWind(weather, 3) : null;
  const marketAdvice = buildMarketAdvice(market, mature);
  const plotName = plot ? plot.name : '';
  const records = Array.isArray(c.records) ? c.records : [];
  const stats = c.stats || null;
  const pois = Array.isArray(c.pois) ? c.pois : [];
  const month = now.getMonth() + 1;

  const evidence = [];
  const risks = [];
  const actions = [];
  let conclusion = '';
  let confidence = 0.64;

  if (n) {
    evidence.push(
      '识别结果：共 ' + n.total + ' 个果，适熟 ' + fmt.percent(mature) + '、未熟 ' + fmt.percent(n.ratios.unripe) + '、过熟 ' + fmt.percent(n.ratios.overripe) +
        (detection.createdAt ? '（' + detection.createdAt + '）' : '')
    );
  }
  if (hasWeather) {
    const d = weather.daily[0];
    evidence.push(
      '天气：今天' + d.text + ' ' + d.tempMin + '~' + d.tempMax + '℃，未来 3 天日均温约 ' + Math.round(temp3) + '℃' +
        (frost ? '，' + fmt.md(frost.date) + ' 最低 ' + frost.tempMin + '℃' : '')
    );
  }
  if (market) {
    evidence.push(
      '行情：' + market.varietyName + ' ' + market.current + ' 元/斤（' + market.regionName + '），7 日预测 ' +
        fmt.signedPct(marketAdvice.forecastPct) + '，较 7 天前 ' + fmt.signedPct(marketAdvice.momPct)
    );
  }

  if (intent === 'channel') {
    const sorted = pois
      .filter((p) => p && isFinite(Number(p.distanceM)))
      .sort((a, b) => Number(a.distanceM) - Number(b.distanceM));
    if (!sorted.length) {
      conclusion = plot
        ? '「' + plotName + '」还没有附近收购点数据：先在地块里绑定果园位置，或让后端配置高德「Web 服务」Key，我就能帮你找最近的收购点。'
        : '还没有地块位置，无法推荐附近收购点。先在地块编辑里绑定果园位置。';
      evidence.push('附近收购点查询需要地块经纬度 + 高德 Web 服务 Key');
      if (market) evidence.push('行情参考：' + market.varietyName + ' ' + market.current + ' 元/斤（' + market.regionName + '）');
      risks.push('未获取到真实收购点，建议先电话联系本地果商询价');
      actions.push({ text: '去「地块编辑」绑定果园位置', deadline: '现在' });
      if (market) actions.push({ text: '电话询价：' + market.marketName, deadline: '今天' });
      confidence = 0.6;
    } else {
      const top = sorted.slice(0, 2);
      const parts = top.map((p) => '「' + p.name + '」约 ' + (Number(p.distanceM) / 1000).toFixed(1) + ' 公里');
      conclusion = '离你最近的收购点是' + parts.join('、') + '。' + (market ? '当前' + market.varietyName + '批发价 ' + market.current + ' 元/斤，' + marketAdvice.title + '。' : '建议先电话询价再送货。');
      top.forEach((p) => evidence.push(p.name + ' · ' + (Number(p.distanceM) / 1000).toFixed(1) + ' km · ' + (p.address || '地址待导航确认')));
      if (sorted[0].reference) risks.push('当前为产区参考市场（高德服务不可用，距离为直线距离），出发前请电话确认收购价与营业时间');
      else risks.push('距离为直线距离，实际运输以导航为准；收购价以现场验货为准');
      actions.push({ text: '打开「附近收购点」查看全部并点「地图导航」', deadline: '近期' });
      if (market) actions.push({ text: '联系收购点前先问清等级标准与当日价格', deadline: '询价时' });
      confidence = sorted[0].reference ? 0.66 : 0.78;
    }
  } else if (intent === 'recordSummary') {
    const plotId = plot && plot.id;
    const list = records
      .filter((r) => r && (!plotId || r.plotId === plotId))
      .sort((a, b) => Number(b.createdAtTs || 0) - Number(a.createdAtTs || 0));
    if (!list.length) {
      conclusion = (plot ? '「' + plotName + '」' : '当前地块') + '还没有识别记录，先拍一次照片，我就能汇总这块地的成熟情况。';
      actions.push({ text: '打开「识别」拍照并保存记录', deadline: '现在' });
      confidence = 0.62;
    } else {
      const latest = list[0];
      const oldest = list[list.length - 1];
      const avg = list.reduce((s, r) => s + Number((r.ratios && r.ratios.mature) || 0), 0) / list.length;
      const firstMature = Number((oldest.ratios && oldest.ratios.mature) || 0);
      const lastMature = Number((latest.ratios && latest.ratios.mature) || 0);
      const trend = lastMature - firstMature > 0.03 ? '上升' : lastMature - firstMature < -0.03 ? '下降' : '基本持平';
      conclusion = (plot ? '「' + plotName + '」' : '当前地块') + '共 ' + list.length + ' 次识别，平均适熟 ' + fmt.percent(avg) + '；最近一次（' + (latest.createdAt || fmt.mdhm(latest.createdAtTs || Date.now())) + '）适熟 ' + fmt.percent(lastMature) + '，整体趋势' + trend + '。';
      evidence.push('最近一次：' + (latest.total || 0) + ' 个果，未熟/适熟/过熟 = ' + ((latest.counts && latest.counts.unripe) || 0) + '/' + ((latest.counts && latest.counts.mature) || 0) + '/' + ((latest.counts && latest.counts.overripe) || 0));
      evidence.push('时间范围：' + (oldest.createdAt || '') + ' ~ ' + (latest.createdAt || ''));
      if (lastMature < RULES.TRIAL_READY) risks.push('最近适熟比例偏低，不建议现在整园采摘');
      if (lastMature >= RULES.HARVEST_READY) actions.push({ text: '按最近建议安排分批采收', deadline: '近期' });
      else actions.push({ text: '3~5 天后再拍一次对比成熟变化', deadline: addDays(now, 5) });
      confidence = 0.75;
    }
  } else if (intent === 'stats') {
    const areaMu = plot ? Number(plot.areaMu) || 0 : 0;
    const treeCount = plot ? Number(plot.treeCount) || 0 : 0;
    const treeAge = plot ? Number(plot.treeAge) || 0 : 0;
    const perTreeKg = Math.min(15 + treeAge * 5, 110);
    const plotYieldKg = treeCount ? treeCount * perTreeKg : 0;
    const latestRecord = records.length ? records[0] : detection;
    const pictureYield = latestRecord ? Number(latestRecord.yieldKg) || 0 : 0;
    if (!plot) {
      conclusion = '还没有地块信息，无法估算产量。先在地块里填写品种、面积、株数和树龄。';
      evidence.push('地块信息缺失：需要面积、株数、树龄才能估算总产');
      evidence.push('估产口径：株数 × 树龄经验单株产量（15 + 树龄×5 kg，封顶 110 kg）');
      risks.push('缺少地块数据时无法给出可靠估产');
      actions.push({ text: '去「果园 → 新增地块」完善地块信息', deadline: '现在' });
      confidence = 0.58;
    } else {
      conclusion = '「' + plotName + '」约 ' + (areaMu ? areaMu + ' 亩' : '面积待补充') + '、' + (treeCount ? treeCount + ' 株' : '株数待补充') + '，按树龄 ' + treeAge + ' 年估算正常年份总产约 ' + fmt.kgText(plotYieldKg) + '；最近一次照片画面估重 ' + fmt.kgText(pictureYield) + '（按 220 g/果粗估）。';
      evidence.push('地块：' + (plot.varietyName || '') + ' · 树龄 ' + treeAge + ' 年 · ' + areaMu + ' 亩 · ' + treeCount + ' 株');
      evidence.push('估产口径：株数 × 树龄经验单株产量（15 + 树龄×5 kg，封顶 110 kg），仅作生产计划参考');
      if (latestRecord) evidence.push('最近一次识别：' + ((latestRecord.total || 0) + ' 个果，画面估重 ' + pictureYield + ' kg'));
      risks.push('估产为经验口径，受坐果量、大小年、天气影响，建议结合田间抽样校准');
      actions.push({ text: '按地块记录持续复检，用多次识别修正估产', deadline: '每次巡检' });
      if (market) actions.push({ text: '结合行情 ' + market.current + ' 元/斤测算销售计划', deadline: '销售前' });
      confidence = 0.7;
    }
  } else if (intent === 'knowledge') {
    const kb = searchKnowledge(question);
    if (!kb.matched) {
      conclusion = '这个问题我暂时没有对应的农技常识条目。可以问我：采后贮藏、套袋时间、品种成熟期、防冻、连阴雨排水、采后分级等。';
      evidence.push('智能体只做成熟度 + 地块 + 天气 + 行情的辅助，不识别病虫害');
      actions.push({ text: '换个问法，例如「苹果摘下来怎么存放」', deadline: '现在' });
      confidence = 0.6;
    } else {
      conclusion = kb.entry.title + '：' + kb.entry.answer;
      evidence.push('来源：通用农技常识 · ' + (kb.entry.category || ''));
      evidence.push('本回答不涉及病虫害识别，具体操作请结合本地农技指导');
      if (hasWeather) evidence.push('当前天气：' + weatherSummary(weather));
      risks.push('通用建议需结合品种、海拔、物候和当年天气调整');
      actions.push({ text: '结合当前' + phenologyOf(month) + '与地块情况安排', deadline: '近期' });
      confidence = 0.7;
    }
  } else if (intent === 'brief') {
    const brief = buildInspectionBrief({ detection: detection, weather: weather, market: market, plot: plot, records: records, now: now });
    conclusion = '已生成「' + (plot ? plotName : '果园') + '」巡检简报：' + brief.conclusion + '。';
    brief.sections.forEach((sec) => evidence.push(sec.label + '：' + sec.text));
    risks.push('简报基于本次识别与当前天气/行情快照，后续条件变化请重新生成');
    actions.push({ text: '在对话中查看简报，可点「朗读」播报', deadline: '现在' });
    confidence = 0.76;
  } else if (intent === 'harvest') {
    if (!n) {
      conclusion = '还没有识别结果，先拍一张果树照片判断成熟度，再决定是否开摘。';
      actions.push({ text: '打开「识别」拍照，获取三档成熟度占比', deadline: '现在' });
      actions.push({ text: '选择地块后识别，记录会自动按地块沉淀', deadline: '识别时' });
    } else {
      const advice = buildDetectionAdvice(detection, { weather: weather, market: market, engine: c.engine || 'cloud', now: now });
      conclusion = advice.title + '。' + advice.summary;
      evidence.push('成熟速度约 ' + Math.max(0.4, 0.9 + Math.max(0, temp3 - 12) * 0.1).toFixed(1) + ' 个百分点/天，目标适熟 75%');
      advice.risks.forEach((r) => risks.push(r));
      actions.push.apply(actions, advice.actions);
      confidence = advice.confidence;
      if (frost) {
        risks.push('霜冻窗口 ' + fmt.md(frost.date) + '，成熟果必须抢先采完');
      }
    }
  } else if (intent === 'sell') {
    if (!market) {
      conclusion = '暂未获取到当地行情，建议以果商到园报价为准，随采随卖。';
    } else {
      conclusion = marketAdvice.title + '。' + marketAdvice.summary;
      risks.push.apply(risks, marketAdvice.risks);
      if (marketAdvice.code === 'hold') {
        actions.push({ text: '适熟果先入库保鲜，等价格回升后分批出货', deadline: marketAdvice.actionDeadline + ' 前' });
      } else if (marketAdvice.code === 'sell_now') {
        actions.push({ text: '联系果商/合作社询价，优先出售适熟与过熟果', deadline: '3 天内' });
      } else {
        actions.push({ text: '按采摘节奏随采随卖，每天关注一次行情', deadline: '持续' });
      }
      if (month >= 9 && month <= 11) {
        risks.push('集中上市期（9~11 月）价格通常承压，若再过半个月大量上市，价格大概率回落，建议分批顺价销售');
      }
      evidence.push('行情解读：' + market.varietyName + ' ' + market.current + ' 元/斤，7 日预测 ' + fmt.signedPct(marketAdvice.forecastPct != null ? marketAdvice.forecastPct : 0) + '，整体' + (marketAdvice.code === 'hold' ? '偏强' : marketAdvice.code === 'sell_now' ? '偏弱' : '平稳') + '。');
      confidence = 0.7;
    }
    if (n && mature >= 0.6) {
      actions.push({ text: '适熟比例 ' + fmt.percent(mature) + '，采后 24 小时内预冷入库', deadline: '采后 1 天' });
    }
  } else if (intent === 'weather') {
    if (!hasWeather) {
      conclusion = '暂未获取天气数据，建议以当地气象台预报为准。';
    } else {
      if (frost) {
        conclusion = '未来 3 天有霜冻风险（' + fmt.md(frost.date) + ' 最低 ' + frost.tempMin + '℃），优先采完成熟果并做好防冻。';
        risks.push('霜冻冻伤果面，贮藏期易褐变');
        actions.push({ text: '霜冻前采完适熟果，幼树主干包裹、夜间熏烟', deadline: fmt.md(frost.date) + ' 前' });
      } else if (rain) {
        conclusion = '未来 3 天有降雨过程（' + fmt.md(rain.date) + ' 约 ' + rain.rainMm + ' mm），雨前抢收成熟果、清理排水沟。';
        risks.push('雨后裂果、着色不均，采后需预冷摊晾');
        actions.push({ text: '雨前抢收适熟果，采后及时预冷', deadline: fmt.md(rain.date) + ' 前' });
      } else {
        conclusion = '未来 3 天天气以' + weather.daily[0].text + '为主，无明显霜冻与强降雨，可按成熟度正常安排采摘。';
      }
      if (wind) {
        risks.push('大风 ' + wind.windLevel + ' 级，暂停喷药与高处作业');
        actions.push({ text: '检查支架、防雹网，暂停喷药', deadline: fmt.md(wind.date) });
      }
      const realAlerts = (weather.alerts || []).slice(0, 2);
      realAlerts.forEach((a) => {
        evidence.push('和风预警：' + a.title + (a.date ? '（' + a.date + '）' : '') + (a.detail ? ' · ' + String(a.detail).slice(0, 60) : ''));
        if (a.type === 'frost') actions.push({ text: '按预警落实防冻：熏烟/灌水/幼树包裹', deadline: a.date || '预警期内' });
        if (a.type === 'rain') actions.push({ text: '按预警清理排水沟、雨前抢收成熟果', deadline: a.date || '预警期内' });
        if (a.type === 'wind') actions.push({ text: '按预警停止喷药、检查支架防落果', deadline: a.date || '预警期内' });
      });
      if (!actions.length) {
        actions.push({ text: '按成熟度节奏安排采摘，每天关注一次 7 天预报', deadline: '持续' });
      }
      confidence = 0.72;
    }
  } else if (intent === 'manage') {
    conclusion = plotName
      ? '「' + plotName + '」当前重点是采后管理与树势恢复：清园、施基肥、防冻。'
      : '当前重点是采后管理与树势恢复：清园、施基肥、防冻。';
    evidence.push('管理建议与识别/天气/行情联动：采后 7 天内施基肥，霜冻前完成幼树防护');
    actions.push({ text: '采后清园：清除病果、落果与枯枝，集中处理', deadline: addDays(now, 7) });
    actions.push({ text: '秋施基肥：有机肥 + 磷钾肥，放射沟施', deadline: addDays(now, 15) });
    if (frost) actions.push({ text: '霜冻前幼树包裹、树干涂白、夜间熏烟', deadline: fmt.md(frost.date) });
    else actions.push({ text: '关注降温，提前准备防冻物资', deadline: addDays(now, 10) });
    confidence = 0.66;
  } else {
    // summary
    if (n) {
      const advice = buildDetectionAdvice(detection, { weather: weather, market: market, engine: c.engine || 'cloud', now: now });
      conclusion = advice.title + '；' + marketAdvice.title + '。';
      advice.risks.slice(0, 2).forEach((r) => risks.push(r));
      advice.actions.slice(0, 3).forEach((a) => actions.push(a));
      confidence = advice.confidence;
    } else {
      conclusion =
        '目前还没有识别结果。' +
        (hasWeather ? '天气：' + weatherSummary(weather) + '；' : '') +
        (market ? '行情：' + market.varietyName + ' ' + market.current + ' 元/斤；' : '') +
        '建议先拍照识别成熟度，再决定采摘和销售节奏。';
      actions.push({ text: '打开「识别」拍照，记录三档成熟度占比', deadline: '现在' });
    }
  }

  if (!n) {
    risks.push('缺少识别结果，成熟度判断仅能依据品种与经验');
  }
  if (!hasWeather) risks.push('缺少天气数据，无法判断霜冻/降雨窗口');
  if (!market) risks.push('缺少行情数据，销售建议以果商报价为准');

  const references = [];
  if (n) references.push('识别结果');
  if (hasWeather) references.push('未来 7 天天气');
  if (market) references.push('当地批发价');
  if (records.length) references.push('地块历史识别记录');
  if (pois.length) references.push('附近收购点');
  if (intent === 'knowledge') references.push('通用农技常识库');

  const voiceText = truncateText(conclusion + (actions.length ? '下一步：' + actions[0].text + '。' : ''), 120);
  return {
    intent: intent,
    answerKind: intent,
    conclusion: conclusion,
    evidence: evidence,
    risks: risks,
    actions: actions,
    references: references,
    confidence: Number(confidence.toFixed(2)),
    voiceText: voiceText,
    generatedAt: nowText(now),
    question: String(question || ''),
  };
}

/**
 * 智能体上下文摘要 chips
 */
function pickContextSummary(context) {
  const c = context || {};
  const detection = c.detection || c.record || null;
  const n = detection ? normalizeCounts(detection) : null;
  const weather = c.weather || null;
  const market = c.market || null;
  const plot = c.plot || null;
  const chips = [];
  if (plot) {
    chips.push({ type: 'plot', label: '地块', value: plot.name + ' · ' + plot.varietyName });
  }
  if (n) {
    chips.push({ type: 'detection', label: '识别', value: '适熟 ' + fmt.percent(n.ratios.mature) + '（' + n.total + ' 果）' });
  } else {
    chips.push({ type: 'detection', label: '识别', value: '暂未识别' });
  }
  if (weather && weather.daily && weather.daily.length) {
    const d = weather.daily[0];
    chips.push({ type: 'weather', label: '天气', value: d.text + ' ' + d.tempMin + '~' + d.tempMax + '℃ ' + d.windDir + d.windLevel + '级' });
  }
  if (market) {
    chips.push({
      type: 'market',
      label: '行情',
      value: market.varietyName + ' ' + market.current + ' 元/斤 ' + fmt.signedPct(market.changePct),
    });
  }
  return {
    chips: chips,
    hasDetection: !!n,
    hasWeather: !!(weather && weather.daily && weather.daily.length),
    hasMarket: !!market,
    hasPlot: !!plot,
  };
}

/** 对采摘的影响（行情页天气 tab 使用） */
function describeWeatherImpact(weather, detection) {
  if (!weather || !weather.daily) return '暂无天气数据';
  const frost = findFrost(weather, 3);
  const rain = findRain(weather, 3);
  const wind = findWind(weather, 3);
  const mature = detection ? normalizeCounts(detection).ratios.mature : null;
  if (frost) return '有霜冻风险：成熟果建议霜冻前采完，幼树做好防冻。';
  if (rain) return '有降雨过程：雨前抢收成熟果，雨后注意排水与裂果。';
  if (wind) return '有大风：暂停喷药与高处作业，注意落果。';
  if (mature !== null && mature >= 0.6) return '天气平稳，适熟比例已达开摘线，可安排分批采摘。';
  return '天气平稳，按成熟度节奏安排采摘即可。';
}

module.exports = {
  RULES,
  buildDetectionAdvice,
  buildMarketAdvice,
  buildAgentAnswer,
  buildDailyTip,
  buildInspectionBrief,
  searchKnowledge,
  phenologyOf,
  pickContextSummary,
  describeWeatherImpact,
  weatherSummary,
  detectIntent,
  _internal: { normalizeCounts, avgTemp, findFrost, findRain, findWind, safeRatio },
};
