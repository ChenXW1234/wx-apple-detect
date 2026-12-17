// services/records.js — 识别记录服务（本地存储，Node 可单测）
// 契约见 docs/DESIGN_SPEC.md 第 6 节；所有读写经 utils/storage（key 自动加 gs: 前缀）。
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const config = require('../config/index');
const { uid } = require('../utils/id');

const KEY = 'records';
const PLOT_KEY = 'plots';

const ENGINE_LABELS = {
  device: '端侧模型',
  cloud: '云端识别',
  demo: '演示数据',
};
const SOURCE_LABELS = {
  camera: '拍照',
  album: '相册',
  sample: '示例照片',
};

function readAll() {
  const v = storage.get(KEY, []);
  return Array.isArray(v) ? v : [];
}

function writeAll(list) {
  storage.set(KEY, list);
  return list;
}

let _seedRef;
function seedRef() {
  if (_seedRef === undefined) {
    try {
      _seedRef = require('../data/seed');
    } catch (e) {
      _seedRef = null;
    }
  }
  return _seedRef;
}

/** 是否内置示例记录（rec_demo_*）；用户自建记录 id 为 rec_<随机>，不会命中 */
function isDemoRecordId(id) {
  const s = String(id || '');
  if (!s) return false;
  const sd = seedRef();
  const ids = sd && sd.DEMO_IDS && Array.isArray(sd.DEMO_IDS.records) ? sd.DEMO_IDS.records : [];
  if (ids.indexOf(s) >= 0) return true;
  const prefix = sd && sd.DEMO_IDS && sd.DEMO_IDS.recordPrefix ? sd.DEMO_IDS.recordPrefix : 'rec_demo_';
  return s.indexOf(prefix) === 0;
}

/** 用户记录过滤：excludeDemo 时剔除示例 id（示例由 buildDemo() 只读提供，不计入统计/筛选） */
function filterUserRecords(all, opt) {
  const list = Array.isArray(all) ? all : [];
  if (!opt || !opt.excludeDemo) return list;
  return list.filter((r) => r && !isDemoRecordId(r.id));
}

/** 记录时间戳（兼容只有 createdAt 字符串的旧数据） */
function tsOf(rec) {
  if (!rec) return 0;
  const t = Number(rec.createdAtTs);
  if (isFinite(t) && t > 0) return t;
  const raw = String(rec.createdAt || '').replace(/-/g, '/');
  const parsed = raw ? new Date(raw).getTime() : NaN;
  return isFinite(parsed) ? parsed : 0;
}

function sortDesc(list) {
  return list.slice().sort((a, b) => tsOf(b) - tsOf(a));
}

function findPlot(plotId) {
  const plots = storage.get(PLOT_KEY, []);
  if (!Array.isArray(plots) || !plots.length) return null;
  for (let i = 0; i < plots.length; i++) {
    if (plots[i].id === plotId) return plots[i];
  }
  return null;
}

/** 写入记录后同步刷新地块的 updatedAt（记录页/果园页都依赖该字段排序） */
function touchPlot(plotId, now) {
  if (!plotId) return;
  const plots = storage.get(PLOT_KEY, []);
  if (!Array.isArray(plots) || !plots.length) return;
  const at = fmt.ymdhm(now);
  let changed = false;
  const next = plots.map((p) => {
    if (p.id !== plotId) return p;
    changed = true;
    return Object.assign({}, p, { updatedAt: at });
  });
  if (changed) storage.set(PLOT_KEY, next);
}

function normalizeCounts(counts, total) {
  const c = counts || {};
  const unripe = Math.max(0, Number(c.unripe) || 0);
  const mature = Math.max(0, Number(c.mature) || 0);
  const overripe = Math.max(0, Number(c.overripe) || 0);
  const sum = unripe + mature + overripe;
  return { unripe: unripe, mature: mature, overripe: overripe, sum: Math.max(Number(total) || 0, sum) };
}

function normalizeRatios(ratios, counts, total) {
  if (ratios && isFinite(Number(ratios.mature))) {
    return {
      unripe: Number(ratios.unripe) || 0,
      mature: Number(ratios.mature) || 0,
      overripe: Number(ratios.overripe) || 0,
    };
  }
  if (!total) return { unripe: 0, mature: 0, overripe: 0 };
  return {
    unripe: counts.unripe / total,
    mature: counts.mature / total,
    overripe: counts.overripe / total,
  };
}

/**
 * 记录列表
 * @param {Object} [options] { plotId, excludeDemo } 传入 plotId 时仅返回该地块记录；
 *   excludeDemo=true 时剔除 rec_demo_* 示例记录（记录页用户统计/筛选用，示例走 demoList()）
 * @returns {Array} 按 createdAtTs 倒序
 */
function list(options) {
  const opt = options || {};
  const all = filterUserRecords(readAll(), opt);
  const filtered = opt.plotId ? all.filter((r) => r && r.plotId === opt.plotId) : all;
  return sortDesc(filtered);
}

function get(id) {
  if (!id) return null;
  const all = readAll();
  for (let i = 0; i < all.length; i++) {
    if (all[i] && all[i].id === id) return all[i];
  }
  return null;
}

/**
 * 保存识别结果为记录
 * @param {Object} result DetectResult（detect.run 的返回）或同结构对象
 * @param {Object} [options] { plotId } 优先于 result.plotId
 * @returns {Object} Record
 */
function save(result, options) {
  const opt = options || {};
  const src = result || {};
  const all = readAll();
  const now = new Date();
  const plotId = opt.plotId !== undefined ? opt.plotId : src.plotId || '';
  const plot = plotId ? findPlot(plotId) : null;

  let idx = -1;
  // 示例 id 只读：即使传入 rec_demo_* 也不复用/覆盖，按新记录生成 rec_ 随机 id
  if (src.id && !isDemoRecordId(src.id)) {
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].id === src.id) {
        idx = i;
        break;
      }
    }
  }
  const base = idx >= 0 ? all[idx] : null;

  const counts = normalizeCounts(src.counts || (base && base.counts), src.total);
  const total = counts.sum;
  const ratios = normalizeRatios(src.ratios || (base && base.ratios), counts, total);
  const yieldKg =
    src.yieldKg !== undefined && isFinite(Number(src.yieldKg))
      ? Number(src.yieldKg)
      : Math.round(total * (config.AVG_APPLE_WEIGHT_G / 1000) * 10) / 10;
  const engine = src.engine || (base && base.engine) || 'demo';
  const varietyKey = src.varietyKey || (plot && plot.varietyKey) || (base && base.varietyKey) || config.DEFAULT_VARIETY;
  const variety = config.getVariety(varietyKey);

  const rec = Object.assign({}, base || {}, src, {
    id: base ? base.id : uid('rec'),
    plotId: plotId,
    plotName: src.plotName || (plot && plot.name) || (base && base.plotName) || '未关联地块',
    varietyKey: varietyKey,
    varietyName: src.varietyName || variety.name,
    regionKey: src.regionKey || (plot && plot.regionKey) || (base && base.regionKey) || config.DEFAULT_REGION,
    createdAt: base ? base.createdAt : fmt.ymdhm(now),
    createdAtTs: base ? tsOf(base) : now.getTime(),
    source: src.source || (base && base.source) || 'camera',
    sourceLabel: SOURCE_LABELS[src.source || (base && base.source) || 'camera'] || '拍照',
    engine: engine,
    engineLabel: src.engineLabel || ENGINE_LABELS[engine] || '端侧模型',
    counts: { unripe: counts.unripe, mature: counts.mature, overripe: counts.overripe },
    total: total,
    ratios: ratios,
    yieldKg: Math.round(yieldKg * 10) / 10,
    avgWeightG: Number(src.avgWeightG) || config.AVG_APPLE_WEIGHT_G,
    advice: src.advice !== undefined ? src.advice : (base && base.advice) || null,
    detections: Array.isArray(src.detections) ? src.detections : (base && base.detections) || [],
  });
  delete rec.isSaved;

  if (idx >= 0) all[idx] = rec;
  else all.unshift(rec);
  writeAll(all);
  touchPlot(plotId, now);
  return rec;
}

/** 删除记录（记录删除不影响地块） */
function remove(id) {
  if (!id) return;
  const all = readAll();
  writeAll(all.filter((r) => r && r.id !== id));
}

/** 加权聚合：适熟 = 适熟果数 / 总果数，避免少样本记录把平均值带偏 */
function aggregate(records) {
  let apples = 0;
  let mature = 0;
  let total = 0;
  let yieldKg = 0;
  (records || []).forEach((r) => {
    if (!r) return;
    const c = r.counts || {};
    const t = Number(r.total) || (Number(c.unripe) || 0) + (Number(c.mature) || 0) + (Number(c.overripe) || 0);
    apples += t;
    total += t;
    mature += Number(c.mature) || 0;
    yieldKg += Number(r.yieldKg) || 0;
  });
  return {
    apples: apples,
    avgSuitable: total > 0 ? mature / total : 0,
    yieldKg: Math.round(yieldKg * 10) / 10,
  };
}

/**
 * 记录统计
 * @param {Object} [options] { plotId, excludeDemo } 扩展参数：不传为全部记录（与契约一致）
 *   excludeDemo=true 时只统计用户记录（示例记录不计入）
 * @returns {{count:number,totalApples:number,avgSuitable:number,yieldKg:number,byPlot:Array}}
 */
function stats(options) {
  const opt = options || {};
  const query = {};
  if (opt.plotId) query.plotId = opt.plotId;
  if (opt.excludeDemo) query.excludeDemo = true;
  const records = list(query);
  const agg = aggregate(records);
  const order = [];
  const groups = {};
  records.forEach((r) => {
    const key = r.plotId || '';
    if (!groups[key]) {
      groups[key] = {
        plotId: key,
        plotName: r.plotName || '未关联地块',
        count: 0,
        totalApples: 0,
        mature: 0,
        total: 0,
      };
      order.push(key);
    }
    const g = groups[key];
    const c = r.counts || {};
    const t = Number(r.total) || 0;
    g.count += 1;
    g.totalApples += t;
    g.total += t;
    g.mature += Number(c.mature) || 0;
  });
  const byPlot = order.map((key) => {
    const g = groups[key];
    return {
      plotId: g.plotId,
      plotName: g.plotName,
      count: g.count,
      totalApples: g.totalApples,
      avgSuitable: g.total > 0 ? g.mature / g.total : 0,
    };
  });
  byPlot.sort((a, b) => b.totalApples - a.totalApples || b.count - a.count);
  return {
    count: records.length,
    totalApples: agg.apples,
    avgSuitable: agg.avgSuitable,
    yieldKg: agg.yieldKg,
    byPlot: byPlot,
  };
}

const GROUP_ORDER = ['今天', '昨天', '最近 7 天', '更早'];

/**
 * 按日期分组（今天 / 昨天 / 最近 7 天 / 更早），使用 format.relativeGroup 判定
 * @param {Object} [options] { excludeDemo } excludeDemo=true 时剔除示例记录
 * @returns {Array<{label:string, items:Array}>}
 */
function listByDate(options) {
  const opt = options || {};
  const records = list(opt.excludeDemo ? { excludeDemo: true } : undefined);
  const groups = {};
  records.forEach((r) => {
    const label = fmt.relativeGroup(tsOf(r));
    if (!groups[label]) groups[label] = [];
    groups[label].push(r);
  });
  return GROUP_ORDER.filter((label) => groups[label] && groups[label].length).map((label) => ({
    label: label,
    items: groups[label],
  }));
}

/**
 * 内置示例记录（只读演示数据，来自 seed.buildDemo()，不读/不写用户存储，不计入统计）
 * @returns {Array} 4 条示例记录，按 createdAtTs 倒序
 */
function demoList() {
  const sd = seedRef();
  if (!sd || typeof sd.buildDemo !== 'function') return [];
  const data = sd.buildDemo();
  return sortDesc((data && data.records) || []);
}

/** 按 id 取内置示例记录（只读，不写存储）；不存在返回 null */
function demoGet(id) {
  if (!id) return null;
  const sd = seedRef();
  if (!sd || typeof sd.buildDemo !== 'function') return null;
  const data = sd.buildDemo();
  const list = (data && data.records) || [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === id) return list[i];
  }
  return null;
}

module.exports = {
  list,
  get,
  save,
  remove,
  stats,
  listByDate,
  demoList,
  demoGet,
  isDemoRecordId,
  ENGINE_LABELS,
};
