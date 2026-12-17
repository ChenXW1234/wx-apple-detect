// services/weather.js — 天气服务：后端 `/api/weather`（和风天气经本机后端代理）优先，失败降级本地确定性示例数据。
// 契约见 docs/WEATHER_GEO.md §3.1：Weather v2；密钥只在后端 server/.env，小程序内不出现任何 Key。
const config = require('../config/index');
const fixtures = require('../data/weather-fixtures');
const fmt = require('../utils/format');
const api = require('./api');

const WEATHER_CFG = config.WEATHER || {};
const CACHE_TTL = (WEATHER_CFG.refreshMinutes || 10) * 60 * 1000;
const DEFAULT_DAYS = WEATHER_CFG.days || 7;
const BACKEND_PATH = WEATHER_CFG.backendPath || '/api/weather';
const REQUEST_TIMEOUT = 4000;
const ALERT_TYPES = ['frost', 'rain', 'wind', 'snow', 'other'];
const ALERT_COLORS = ['frost', 'rain', 'wind', 'snow', 'other'];

// 同坐标 10 分钟缓存；页面下拉刷新调 clearCache() 强制更新
const cache = Object.create(null);

function clampDays(days) {
  const n = parseInt(days, 10);
  if (!isFinite(n) || n <= 0) return DEFAULT_DAYS;
  return Math.max(1, Math.min(7, n));
}

function numOr(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

function round1(v) {
  return Math.round(Number(v) * 10) / 10;
}

function strOr(v, fallback) {
  return v === undefined || v === null || v === '' ? fallback : String(v);
}

function isValidLat(v) {
  const n = Number(v);
  return isFinite(n) && Math.abs(n) <= 90;
}

function isValidLon(v) {
  const n = Number(v);
  return isFinite(n) && Math.abs(n) <= 180;
}

function iconKey(key) {
  return key && fixtures.TYPES[key] ? key : 'cloudy';
}

/**
 * 解析查询中心：优先入参经纬度（当前地块），缺失时用地区中心坐标。
 * @returns {{regionKey:string, regionName:string, lat:number, lon:number, city:string, name:string, adcode:string, fromCoord:boolean}}
 */
function resolveLocation(input) {
  const o = input || {};
  const region = config.getRegion(o.regionKey || config.DEFAULT_REGION);
  const fromCoord = isValidLat(o.lat) && isValidLon(o.lon);
  return {
    regionKey: region.key,
    regionName: region.name,
    lat: fromCoord ? Number(o.lat) : Number(region.lat),
    lon: fromCoord ? Number(o.lon) : Number(region.lon),
    city: strOr(o.city, region.city || ''),
    name: strOr(o.name, region.district || region.short || region.name),
    adcode: strOr(o.adcode, region.adcode || ''),
    fromCoord: fromCoord,
  };
}

// 兼容旧签名 getForecast(regionKey, baseDate) 与新签名 getForecast({regionKey, lat, lon, city, days})
function normalizeArgs(first, second) {
  if (first && typeof first === 'object' && !(first instanceof Date)) {
    return Object.assign({}, first);
  }
  const opts = { regionKey: first };
  if (second instanceof Date || typeof second === 'string') {
    opts.baseDate = second;
  } else if (second && typeof second === 'object') {
    Object.assign(opts, second);
  }
  return opts;
}

function cacheKey(loc, days) {
  return [Number(loc.lat).toFixed(4), Number(loc.lon).toFixed(4), loc.regionKey, days].join('|');
}

function readCache(key) {
  const hit = cache[key];
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) {
    delete cache[key];
    return null;
  }
  return hit.value;
}

function writeCache(key, value) {
  cache[key] = { at: Date.now(), value: value };
}

function withCached(value, cached) {
  return Object.assign({}, value, {
    integration: Object.assign({}, value.integration || {}, { cached: !!cached }),
  });
}

/** 清空天气缓存（下拉刷新强制更新） */
function clearCache() {
  Object.keys(cache).forEach((k) => delete cache[k]);
}

/** 后端错误 -> 可读原因（用于 UI 展示，不含 Key/敏感信息） */
function reasonOf(err) {
  const e = err || {};
  if (e.code === 'DISABLED') return '后端服务未启用';
  if (e.code === 'NO_WX') return '当前环境不支持网络请求';
  if (e.code === 'NETWORK' || e.code === 'ECONNREFUSED') return '无法连接本机后端服务';
  if (e.code === 404) return '后端天气接口未就绪（404）';
  if (e.message) return String(e.message);
  return '天气服务暂不可用';
}

function normalizeLocation(src, loc) {
  const s = src || {};
  const lat = isValidLat(s.lat) ? Number(s.lat) : loc.lat;
  const lon = isValidLon(s.lon) ? Number(s.lon) : loc.lon;
  return {
    name: strOr(s.name, loc.name),
    lat: lat,
    lon: lon,
    city: strOr(s.city, loc.city),
    adcode: strOr(s.adcode, loc.adcode),
  };
}

function normalizeNow(src, fb) {
  const s = src || {};
  const f = fb || {};
  return {
    temp: numOr(s.temp, numOr(f.temp, 0)),
    feelsLike: numOr(s.feelsLike, numOr(f.feelsLike, numOr(f.temp, 0))),
    text: strOr(s.text, f.text || ''),
    icon: iconKey(s.icon || f.icon),
    humidity: numOr(s.humidity, numOr(f.humidity, 0)),
    precip: round1(numOr(s.precip, numOr(f.precip, 0))),
    pressure: numOr(s.pressure, numOr(f.pressure, 1013)),
    vis: numOr(s.vis, numOr(f.vis, 10)),
    windDir: strOr(s.windDir, f.windDir || ''),
    windLevel: numOr(s.windLevel, numOr(f.windLevel, 0)),
    windSpeed: numOr(s.windSpeed, numOr(f.windSpeed, 0)),
    pm25: numOr(s.pm25, numOr(f.pm25, 0)),
    obsTime: strOr(s.obsTime, f.obsTime || ''),
  };
}

function normalizeDaily(src, fb) {
  const s = src || {};
  const f = fb || {};
  const tempMin = numOr(s.tempMin, numOr(f.tempMin, 0));
  return {
    date: strOr(s.date, f.date || ''),
    weekday: strOr(s.weekday, f.weekday || ''),
    dateLabel: strOr(s.dateLabel, f.dateLabel || ''),
    text: strOr(s.text, f.text || ''),
    icon: iconKey(s.icon || f.icon),
    tempMin: tempMin,
    tempMax: numOr(s.tempMax, numOr(f.tempMax, tempMin + 2)),
    rainProb: numOr(s.rainProb, numOr(f.rainProb, 0)),
    rainMm: round1(numOr(s.rainMm, numOr(f.rainMm, 0))),
    windDir: strOr(s.windDir, f.windDir || ''),
    windLevel: numOr(s.windLevel, numOr(f.windLevel, 0)),
    sunrise: strOr(s.sunrise, f.sunrise || ''),
    sunset: strOr(s.sunset, f.sunset || ''),
    uvIndex: numOr(s.uvIndex, numOr(f.uvIndex, 0)),
    frostRisk: typeof s.frostRisk === 'boolean' ? s.frostRisk : tempMin <= 0,
  };
}

function normalizeHourly(src, fb) {
  const srcList = Array.isArray(src) ? src : [];
  const fbList = Array.isArray(fb) ? fb : [];
  const out = [];
  for (let i = 0; i < 24; i++) {
    const s = srcList[i];
    const f = fbList[i];
    if (!s && !f) break;
    const item = s || {};
    const fallback = f || {};
    out.push({
      time: strOr(item.time, fallback.time || ''),
      dateLabel: strOr(item.dateLabel, fallback.dateLabel || ''),
      temp: numOr(item.temp, numOr(fallback.temp, 0)),
      text: strOr(item.text, fallback.text || ''),
      icon: iconKey(item.icon || fallback.icon),
      rainProb: numOr(item.rainProb, numOr(fallback.rainProb, 0)),
      precip: round1(numOr(item.precip, numOr(fallback.precip, 0))),
      windDir: strOr(item.windDir, fallback.windDir || ''),
      windLevel: numOr(item.windLevel, numOr(fallback.windLevel, 0)),
    });
  }
  return out;
}

function normalizeMinutely(src, fb) {
  const s = src || {};
  const f = fb || {};
  const srcList = Array.isArray(s.precip) ? s.precip : [];
  const fbList = Array.isArray(f.precip) ? f.precip : [];
  const total = srcList.length ? Math.min(srcList.length, 24) : 12;
  const precip = [];
  for (let i = 0; i < total; i++) {
    if (srcList.length > i) precip.push(round1(numOr(srcList[i], 0)));
    else precip.push(round1(numOr(fbList[i], 0)));
  }
  const hasRain =
    typeof s.hasRain === 'boolean' ? s.hasRain : typeof f.hasRain === 'boolean' ? f.hasRain : precip.some((v) => v >= 0.1);
  return {
    summary: strOr(s.summary, f.summary || (hasRain ? '未来 1 小时可能有降水' : '未来 1 小时无降水')),
    updateTime: strOr(s.updateTime, f.updateTime || ''),
    precip: precip,
    hasRain: hasRain,
  };
}

function normalizeAstronomy(src, fb) {
  const s = src || {};
  const f = fb || {};
  return {
    sunrise: strOr(s.sunrise, f.sunrise || ''),
    sunset: strOr(s.sunset, f.sunset || ''),
    moonPhase: strOr(s.moonPhase, f.moonPhase || ''),
    daylightHours: numOr(s.daylightHours, numOr(f.daylightHours, 0)),
  };
}

function normalizeAlerts(src) {
  if (!Array.isArray(src)) return null;
  return src
    .filter((a) => a && (a.title || a.detail))
    .slice(0, 3)
    .map((a) => {
      const type = ALERT_TYPES.indexOf(a.type) >= 0 ? a.type : 'other';
      const color = ALERT_COLORS.indexOf(a.color) >= 0 ? a.color : type;
      return {
        type: type,
        level: strOr(a.level, '提示'),
        title: strOr(a.title, '天气提醒'),
        date: strOr(a.date, ''),
        window: strOr(a.window, ''),
        detail: strOr(a.detail, ''),
        color: color,
        source: strOr(a.source, '和风天气'),
        pubTime: strOr(a.pubTime, ''),
      };
    });
}

function normalizeFixtureAlerts(src) {
  return (Array.isArray(src) ? src : []).map((a) => {
    const item = a || {};
    const type = ALERT_TYPES.indexOf(item.type) >= 0 ? item.type : 'other';
    return {
      type: type,
      level: strOr(item.level, '提示'),
      title: strOr(item.title, '天气提醒'),
      date: strOr(item.date, ''),
      window: strOr(item.window, ''),
      detail: strOr(item.detail, ''),
      color: ALERT_COLORS.indexOf(item.color) >= 0 ? item.color : type,
      source: strOr(item.source, '示例数据'),
      pubTime: strOr(item.pubTime, ''),
    };
  });
}

// 后端成功响应 -> Weather v2（缺失字段用本地示例补齐，保证页面无空白/NaN）
function fromBackend(data, loc, days, anchor) {
  const raw = data || {};
  const fb = fixtures.buildWeather(loc.regionKey, anchor);
  const dailySrc = Array.isArray(raw.daily) && raw.daily.length ? raw.daily : fb.daily;
  const daily = [];
  for (let i = 0; i < days; i++) {
    const fbDay = fb.daily[i] || fb.daily[fb.daily.length - 1];
    daily.push(normalizeDaily(dailySrc[i], fbDay));
  }
  const alerts = normalizeAlerts(raw.alerts);
  return {
    regionKey: loc.regionKey,
    regionName: fb.regionName,
    source: 'qweather',
    sourceLabel: strOr(raw.sourceLabel, '和风天气'),
    updatedAt: strOr(raw.updatedAt, fmt.mdhm(new Date())),
    location: normalizeLocation(raw.location, loc),
    now: normalizeNow(raw.now, fb.now),
    daily: daily,
    hourly: normalizeHourly(raw.hourly, fb.hourly),
    minutely: normalizeMinutely(raw.minutely, fb.minutely),
    astronomy: normalizeAstronomy(raw.astronomy, fb.astronomy),
    alerts: alerts === null ? normalizeFixtureAlerts(fb.alerts) : alerts,
    integration: { backend: true, weather: 'ok', reason: '' },
  };
}

// 本地示例数据（后端不可用 / 未配置 / 返回不完整时的兜底）
function friendlyWeatherReason(reason) {
  const text = String(reason || '');
  if (!text) return '和风天气暂不可用，当前使用示例数据';
  if (/Invalid Host|invalid-host/i.test(text)) return '和风天气 API Host 未授权（需在控制台复制项目专属 API Host）';
  if (/403|forbidden/i.test(text)) return '和风天气 Key/Host 未授权（详见数据来源页）';
  if (/404/i.test(text)) return '和风天气接口不可用（可能未开通或路径不匹配）';
  if (/超时|timeout/i.test(text)) return '和风天气请求超时，当前使用示例数据';
  if (/NETWORK|无法连接|网络/i.test(text)) return '未能连接本机后端服务，当前使用示例数据';
  if (/EMPTY|为空/.test(text)) return '天气服务返回为空，当前使用示例数据';
  return '和风天气暂不可用，当前使用示例数据';
}

function buildFallback(loc, days, anchor, backend, reason, cached) {
  const raw = fixtures.buildWeather(loc.regionKey, anchor);
  return {
    regionKey: raw.regionKey,
    regionName: raw.regionName,
    source: 'fixture',
    sourceLabel: '示例数据',
    updatedAt: raw.updatedAt,
    location: {
      name: loc.name,
      lat: loc.lat,
      lon: loc.lon,
      city: loc.city,
      adcode: loc.adcode,
    },
    now: raw.now,
    daily: raw.daily.slice(0, days),
    hourly: raw.hourly,
    minutely: raw.minutely,
    astronomy: raw.astronomy,
    alerts: normalizeFixtureAlerts(raw.alerts),
    integration: { backend: !!backend, weather: 'unavailable', reason: reason || '', reasonShort: friendlyWeatherReason(reason), cached: !!cached },
  };
}

function buildQuery(loc, days) {
  const parts = ['lon=' + loc.lon, 'lat=' + loc.lat, 'days=' + days];
  if (loc.city) parts.push('city=' + encodeURIComponent(loc.city));
  return BACKEND_PATH + '?' + parts.join('&');
}

function fetchBackend(loc, days) {
  if (!api.isBackendEnabled()) {
    return Promise.reject({ code: 'DISABLED', message: '后端服务未启用' });
  }
  return Promise.resolve()
    .then(() => api.request({ path: buildQuery(loc, days), timeout: REQUEST_TIMEOUT }))
    .then((data) => {
      if (!data) throw { code: 'EMPTY', message: '天气服务返回为空' };
      if (data.ok === false) throw { code: 'UPSTREAM', message: data.reason || '和风天气暂不可用' };
      if (!Array.isArray(data.daily) || !data.daily.length) {
        throw { code: 'BAD_DATA', message: '天气数据不完整' };
      }
      return data;
    });
}

/**
 * 获取天气预报（Weather v2）
 * 新签名：getForecast({ regionKey, lat, lon, city, days, force, baseDate })
 * 旧签名兼容：getForecast(regionKey) / getForecast(regionKey, baseDate)
 * @returns {Promise<Object>} Weather（后端失败时自动降级本地示例数据，不会 reject 到页面）
 */
function getForecast(locationOrRegionKey, optionsOrBaseDate) {
  const opts = normalizeArgs(locationOrRegionKey, optionsOrBaseDate);
  const loc = resolveLocation(opts);
  const days = clampDays(opts.days);
  // 显式 baseDate 用于确定性示例（seed / 单测），不发起网络请求
  const fixtureOnly = !!opts.baseDate;
  const anchor = opts.baseDate ? new Date(opts.baseDate) : new Date();
  const key = cacheKey(loc, days);
  const force = !!opts.force;

  if (!force) {
    const hit = readCache(key);
    if (hit) return Promise.resolve(withCached(hit, true));
  }

  if (fixtureOnly) {
    // 显式基准日的示例数据是确定性的，不写入 10 分钟缓存（避免污染真实查询缓存）
    return Promise.resolve(buildFallback(loc, days, anchor, false, '', false));
  }

  return fetchBackend(loc, days)
    .then((data) => {
      const weather = fromBackend(data, loc, days, anchor);
      writeCache(key, weather);
      return withCached(weather, false);
    })
    .catch((err) => {
      const fallback = buildFallback(loc, days, anchor, api.isBackendEnabled(), reasonOf(err), false);
      writeCache(key, fallback);
      return fallback;
    });
}

/** 首页一句话预警摘要，如「霜冻预警 · 最低气温 -3℃…」 */
function getAlertSummary(weather) {
  if (!weather || !weather.alerts || !weather.alerts.length) {
    return '未来 7 天无极端天气预警';
  }
  const first = weather.alerts[0];
  const count = weather.alerts.length > 1 ? '（共 ' + weather.alerts.length + ' 条）' : '';
  return (first.title || '天气提醒') + count + ' · ' + (first.detail || '');
}

/** 当前天气短句 */
function getNowLine(weather) {
  if (!weather || !weather.now) return '天气加载中';
  const n = weather.now;
  const base = n.text + ' ' + n.temp + '℃ · ' + n.windDir + n.windLevel + '级 · 湿度 ' + n.humidity + '%';
  return n.precip > 0 ? base + ' · 降水 ' + n.precip + 'mm' : base;
}

/** 未来 N 天降雨 / 霜冻窗口（识别结果页使用） */
function getRiskWindow(weather, days) {
  if (!weather || !weather.daily) return { rain: null, frost: null, wind: null };
  const slice = weather.daily.slice(0, days || 3);
  const rain = slice.find((d) => d.rainProb >= 60 || d.rainMm >= 10) || null;
  const frost = slice.find((d) => d.tempMin <= 0) || null;
  const wind = slice.find((d) => d.windLevel >= 6) || null;
  return {
    rain: rain ? rain.dateLabel + ' ' + rain.rainMm + 'mm' : null,
    frost: frost ? frost.dateLabel + ' ' + frost.tempMin + '℃' : null,
    wind: wind ? wind.dateLabel + ' ' + wind.windLevel + '级' : null,
  };
}

/** 7 天温度范围（用于列表温度条） */
function getTempRange(weather) {
  if (!weather || !weather.daily || !weather.daily.length) return { min: 0, max: 20 };
  const mins = weather.daily.map((d) => Number(d.tempMin));
  const maxs = weather.daily.map((d) => Number(d.tempMax));
  return { min: Math.min.apply(null, mins), max: Math.max.apply(null, maxs) };
}

function updatedText(weather) {
  const t = weather && weather.updatedAt ? '更新于 ' + weather.updatedAt : '';
  return t;
}

/** 数据来源一行（供页面/来源页展示，明确区分真实与示例） */
function sourceLine(weather) {
  if (!weather) return '';
  const label = weather.sourceLabel || (weather.source === 'qweather' ? '和风天气' : '示例数据');
  if (weather.source === 'qweather') return label + ' · 经本机后端实时获取';
  const reason = weather.integration && weather.integration.reason ? weather.integration.reason : '';
  return reason ? label + ' · ' + reason : label + ' · 未连接后端';
}

module.exports = {
  getForecast,
  clearCache,
  getAlertSummary,
  getNowLine,
  getRiskWindow,
  getTempRange,
  updatedText,
  sourceLine,
  format: fmt,
};
