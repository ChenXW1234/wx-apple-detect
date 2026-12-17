// services/location.js — 全站统一地点（单一真源 gs:location）
// 首页天气、行情参考、附近收购点、位置设置页都读这里；settings.regionKey 在可确定参考产区时同步。
// 位置只保存在本机；逆地理只把坐标发到本机后端；不伪造地址、不把参考产区当用户真实位置。
// source：gps（我的位置）/ manual（自定义位置，地图选点）/ region（预设产区）/ plot（当前地块）/ none（尚未选择）
const config = require('../config/index');
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const geo = require('./geo');
const plots = require('./plots');

const STORE_KEY = 'location';
const PROMPT_STAMP_KEY = 'locationPromptedAt';
const SOURCES = ['gps', 'manual', 'region', 'plot', 'none'];
const NO_LOCATION_NAME = '尚未选择位置';
const PENDING_ADDRESS_NAME = '我的位置（地址待确认）';

// 每应用会话仅主动提示一次（内存标志）；locationPromptedAt 仅作诊断记录
const session = { prompted: false, prompting: null };
const subscribers = [];

// ---------- 小工具 ----------
function text(v) {
  return String(v === null || v === undefined ? '' : v).trim();
}

function coordOf(v, limit) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isFinite(n) || Math.abs(n) > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

function hasCoords(loc) {
  if (!loc || typeof loc !== 'object') return false;
  return coordOf(loc.lat, 90) !== null && coordOf(loc.lon, 180) !== null;
}

function coordText(lat, lon) {
  const a = coordOf(lat, 90);
  const b = coordOf(lon, 180);
  if (a === null || b === null) return '';
  return a.toFixed(4) + ', ' + b.toFixed(4);
}

function validRegionKey(key) {
  const k = text(key);
  if (!k) return '';
  for (let i = 0; i < config.REGIONS.length; i++) {
    if (config.REGIONS[i].key === k) return k;
  }
  return '';
}

function normalizeSource(source, fallback) {
  let s = text(source);
  if (s === 'reference') s = 'region'; // 兼容旧值
  return SOURCES.indexOf(s) >= 0 ? s : fallback || 'manual';
}

function readStored() {
  try {
    const v = storage.get(STORE_KEY, null);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (e) {
    return null;
  }
}

function readSettings() {
  try {
    const v = storage.get('settings', {});
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function syncSettingsRegion(regionKey) {
  if (!validRegionKey(regionKey)) return;
  try {
    const settings = readSettings();
    if (settings.regionKey === regionKey) return;
    settings.regionKey = regionKey;
    storage.set('settings', settings);
  } catch (e) {
    /* ignore */
  }
}

function activePlot() {
  try {
    return plots.getActive ? plots.getActive() : null;
  } catch (e) {
    return null;
  }
}

/** 参考产区兜底（仅用于天气/行情参考，不代表用户位置）：settings.regionKey → 活动地块参考产区 → 默认产区 */
function fallbackRegion() {
  const settings = readSettings();
  let key = validRegionKey(settings.regionKey);
  if (!key) {
    const plot = activePlot();
    if (plot) key = validRegionKey(plot.regionKey);
  }
  if (!key) key = validRegionKey(config.DEFAULT_REGION);
  if (!key) key = config.REGIONS[0] ? config.REGIONS[0].key : '';
  return { key: key, region: config.getRegion(key) };
}

/** 依据来源与已知字段生成显示名；不把参考产区名当作 GPS/自定义位置的真实地址 */
function displayNameOf(source, raw, region) {
  const explicit = text(raw.regionName);
  if (explicit) return explicit;
  const addr = text(raw.address);
  const city = text(raw.city);
  if (source === 'none') return NO_LOCATION_NAME;
  if (source === 'region') return region ? region.name : '预设产区';
  if (source === 'gps') return addr || city || PENDING_ADDRESS_NAME;
  if (source === 'plot') return addr || city || '当前地块位置';
  return addr || city || '自定义位置';
}

// ---------- 读取 ----------
/** 规范化已存地点；损坏/非法返回 null（由 getCurrent 走活动地块 / none 回退） */
function normalizeStored(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let lat = coordOf(raw.lat, 90);
  let lon = coordOf(raw.lon, 180);
  if (lat === null || lon === null) {
    lat = null;
    lon = null;
  }
  const has = lat !== null && lon !== null;
  let source = normalizeSource(raw.source, has ? 'manual' : 'none');
  if (!has && source !== 'none' && source !== 'region') source = 'none';
  // 无坐标的 none/损坏记录：视为无已保存地点（由 getCurrent 回退活动地块 / none）
  if (source === 'none') return null;
  let regionKey = validRegionKey(raw.regionKey);
  if (!regionKey && has && source !== 'region') {
    const info = geo.nearestRegionInfo(lat, lon);
    regionKey = (info && info.regionKey) || '';
  }
  if (source === 'region' && !regionKey) regionKey = fallbackRegion().key;
  const region = regionKey ? config.getRegion(regionKey) : null;
  // 兼容旧版 useRegion 存下的 manual（参考产区中心坐标 + 无地址 + regionName=产区名）→ 迁移为 region（预设产区）
  if (
    source === 'manual' &&
    has &&
    !text(raw.address) &&
    region &&
    (text(raw.regionName) === region.name || text(raw.regionName) === region.short) &&
    Math.abs(lat - Number(region.lat)) < 0.01 &&
    Math.abs(lon - Number(region.lon)) < 0.01
  ) {
    source = 'region';
  }
  return {
    lat: lat,
    lon: lon,
    city: text(raw.city),
    address: text(raw.address),
    regionKey: regionKey,
    regionName: displayNameOf(source, raw, region),
    source: source,
    updatedAt: text(raw.updatedAt),
  };
}

/**
 * 当前统一地点：
 * 1) gs:location；2) 活动地块坐标（source:'plot'）；
 * 3) 都没有 → {source:'none', lat:null, lon:null, regionKey:'', regionName:'尚未选择位置'}（不再伪造默认产区）
 */
function getCurrent() {
  const stored = normalizeStored(readStored());
  if (stored) return stored;

  const plot = activePlot();
  if (plot && hasCoords(plot)) {
    const lat = coordOf(plot.lat, 90);
    const lon = coordOf(plot.lon, 180);
    const info = geo.nearestRegionInfo(lat, lon);
    const regionKey = validRegionKey(plot.regionKey) || (info && info.regionKey) || '';
    const region = regionKey ? config.getRegion(regionKey) : null;
    const address = text(plot.address);
    const city = text(plot.city);
    let name = address || city;
    if (!name) {
      const pn = text(plot.regionName);
      name = pn && (!region || pn !== region.name) ? pn : '当前地块位置';
    }
    return {
      lat: lat,
      lon: lon,
      city: city,
      address: address,
      regionKey: region ? region.key : '',
      regionName: name,
      source: 'plot',
      updatedAt: text(plot.updatedAt),
      fromPlot: true,
    };
  }

  return {
    lat: null,
    lon: null,
    city: '',
    address: '',
    regionKey: '',
    regionName: NO_LOCATION_NAME,
    source: 'none',
    updatedAt: '',
    fromNone: true,
  };
}

// 别名
function getLocation() {
  return getCurrent();
}

/** 统一地点显示名：真实地址 > 城市 > 位置名；预设产区用产区名；未设置用「尚未选择位置」 */
function getLabel(loc) {
  const l = loc && typeof loc === 'object' ? loc : getCurrent();
  if (!l) return NO_LOCATION_NAME;
  const source = normalizeSource(l.source, 'none');
  const addr = text(l.address);
  const city = text(l.city);
  if (source === 'none') return text(l.regionName) || NO_LOCATION_NAME;
  if (source === 'region') return text(l.regionName) || '预设产区';
  return addr || city || text(l.regionName) || (source === 'gps' ? PENDING_ADDRESS_NAME : '位置待确认');
}

/** 来源文案：gps 我的位置 / manual 自定义位置 / region 预设产区 / plot 当前地块 / none 未设置 */
function sourceLabel(source) {
  const s = normalizeSource(source, 'none');
  if (s === 'gps') return '我的位置';
  if (s === 'manual') return '自定义位置';
  if (s === 'region') return '预设产区';
  if (s === 'plot') return '当前地块';
  return '未设置';
}

// ---------- 写入 ----------
function notify(record) {
  subscribers.slice().forEach((fn) => {
    try {
      fn(record);
    } catch (e) {
      /* 订阅方异常不影响位置写入 */
    }
  });
}

/**
 * 把统一地点写回活动地块（保留地块其他字段；就近参考产区 + locationSource）
 * 仅 gps/manual/plot（真实坐标）或 region（预设产区手动）可写。
 */
function applyLocationToActivePlot(record) {
  const plot = activePlot();
  if (!plot || !plot.id || !hasCoords(record)) return null;
  const source = record.source;
  const isRegion = source === 'region' || source === 'none';
  const info = geo.nearestRegionInfo(record.lat, record.lon);
  const regionKey = isRegion ? record.regionKey : (info && info.regionKey) || record.regionKey;
  if (!regionKey) return null;
  const region = config.getRegion(regionKey);
  const regionName = isRegion
    ? record.regionName || region.name
    : record.address || record.city || record.regionName || '位置待确认';
  const locationSourceMap = { gps: '当前定位', plot: '地图选点', manual: '地图选点', region: '参考产区中心', none: '参考产区中心' };
  try {
    return plots.save({
      id: plot.id,
      lat: record.lat,
      lon: record.lon,
      address: record.address || '',
      city: record.city || '',
      regionKey: regionKey,
      regionName: regionName,
      regionSource: isRegion ? 'manual' : 'nearest',
      locationSource: locationSourceMap[source] || '位置服务',
    });
  } catch (e) {
    return null;
  }
}

/**
 * 设置统一地点：写 gs:location；regionKey 有效时同步 settings.regionKey；可选写回活动地块
 * @param {Object} loc { lat, lon, city, address, regionKey?, regionName?, source? }
 * @param {Object} options { applyToActivePlot=false, source, persist=true, locationLabel? }
 * @returns {Object} 规范化后的 location 记录（lat/lon 可能为 null，regionKey 可能为 ''）
 */
function setCurrent(loc, options) {
  const opt = options || {};
  const src = loc && typeof loc === 'object' ? loc : {};
  let lat = coordOf(src.lat, 90);
  let lon = coordOf(src.lon, 180);
  if (lat === null || lon === null) {
    lat = null;
    lon = null;
  }
  const has = lat !== null && lon !== null;
  let source = normalizeSource(opt.source || src.source, has ? 'manual' : 'none');
  if (!has && source !== 'none' && source !== 'region') source = 'none';

  let regionKey = validRegionKey(opt.regionKey || src.regionKey);
  if (!regionKey && has && source !== 'region') {
    const info = geo.nearestRegionInfo(lat, lon);
    if (info) regionKey = info.regionKey;
  }
  if (source === 'region' && !regionKey) regionKey = fallbackRegion().key;
  const region = regionKey ? config.getRegion(regionKey) : null;

  const record = {
    lat: lat,
    lon: lon,
    city: text(src.city),
    address: text(src.address),
    regionKey: regionKey,
    regionName: displayNameOf(source, src, region),
    source: source,
    updatedAt: fmt.ymdhm(new Date()),
  };

  if (opt.persist !== false) {
    try {
      storage.set(STORE_KEY, record);
    } catch (e) {
      /* 存储失败仍返回记录，页面当次可用 */
    }
    if (regionKey) syncSettingsRegion(regionKey);
  }
  if (opt.applyToActivePlot) applyLocationToActivePlot(record);
  notify(record);
  return record;
}

/**
 * 用一块地的坐标作为统一地点（不改地块自身）
 * @param {Object} plot
 * @param {Object} options { applyToActivePlot=false }
 */
function setFromPlot(plot, options) {
  const opt = options || {};
  if (!plot || typeof plot !== 'object') return getCurrent();
  const lat = coordOf(plot.lat, 90);
  const lon = coordOf(plot.lon, 180);
  if (lat === null || lon === null) {
    // 地块无坐标：用该地块的预设产区中心（source:'region'，仅参考位置）
    const key = validRegionKey(plot.regionKey) || fallbackRegion().key;
    const region = config.getRegion(key);
    return setCurrent(
      { lat: region.lat, lon: region.lon, city: region.city || '', address: '', regionKey: key, regionName: region.name, source: 'region' },
      { source: 'region', applyToActivePlot: false }
    );
  }
  const info = geo.nearestRegionInfo(lat, lon);
  const manual = plot.regionSource === 'manual' && validRegionKey(plot.regionKey);
  const regionKey = manual ? plot.regionKey : (info && info.regionKey) || validRegionKey(plot.regionKey) || '';
  const region = regionKey ? config.getRegion(regionKey) : null;
  const realName = manual
    ? text(plot.regionName) || (region ? region.name : '当前地块位置')
    : text(plot.address) ||
      text(plot.city) ||
      (text(plot.regionName) && (!region || text(plot.regionName) !== region.name) ? text(plot.regionName) : '') ||
      '当前地块位置';
  return setCurrent(
    {
      lat: lat,
      lon: lon,
      city: plot.city || '',
      address: plot.address || '',
      regionKey: regionKey,
      regionName: realName,
      source: 'plot',
    },
    { source: 'plot', applyToActivePlot: !!opt.applyToActivePlot, locationLabel: opt.locationLabel || '地图选点' }
  );
}

/**
 * 把统一地点设为某预设产区中心（source:'region'，仅参考位置，不冒充 GPS）
 * 写入 lat/lon（参考产区中心），调用方应按 source='region' 判断为参考位置。
 * @param {string} regionKey
 * @param {Object} options { applyToActivePlot=false }
 */
function useRegion(regionKey, options) {
  const opt = options || {};
  const key = validRegionKey(regionKey) || fallbackRegion().key;
  const region = config.getRegion(key);
  return setCurrent(
    {
      lat: region.lat,
      lon: region.lon,
      city: region.city || '',
      address: '',
      regionKey: key,
      regionName: region.name,
      source: 'region',
    },
    { source: 'region', applyToActivePlot: !!opt.applyToActivePlot, locationLabel: '参考产区中心' }
  );
}

// ---------- 定位权限提示 / 取位置 ----------
function hasWxApi(name) {
  return typeof wx !== 'undefined' && !!wx && typeof wx[name] === 'function';
}

function safeToast(title) {
  if (!hasWxApi('showToast')) return;
  try {
    wx.showToast({ title: title, icon: 'none', duration: 1800 });
  } catch (e) {
    /* ignore */
  }
}

function modal(options) {
  return new Promise((resolve) => {
    if (!hasWxApi('showModal')) {
      resolve(false);
      return;
    }
    try {
      wx.showModal(
        Object.assign({}, options, {
          success(res) {
            resolve(!!(res && res.confirm));
          },
          fail() {
            resolve(false);
          },
        })
      );
    } catch (e) {
      resolve(false);
    }
  });
}

function getPositionOnce() {
  return new Promise((resolve) => {
    if (!hasWxApi('getLocation')) {
      resolve({ ok: false, reason: 'unsupported' });
      return;
    }
    try {
      wx.getLocation({
        type: 'gcj02',
        success(res) {
          const lat = coordOf(res && res.latitude, 90);
          const lon = coordOf(res && res.longitude, 180);
          if (lat !== null && lon !== null) resolve({ ok: true, lat: lat, lon: lon });
          else resolve({ ok: false, reason: 'failed' });
        },
        fail(err) {
          const msg = (err && err.errMsg) || '';
          const denied = /auth|deny|denied|permission|authorize/i.test(msg);
          resolve({ ok: false, reason: denied ? 'denied' : 'failed' });
        },
      });
    } catch (e) {
      resolve({ ok: false, reason: 'failed' });
    }
  });
}

/** 拒绝/失败：弹窗引导去设置开启权限（返回 {allowed:false,...} 或 null 表示已授权可重试） */
function guidePermission(firstReason) {
  return modal({
    title: '需要定位权限',
    content: '定位用于首页天气、附近收购与位置设置；可在微信设置里开启定位权限，也可以在地图上手动选点。',
    confirmText: '去设置',
    cancelText: '知道了',
    confirmColor: '#2F7A45',
  }).then((confirm) => {
    if (!confirm) return { allowed: false, reason: firstReason || 'denied', location: getCurrent() };
    if (!hasWxApi('openSetting')) return { allowed: false, reason: 'unsupported', location: getCurrent() };
    return new Promise((resolve) => {
      try {
        wx.openSetting({
          success(res) {
            const allowed = !!(res && res.authSetting && res.authSetting['scope.userLocation']);
            if (allowed) {
              resolve(null); // 已开启：允许重试一次
              return;
            }
            safeToast('未开启定位权限，可稍后重试');
            resolve({ allowed: false, reason: 'permission_denied', location: getCurrent() });
          },
          fail() {
            safeToast('打开设置失败，请手动开启定位');
            resolve({ allowed: false, reason: 'openSetting_fail', location: getCurrent() });
          },
        });
      } catch (e) {
        resolve({ allowed: false, reason: 'openSetting_fail', location: getCurrent() });
      }
    });
  });
}

/** 逆地理失败/无地址：弹窗询问是否在地图上选点确认（wx.chooseLocation） */
function confirmOnMap(lat, lon) {
  return modal({
    title: '地址解析不可用',
    content: '暂时无法解析当前位置的地址，是否在地图上选择/确认你的位置？',
    confirmText: '地图确认',
    cancelText: '先这样用',
    confirmColor: '#2F7A45',
  }).then((confirm) => {
    if (!confirm || !hasWxApi('chooseLocation')) return null;
    return new Promise((resolve) => {
      try {
        wx.chooseLocation({
          latitude: lat,
          longitude: lon,
          success(res) {
            const chosenLat = coordOf(res && res.latitude, 90);
            const chosenLon = coordOf(res && res.longitude, 180);
            if (chosenLat === null || chosenLon === null) {
              resolve(null);
              return;
            }
            resolve({
              lat: chosenLat,
              lon: chosenLon,
              address: text(res && res.address),
              name: text(res && res.name),
            });
          },
          fail() {
            resolve(null);
          },
        });
      } catch (e) {
        resolve(null);
      }
    });
  });
}

/**
 * 拿到坐标后：逆地理 → 真实地址命名；失败/无地址 → 弹窗引导地图确认；取消则保存为「我的位置（地址待确认）」。
 * 绝不把最近参考产区名/经纬度当作地址显示。
 */
function finishWithPosition(lat, lon, opt) {
  const o = opt || {};
  const applyToActivePlot = !!o.applyToActivePlot; // 默认不覆盖果园地块
  const locationLabel = o.locationLabel || '当前定位';
  const nearest = geo.nearestRegionInfo(lat, lon);
  const regionKey = (nearest && nearest.regionKey) || '';

  function saveGps(address, cityName) {
    const name = address || cityName || PENDING_ADDRESS_NAME;
    const record = setCurrent(
      { lat: lat, lon: lon, address: address || '', city: cityName || '', regionKey: regionKey, regionName: name, source: 'gps' },
      { source: 'gps', applyToActivePlot: applyToActivePlot, locationLabel: locationLabel }
    );
    return { allowed: true, location: record, reason: '', addressPending: !address && !cityName };
  }

  function fallbackName() {
    return confirmOnMap(lat, lon).then((chosen) => {
      if (chosen) {
        const info = geo.nearestRegionInfo(chosen.lat, chosen.lon);
        const address = chosen.address || chosen.name || '';
        const regionName = chosen.name || chosen.address || '自定义位置';
        const record = setCurrent(
          {
            lat: chosen.lat,
            lon: chosen.lon,
            address: address,
            city: '',
            regionKey: (info && info.regionKey) || '',
            regionName: regionName,
            source: 'manual',
          },
          { source: 'manual', applyToActivePlot: applyToActivePlot, locationLabel: '地图选点' }
        );
        return { allowed: true, location: record, reason: '', addressPending: false };
      }
      // 用户取消/地图不可用：仍保存坐标，但显示「我的位置（地址待确认）」
      const record = setCurrent(
        { lat: lat, lon: lon, address: '', city: '', regionKey: regionKey, regionName: PENDING_ADDRESS_NAME, source: 'gps' },
        { source: 'gps', applyToActivePlot: applyToActivePlot, locationLabel: locationLabel }
      );
      return { allowed: true, location: record, reason: '', addressPending: true };
    });
  }

  return geo
    .reverseGeocode({ lat: lat, lon: lon })
    .then((res) => {
      const city = res && res.city;
      const cityName = city ? text(city.name || city.district || city.city) : '';
      const address = city ? geo.cityAddressText(city) || '' : '';
      if (city && (cityName || address)) return saveGps(address, cityName);
      return fallbackName();
    })
    .catch(() => fallbackName());
}

/**
 * 直接定位（不弹「允许访问位置？」说明；拒绝/失败时弹引导去设置）：
 * wx.getLocation → 逆地理（失败则地图确认兜底）→ setCurrent(source:'gps'|'manual')
 * 默认 applyToActivePlot=false：GPS 只更新查询位置，不覆盖果园地块。
 * @param {Object} options { applyToActivePlot=false, locationLabel }
 * @returns {Promise<{allowed:boolean, location:Object, reason:string, addressPending?:boolean}>}
 */
function locate(options) {
  const opt = options || {};
  const applyToActivePlot = !!opt.applyToActivePlot;
  if (!hasWxApi('getLocation')) {
    return Promise.resolve({ allowed: false, location: getCurrent(), reason: 'unsupported' });
  }
  return getPositionOnce()
    .then((pos) => {
      if (pos.ok) {
        return finishWithPosition(pos.lat, pos.lon, { applyToActivePlot: applyToActivePlot, locationLabel: opt.locationLabel });
      }
      return guidePermission(pos.reason).then((guided) => {
        if (guided) return guided;
        // openSetting 已开启：重试一次
        return getPositionOnce().then((retry) => {
          if (retry.ok) {
            return finishWithPosition(retry.lat, retry.lon, { applyToActivePlot: applyToActivePlot, locationLabel: opt.locationLabel });
          }
          return { allowed: false, location: getCurrent(), reason: retry.reason || 'failed' };
        });
      });
    })
    .catch(() => ({ allowed: false, location: getCurrent(), reason: 'failed' }));
}

/** 别名：供页面语义化调用 */
function requestPosition(options) {
  return locate(options);
}

/**
 * 每应用会话只主动提示一次：
 * showModal 说明用途 → 允许则定位（getLocation → 逆地理/地图确认 → setCurrent(gps)）
 * 拒绝/失败引导 openSetting 或提示，不崩；已开启权限可重试一次。
 * 默认 applyToActivePlot=false（不覆盖果园地块）。
 * @param {Object} options { force=false, applyToActivePlot=false }
 * @returns {Promise<{allowed:boolean, location:Object, reason:string, addressPending?:boolean}>}
 */
function ensurePrompt(options) {
  const opt = options || {};
  const force = !!opt.force;
  if (!force && session.prompted) {
    return Promise.resolve({ allowed: false, location: getCurrent(), reason: 'already_prompted' });
  }
  if (session.prompting) return session.prompting;
  session.prompted = true;
  try {
    storage.set(PROMPT_STAMP_KEY, fmt.ymdhm(new Date()));
  } catch (e) {
    /* ignore */
  }
  if (!hasWxApi('showModal') || !hasWxApi('getLocation')) {
    return Promise.resolve({ allowed: false, location: getCurrent(), reason: 'unsupported' });
  }
  const p = modal({
    title: '允许访问位置？',
    content: '用于首页天气、附近收购与位置设置；位置只保存在本机，可随时在微信设置中关闭。',
    confirmText: '允许',
    cancelText: '暂不',
    confirmColor: '#2F7A45',
  })
    .then((confirmed) => {
      if (!confirmed) return { allowed: false, location: getCurrent(), reason: 'denied' };
      return locate({ applyToActivePlot: !!opt.applyToActivePlot, locationLabel: opt.locationLabel || '当前定位' });
    })
    .then((res) => {
      session.prompting = null;
      return res;
    })
    .catch(() => {
      session.prompting = null;
      return { allowed: false, location: getCurrent(), reason: 'failed' };
    });
  session.prompting = p;
  return p;
}

// ---------- 订阅 / 距离 ----------
/** 订阅统一地点变化；返回取消订阅函数 */
function subscribe(fn) {
  if (typeof fn !== 'function') {
    return function () {};
  }
  subscribers.push(fn);
  return function () {
    const i = subscribers.indexOf(fn);
    if (i >= 0) subscribers.splice(i, 1);
  };
}

function distanceMeters(a, b) {
  return geo.distanceMeters(a, b);
}

function distanceText(meters) {
  const n = Number(meters);
  if (!isFinite(n) || n < 0) return '';
  if (n < 1000) return Math.round(n) + ' m';
  return (n / 1000).toFixed(1) + ' km';
}

/** 仅供测试/调试：重置每会话提示标志 */
function __resetSession() {
  session.prompted = false;
  session.prompting = null;
}

module.exports = {
  // 读
  getCurrent,
  getLocation,
  getLabel,
  sourceLabel,
  hasCoords,
  coordText,
  fallbackRegion,
  // 写
  setCurrent,
  setFromPlot,
  useRegion,
  // 定位 / 权限
  ensurePrompt,
  locate,
  requestPosition,
  // 其他
  subscribe,
  distanceMeters,
  distanceText,
  __resetSession,
  NO_LOCATION_NAME,
  PENDING_ADDRESS_NAME,
};
