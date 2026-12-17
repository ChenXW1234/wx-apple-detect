// services/geo.js — 地理与附近收购点服务
// 顺序：后端 /api/poi、/api/weather/geo（高德地图 / 和风 GeoAPI）→ 失败时返回可读原因（source:'none'）。
// 附近收购点只展示真实高德数据，绝不生成参考市场/模拟点；城市搜索失败可回退内置预设产区（仅作参考）。
// 密钥只保存在后端，本文件不包含任何 Key；后端不可用时不报错，返回空结果 + reason。
const config = require('../config/index');
const poiFixtures = require('../data/poi-fixtures');
const api = require('./api');

const EARTH_RADIUS_M = 6371000;
const POI_TIMEOUT = 6000;
const GEO_TIMEOUT = 5000;

const PROVINCE_FULL = {
  新疆: '新疆维吾尔自治区',
  山东: '山东省',
  陕西: '陕西省',
  甘肃: '甘肃省',
  河北: '河北省',
  山西: '山西省',
};

// 示例收购点模板：距离真实计算（haversine），名称带「示例」不伪造具体报价
const FIXTURE_TEMPLATES = [
  { suffix: '果品批发市场', tag: '批发市场', km: 1.2, angle: 25, area: '果品批发市场北门' },
  { suffix: '苹果收购站', tag: '苹果收购', km: 2.4, angle: 110, area: '果品收购一条街' },
  { suffix: '果树种植合作社', tag: '合作社', km: 3.6, angle: 200, area: '果树种植合作社' },
  { suffix: '苹果交易市场', tag: '果品交易', km: 4.6, angle: 300, area: '农产品交易市场' },
  { suffix: '冷链批发市场', tag: '批发市场', km: 6.8, angle: 45, area: '冷链物流园' },
  { suffix: '乡镇果品收购点', tag: '苹果收购', km: 8.4, angle: 160, area: '乡镇果品收购点' },
];

const TAG_RULES = [
  { tag: '批发市场', re: /批发|市场|交易中心|农贸/ },
  { tag: '苹果收购', re: /收购|购销|果行|果品站|代收/ },
  { tag: '果品交易', re: /交易|电商|物流|仓储/ },
  { tag: '合作社', re: /合作社|联合社|协会/ },
];

// ---------- 基础数学 ----------
function toRad(deg) {
  return (Number(deg) * Math.PI) / 180;
}

function round6(v) {
  return Math.round(Number(v) * 1e6) / 1e6;
}

function isCoord(v, limit) {
  if (v === null || v === undefined || v === '') return false;
  const n = Number(v);
  return isFinite(n) && Math.abs(n) <= limit;
}

function validLatLon(lat, lon) {
  return isCoord(lat, 90) && isCoord(lon, 180);
}

/** haversine 球面距离（米，整数）；入参非法返回 NaN */
function distanceMeters(a, b) {
  if (!a || !b || !validLatLon(a.lat, a.lon) || !validLatLon(b.lat, b.lon)) return NaN;
  const lat1 = Number(a.lat);
  const lon1 = Number(a.lon);
  const lat2 = Number(b.lat);
  const lon2 = Number(b.lon);
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  return Math.round(EARTH_RADIUS_M * c);
}

/** 以 (lat,lon) 为圆心、按方位角偏移 km 公里 */
function offsetPoint(lat, lon, km, angleDeg) {
  const rad = toRad(angleDeg);
  const dLat = (km / 111.32) * Math.cos(rad);
  const cosLat = Math.max(0.15, Math.cos(toRad(lat)));
  const dLon = (km / (111.32 * cosLat)) * Math.sin(rad);
  return { lat: round6(lat + dLat), lon: round6(lon + dLon) };
}

function clampRadius(radiusMeters) {
  const n = Number(radiusMeters);
  if (!isFinite(n) || n <= 0) return Number(config.GEO.defaultRadiusMeters) || 8000;
  return Math.max(500, Math.min(50000, Math.round(n)));
}

// ---------- 地区匹配（config.REGIONS 兜底） ----------
function fullProvince(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (/省|自治区|特别行政区|市$/.test(raw)) return raw;
  return PROVINCE_FULL[raw] || raw + '省';
}

function cityFromRegion(region) {
  const r = region || {};
  return {
    id: 'region:' + r.key,
    name: r.district || r.city || r.name || '',
    adm1: r.province || '',
    adm2: r.city || '',
    district: r.district || '',
    lat: Number(r.lat),
    lon: Number(r.lon),
    regionKey: r.key || '',
    regionName: r.name || '',
    isFixture: true,
  };
}

function normalizeCity(raw) {
  const src = raw || {};
  return {
    id: String(src.id === undefined ? src.name || '' : src.id),
    name: String(src.name || ''),
    adm1: String(src.adm1 || ''),
    adm2: String(src.adm2 || ''),
    district: String(src.district || ''),
    lat: isCoord(src.lat, 90) ? Number(src.lat) : NaN,
    lon: isCoord(src.lon, 180) ? Number(src.lon) : NaN,
    regionKey: String(src.regionKey || ''),
    regionName: String(src.regionName || ''),
    isFixture: false,
  };
}

/** 关键词模糊匹配内置产区：命中 name/short/city/district/province/market */
function matchRegions(keyword) {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return [];
  const tokens = [kw].concat(kw.split(/[\s,，·|/]+/).filter((t) => t.length >= 2));
  const hits = [];
  config.REGIONS.forEach((r) => {
    const hay = [r.name, r.short, r.city, r.district, r.province, r.market].join(' ').toLowerCase();
    if (tokens.some((t) => hay.indexOf(t) >= 0)) hits.push(cityFromRegion(r));
  });
  return hits;
}

/** 距离最近的产区中心（用于坐标反查兜底） */
function nearestRegion(lat, lon) {
  let best = null;
  let bestD = Infinity;
  config.REGIONS.forEach((r) => {
    const d = distanceMeters({ lat: lat, lon: lon }, { lat: r.lat, lon: r.lon });
    if (isFinite(d) && d < bestD) {
      bestD = d;
      best = r;
    }
  });
  return { region: best, distance: bestD };
}

/**
 * 任意坐标 → 就近参考产区（仅作天气/行情兜底，不限制果园真实所在地）
 * @param {number} lat
 * @param {number} lon
 * @returns {{regionKey:string,regionName:string,short:string,city:string,district:string,lat:number,lon:number,distanceM:number}|null}
 */
function nearestRegionInfo(lat, lon) {
  if (!validLatLon(lat, lon)) return null;
  const near = nearestRegion(Number(lat), Number(lon));
  const r = near.region;
  if (!r || !isFinite(near.distance)) return null;
  return {
    regionKey: r.key,
    regionName: r.name,
    short: r.short || r.district || r.city || '',
    city: r.city || '',
    district: r.district || '',
    lat: Number(r.lat),
    lon: Number(r.lon),
    distanceM: Math.round(near.distance),
  };
}

/**
 * 把逆地理/城市搜索结果拼成可读的地址文本（省 + 市 + 区县，去重）
 * @param {Object} city { adm1, adm2, district, name }
 * @returns {string} 如「上海市浦东新区」「山东烟台栖霞」
 */
function cityAddressText(city) {
  const c = city || {};
  const parts = [];
  const add = (value) => {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return;
    if (parts.indexOf(text) >= 0) return;
    // 「上海市」+「上海市」这类省市同名只保留一次
    if (parts.length && (text.indexOf(parts[parts.length - 1]) === 0 || parts[parts.length - 1].indexOf(text) === 0)) {
      if (text.length > parts[parts.length - 1].length) parts[parts.length - 1] = text;
      return;
    }
    parts.push(text);
  };
  add(c.adm1);
  add(c.adm2);
  add(c.district || c.name);
  return parts.join('');
}

function defaultRegion() {
  return config.getRegion(config.DEFAULT_REGION);
}

// ---------- POI 映射 ----------
function mapTag(raw) {
  const source = raw || {};
  const given = String(source.tag || '').trim();
  if (given) return given;
  const text = String(source.name || '') + ' ' + String(source.qtype || '');
  for (let i = 0; i < TAG_RULES.length; i++) {
    if (TAG_RULES[i].re.test(text)) return TAG_RULES[i].tag;
  }
  return '其他';
}

function normalizePoi(raw, center, index) {
  const p = raw || {};
  const lat = isCoord(p.lat, 90) ? Number(p.lat) : NaN;
  const lon = isCoord(p.lon, 180) ? Number(p.lon) : NaN;
  let distanceM = Number(p.distanceM);
  if (!isFinite(distanceM) || distanceM < 0) {
    distanceM = validLatLon(lat, lon) ? distanceMeters(center, { lat: lat, lon: lon }) : NaN;
  }
  return {
    id: String(p.id === undefined || p.id === null || p.id === '' ? 'poi_' + index : p.id),
    name: String(p.name || '').trim(),
    address: String(p.address || '').trim(),
    tag: mapTag(p),
    qtype: String(p.qtype || ''),
    lat: lat,
    lon: lon,
    tel: String(p.tel || '').trim(),
    // 当前上游没有真实收购报价：固定 null，UI 不伪造
    quote: typeof p.quote === 'number' && isFinite(p.quote) ? p.quote : null,
    distanceM: isFinite(distanceM) ? Math.round(distanceM) : NaN,
    isFixture: false,
  };
}

function normalizePois(rawList, center, limit) {
  const list = Array.isArray(rawList) ? rawList : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const poi = normalizePoi(list[i], center, i);
    if (!poi.name) continue;
    out.push(poi);
  }
  out.sort((a, b) => (isFinite(a.distanceM) ? a.distanceM : Infinity) - (isFinite(b.distanceM) ? b.distanceM : Infinity));
  return out.slice(0, limit);
}

/** 示例收购点：围绕坐标 1~10 km 确定性偏移，距离用 haversine 真实计算 */
function buildFixturePois(center, radiusMeters, limit) {
  const nearest = nearestRegion(center.lat, center.lon);
  const region = (nearest && nearest.region) || config.getRegion(config.DEFAULT_REGION);
  const markets = poiFixtures.buildReferenceMarkets(region.key, center);
  const maxRadius = Number(radiusMeters) || config.GEO.defaultRadiusMeters;
  const list = markets
    .map((m) => {
      const distanceM = Math.round(distanceMeters(center, { lat: m.lat, lon: m.lon }));
      return {
        id: m.id,
        name: m.name,
        address: m.address,
        distanceM: distanceM,
        tag: m.tag || mapTag(m.qtype),
        qtype: m.qtype,
        lat: m.lat,
        lon: m.lon,
        tel: m.tel || '',
        quote: null,
        reference: true,
      };
    })
    .sort((a, b) => a.distanceM - b.distanceM);
  let picked = list.filter((m) => m.distanceM <= maxRadius);
  if (!picked.length) picked = list.slice(0, 2);
  const limited = Math.max(1, Math.min(20, Number(limit) || config.GEO.maxPoi));
  return picked.slice(0, limited);
}

/** 查询失败：绝不返回模拟收购点（source:'none' + 空列表 + 可读原因） */
function failureResult(center, sourceLabel, reason, reasonCode) {
  return {
    source: 'none',
    sourceLabel: sourceLabel || '未连接',
    center: center,
    pois: [],
    reason: reason || '暂时无法获取附近收购点',
    reasonCode: reasonCode || '',
  };
}

function friendlyUpstreamReason(reason) {
  const text = String(reason || '');
  if (/10009|USERKEY_PLAT_NOMATCH/i.test(text)) {
    return '高德 Web 服务 Key 不可用（平台类型不匹配，需使用「Web 服务」Key）；请在 server/.env 配置 AMap Web服务 Key 后重启后端';
  }
  if (/10001|INVALID_USER_KEY/i.test(text)) {
    return '高德 Web 服务 Key 无效或已过期；请在 server/.env 更新 AMap Web服务 Key 后重启后端';
  }
  if (/10003|DAILY_QUERY_OVER_LIMIT|10044/i.test(text)) return '高德接口调用量超限，请稍后再试';
  if (/10004|10020|10019/i.test(text)) return '高德接口请求过于频繁，请稍后重试';
  if (/10005|10010/i.test(text)) return '高德 Key 的 IP 白名单限制，请检查高德控制台配置';
  if (/404/i.test(text)) return '后端未提供 /api/poi（请重启后端加载新版本）';
  if (/超时|timeout/i.test(text)) return '高德服务请求超时，请稍后重试';
  return '高德地图服务暂不可用：' + (text || '未知原因');
}

function friendlyNetworkReason(err) {
  const code = err && err.code;
  if (code === 'DISABLED') return '后端服务未启用，请先启动本机后端（server）';
  if (code === 'NO_WX') return '当前环境不支持网络请求';
  if (code === 'NETWORK') {
    const msg = err && err.message ? String(err.message) : '';
    return (msg ? msg + '；' : '') + '请确认电脑端后端已启动，且手机与电脑在同一网络';
  }
  if (typeof code === 'number') return '后端返回异常（' + code + '），请确认后端已更新并重启';
  const msg = err && err.message ? String(err.message) : '未知错误';
  return '无法获取附近收购点：' + msg;
}

/**
 * 附近收购点（仅真实高德数据，绝不返回参考市场/模拟数据）
 * @param {Object} options { lat, lon, radiusMeters, keywords, limit }
 * @returns {Promise<{source:'amap'|'none',sourceLabel:string,center:Object|null,pois:Array,reason:string}>}
 */
function getNearbyPoi(options) {
  const opt = options || {};
  if (!validLatLon(opt.lat, opt.lon)) {
    return Promise.resolve({
      source: 'none',
      sourceLabel: '未定位',
      center: null,
      pois: [],
      reason: '缺少有效坐标，请先选择位置',
      reasonCode: 'NO_CENTER',
    });
  }
  const center = { lat: round6(opt.lat), lon: round6(opt.lon) };
  const radiusMeters = clampRadius(opt.radiusMeters);
  const keywords = String(opt.keywords || config.GEO.keywords || '苹果收购 果品批发市场').trim();
  const maxPoi = Number(config.GEO.maxPoi) || 20;
  const limit = Math.max(1, Math.min(50, Number(opt.limit) || maxPoi));

  if (!api.isBackendEnabled()) {
    return Promise.resolve(failureResult(center, '未连接', '后端服务未启用，请先启动本机后端（server）', 'DISABLED'));
  }

  return api
    .request({
      path: config.GEO.poiPath,
      method: 'GET',
      data: { lon: center.lon, lat: center.lat, radius: radiusMeters, keywords: keywords, limit: limit },
      timeout: POI_TIMEOUT,
    })
    .then((data) => {
      if (!data || data.ok === false) {
        const raw = (data && data.reason) || '高德地图服务暂不可用';
        const fail = failureResult(center, '查询失败', friendlyUpstreamReason(raw), 'UPSTREAM');
        fail.reasonDetail = String(raw);
        return fail;
      }
      const source = String(data.source || '');
      if (source !== 'amap') {
        return failureResult(center, '查询失败', '后端返回的不是高德地图数据，请检查后端配置并重启后端', 'BAD_SOURCE');
      }
      return {
        source: 'amap',
        sourceLabel: '高德地图',
        center: data.center && validLatLon(data.center.lat, data.center.lon) ? { lat: Number(data.center.lat), lon: Number(data.center.lon) } : center,
        pois: normalizePois(data.pois, center, limit),
        reason: '',
      };
    })
    .catch((err) => failureResult(center, '未连接', friendlyNetworkReason(err), argCode(err)));
}

function argCode(err) {
  if (!err) return 'UNKNOWN';
  return String(err.code === undefined ? 'UNKNOWN' : err.code);
}

/**
 * 城市 / 产区搜索：后端 GeoAPI 优先，失败用 config.REGIONS 模糊匹配
 * @param {string} q 关键词，如「栖霞」「洛川」
 * @returns {Promise<{cities:Array,source:string,reason:string}>}
 */
function searchCity(q) {
  const kw = String(q === null || q === undefined ? '' : q).trim();
  if (!kw) {
    return Promise.resolve({ cities: [], source: 'none', reason: '请输入城市或产区名称，如「栖霞」' });
  }
  const local = matchRegions(kw);
  if (!api.isBackendEnabled()) {
    return Promise.resolve({
      cities: local,
      source: 'fixture',
      reason: local.length ? '后端服务未启用，已用内置产区匹配' : '后端服务未启用，且内置产区里没有匹配项',
    });
  }
  return api
    .request({ path: config.WEATHER.geoPath, method: 'GET', data: { q: kw }, timeout: GEO_TIMEOUT })
    .then((data) => {
      if (data && data.ok && Array.isArray(data.cities) && data.cities.length) {
        return { cities: data.cities.map(normalizeCity), source: data.source || 'qweather', reason: '' };
      }
      return {
        cities: local,
        source: 'fixture',
        reason: local.length ? '城市搜索服务不可用，已用内置产区匹配' : (data && data.reason) || '没有找到匹配的城市，换个关键词试试',
      };
    })
    .catch(() => ({
      cities: local,
      source: 'fixture',
      reason: local.length ? '未能连接后端服务，已用内置产区匹配' : '未能连接后端服务，且内置产区里没有匹配项',
    }));
}

/**
 * 坐标反查城市：仅使用后端 GeoAPI；失败/无结果返回 {city:null, source:'none', reason}
 * 不再用最近参考产区推断城市（避免把「山西/烟台」等参考产区名当成用户地址）。
 * @param {Object} point { lat, lon }
 * @returns {Promise<{city:Object|null,source:string,reason:string}>}
 */
function reverseGeocode(point) {
  const p = point || {};
  if (!validLatLon(p.lat, p.lon)) {
    return Promise.resolve({ city: null, source: 'none', reason: '缺少有效的经纬度' });
  }
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  if (!api.isBackendEnabled()) {
    return Promise.resolve({ city: null, source: 'none', reason: '后端服务未启用，无法解析地址' });
  }
  return api
    .request({ path: config.WEATHER.geoPath, method: 'GET', data: { lon: lon, lat: lat }, timeout: GEO_TIMEOUT })
    .then((data) => {
      if (data && data.ok && data.city) {
        return { city: normalizeCity(data.city), source: data.source || 'qweather', reason: '' };
      }
      return { city: null, source: 'none', reason: (data && data.reason) || '地址解析服务暂不可用' };
    })
    .catch((err) => {
      const msg = err && err.message ? String(err.message) : '';
      return { city: null, source: 'none', reason: msg ? msg + '，地址解析失败' : '无法连接后端服务，地址解析失败' };
    });
}

module.exports = {
  getNearbyPoi,
  searchCity,
  reverseGeocode,
  distanceMeters,
  // 页面/测试复用的小工具
  buildFixturePois,
  matchRegions,
  nearestRegion,
  nearestRegionInfo,
  cityAddressText,
  clampRadius,
  validLatLon,
};
