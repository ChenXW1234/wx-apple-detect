// services/plots.js — 地块与农事记录服务（本地存储，Node 可单测）
// 契约见 docs/DESIGN_SPEC.md 第 6 节；识别记录见 services/records.js。
// 地块位置是固定属性：天气、预警、附近收购点都使用地块绑定的坐标。
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const config = require('../config/index');
const seed = require('../data/seed');
const records = require('./records');
const { uid } = require('../utils/id');

const KEY = 'plots';
const ACTIVITY_KEY = 'activities';
const SETTINGS_KEY = 'settings';

// 预计产量口径：单株产量 = min(15 + 树龄 * 5, 110) kg，再乘株数
const PER_TREE_BASE_KG = 15;
const PER_TREE_STEP_KG = 5;
const PER_TREE_MAX_KG = 110;

function readAll() {
  const v = storage.get(KEY, []);
  return Array.isArray(v) ? v : [];
}

function writeAll(list) {
  storage.set(KEY, list);
  return list;
}

function readActivities() {
  const v = storage.get(ACTIVITY_KEY, []);
  return Array.isArray(v) ? v : [];
}

function writeActivities(list) {
  storage.set(ACTIVITY_KEY, list);
  return list;
}

function intOf(v, fallback) {
  const n = parseInt(v, 10);
  return isFinite(n) ? n : fallback;
}

function numOf(v, fallback) {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

function round1(v) {
  return Math.round(Number(v || 0) * 10) / 10;
}

function timeOf(str) {
  const t = String(str || '').replace(/-/g, '/');
  const parsed = t ? new Date(t).getTime() : NaN;
  return isFinite(parsed) ? parsed : 0;
}

// ---------- 地块位置（lat/lon/address/city） ----------
function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

// 合法坐标返回数字，否则 null；不把 null/'' 误判为 0
function coordOf(v, limit) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isFinite(n) || Math.abs(n) > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

/** 地块是否已绑定可用坐标 */
function hasLocation(plot) {
  if (!plot) return false;
  return coordOf(plot.lat, 90) !== null && coordOf(plot.lon, 180) !== null;
}

/** 经纬度展示文案：'37.3052, 120.8421' */
function coordText(plot) {
  if (!hasLocation(plot)) return '';
  return Number(plot.lat).toFixed(4) + ', ' + Number(plot.lon).toFixed(4);
}

/** 位置摘要：地址 > 城市 > 经纬度，都没有返回 '' */
function locationText(plot) {
  if (!plot) return '';
  const addr = String(plot.address || '').trim();
  if (addr) return addr;
  const city = String(plot.city || '').trim();
  if (city) return city;
  return coordText(plot);
}

function textOf(v) {
  return String(v === null || v === undefined ? '' : v).trim();
}

/**
 * 归一化保存时的位置字段：
 * - 未携带 lat/lon 时沿用原值（兼容历史数据与不传坐标的调用方）
 * - 显式传 null/'' 表示清除位置
 * - address/city/district 去空格；传空则删除，避免存空字符串
 */
function applyLocation(rec, src, base) {
  const rawLat = hasOwn(src, 'lat') ? src.lat : base ? base.lat : null;
  const rawLon = hasOwn(src, 'lon') ? src.lon : base ? base.lon : null;
  const lat = coordOf(rawLat, 90);
  const lon = coordOf(rawLon, 180);
  if (lat === null || lon === null) {
    delete rec.lat;
    delete rec.lon;
  } else {
    rec.lat = lat;
    rec.lon = lon;
  }

  const rawAddress = hasOwn(src, 'address') ? src.address : base ? base.address : '';
  const address = textOf(rawAddress);
  if (address) rec.address = address;
  else delete rec.address;

  const rawCity = hasOwn(src, 'city') ? src.city : base ? base.city : '';
  const city = textOf(rawCity);
  if (city) rec.city = city;
  else delete rec.city;

  const rawDistrict = hasOwn(src, 'district') ? src.district : base ? base.district : '';
  const district = textOf(rawDistrict);
  if (district) rec.district = district;
  else delete rec.district;

  return rec;
}

function readSettings() {
  const v = storage.get(SETTINGS_KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** 当前地块 id：settings.activePlotId 有效时用它，否则回退到最近更新的第一块地 */
function getActiveId() {
  const all = readAll();
  if (!all.length) return '';
  const activeId = String(readSettings().activePlotId || '');
  if (activeId) {
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].id === activeId) return activeId;
    }
  }
  const first = sortPlots(all)[0];
  return first && first.id ? first.id : '';
}

/** 设置当前地块（同时写 storage 'gs:settings'）；传空表示清除 */
function setActiveId(id) {
  const settings = readSettings();
  if (id) settings.activePlotId = String(id);
  else delete settings.activePlotId;
  storage.set(SETTINGS_KEY, settings);
}

/** 当前地块对象；无地块返回 null */
function getActive() {
  const id = getActiveId();
  return id ? get(id) : null;
}

/** 单株预计产量（kg） */
function perTreeKg(treeAge) {
  const age = Math.max(0, numOf(treeAge, 0));
  return Math.min(PER_TREE_MAX_KG, PER_TREE_BASE_KG + age * PER_TREE_STEP_KG);
}

/** 地块预计产量（kg）= 株数 × 单株预计产量 */
function expectedYield(plot) {
  if (!plot) return 0;
  return round1(Math.max(0, numOf(plot.treeCount, 0)) * perTreeKg(plot.treeAge));
}

function sortPlots(list) {
  return list.slice().sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
}

/** 地块列表：最近更新的在前 */
function list() {
  return sortPlots(readAll());
}

function get(id) {
  if (!id) return null;
  const all = readAll();
  for (let i = 0; i < all.length; i++) {
    if (all[i] && all[i].id === id) return all[i];
  }
  return null;
}

/** 合法的参考产区 key；空/未知返回 ''（不再强制必须属于 18 产区） */
function validRegionKey(key) {
  const k = textOf(key);
  if (!k) return '';
  for (let i = 0; i < config.REGIONS.length; i++) {
    if (config.REGIONS[i].key === k) return k;
  }
  return '';
}

/**
 * 新增 / 编辑地块（支持任意果园位置）
 * - 位置：lat/lon/address/city/district 任意坐标或仅手填地址
 * - 参考产区：regionKey 可为空；regionSource: 'manual' 手动选择 / 'nearest' 按坐标就近推导 / '' 未指定
 * - 编辑时未传的字段沿用原值；lat/lon 显式 null/'' 表示清除
 * @param {Object} plot { id?, name*, varietyKey, treeAge, areaMu, treeCount, regionKey, regionName,
 *                        regionSource, note, lat?, lon?, address?, city?, district?, locationSource? }
 * @returns {Object} 保存后的 Plot
 */
function save(plot) {
  const src = plot || {};
  const all = readAll();
  const base = src.id ? get(src.id) : null;
  // 部分更新（如只写回位置）时允许沿用原名称
  const name = String((src.name !== undefined ? src.name : base && base.name) || '').trim();
  if (!name) throw new Error('地块名称不能为空');

  const now = new Date();
  const at = fmt.ymdhm(now);
  const variety = config.getVariety(src.varietyKey || (base && base.varietyKey));

  // 参考产区：不再强制 18 产区之一；空表示「不指定（用地图/定位）」
  let regionKey;
  if (hasOwn(src, 'regionKey')) regionKey = validRegionKey(src.regionKey);
  else if (base) regionKey = validRegionKey(base.regionKey);
  else regionKey = validRegionKey(config.DEFAULT_REGION);
  const region = config.getRegion(regionKey || (base && base.regionKey) || config.DEFAULT_REGION);

  // regionName：自定义位置用真实城市/地址；手动选产区用产区名；未传时沿用原值
  const givenName = hasOwn(src, 'regionName') ? textOf(src.regionName) : '';
  let regionName = '';
  if (givenName) regionName = givenName;
  else if (!hasOwn(src, 'regionName') && base && base.regionName) regionName = base.regionName;
  else if (regionKey) regionName = region.name;
  else regionName = '';

  // regionSource：显式传入优先；未传沿用；新字段缺省时按是否有参考产区补 'manual'
  let regionSource;
  if (hasOwn(src, 'regionSource')) regionSource = textOf(src.regionSource);
  else if (base && base.regionSource) regionSource = base.regionSource;
  else regionSource = regionKey ? 'manual' : '';

  const rec = Object.assign({}, base || {}, src, {
    id: base ? base.id : uid('plot'),
    name: name,
    varietyKey: variety.key,
    varietyName: variety.name,
    treeAge: Math.max(0, Math.min(60, intOf(src.treeAge !== undefined ? src.treeAge : (base && base.treeAge), 0))),
    areaMu: Math.max(0, Math.min(10000, round1(numOf(src.areaMu !== undefined ? src.areaMu : (base && base.areaMu), 0)))),
    treeCount: Math.max(0, Math.min(100000, intOf(src.treeCount !== undefined ? src.treeCount : (base && base.treeCount), 0))),
    regionKey: regionKey,
    regionName: regionName,
    regionSource: regionSource,
    note: String(src.note !== undefined ? src.note : (base && base.note) || '').trim(),
    createdAt: base ? base.createdAt : at,
    updatedAt: at,
  });
  applyLocation(rec, src, base);

  if (base) {
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].id === rec.id) {
        all[i] = rec;
        break;
      }
    }
  } else {
    all.unshift(rec);
  }
  writeAll(all);
  return rec;
}

/**
 * 删除地块：同时删除该地块的农事记录；识别记录保留（记录页仍可查看），
 * 页面调用前应提示「记录保留」。返回被保留的识别记录条数。
 */
function remove(id) {
  if (!id) return 0;
  const keptRecords = records.list({ plotId: id }).length;
  writeAll(readAll().filter((p) => p && p.id !== id));
  writeActivities(readActivities().filter((a) => a && a.plotId !== id));
  if (String(readSettings().activePlotId || '') === String(id)) {
    setActiveId('');
  }
  return keptRecords;
}

/** 某地块的农事记录：日期倒序（同日按创建时间倒序） */
function activities(plotId) {
  if (!plotId) return [];
  return readActivities()
    .filter((a) => a && a.plotId === plotId)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || timeOf(b.createdAt) - timeOf(a.createdAt));
}

function activityTypeName(typeKey) {
  return seed.typeName(typeKey);
}

/**
 * 新增农事记录
 * @param {string} plotId
 * @param {Object} activity { type, typeName?, date?, title?, note? }
 */
function addActivity(plotId, activity) {
  if (!plotId) throw new Error('缺少地块');
  const plot = get(plotId);
  if (!plot) throw new Error('地块不存在');
  const src = activity || {};
  const type = src.type || 'other';
  const typeName = activityTypeName(type);
  const now = new Date();
  const rec = {
    id: uid('act'),
    plotId: plotId,
    type: type,
    typeName: src.typeName || typeName,
    title: String(src.title || '').trim() || typeName,
    date: src.date || fmt.ymd(now),
    note: String(src.note || '').trim(),
    createdAt: fmt.ymdhm(now),
  };
  const all = readActivities();
  all.unshift(rec);
  writeActivities(all);
  // 农事也是地块动态，刷新地块更新时间
  const plots = readAll().map((p) => (p && p.id === plotId ? Object.assign({}, p, { updatedAt: fmt.ymdhm(now) }) : p));
  writeAll(plots);
  return rec;
}

function removeActivity(id) {
  if (!id) return;
  writeActivities(readActivities().filter((a) => a && a.id !== id));
}

/** 果园汇总 */
function summary() {
  const plots = readAll();
  const allRecords = records.list();
  let areaMu = 0;
  let treeCount = 0;
  let yieldKg = 0;
  plots.forEach((p) => {
    areaMu += numOf(p.areaMu, 0);
    treeCount += numOf(p.treeCount, 0);
    yieldKg += expectedYield(p);
  });
  const agg = records.stats();
  let latestRecordAt = '';
  if (allRecords.length) {
    const latest = allRecords[0];
    latestRecordAt = latest.createdAt || fmt.mdhm(latest.createdAtTs);
  }
  return {
    plotCount: plots.length,
    areaMu: round1(areaMu),
    treeCount: treeCount,
    avgSuitable: agg.avgSuitable,
    yieldKg: round1(yieldKg),
    latestRecordAt: latestRecordAt,
  };
}

/**
 * 地块洞察（地块详情页用）
 * @returns {{records:Array,trend:Array<{date:string,suitable:number}>,latest:Object|null,
 *            avgSuitable:number, yieldKg:number, activityCount:number}}
 * trend.suitable 为百分数（0~100，1 位小数），date 为 'MM-DD'，按时间正序，便于折线图直接绘制。
 */
function plotInsights(plotId) {
  const plot = get(plotId);
  const listDesc = plotId ? records.list({ plotId: plotId }) : [];
  const asc = listDesc.slice().reverse();
  const trend = asc.map((r) => {
    const c = r.counts || {};
    const total = Number(r.total) || (Number(c.unripe) || 0) + (Number(c.mature) || 0) + (Number(c.overripe) || 0);
    const ratio = r.ratios && isFinite(Number(r.ratios.mature)) ? Number(r.ratios.mature) : total ? (Number(c.mature) || 0) / total : 0;
    return { date: fmt.md(r.createdAtTs), suitable: round1(ratio * 100) };
  });
  const agg = records.stats(plotId ? { plotId: plotId } : undefined);
  return {
    records: listDesc,
    trend: trend,
    latest: listDesc.length ? listDesc[0] : null,
    avgSuitable: agg.avgSuitable,
    yieldKg: expectedYield(plot),
    activityCount: plotId ? activities(plotId).length : 0,
  };
}

module.exports = {
  list,
  get,
  save,
  remove,
  activities,
  addActivity,
  removeActivity,
  summary,
  plotInsights,
  expectedYield,
  perTreeKg,
  // 地块位置 / 当前地块
  hasLocation,
  coordText,
  locationText,
  getActiveId,
  setActiveId,
  getActive,
};
