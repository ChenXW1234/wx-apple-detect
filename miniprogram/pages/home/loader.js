// pages/home/loader.js — 首页 / 行情页取数层：优先 services，缺失或异常时回退本地存储。
// 说明：services/plots.js 由 mp-geo 维护（getActive 可能尚未就绪），本页对其做容错：
// 先试 services.plots.getActive()，失败/缺失时直接读 storage 的 gs:plots + gs:settings.activePlotId。
const config = require('../../config/index');
const storage = require('../../utils/storage');
const weatherSvc = require('../../services/weather');
const marketSvc = require('../../services/market');

const PREF_REGION = 'prefRegion';
const PREF_VARIETY = 'prefVariety';

function loadPlotsService() {
  try {
    return require('../../services/plots');
  } catch (e) {
    return null;
  }
}

function loadRecordsService() {
  try {
    return require('../../services/records');
  } catch (e) {
    return null;
  }
}

function sortByTimeDesc(list) {
  return list.slice().sort((a, b) => Number(b && b.createdAtTs) - Number(a && a.createdAtTs) || 0);
}

function isValidRegionKey(key) {
  return !!key && config.REGIONS.some((r) => r.key === key);
}

function isValidVarietyKey(key) {
  return !!key && config.VARIETIES.some((v) => v.key === key);
}

/** 本机设置（昵称 / 参考产区 / 当前地块等）；异常时返回空对象 */
function loadSettings() {
  const raw = storage.get('settings', {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

/**
 * 参考产区（无活动地块或地块无坐标时使用）：settings.regionKey → 上次选择 prefRegion → 默认产区。
 * 新用户无地块时按账号/设置里的参考产区展示天气。
 */
function loadReferenceRegionKey() {
  const settings = loadSettings();
  if (isValidRegionKey(settings.regionKey)) return settings.regionKey;
  const pref = storage.get(PREF_REGION, '');
  if (isValidRegionKey(pref)) return pref;
  return config.DEFAULT_REGION;
}

function loadPrefs() {
  const settings = loadSettings();
  const prefRegion = storage.get(PREF_REGION, '');
  const prefVariety = storage.get(PREF_VARIETY, '');
  return {
    regionKey: isValidRegionKey(prefRegion)
      ? prefRegion
      : isValidRegionKey(settings.regionKey)
      ? settings.regionKey
      : config.DEFAULT_REGION,
    varietyKey: isValidVarietyKey(prefVariety)
      ? prefVariety
      : isValidVarietyKey(settings.varietyKey)
      ? settings.varietyKey
      : config.DEFAULT_VARIETY,
  };
}

function savePrefs(patch) {
  const p = patch || {};
  if (isValidRegionKey(p.regionKey)) storage.set(PREF_REGION, p.regionKey);
  if (isValidVarietyKey(p.varietyKey)) storage.set(PREF_VARIETY, p.varietyKey);
}

// 地块列表：services.plots.list() -> storage 'plots'
function loadPlots() {
  const svc = loadPlotsService();
  if (svc && typeof svc.list === 'function') {
    try {
      const list = svc.list();
      if (Array.isArray(list) && list.length) return list;
    } catch (e) {
      /* 服务异常时回退存储 */
    }
  }
  const raw = storage.get('plots', []);
  return Array.isArray(raw) ? raw : [];
}

/**
 * 当前地块（天气查询中心）：prefer services.plots.getActive()，异常时读 storage 兜底。
 * @returns {Object|null}
 */
function loadActivePlot() {
  const svc = loadPlotsService();
  if (svc && typeof svc.getActive === 'function') {
    try {
      const plot = svc.getActive();
      if (plot && plot.id) return plot;
    } catch (e) {
      /* getActive 未就绪/异常时回退存储 */
    }
  }
  try {
    const list = storage.get('plots', []);
    if (!Array.isArray(list) || !list.length) return null;
    const settings = loadSettings();
    const activeId = settings.activePlotId || '';
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === activeId) return list[i];
    }
    // 活动地块 id 缺失/失效时回退到最近更新的地块（与 services.plots.getActive 规则一致）
    const sorted = list.slice().sort((a, b) => String((b && b.updatedAt) || '').localeCompare(String((a && a.updatedAt) || '')));
    return sorted[0] || null;
  } catch (e) {
    return null;
  }
}

function coordOf(value) {
  const n = Number(value);
  return isFinite(n) ? n : undefined;
}

/**
 * 组装天气查询参数：有地块坐标用坐标；否则只传 regionKey（天气服务用地区中心坐标兜底）。
 * @param {string} regionKey
 * @param {Object|null} activePlot
 * @returns {{regionKey:string, lat?:number, lon?:number, city?:string, days:number}}
 */
function buildWeatherQuery(regionKey, activePlot) {
  const plot = activePlot || null;
  const region = config.getRegion((plot && plot.regionKey) || regionKey || config.DEFAULT_REGION);
  const query = {
    regionKey: region.key,
    days: (config.WEATHER && config.WEATHER.days) || 7,
  };
  const lat = plot ? coordOf(plot.lat) : undefined;
  const lon = plot ? coordOf(plot.lon) : undefined;
  const hasCoord = lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  if (hasCoord) {
    query.lat = lat;
    query.lon = lon;
  }
  const city = (plot && (plot.city || plot.district)) || region.city || '';
  if (city) query.city = city;
  return query;
}

// 识别记录：services.records.list() -> storage 'records'（按时间倒序）
function loadRecords() {
  const svc = loadRecordsService();
  if (svc && typeof svc.list === 'function') {
    try {
      const list = svc.list();
      if (Array.isArray(list) && list.length) return sortByTimeDesc(list);
    } catch (e) {
      /* 服务异常时回退存储 */
    }
  }
  const raw = storage.get('records', []);
  return Array.isArray(raw) ? sortByTimeDesc(raw) : [];
}

// 地块汇总：services.plots.summary()（缺失时由 viewmodel 用地块 + 记录兜底计算）
function loadPlotsSummary() {
  const svc = loadPlotsService();
  if (svc && typeof svc.summary === 'function') {
    try {
      const summary = svc.summary();
      if (summary && typeof summary === 'object') return summary;
    } catch (e) {
      /* 回退计算 */
    }
  }
  return null;
}

/**
 * 天气：当前地块坐标优先，后端失败自动降级示例数据（services/weather.js 内部处理，不会 reject）
 * @param {string} regionKey 地区（无地块坐标时用其中心坐标）
 * @param {Object} [options] { activePlot, force }
 */
function loadWeather(regionKey, options) {
  const o = options || {};
  const activePlot = o.activePlot !== undefined ? o.activePlot : loadActivePlot();
  const query = buildWeatherQuery(regionKey, activePlot);
  if (o.force) weatherSvc.clearCache();
  return Promise.resolve()
    .then(() => weatherSvc.getForecast(Object.assign({}, query, { force: !!o.force })))
    .catch(() => null);
}

/** 下拉刷新：清空 10 分钟缓存后强制重新取数 */
function clearWeatherCache() {
  weatherSvc.clearCache();
}

function loadMarket(regionKey, varietyKey) {
  return Promise.resolve()
    .then(() =>
      marketSvc.getPrice(regionKey || config.DEFAULT_REGION, varietyKey || config.DEFAULT_VARIETY)
    )
    .catch(() => null);
}

/* ---------------- 统一地点（services/location.js，由 mp-geo 维护；缺失时本地降级） ---------------- */
// 测试/降级接缝：可用 __setLocationService(mock) 注入；正常运行时使用 services/location。
let locationOverride = null;

function loadLocationService() {
  if (locationOverride) return locationOverride;
  try {
    return require('../../services/location');
  } catch (e) {
    return null;
  }
}

function __setLocationService(mock) {
  locationOverride = mock || null;
}

/** 规范化地点对象：恒有 regionKey（none/region 回退 settings.regionKey 参考产区）/ regionName / hasCoord / source */
function normalizeLocation(raw) {
  const l = raw && typeof raw === 'object' ? raw : {};
  const lat = coordOf(l.lat);
  const lon = coordOf(l.lon);
  const coordOk = lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  let source = String(l.source || '');
  if (source === 'reference') source = 'region'; // 兼容旧值
  if (['gps', 'manual', 'region', 'plot', 'none'].indexOf(source) < 0) {
    source = coordOk ? 'manual' : 'none';
  }
  if (!coordOk && source !== 'none' && source !== 'region') source = 'none';
  const refKey = isValidRegionKey(l.regionKey) ? l.regionKey : loadReferenceRegionKey();
  const region = config.getRegion(refKey);
  const regionName = String(l.regionName || '').trim();
  const address = String(l.address || '').trim();
  const city = String(l.city || '').trim();
  // none / region(预设产区) 没有用户真实坐标；gps / manual(自定义位置) / plot 有坐标
  const hasCoord = coordOk && !(source === 'none' || source === 'region');
  let effSource = source;
  // 兼容旧版 useRegion（旧语义 manual=参考产区中心）：manual + 无地址 + regionName 仍是参考产区名 → 当预设参考产区
  // 新语义 manual 是真实自定义位置（chooseLocation），regionName 为所选地点名/地址，不受影响
  if (source === 'manual' && coordOk && !address && (!regionName || regionName === region.name)) {
    effSource = 'region';
  }
  return {
    lat: hasCoord ? lat : null,
    lon: hasCoord ? lon : null,
    hasCoord: hasCoord,
    city: city,
    address: address,
    regionKey: refKey,
    regionName: effSource === 'region' || effSource === 'none' ? region.name : regionName || region.name,
    source: effSource,
    updatedAt: l.updatedAt || '',
  };
}

/** 统一地点：services/location.getCurrent() → gs:location → 参考产区（settings.regionKey） */
function loadCurrentLocation() {
  const svc = loadLocationService();
  if (svc && typeof svc.getCurrent === 'function') {
    try {
      const loc = svc.getCurrent();
      if (loc && typeof loc === 'object') return normalizeLocation(loc);
    } catch (e) {
      /* 服务异常时回退 */
    }
  }
  const raw = storage.get('location', null);
  if (raw && typeof raw === 'object') return normalizeLocation(raw);
  const region = config.getRegion(loadReferenceRegionKey());
  return normalizeLocation({ regionKey: region.key, regionName: region.name, source: 'reference' });
}

function locationReasonText(reason) {
  const r = String(reason || '');
  if (!r) return '';
  if (/already|prompted|session|skip/i.test(r)) return '';
  if (/deny|denied|auth|permission|拒绝|权限/i.test(r)) return '未授权位置信息，继续按当前地点展示';
  if (/timeout|超时/i.test(r)) return '定位超时，继续按当前地点展示';
  if (/unavailable|unsupported|not.?ready|不支持|未就绪/i.test(r)) return '定位服务未就绪';
  if (/fail|error|network|失败/i.test(r)) return '定位失败，继续按当前地点展示';
  return '未获取到定位，继续按当前地点展示';
}

/**
 * 进入程序授权提示 / 重新定位（location 内部每会话仅提示一次；force 强制重新定位）
 * @param {Object} [options] { force }
 * @returns {Promise<{allowed:boolean, location:Object, reason:string, message:string}>} 永不 reject
 */
function ensureLocationPrompt(options) {
  const o = options || {};
  const svc = loadLocationService();
  if (!svc || typeof svc.ensurePrompt !== 'function') {
    return Promise.resolve({
      allowed: false,
      location: loadCurrentLocation(),
      reason: 'unavailable',
      message: locationReasonText('unavailable'),
    });
  }
  let call;
  try {
    call = svc.ensurePrompt(o.force ? { force: true } : {});
  } catch (e) {
    return Promise.resolve({
      allowed: false,
      location: loadCurrentLocation(),
      reason: 'error',
      message: locationReasonText('error'),
    });
  }
  return Promise.resolve(call)
    .then((res) => {
      const r = res && typeof res === 'object' ? res : {};
      const allowed = !!r.allowed;
      const reason = String(r.reason || '');
      let location = loadCurrentLocation();
      if (r.location && typeof r.location === 'object') location = normalizeLocation(r.location);
      return { allowed: allowed, location: location, reason: reason, message: locationReasonText(reason) };
    })
    .catch(() => ({
      allowed: false,
      location: loadCurrentLocation(),
      reason: 'error',
      message: locationReasonText('error'),
    }));
}

/**
 * 选择参考产区 → 全站同步（location.useRegion；服务缺失时本地写 gs:location + settings.regionKey）
 * @returns {Object} 规范化后的地点
 */
function useRegion(regionKey) {
  const key = isValidRegionKey(regionKey) ? regionKey : loadReferenceRegionKey();
  const region = config.getRegion(key);
  const svc = loadLocationService();
  if (svc && typeof svc.useRegion === 'function') {
    try {
      const res = svc.useRegion(key);
      if (res && typeof res === 'object') return normalizeLocation(res);
      if (typeof svc.getCurrent === 'function') {
        const cur = svc.getCurrent();
        if (cur && typeof cur === 'object') return normalizeLocation(cur);
      }
    } catch (e) {
      /* 回退本地写入 */
    }
  }
  const settings = loadSettings();
  if (settings.regionKey !== key) {
    settings.regionKey = key;
    storage.set('settings', settings);
  }
  storage.set('location', {
    lat: null,
    lon: null,
    city: '',
    address: '',
    regionKey: key,
    regionName: region.name,
    source: 'manual',
    updatedAt: '',
  });
  return normalizeLocation({ regionKey: key, regionName: region.name, source: 'manual' });
}

/** 按统一地点组装天气查询参数：有坐标用真实坐标；无坐标用参考产区中心 */
function buildWeatherQueryForLocation(location) {
  const loc = normalizeLocation(location);
  const region = config.getRegion(loc.regionKey);
  const query = {
    regionKey: region.key,
    days: (config.WEATHER && config.WEATHER.days) || 7,
  };
  if (loc.hasCoord) {
    query.lat = loc.lat;
    query.lon = loc.lon;
  }
  const city = loc.city || region.city || '';
  if (city) query.city = city;
  return query;
}

/** 按统一地点取天气（后端失败自动降级示例；永不 reject） */
function loadWeatherForLocation(location, options) {
  const o = options || {};
  const query = buildWeatherQueryForLocation(location);
  if (o.force) weatherSvc.clearCache();
  return Promise.resolve()
    .then(() => weatherSvc.getForecast(Object.assign({}, query, { force: !!o.force })))
    .catch(() => null);
}

module.exports = {
  loadPrefs,
  savePrefs,
  loadSettings,
  loadReferenceRegionKey,
  isValidRegionKey,
  isValidVarietyKey,
  loadPlots,
  loadActivePlot,
  buildWeatherQuery,
  loadRecords,
  loadPlotsSummary,
  loadWeather,
  clearWeatherCache,
  loadMarket,
  // 统一地点
  __setLocationService,
  normalizeLocation,
  loadCurrentLocation,
  ensureLocationPrompt,
  useRegion,
  buildWeatherQueryForLocation,
  loadWeatherForLocation,
};
