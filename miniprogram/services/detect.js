// services/detect.js — 识别链路服务（端侧 → 云端 → 演示数据）
// 页面只通过这里发起识别；所有结果在这里补齐 counts/ratios/total/detections/advice/yieldKg/engine 等字段。
// 模型口径：YOLO11n 单阶段检测（3 类 unripe/ripe/overripe）；内部统一为 unripe/mature/overripe，
// 模型类别名 'ripe' 在归一化时映射为 'mature'（适熟）。云端 engine 参数读 config.INFER.cloudEngine（默认 'det'）。
// 无 wx 环境（Node 单测）下所有 wx API 都会被安全降级，runDemo 可完整跑通。
const config = require('../config/index');
const api = require('./api');
const decision = require('./decision');
const inference = require('./inference');
const weatherService = require('./weather');
const marketService = require('./market');
const demoDetections = require('../data/demo-detections');
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const idUtil = require('../utils/id');

const ENGINE_LABELS = {
  device: '端侧模型',
  cloud: '云端识别',
  demo: '演示数据',
};

const CLASS_LABELS = ['unripe', 'mature', 'overripe'];

const DEMO_SAMPLE_KEYS = Object.keys(demoDetections);

// 示例照片展示标题：已知 key 用固定文案；若 data/demo-detections.js 换成新模型近景图/新 key，
// 优先用数据里的 title/label/name，缺失时按序号兜底，保证识别页示例横滑自动跟随数据更新。
const SAMPLE_TITLES = {
  orchard_ripe: '着色良好',
  orchard_mid: '中等着色',
  orchard_mixed: '混合成熟',
  orchard_green: '偏青待熟',
  closeup_mature: '近景 · 适熟',
  closeup_unripe: '近景 · 未熟',
  closeup_mixed: '近景 · 混合',
  closeup_overripe: '近景 · 过熟',
};

/**
 * 识别页要展示的示例 key：
 * 1) config.INFER.demoSampleKeys 显式指定（仅取存在于 demo 数据的 key）；
 * 2) 否则若存在 closeup_* 近景示例（新 YOLO11n 模型在近景图上效果更好），只展示近景示例；
 * 3) 否则展示 demo 数据中的全部示例（当前为 4 张果园示例）。
 */
function pickSampleKeys() {
  const configured = config.INFER && Array.isArray(config.INFER.demoSampleKeys) ? config.INFER.demoSampleKeys : [];
  const explicit = configured.filter((k) => demoDetections[k]);
  if (explicit.length) return explicit;
  const closeups = DEMO_SAMPLE_KEYS.filter((k) => k.indexOf('closeup') === 0);
  if (closeups.length) return closeups;
  return DEMO_SAMPLE_KEYS.slice();
}

/** 示例照片的展示信息（顺序与识别页横滑一致） */
const DEMO_SAMPLES = pickSampleKeys().map((key, index) => {
  const sample = demoDetections[key] || {};
  const counts = sample.counts || { unripe: 0, mature: 0, overripe: 0 };
  const total = Number(sample.total) || counts.unripe + counts.mature + counts.overripe || 0;
  return {
    key: key,
    title: SAMPLE_TITLES[key] || sample.title || sample.label || sample.name || '示例照片 ' + (index + 1),
    image: sample.image || '/images/samples/' + key + '.jpg',
    imageWidth: Number(sample.width) || 720,
    imageHeight: Number(sample.height) || 405,
    counts: counts,
    total: total,
    matureRatio: total ? counts.mature / total : 0,
  };
});

function errorOf(code, message, extra) {
  return Object.assign({ code: code, message: message }, extra || {});
}

function reasonText(err) {
  if (!err) return '未知原因';
  if (typeof err === 'string') return err;
  return String(err.message || err.errMsg || err.code || '未知原因');
}

function round(v, digits) {
  const p = Math.pow(10, digits === undefined ? 1 : digits);
  return Math.round(Number(v) * p) / p;
}

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

/** 容错 require：记录/地块服务可能晚于本服务就绪 */
function tryRequire(path) {
  try {
    return require(path);
  } catch (e) {
    return null;
  }
}

/** 从文件路径反查示例照片 key（包内绝对路径或文件名都支持） */
function resolveSampleKey(filePath) {
  const path = String(filePath || '');
  if (!path) return '';
  if (demoDetections[path]) return path;
  for (let i = 0; i < DEMO_SAMPLE_KEYS.length; i++) {
    const key = DEMO_SAMPLE_KEYS[i];
    const sample = demoDetections[key];
    if (sample && sample.image === path) return key;
  }
  for (let i = 0; i < DEMO_SAMPLE_KEYS.length; i++) {
    const key = DEMO_SAMPLE_KEYS[i];
    if (path.indexOf('/samples/' + key + '.') !== -1) return key;
  }
  return '';
}

/** 读取图片宽高（拿不到时返回 0，由调用方兜底） */
function readImageInfo(filePath) {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || !wx || typeof wx.getImageInfo !== 'function' || !filePath) {
      return resolve({ width: 0, height: 0 });
    }
    try {
      wx.getImageInfo({
        src: filePath,
        success(res) {
          resolve({ width: Number(res.width) || 0, height: Number(res.height) || 0 });
        },
        fail() {
          resolve({ width: 0, height: 0 });
        },
      });
    } catch (e) {
      resolve({ width: 0, height: 0 });
    }
  });
}

/**
 * 解析地块：支持传入完整地块对象 / plotId / 空
 * 空值回退到本地设置中的默认地区与品种（不阻塞识别）
 */
function resolvePlot(input) {
  if (input && typeof input === 'object' && input.name) return Promise.resolve(input);
  const plotId = typeof input === 'string' ? input : (input && input.id) || '';
  let plot = null;
  if (plotId) {
    const plots = tryRequire('./plots');
    if (plots && typeof plots.get === 'function') {
      try {
        plot = plots.get(plotId);
      } catch (e) {
        plot = null;
      }
    }
    if (!plot) {
      const list = storage.get('plots', []);
      plot = (list || []).find((p) => p && p.id === plotId) || null;
    }
  }
  if (plot) return Promise.resolve(plot);
  const settings = storage.get('settings', {}) || {};
  const regionKey = settings.regionKey || config.DEFAULT_REGION;
  const varietyKey = settings.varietyKey || config.DEFAULT_VARIETY;
  const region = config.getRegion(regionKey);
  const variety = config.getVariety(varietyKey);
  return Promise.resolve({
    id: plotId || '',
    name: '',
    varietyKey: variety.key,
    varietyName: variety.name,
    treeAge: 0,
    areaMu: 0,
    treeCount: 0,
    regionKey: region.key,
    regionName: region.name,
    note: '',
  });
}

function safeWeather(regionKey) {
  return Promise.resolve()
    .then(() => weatherService.getForecast(regionKey))
    .catch(() => null);
}

function safeMarket(plot) {
  return Promise.resolve()
    .then(() => marketService.getPrice(plot.regionKey, plot.varietyKey))
    .catch(() => null);
}

/** 只有未熟的演示框（用于极端兜底，正常不会用到） */
function emptyDetections() {
  return [];
}

/**
 * 把任意来源的检测框归一化为 left/top 0~1 的标准结构
 * label 统一为 unripe|mature|overripe：YOLO11n 原始标签 'ripe'（以及未知标签按 cls 兜底）→ 'mature'
 */
function normalizeDetections(list) {
  const source = Array.isArray(list) ? list : [];
  return source
    .map((item, index) => {
      if (!item) return null;
      const rawCls = Number(item.cls);
      const label = inference.mapLabel(item.label, isFinite(rawCls) ? rawCls : undefined);
      const x = clamp(item.x, 0, 1);
      const y = clamp(item.y, 0, 1);
      const w = clamp(item.w, 0, 1 - x);
      const h = clamp(item.h, 0, 1 - y);
      if (!(w > 0) || !(h > 0)) return null;
      return {
        id: index,
        cls: CLASS_LABELS.indexOf(label),
        label: label,
        conf: Number.isFinite(Number(item.conf)) ? Number(item.conf) : 0,
        x: round(x, 4),
        y: round(y, 4),
        w: round(w, 4),
        h: round(h, 4),
      };
    })
    .filter(Boolean);
}

/** 从检测框统计三档数量与占比 */
function aggregate(detections) {
  const counts = { unripe: 0, mature: 0, overripe: 0 };
  (detections || []).forEach((d) => {
    if (d && counts[d.label] !== undefined) counts[d.label] += 1;
  });
  const total = counts.unripe + counts.mature + counts.overripe;
  const ratios = {
    unripe: total ? counts.unripe / total : 0,
    mature: total ? counts.mature / total : 0,
    overripe: total ? counts.overripe / total : 0,
  };
  return { counts: counts, total: total, ratios: ratios };
}

function countOf(raw, fallback) {
  const n = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
  return isFinite(n) ? n : fallback;
}

/**
 * 归一化后端 /api/detect 响应（服务契约见 docs/DESIGN_SPEC.md 第 6 节 / server/inference/schema.py）
 * 兼容后端返回 engine='det'（YOLO11n 单阶段，新默认）与历史 'two-stage'；两者结果都按「云端识别」展示。
 * 兼容原始类别名 ripe / counts.ripe（YOLO11n names），统一映射为内部 mature 口径。
 * @param {Object} payload { ok, engine, device, elapsed_ms, image:{width,height}, counts, total, ratios, detections }
 * @param {Object} fallback { imageWidth, imageHeight }
 * @returns {{counts:Object, total:number, ratios:Object, detections:Array, image:{width,height}, elapsedMs:number}}
 */
function normalizeCloudResponse(payload, fallback) {
  const data = payload || {};
  const fb = fallback || {};
  const image = {
    width: Number(data.image && data.image.width) || Number(fb.imageWidth) || 0,
    height: Number(data.image && data.image.height) || Number(fb.imageHeight) || 0,
  };
  const detections = normalizeDetections(data.detections);
  const parsed = aggregate(detections);
  const rawCounts = data.counts || {};
  const counts = {
    unripe: countOf(rawCounts.unripe, parsed.counts.unripe),
    mature: countOf(rawCounts.mature, countOf(rawCounts.ripe, parsed.counts.mature)),
    overripe: countOf(rawCounts.overripe, parsed.counts.overripe),
  };
  let total = countOf(data.total, 0);
  if (!total) total = counts.unripe + counts.mature + counts.overripe;
  const ratios = {
    unripe: total ? counts.unripe / total : 0,
    mature: total ? counts.mature / total : 0,
    overripe: total ? counts.overripe / total : 0,
  };
  return {
    counts: counts,
    total: total,
    ratios: ratios,
    detections: detections,
    image: image,
    elapsedMs: countOf(data.elapsed_ms, 0),
  };
}

/** 生成演示数据 payload（来自 data/demo-detections.js 的离线标注） */
function demoPayload(sampleKey) {
  const key = demoDetections[sampleKey] ? sampleKey : DEMO_SAMPLE_KEYS[0];
  const sample = demoDetections[key] || { counts: { unripe: 0, mature: 0, overripe: 0 }, total: 0, detections: [] };
  const detections = normalizeDetections(sample.detections);
  const parsed = aggregate(detections);
  const counts = sample.counts || parsed.counts;
  const total = sample.total || parsed.total;
  const ratios = {
    unripe: total ? counts.unripe / total : 0,
    mature: total ? counts.mature / total : 0,
    overripe: total ? counts.overripe / total : 0,
  };
  return {
    key: key,
    counts: counts,
    total: total,
    ratios: ratios,
    detections: detections,
    image: { width: sample.width || 720, height: sample.height || 405 },
    elapsedMs: Math.round(420 + total * 8),
  };
}

/**
 * 统一生成识别结果对象（含 advice / yieldKg / engine 字段）
 * @param {Object} payload 归一化检测数据
 * @param {string} engine device|cloud|demo
 * @param {Object} meta { filePath, source, imageWidth, imageHeight, plot, weather, market, reasons, elapsedMs, sampleKey }
 */
function buildResult(payload, engine, meta) {
  const m = meta || {};
  const plot = m.plot || {};
  const now = new Date();
  const detections = payload.detections || emptyDetections();
  const counts = payload.counts || aggregate(detections).counts;
  const total = payload.total || counts.unripe + counts.mature + counts.overripe;
  const ratios =
    payload.ratios ||
    aggregate(detections).ratios;
  const imageWidth = Number(m.imageWidth) || Number(payload.image && payload.image.width) || 0;
  const imageHeight = Number(m.imageHeight) || Number(payload.image && payload.image.height) || 0;
  const advice = decision.buildDetectionAdvice(
    { counts: counts, ratios: ratios, total: total },
    { weather: m.weather, market: m.market, plot: plot, engine: engine, now: now }
  );
  const yieldKg = round((total * config.AVG_APPLE_WEIGHT_G) / 1000, 1);
  const reasons = (m.reasons || []).filter(Boolean);
  return {
    id: idUtil.uid('det'),
    plotId: plot.id || '',
    plotName: plot.name || '',
    varietyKey: plot.varietyKey || config.DEFAULT_VARIETY,
    varietyName: plot.varietyName || config.getVariety(config.DEFAULT_VARIETY).name,
    regionKey: plot.regionKey || config.DEFAULT_REGION,
    regionName: plot.regionName || config.getRegion(plot.regionKey || config.DEFAULT_REGION).name,
    createdAt: fmt.ymdhm(now),
    createdAtTs: now.getTime(),
    image: m.filePath || '',
    imageWidth: imageWidth,
    imageHeight: imageHeight,
    source: m.source || 'camera',
    engine: engine,
    engineLabel: ENGINE_LABELS[engine] || '识别',
    engineFallbackReason: reasons.join('；'),
    counts: counts,
    total: total,
    ratios: ratios,
    yieldKg: yieldKg,
    avgWeightG: config.AVG_APPLE_WEIGHT_G,
    advice: advice,
    detections: detections,
    elapsedMs: Math.max(1, Math.round(m.elapsedMs || payload.elapsedMs || 1)),
    isDemo: engine === 'demo',
    sampleKey: m.sampleKey || '',
  };
}

/**
 * 识别引擎链：相机/相册照片 = 端侧（能力支持即优先尝试，首次使用自动下载模型）→ 云端；
 * 示例照片 = 包内资源，直接使用离线演示数据（不上传、不调用端侧模型，保证无后端也能完整演示）。
 */
function buildEngineChain(options, sampleKey) {
  const opt = options || {};
  const forced = opt.engine && opt.engine !== 'auto' ? opt.engine : config.INFER.engine;
  const all = ['device', 'cloud', 'demo'];
  if (forced && all.indexOf(forced) >= 0) {
    if (forced === 'demo' && !sampleKey) return { engines: [], reasons: ['演示数据仅支持示例照片'] };
    return { engines: [forced], reasons: [] };
  }
  if (sampleKey) {
    return {
      engines: ['demo'],
      reasons: ['示例照片为包内资源，使用离线演示检测结果（不上传、不调用端侧模型）'],
    };
  }
  const engines = [];
  const reasons = [];
  const device = inference.probe();
  if (config.INFER.useDevice && device.supported) {
    // 能力可用即尝试端侧：模型未缓存时 predict 会先从 /models/apple_ripeness.onnx 下载并缓存
    engines.push('device');
  } else if (config.INFER.useDevice) {
    reasons.push('端侧：' + (device.reason || '不可用'));
  }
  if (api.isBackendEnabled()) {
    engines.push('cloud');
  } else {
    reasons.push('云端：推理服务未启用');
  }
  return { engines: engines, reasons: reasons };
}

function makeUploadFields(options, plot) {
  const opt = options || {};
  return {
    plotId: (plot && plot.id) || '',
    variety: (plot && plot.varietyKey) || config.DEFAULT_VARIETY,
    // 云端引擎：默认 'det'（YOLO11n 单阶段检测）；旧两阶段仅在 config.INFER.cloudEngine 显式设为 'two-stage' 时使用
    engine: opt.cloudEngine || config.INFER.cloudEngine || 'det',
  };
}

/**
 * 识别一张图片
 * @param {Object} options { filePath, imageWidth, imageHeight, source, plotId|plot, engine, sampleKey }
 * @returns {Promise<Object>} DetectResult
 */
function run(options) {
  const opt = options || {};
  const filePath = opt.filePath || '';
  if (!filePath) {
    return Promise.reject(errorOf('NO_IMAGE', '请先选择一张要识别的照片'));
  }
  const started = Date.now();
  const sampleKey = opt.sampleKey || resolveSampleKey(filePath);
  const source = opt.source || (sampleKey ? 'sample' : 'camera');

  return resolvePlot(opt.plot || opt.plotId).then((plot) => {
    const contextPromise = Promise.all([safeWeather(plot.regionKey), safeMarket(plot)]).then((pair) => ({
      weather: pair[0],
      market: pair[1],
    }));
    const imagePromise = readImageInfo(filePath).then((size) => {
      const demo = sampleKey ? demoDetections[sampleKey] : null;
      return {
        width: Number(opt.imageWidth) || size.width || (demo ? demo.width : 0),
        height: Number(opt.imageHeight) || size.height || (demo ? demo.height : 0),
      };
    });

    return Promise.all([contextPromise, imagePromise]).then((pair) => {
      const context = pair[0];
      const imageInfo = pair[1];
      const chain = buildEngineChain(opt, sampleKey);
      const reasons = chain.reasons.slice();
      const meta = {
        filePath: filePath,
        source: source,
        imageWidth: imageInfo.width,
        imageHeight: imageInfo.height,
        plot: plot,
        weather: context.weather,
        market: context.market,
        sampleKey: sampleKey,
        reasons: reasons,
      };

      function attempt(index) {
        if (index >= chain.engines.length) {
          const message =
            source === 'sample'
              ? '示例数据暂不可用，请稍后重试'
              : '识别服务未连接：请确认电脑端推理服务已启动（或改用示例照片体验）';
          return Promise.reject(errorOf('NO_ENGINE', message, { reasons: reasons.slice(), source: source }));
        }
        const engine = chain.engines[index];
        return runEngine(engine)
          .then((payload) => {
            const realElapsed = Date.now() - started;
            // 演示数据几乎是瞬时返回，用模拟耗时展示更接近真实推理的体验
            meta.elapsedMs =
              engine === 'demo' ? Math.max(Number(payload.elapsedMs) || 0, realElapsed) : realElapsed;
            return buildResult(payload, engine, meta);
          })
          .catch((err) => {
            reasons.push(ENGINE_LABELS[engine] + '不可用：' + reasonText(err));
            return attempt(index + 1);
          });
      }

      function runEngine(engine) {
        if (engine === 'device') {
          return inference.predict(filePath, { width: imageInfo.width, height: imageInfo.height }).then((out) => {
            const detections = normalizeDetections(out.detections);
            const parsed = aggregate(detections);
            return Object.assign({}, parsed, {
              detections: detections,
              image: out.image || { width: imageInfo.width, height: imageInfo.height },
              elapsedMs: out.elapsedMs,
            });
          });
        }
        if (engine === 'cloud') {
          return api
            .uploadDetect(filePath, makeUploadFields(opt, plot))
            .then((payload) => normalizeCloudResponse(payload, imageInfo));
        }
        return Promise.resolve(demoPayload(sampleKey));
      }

      return attempt(0);
    });
  });
}

/**
 * 直接跑示例照片的离线演示（不依赖后端 / 端侧）
 * @param {string} sampleKey orchard_ripe|orchard_mid|orchard_mixed|orchard_green
 * @returns {Promise<Object>} DetectResult
 */
function runDemo(sampleKey) {
  const key = demoDetections[sampleKey] ? sampleKey : DEMO_SAMPLE_KEYS[0];
  const sample = demoDetections[key] || {};
  const started = Date.now();
  return resolvePlot(null).then((plot) =>
    Promise.all([safeWeather(plot.regionKey), safeMarket(plot)]).then((pair) => {
      const payload = demoPayload(key);
      const elapsed = Math.max(payload.elapsedMs, Date.now() - started);
      return buildResult(payload, 'demo', {
        filePath: sample.image || '/images/samples/' + key + '.jpg',
        source: 'sample',
        imageWidth: sample.width || 720,
        imageHeight: sample.height || 405,
        plot: plot,
        weather: pair[0],
        market: pair[1],
        reasons: ['离线演示数据：来自验证集标注框，用于无后端时完整演示'],
        elapsedMs: elapsed,
        sampleKey: key,
      });
    })
  );
}

/**
 * 当前可用的识别引擎状态
 * @param {boolean} [force] 是否强制重新探测云端（跳过 30 秒健康缓存）
 * @returns {Promise<{mode:'device'|'cloud'|'demo', label:string, detail:string, reason:string}>}
 */
function getEngineStatus(force) {
  const device = inference.probe();
  if (device.ready) {
    return Promise.resolve({
      mode: 'device',
      label: ENGINE_LABELS.device,
      detail: '本地 ONNX 推理 · 照片不上传',
      reason: '',
    });
  }
  if (!api.isBackendEnabled()) {
    return Promise.resolve({
      mode: 'demo',
      label: ENGINE_LABELS.demo,
      detail: '推理服务未启用 · 示例照片可体验',
      reason: '云端：推理服务未启用',
    });
  }
  return api
    .getHealth(!!force)
    .then((health) => {
      if (health && health.ok) {
        return {
          mode: 'cloud',
          label: ENGINE_LABELS.cloud,
          detail:
            device.supported && !device.ready
              ? '端侧模型首次识别时自动下载 · 当前可先用电脑端推理'
              : '电脑端推理服务在线 · 单张约 1~3 秒',
          reason: device.reason || '',
        };
      }
      // 后端 HTTP 已连通，但 /api/health 返回 ok:false（最常见是模型未加载）。
      const reason =
        (health && (health.load_error || health.reason || health.error)) || '后端健康检查异常';
      const modelError = /models not loaded|ultralytics|ModuleNotFound|load_error/i.test(String(reason));
      return {
        mode: 'demo',
        label: modelError ? '后端已连接 · 模型未加载' : '后端异常',
        detail: (modelError ? '服务器已连接，但模型加载失败：' : '服务器已连接，但后端异常：') + reason,
        reason: String(reason),
      };
    })
    .catch(() => ({
      mode: 'demo',
      label: ENGINE_LABELS.demo,
      detail: '推理服务未连接 · 示例照片可体验',
      reason: '推理服务未连接',
    }));
}

/**
 * 把拍照/相册的临时图片转为持久文件（失败或不支持时返回原路径）
 * @param {string} tempFilePath
 * @returns {Promise<string>}
 */
function saveTempImage(tempFilePath) {
  return new Promise((resolve) => {
    const path = String(tempFilePath || '');
    if (!path) return resolve('');
    if (typeof wx === 'undefined' || !wx || typeof wx.getFileSystemManager !== 'function') {
      return resolve(path);
    }
    try {
      const fs = wx.getFileSystemManager();
      if (typeof fs.saveFile !== 'function') return resolve(path);
      fs.saveFile({
        tempFilePath: path,
        success(res) {
          resolve(res && res.savedFilePath ? res.savedFilePath : path);
        },
        fail() {
          resolve(path);
        },
      });
    } catch (e) {
      resolve(path);
    }
  });
}

module.exports = {
  ENGINE_LABELS,
  DEMO_SAMPLES,
  run,
  runDemo,
  getEngineStatus,
  saveTempImage,
  // 供页面/测试复用的纯函数与工具
  resolveSampleKey,
  normalizeCloudResponse,
  normalizeDetections,
  aggregate,
  demoPayload,
  buildResult,
  resolvePlot,
  readImageInfo,
};
