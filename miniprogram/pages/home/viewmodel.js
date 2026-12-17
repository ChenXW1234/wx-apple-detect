// pages/home/viewmodel.js — 首页 / 行情页共用的纯数据组装（无 wx 依赖，Node 可直接 require 单测）
// 说明：页面只负责「取数 + setData」；所有展示文案、图表数据、样式类名都在这里生成，
// 便于用 Node 注入 seed / fixtures 数据验证（见 __test__/viewmodel.test.js）。
const config = require('../../config/index');
const fmt = require('../../utils/format');
const decision = require('../../services/decision');
const marketSvc = require('../../services/market');
const weatherSvc = require('../../services/weather');

// 天气符号：用文字符号 + 色块，避免依赖位图/字体图标
const ICON_META = {
  sunny: { glyph: '晴', bg: '#FDF3D0', color: '#B8860B' },
  cloudy: { glyph: '云', bg: '#EDF2F6', color: '#56708A' },
  overcast: { glyph: '阴', bg: '#E9ECEF', color: '#64707A' },
  'light-rain': { glyph: '雨', bg: '#E4F0F7', color: '#3C7A99' },
  rain: { glyph: '雨', bg: '#DCEBF4', color: '#2F6B8A' },
  'heavy-rain': { glyph: '雨', bg: '#D3E4EF', color: '#255A76' },
  thunder: { glyph: '雷', bg: '#E8E7F2', color: '#5B5686' },
  snow: { glyph: '雪', bg: '#EDF3F8', color: '#5B7FA0' },
  sleet: { glyph: '雪', bg: '#E9F0F5', color: '#5B7FA0' },
  windy: { glyph: '风', bg: '#F4EFE2', color: '#8A6D3B' },
  fog: { glyph: '雾', bg: '#EFF0EC', color: '#6B7266' },
};

// 预警配色：降雨蓝 / 霜冻紫 / 大风橙 / 降雪蓝白 / 其他灰
const ALERT_THEME = {
  rain: { name: '降雨', accent: '#3C7A99', bg: '#EAF3FA' },
  frost: { name: '霜冻', accent: '#6B5CA8', bg: '#EFEBF8' },
  wind: { name: '大风', accent: '#C97C1F', bg: '#FDF1E4' },
  snow: { name: '降雪', accent: '#4C7FB8', bg: '#EEF4FA' },
  other: { name: '天气', accent: '#6E7A6F', bg: '#F1F0EA' },
};

// 决策等级 -> 徽标
const LEVEL_META = {
  go: { label: '可开摘', pill: 'pill--active' },
  trial: { label: '可试采', pill: 'pill--gold' },
  wait: { label: '再等等', pill: 'pill--line' },
  urgent: { label: '抢收', pill: 'pill--red' },
  unknown: { label: '待识别', pill: 'pill--line' },
};

const QUICK_LINKS = [
  { key: 'detect', label: '拍照识别', glyph: '📷', bg: '#E8F2EA', color: '#2F7A45' },
  { key: 'records', label: '识别记录', glyph: '📋', bg: '#EAF1F9', color: '#4C7FB8' },
  { key: 'nearby', label: '附近收购点', glyph: '🏪', bg: '#EAF3FA', color: '#3C7A99' },
  { key: 'agent', label: 'Appily 农事助手', glyph: '💬', bg: '#F8F1DF', color: '#9A731F' },
  { key: 'orchard', label: '管理地块', glyph: '🌱', bg: '#EDF4EE', color: '#3E7A55' },
  { key: 'poster', label: '分享海报', glyph: '🖼', bg: '#FBECEB', color: '#C94F45' },
];

// 行情页地区 picker 首项：「我的位置（就近参考）」（数据源 = 统一地点 service/location）
const LOCATION_OPTION_KEY = '__my_location__';
const LOCATION_OPTION_LABEL = '我的位置（就近参考）';

function iconMeta(key) {
  return ICON_META[key] || ICON_META.cloudy;
}

function numberOr(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

// 兼容 0~1 比例与 0~100 百分数两种返回值
function normalizeRatio(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!isFinite(n)) return null;
  return n > 1.5 ? n / 100 : n;
}

function recordDateText(record) {
  if (!record) return '';
  if (record.createdAtTs) return fmt.md(record.createdAtTs);
  const m = String(record.createdAt || '').match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? m[1] + '/' + m[2] : '';
}

function latestOf(list) {
  let latest = null;
  (list || []).forEach((item) => {
    if (!item) return;
    const ts = numberOr(item.createdAtTs, 0);
    if (!latest || ts > numberOr(latest.createdAtTs, 0)) latest = item;
  });
  return latest;
}

function latestRecordOfPlot(records, plotId) {
  return latestOf((records || []).filter((r) => r && r.plotId === plotId));
}

// ---------------- 天气 ----------------
function buildWindText(day) {
  if (!day) return '';
  return (day.windDir || '') + (day.windLevel ? ' ' + day.windLevel + '级' : '');
}

function coordTextOf(lat, lon) {
  const la = numberOr(lat, null);
  const lo = numberOr(lon, null);
  if (la === null || lo === null) return '';
  return la.toFixed(4) + ', ' + lo.toFixed(4);
}

// 实时天气关键项：湿度 / 降水 / 风力 / 气压 / 能见度 / 体感
function buildNowDetails(now) {
  const n = now || {};
  const humidity = numberOr(n.humidity, null);
  const precip = numberOr(n.precip, 0);
  const windLevel = numberOr(n.windLevel, null);
  const windSpeed = numberOr(n.windSpeed, null);
  const pressure = numberOr(n.pressure, null);
  const vis = numberOr(n.vis, null);
  const feelsLike = numberOr(n.feelsLike, null);
  return [
    { label: '湿度', value: humidity === null ? '--' : humidity + '%', sub: '' },
    { label: '降水', value: precip.toFixed(1) + ' mm', sub: precip > 0 ? '当前有降水' : '当前无降水' },
    { label: '风力', value: windLevel === null ? '--' : windLevel + ' 级', sub: windSpeed === null ? '' : windSpeed + ' km/h' },
    { label: '气压', value: pressure === null ? '--' : pressure + ' hPa', sub: '' },
    { label: '能见度', value: vis === null ? '--' : vis + ' km', sub: '' },
    { label: '体感', value: feelsLike === null ? '--' : feelsLike + '℃', sub: '' },
  ];
}

// 分钟级降水：12 个 5 分钟点 -> 柱状高度百分比
function buildMinutelyView(minutely) {
  const m = minutely || {};
  const list = Array.isArray(m.precip) ? m.precip : [];
  const values = list.map((v) => numberOr(v, 0));
  const maxV = values.reduce((mx, v) => Math.max(mx, v), 0);
  const bars = values.map((v, i) => ({
    i: i,
    v: v,
    h: maxV > 0 ? Math.max(4, Math.round((v / maxV) * 100)) : 6,
  }));
  const hasRain = typeof m.hasRain === 'boolean' ? m.hasRain : values.some((v) => v >= 0.1);
  const spanMinutes = values.length * 5;
  return {
    summary: m.summary || (hasRain ? '未来 1 小时可能有降水' : '未来 1 小时无降水'),
    updateTime: m.updateTime || '',
    hasRain: hasRain,
    bars: bars,
    spanText: spanMinutes > 0 ? '未来 ' + spanMinutes + ' 分钟' : '',
    endLabel: spanMinutes > 0 ? spanMinutes + ' 分钟后' : '',
    peakText: hasRain ? '峰值 ' + maxV.toFixed(1) + ' mm' : '暂无降水',
  };
}

// 日出日落 / 月相
function buildAstroView(astronomy, today) {
  const a = astronomy || {};
  const day = today || {};
  const sunrise = a.sunrise || day.sunrise || '';
  const sunset = a.sunset || day.sunset || '';
  const moonPhase = a.moonPhase || '';
  const daylight = numberOr(a.daylightHours, null);
  return {
    sunrise: sunrise || '--:--',
    sunset: sunset || '--:--',
    moonPhase: moonPhase || '—',
    daylightText: daylight === null ? '' : '日照约 ' + daylight.toFixed(1) + ' 小时',
    has: !!(sunrise || sunset),
  };
}

// 数据来源说明（真实 / 示例 + 原因）
function buildSourceView(weather) {
  const w = weather || {};
  const integration = w.integration || {};
  const isReal = w.source === 'qweather';
  const sourceLabel = w.sourceLabel || (isReal ? '和风天气' : '示例数据');
  const reason = integration.reason || '';
  const reasonShort = integration.reasonShort || reason || '';
  return {
    isReal: isReal,
    sourceLabel: sourceLabel,
    sourceLine: isReal ? sourceLabel + ' · 经本机后端实时获取' : sourceLabel + (reason ? ' · ' + reasonShort : ' · 未连接后端'),
    reasonLine: isReal ? '' : reason ? reasonShort : '未连接后端，当前使用本地示例数据',
    integration: {
      backend: !!integration.backend,
      weather: integration.weather || (isReal ? 'ok' : 'unavailable'),
      reason: reason,
      cached: !!integration.cached,
    },
  };
}

/* ---------------- 统一地点（location.getCurrent）视图 ---------------- */
// 新语义（第七轮）：
// - none：未选择位置 → 顶部「选择位置」；天气/行情按 settings.regionKey 参考产区并标注「参考产区」
// - region：预设参考产区（可能带产区中心坐标，但不当作真实定位）→「参考位置：产区名」
// - gps：真实定位 → 地址/城市/regionName；manual：自定义位置（带坐标）；plot：当前地块位置
// - 兼容旧值 reference（按 region）与旧版 useRegion 的 manual（参考产区中心）
function normalizeLocationView(rawLocation, fallbackRegionKey) {
  const l = rawLocation && typeof rawLocation === 'object' ? rawLocation : {};
  const fallbackRegion = config.getRegion(fallbackRegionKey || config.DEFAULT_REGION);
  const validKey =
    !!l.regionKey && config.REGIONS.some((r) => r.key === l.regionKey) ? l.regionKey : fallbackRegion.key;
  const region = config.getRegion(validKey || config.DEFAULT_REGION);
  const lat = numberOr(l.lat, null);
  const lon = numberOr(l.lon, null);
  const coordOk = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const address = String(l.address || '').trim();
  const city = String(l.city || '').trim();
  const rawRegionName = String(l.regionName || '').trim();
  const coordText = coordOk ? coordTextOf(lat, lon) : '';

  let source = String(l.source || '');
  if (source === 'reference') source = 'region'; // 兼容旧值
  if (['gps', 'manual', 'region', 'plot', 'none'].indexOf(source) < 0) {
    source = coordOk ? 'manual' : 'none';
  }
  if (!coordOk && source !== 'none' && source !== 'region') source = 'none';
  // 兼容旧版 useRegion（旧语义 manual=参考产区中心）：manual + 无地址 + regionName 仍是参考产区名 → 当预设参考产区
  // 新语义 manual 是真实自定义位置（chooseLocation），regionName 为所选地点名/地址，不受影响
  const legacyManualRef =
    source === 'manual' && coordOk && !address && (!rawRegionName || rawRegionName === region.name);
  const isNone = source === 'none';
  const isRef = isNone || source === 'region' || legacyManualRef || !coordOk;
  const hasCoord = !isRef && coordOk;
  const effSource = isNone ? 'none' : source === 'region' || legacyManualRef ? 'region' : source;

  let displayName;
  if (isRef) {
    displayName = region.name;
  } else {
    // 不把参考产区名当真实地址：regionName 与参考产区同名且无 address/city 时回退坐标文本
    const realRegion = rawRegionName && rawRegionName !== region.name ? rawRegionName : '';
    displayName = address || city || realRegion || (coordText ? '坐标 ' + coordText : region.name);
  }

  let title;
  let badge = '参考产区';
  let badgeClass = 'ref';
  let positionLabel = '按参考产区';
  if (isNone) {
    title = '选择位置';
    badge = '';
    badgeClass = 'none';
  } else if (isRef) {
    title = '参考位置：' + region.name;
    badge = '参考产区';
    badgeClass = 'ref';
  } else {
    title = displayName;
    if (effSource === 'plot') {
      badge = '当前地块位置';
      badgeClass = 'plot';
      positionLabel = '当前地块位置';
    } else if (effSource === 'gps') {
      badge = '当前定位';
      badgeClass = 'gps';
      positionLabel = '当前定位';
    } else {
      // manual：自定义位置（地图选点/城市搜索）
      badge = '自定义位置';
      badgeClass = 'custom';
      positionLabel = '自定义位置';
    }
  }

  return {
    lat: hasCoord ? lat : null,
    lon: hasCoord ? lon : null,
    coordText: coordText,
    hasCoord: hasCoord,
    city: city,
    address: address,
    regionKey: region.key,
    regionName: rawRegionName || region.name,
    refRegionName: region.name,
    source: effSource,
    isReference: isRef,
    isNone: isNone,
    displayName: displayName,
    title: title,
    badge: badge,
    badgeClass: badgeClass,
    positionLabel: positionLabel,
    locateLabel: !isRef && effSource === 'gps' ? '重新定位' : '使用当前定位',
    followingRegion: region.key,
  };
}

// 天气卡片短地点名：GPS/地图选点/地块用真实城市（如 文峰区/安阳市），仅参考产区才用参考产区短名
const PROVINCE_PREFIX_RE = /^(北京市|天津市|上海市|重庆市|河北省|山西省|辽宁省|吉林省|黑龙江省|江苏省|浙江省|安徽省|福建省|江西省|山东省|河南省|湖北省|湖南省|广东省|海南省|四川省|贵州省|云南省|陕西省|甘肃省|青海省|内蒙古自治区|广西壮族自治区|西藏自治区|宁夏回族自治区|新疆维吾尔自治区)/;
function weatherPlaceName(view, region) {
  const refShort = region.short || region.name;
  if (view.isReference) return refShort;
  if (view.city) return view.city;
  const addr = String(view.address || '').replace(PROVINCE_PREFIX_RE, '');
  const m = /([\u4e00-\u9fa5]{2,6}?(?:市|自治州|地区|盟))/.exec(addr);
  if (m) return m[1];
  if (view.regionName && view.regionName !== region.name) return view.regionName;
  return view.displayName || '当前位置';
}

// 把统一地点合并到天气 location（天气以 location 为准，不再被旧地块坐标覆盖）
function decorateLocation(base, location, fallbackRegionKey) {
  const view = normalizeLocationView(
    location || (base && base.location && base.location.regionKey ? base.location : null),
    fallbackRegionKey
  );
  const rg = config.getRegion(view.regionKey || fallbackRegionKey || config.DEFAULT_REGION);
  return Object.assign({}, base.location || {}, {
    plotName: '',
    plotAddress: '',
    fromPlot: view.source === 'plot' && view.hasCoord,
    fromCoord: view.hasCoord,
    hasCoord: view.hasCoord,
    // 旧实现保留了 weather.location.name（可能来自最近参考苹果县，如「吉县」）；
    // 天气卡片右侧地点必须与统一位置一致，不能把参考苹果县当用户所在地。
    name: weatherPlaceName(view, rg),
    positionLabel: view.positionLabel,
    coordText: view.coordText || (base.location && base.location.coordText) || '',
    regionKey: view.regionKey,
    regionName: view.displayName,
    refRegionName: view.refRegionName,
    source: view.source,
    isNone: view.isNone,
    city: view.city,
    address: view.address,
    badge: view.badge,
    line: view.displayName,
  });
}

// 当前活动地块视图：名称 / 真实位置文案 / 是否就近参考产区（nearest 时不把参考产区当真实地址）
function buildActivePlotView(plot, region) {
  if (!plot || typeof plot !== 'object') return null;
  const refRegion = config.getRegion((region && region.key) || plot.regionKey || config.DEFAULT_REGION);
  const source = plot.regionSource === 'nearest' ? 'nearest' : plot.regionSource === 'manual' ? 'manual' : 'ref';
  const isNearest = source === 'nearest';
  const addressText = plotAddressText(plot);
  return {
    id: plot.id || '',
    name: plot.name || '未命名地块',
    address: addressText,
    addressText: addressText,
    regionName: String(plot.regionName || ''),
    regionSource: source,
    isNearest: isNearest,
    badge: isNearest ? '就近参考产区' : '',
    referenceRegionKey: refRegion.key,
    referenceRegionName: refRegion.name,
    locationText: addressText || refRegion.name,
  };
}

function buildWeatherBase(weather) {
  if (!weather || !weather.daily || !weather.daily.length) return null;
  const now = weather.now || {};
  const today = weather.daily[0];
  const meta = iconMeta(now.icon || today.icon);
  const source = buildSourceView(weather);
  const location = weather.location || {};
  const lat = numberOr(location.lat, null);
  const lon = numberOr(location.lon, null);
  return {
    regionKey: weather.regionKey || '',
    regionName: weather.regionName || '',
    updatedAt: weather.updatedAt || '',
    updatedText: weather.updatedAt ? '更新于 ' + weather.updatedAt : '',
    source: weather.source || '',
    sourceLabel: source.sourceLabel,
    isReal: source.isReal,
    sourceLine: source.sourceLine,
    reasonLine: source.reasonLine,
    integration: source.integration,
    location: {
      name: location.name || weather.regionName || '',
      city: location.city || '',
      lat: lat === null ? null : lat,
      lon: lon === null ? null : lon,
      coordText: coordTextOf(lat, lon),
      hasCoord: lat !== null && lon !== null,
      plotName: '',
      plotAddress: '',
      positionLabel: '',
      line: coordTextOf(lat, lon),
      fromPlot: false,
    },
    now: {
      temp: numberOr(now.temp, '--'),
      feelsLike: numberOr(now.feelsLike, '--'),
      text: now.text || today.text || '',
      icon: now.icon || today.icon || '',
      humidity: numberOr(now.humidity, '--'),
      precip: numberOr(now.precip, 0),
      precipText: numberOr(now.precip, 0).toFixed(1) + ' mm',
      pressure: numberOr(now.pressure, '--'),
      pressureText: numberOr(now.pressure, null) === null ? '--' : now.pressure + ' hPa',
      vis: numberOr(now.vis, '--'),
      visText: numberOr(now.vis, null) === null ? '--' : now.vis + ' km',
      windDir: now.windDir || today.windDir || '',
      windLevel: numberOr(now.windLevel, today.windLevel || '--'),
      windSpeed: numberOr(now.windSpeed, '--'),
      windSpeedText: numberOr(now.windSpeed, null) === null ? '' : now.windSpeed + ' km/h',
      pm25: numberOr(now.pm25, '--'),
      obsTime: now.obsTime || '',
    },
    details: buildNowDetails(now),
    astro: buildAstroView(weather.astronomy, today),
    minutely: buildMinutelyView(weather.minutely),
    glyph: meta.glyph,
    glyphBg: meta.bg,
    glyphColor: meta.color,
    tempMax: numberOr(today.tempMax, '--'),
    tempMin: numberOr(today.tempMin, '--'),
    days: weather.daily.map((d, i) => {
      const m = iconMeta(d.icon);
      const rainProb = numberOr(d.rainProb, 0);
      const rainMm = numberOr(d.rainMm, 0);
      return {
        date: d.date || '',
        label: i === 0 ? '今天' : d.dateLabel || fmt.md(d.date),
        weekday: d.weekday || '',
        text: d.text || '',
        glyph: m.glyph,
        glyphBg: m.bg,
        glyphColor: m.color,
        tempMax: numberOr(d.tempMax, '--'),
        tempMin: numberOr(d.tempMin, '--'),
        rainProb: rainProb,
        rainText: rainProb > 0 ? rainProb + '%' : '0%',
        rainMmText: rainMm > 0 ? rainMm.toFixed(1) + 'mm' : '',
        windText: buildWindText(d),
        sunrise: d.sunrise || '',
        sunset: d.sunset || '',
        uvIndex: numberOr(d.uvIndex, null),
        isToday: i === 0,
      };
    }),
  };
}

function buildAlerts(weather) {
  if (!weather || !weather.alerts || !weather.alerts.length) return [];
  const defaultSource = weather.source === 'qweather' ? '和风天气' : '示例数据';
  return weather.alerts.map((a) => {
    const theme = ALERT_THEME[a.type] || ALERT_THEME.other;
    const source = a.source || defaultSource;
    const pubTime = a.pubTime || '';
    return {
      type: a.type || 'other',
      name: theme.name,
      title: a.title || theme.name + '提醒',
      level: a.level || '提示',
      date: a.date || '',
      window: a.window || '',
      detail: a.detail || '',
      accent: theme.accent,
      bg: theme.bg,
      source: source,
      pubTime: pubTime,
      pubLine: pubTime ? source + ' · ' + pubTime + ' 发布' : source,
    };
  });
}

function buildRisk(weather) {
  const risk = weatherSvc.getRiskWindow(weather || null, 3);
  const rain = risk.rain || '';
  const frost = risk.frost || '';
  const wind = risk.wind || '';
  const items = [];
  if (frost) items.push({ type: 'frost', label: '霜冻', value: frost, pill: 'pill--frost' });
  if (rain) items.push({ type: 'rain', label: '降雨', value: rain, pill: 'pill--blue' });
  if (wind) items.push({ type: 'wind', label: '大风', value: wind, pill: 'pill--orange' });
  return {
    rain: rain,
    frost: frost,
    wind: wind,
    items: items,
    has: items.length > 0,
    text: frost ? '霜冻 ' + frost : rain ? '降雨 ' + rain : wind ? '大风 ' + wind : '未来 3 天无霜冻 / 强降雨',
  };
}

// ---------------- 决策（仅采摘 / 天气维度；行情统一在行情 tab 展示） ----------------
function pickWindowText(advice) {
  const hint = advice.frostDate || advice.rainDate || '';
  switch (advice.code) {
    case 'harvest_urgent':
      return '24 小时内抢收' + (hint ? '（' + hint + ' 前）' : '');
    case 'harvest_before_rain':
      return '雨前抢收' + (hint ? '（' + hint + ' 前）' : '');
    case 'harvest_now':
      return '3 天内分批采第一批';
    case 'trial':
      return advice.daysToPick > 0 ? '约 ' + advice.daysToPick + ' 天后开摘，可先试采' : '现在可试采着色果';
    default:
      return advice.daysToPick > 0 ? '约 ' + advice.daysToPick + ' 天后复检再定' : '暂缓采摘，尽快复检';
  }
}

function buildRecordDecision(record, weather, plot) {
  const advice = decision.buildDetectionAdvice(record, {
    weather: weather || null,
    market: null,
    plot: plot || null,
    engine: record.engine || 'cloud',
  });
  const level = LEVEL_META[advice.level] || LEVEL_META.unknown;
  const risk = buildRisk(weather);
  const counts = record.counts || { unripe: 0, mature: 0, overripe: 0 };
  const total = numberOr(record.total, (counts.unripe || 0) + (counts.mature || 0) + (counts.overripe || 0));
  const safeTotal = total || 0;
  const chips = [
    { label: '适熟', value: fmt.percent(advice.suitableRatio) },
    { label: '天气', value: risk.has ? risk.text : '3 天无极端天气' },
  ];
  const plotName = record.plotName || (plot && plot.name) || '未选地块';
  return {
    hasRecord: true,
    level: advice.level,
    levelLabel: level.label,
    levelPill: level.pill,
    title: advice.title,
    summary: advice.summary,
    recordLine: plotName + ' · ' + recordDateText(record) + ' 识别 · ' + safeTotal + ' 个果',
    riskLine: advice.level === 'urgent' && advice.risks && advice.risks.length ? advice.risks[0] : '',
    pickWindow: pickWindowText(advice),
    counts: counts,
    total: safeTotal,
    chips: chips,
    confidenceText: advice.confidence ? fmt.percent(advice.confidence, 0) : '',
    daysToPick: advice.daysToPick,
  };
}

function buildEmptyDecision(weather, hasPlots) {
  const risk = buildRisk(weather);
  const today = weather && weather.daily && weather.daily.length ? weather.daily[0] : null;
  const todayText = today
    ? '今天' + today.text + ' ' + today.tempMax + '°/' + today.tempMin + '°'
    : '天气数据加载中';
  const weatherLine = risk.has ? risk.text : '未来 3 天无极端天气';
  const noPlot = !hasPlots;
  const summary = noPlot
    ? todayText + '，' + weatherLine + '。还没有地块和识别记录：先添加果园位置，再拍一张果树照片，Appily 会结合天气给出采摘建议。'
    : todayText + '，' + weatherLine + '。拍一张果树照片，就能结合天气给出本地块的采摘建议。';
  return {
    hasRecord: false,
    emptyKind: noPlot ? 'no-plot' : 'no-record',
    level: 'unknown',
    levelLabel: noPlot ? '待建地块' : '待识别',
    levelPill: 'pill--line',
    title: noPlot ? '先建地块，再拍照识别' : '先拍一张照片，判断能不能摘',
    summary: summary,
    recordLine: '',
    riskLine: '',
    pickWindow: risk.frost
      ? '白天正常作业，霜冻前优先采成熟果'
      : risk.rain
      ? '雨前完成采摘，雨后及时排水'
      : '按成熟度节奏安排，暂无天气窗口限制',
    counts: { unripe: 0, mature: 0, overripe: 0 },
    total: 0,
    chips: [
      { label: '识别', value: noPlot ? '暂无地块与记录' : '暂无记录' },
      { label: '天气', value: risk.has ? risk.text : '3 天无极端天气' },
    ],
    confidenceText: '',
    daysToPick: null,
  };
}

// ---------------- 行情 ----------------
function buildPriceView(market) {
  if (!market || !market.current) return null;
  const dir = marketSvc.trendOf(market.changePct);
  const chart = marketSvc.getChartData(market);
  const summary = market.summary || {};
  const current = numberOr(market.current, 0);
  const changeAmount = numberOr(market.changeAmount, 0);
  const momPct = numberOr(summary.momPct, 0);
  return {
    regionKey: market.regionKey || '',
    regionName: market.regionName || '',
    varietyKey: market.varietyKey || '',
    varietyName: market.varietyName || '',
    marketName: market.marketName || '',
    unit: market.unit || '元/斤',
    currentText: fmt.money(current),
    changePillText: fmt.signedPct(market.changePct),
    changeLine: '较昨日 ' + (changeAmount >= 0 ? '+' : '') + fmt.money(changeAmount) + ' 元/斤',
    dirClass: dir === 'up' ? 'is-up' : dir === 'down' ? 'is-down' : 'is-flat',
    trendText: marketSvc.getTrendText(market),
    updatedAt: market.updatedAt || '',
    source: market.source || '',
    chart: { history: chart.history, forecast: chart.forecast, labels: chart.labels },
    forecastRows: (market.forecast || []).map((f) => {
      const price = numberOr(f.price, current);
      const diffPct = current ? ((price - current) / current) * 100 : 0;
      return {
        date: f.date || '',
        priceText: fmt.money(price),
        diffText: fmt.signedPct(diffPct),
        diffClass: diffPct > 0.05 ? 'is-up' : diffPct < -0.05 ? 'is-down' : 'is-flat',
      };
    }),
    summary: {
      weekAvgText: fmt.money(numberOr(summary.weekAvg, current)),
      weekHighText: fmt.money(numberOr(summary.weekHigh, current)),
      weekLowText: fmt.money(numberOr(summary.weekLow, current)),
      momText: fmt.signedPct(momPct),
      momClass: momPct >= 0 ? 'is-up' : 'is-down',
    },
    markets: (market.markets || []).map((m) => {
      const price = numberOr(m.price, current);
      const diff = price - current;
      const flat = Math.abs(diff) < 0.005;
      return {
        name: m.name || '',
        tag: m.tag || '',
        priceText: fmt.money(price),
        diffText: flat ? '基准价' : (diff > 0 ? '+' : '') + fmt.money(diff),
        diffClass: flat ? 'is-flat' : diff > 0 ? 'is-up' : 'is-down',
      };
    }),
  };
}

// ---------------- 地块 ----------------
function buildPlotSummaryView(plots, records, summary) {
  const arr = plots || [];
  const s = summary || {};
  const plotCount = numberOr(s.plotCount, arr.length);
  const areaMu = numberOr(s.areaMu, arr.reduce((sum, p) => sum + numberOr(p.areaMu, 0), 0));
  const treeCount = numberOr(s.treeCount, arr.reduce((sum, p) => sum + numberOr(p.treeCount, 0), 0));
  let avg = normalizeRatio(s.avgSuitable);
  if (avg === null) {
    const values = arr
      .map((p) => {
        const latest = latestRecordOfPlot(records, p.id);
        return latest && latest.ratios ? normalizeRatio(latest.ratios.mature) : null;
      })
      .filter((v) => v !== null);
    avg = values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
  }
  return {
    countText: String(Math.round(plotCount)),
    areaText: fmt.round(areaMu, 1) + ' 亩',
    treeText: fmt.round(treeCount, 0) + ' 株',
    avgText: avg === null ? '--' : fmt.percent(avg, 0),
  };
}

// 地块位置文案（真实位置优先）：address > 城市/区县 > 真实 regionName > 坐标
// regionSource='nearest' 时若 regionName 仍是参考产区名，不把它当作真实地址展示
function plotAddressText(plot) {
  if (!plot) return '';
  const address = String(plot.address || '').trim();
  if (address) return address;
  const city = [String(plot.city || '').trim(), String(plot.district || '').trim()].filter(Boolean).join('');
  if (city) return city;
  const refName = config.getRegion(plot.regionKey || config.DEFAULT_REGION).name;
  const regionName = String(plot.regionName || '').trim();
  const realRegion = regionName && !(plot.regionSource === 'nearest' && regionName === refName) ? regionName : '';
  if (realRegion) return realRegion;
  const text = coordTextOf(plot.lat, plot.lon);
  return text ? '坐标 ' + text : '';
}

// 当前地块视图列表（地块概览）
function buildPlotsView(plots, records, plotSummary) {
  const list = (plots || []).map((plot) => {
    const latest = latestRecordOfPlot(records, plot.id);
    const ratios = latest && latest.ratios ? latest.ratios : null;
    const mature = ratios ? normalizeRatio(ratios.mature) : null;
    const segments = ratios
      ? [
          { value: normalizeRatio(ratios.unripe) || 0, color: '#7FA35C' },
          { value: mature || 0, color: '#C94F45' },
          { value: normalizeRatio(ratios.overripe) || 0, color: '#8C6239' },
        ]
      : [{ value: 1, color: '#E7E3D8' }];
    const addressText = plotAddressText(plot);
    return {
      id: plot.id,
      name: plot.name || '未命名地块',
      varietyName: plot.varietyName || config.getVariety(plot.varietyKey).name,
      regionName: plot.regionName || '',
      areaText: fmt.round(numberOr(plot.areaMu, 0), 1) + ' 亩',
      addressText: addressText,
      hasAddress: !!addressText,
      matureText: mature === null ? '--' : fmt.percent(mature, 0),
      hasRecord: !!latest,
      latestText: latest
        ? recordDateText(latest) + ' 最近检测 · ' + numberOr(latest.total, 0) + ' 果'
        : '还没有识别记录',
      segments: segments,
    };
  });
  return { list: list, summary: buildPlotSummaryView(plots, records, plotSummary) };
}

// ---------------- 页面组装 ----------------
function regionNames() {
  return config.REGIONS.map((r) => r.name);
}

function varietyNames() {
  return config.VARIETIES.map((v) => v.name);
}

/**
 * 首页 viewModel（天气 + 识别决策 + 物候提示 + 地块 + 快捷入口；不含行情）
 * 地点/天气统一以 location.getCurrent() 为准（不传 location 时按 regionKey 参考产区兜底）。
 * @param {Object} input { regionKey, weather, records, plots, plotSummary, activePlot, location, now }
 */
function buildHomeVM(input) {
  const o = input || {};
  const rawLocation =
    o.location && typeof o.location === 'object'
      ? o.location
      : { regionKey: o.regionKey || config.DEFAULT_REGION, source: 'reference' };
  const locationView = normalizeLocationView(rawLocation, o.regionKey);
  const region = config.getRegion(locationView.regionKey);
  const weather = o.weather || null;
  const records = o.records || [];
  const plots = o.plots || [];
  const activePlot = o.activePlot || null;
  const now = o.now ? new Date(o.now) : new Date();
  const hasPlots = plots.length > 0;

  const regionRecords = records.filter((r) => r && r.regionKey === region.key);
  const latest = latestOf(regionRecords);
  const plot = latest ? plots.filter((p) => p.id === latest.plotId)[0] || null : null;
  const decisionVM = latest
    ? buildRecordDecision(latest, weather, plot)
    : buildEmptyDecision(weather, hasPlots);
  const alerts = buildAlerts(weather);
  const weatherVM = buildWeatherBase(weather);
  // 天气位置以统一地点为准（有坐标显示真实地址；参考产区标注「按参考产区」）
  if (weatherVM) weatherVM.location = decorateLocation(weatherVM, rawLocation, o.regionKey);
  // 当前地块标签（仅名称/地址，不再覆盖天气定位）
  const activePlotVM = buildActivePlotView(activePlot, region);

  // 今日提示：优先当前地块（且与当前参考产区一致）的记录，否则当前参考产区最新记录
  const tipPlot = activePlot && activePlot.regionKey === region.key ? activePlot : plot;
  const tipRecords = tipPlot ? records.filter((r) => r && r.plotId === tipPlot.id) : regionRecords;
  const tipRecord = latestOf(tipRecords) || latest;
  let dailyTip = null;
  try {
    // 首页不再展示行情：dailyTip 不传 market，避免出现行情条目与行情标签
    dailyTip = decision.buildDailyTip({
      detection: tipRecord,
      weather: weather,
      plot: tipPlot,
      now: now,
    });
  } catch (e) {
    dailyTip = null;
  }

  return {
    region: { key: region.key, name: region.name, short: region.short },
    regionIndex: Math.max(0, config.REGIONS.findIndex((r) => r.key === region.key)),
    regionNames: regionNames(),
    // 只有用户明确选择「参考产区」时才在顶部显示产区短名；GPS/地图选点/地块不显示最近参考县（如吉县）
    presetLabel: locationView.source === 'region' ? '参考产区 ' + region.short : '切换参考产区',
    locationView: locationView,
    dateLine: fmt.md(now) + ' ' + fmt.weekdayCN(now),
    alertCount: alerts.length,
    hasPlots: hasPlots,
    hasRecords: records.length > 0,
    activePlot: activePlotVM,
    weather: weatherVM,
    alerts: alerts,
    dailyTip: dailyTip,
    decision: decisionVM,
    plots: buildPlotsView(plots, records, o.plotSummary),
    quickLinks: QUICK_LINKS,
    footer: {
      weatherSource: weatherVM ? weatherVM.sourceLine : '示例天气数据',
      weatherReason: weatherVM ? weatherVM.reasonLine : '',
    },
  };
}

/**
 * 行情页 viewModel（纯行情：价格主卡 / 走势 / 周统计 / 预测列表 / 周边市场）
 * 地区选择首项统一「我的位置（就近参考）」，数据按统一地点 location 的参考产区；
 * 其余 18 产区仅浏览（不改 location）；切回「我的位置」按 location。
 * @param {Object} input { regionKey, varietyKey, market, location, regionMode: 'location'|'region' }
 */
function buildMarketVM(input) {
  const o = input || {};
  const rawLocation =
    o.location && typeof o.location === 'object'
      ? o.location
      : { regionKey: o.regionKey || config.DEFAULT_REGION, source: 'reference' };
  const locationView = normalizeLocationView(rawLocation, o.regionKey);
  const locMode = o.regionMode !== 'region';
  const regionKey = locMode ? locationView.regionKey : o.regionKey || locationView.regionKey;
  const varietyKey = o.varietyKey || config.DEFAULT_VARIETY;
  const region = config.getRegion(regionKey);
  const market = o.market || null;
  const locationLabel = locationView.displayName;

  const regionOptions = [
    {
      key: LOCATION_OPTION_KEY,
      kind: 'location',
      label: LOCATION_OPTION_LABEL,
      name: LOCATION_OPTION_LABEL,
      sub: locationLabel,
    },
  ];
  config.REGIONS.forEach((r) => {
    regionOptions.push({ key: r.key, kind: 'region', label: r.name, name: r.name, sub: '' });
  });
  const regionIndex = locMode
    ? 0
    : Math.max(0, 1 + config.REGIONS.findIndex((r) => r.key === region.key));

  return {
    region: { key: region.key, name: region.name, short: region.short },
    regionIndex: regionIndex,
    regionNames: regionOptions.map((x) => x.label),
    regionOptions: regionOptions,
    regionMode: locMode ? 'location' : 'region',
    regionTitle: locMode ? LOCATION_OPTION_LABEL : region.name,
    locationView: locationView,
    locationLabel: locationLabel,
    referenceBadge: locMode ? '就近参考价' : '',
    referenceHint: locMode
      ? locationView.isReference
        ? '当前按参考产区 ' + region.name + ' 的行情展示，价格仅供参考'
        : '我的位置（' + locationLabel + '）按就近参考产区 ' + region.name + ' 的行情估算，价格仅供参考'
      : '',
    varietyName: config.getVariety(varietyKey).name,
    varietyIndex: Math.max(0, config.VARIETIES.findIndex((v) => v.key === varietyKey)),
    varietyNames: varietyNames(),
    price: buildPriceView(market),
    footer: {
      priceSource: (market && market.source) || '示例行情数据',
    },
  };
}

module.exports = {
  buildHomeVM,
  buildMarketVM,
  normalizeLocationView,
  // 单元测试 / 复用
  _internal: {
    buildWeatherBase,
    buildAlerts,
    buildRisk,
    buildNowDetails,
    buildMinutelyView,
    buildAstroView,
    buildSourceView,
    normalizeLocationView,
    decorateLocation,
    buildActivePlotView,
    plotAddressText,
    buildPriceView,
    buildPlotsView,
    buildPlotSummaryView,
    buildRecordDecision,
    buildEmptyDecision,
    normalizeRatio,
    latestOf,
    ICON_META,
    ALERT_THEME,
    QUICK_LINKS,
    LOCATION_OPTION_KEY,
    LOCATION_OPTION_LABEL,
  },
};
