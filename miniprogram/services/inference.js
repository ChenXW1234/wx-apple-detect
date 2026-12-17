// services/inference.js — 端侧推理（微信 wx.createInferenceSession）
// 能力探测 → ONNX 模型下载缓存 → 预处理 → 推理 → YOLO11/YOLOv8 输出解码 / NMS。
// 端侧模型为 YOLO11n 单阶段检测（3 类：unripe/ripe/overripe），输出布局与 YOLOv8 相同（[1, 4+nc, anchors]，通道优先）。
// 前端内部统一使用 unripe / mature / overripe 三档，模型类别名 'ripe' 会映射为内部 'mature'（适熟）。
// 设计原则：任何异常都必须静默降级（reject 带可读原因），绝不再抛出未捕获异常阻塞识别主链路。
// 纯函数（letterbox / rgbaToTensor / decodeYoloOutput / nms / iou / mapLabel）无 wx 依赖，可用 Node 单测。
const config = require('../config/index');

const CLASS_LABELS = ['unripe', 'mature', 'overripe'];
const CLASS_NAMES = ['未熟', '适熟', '过熟'];

// 模型原始类别名 → 内部标准标签（YOLO11n：unripe/ripe/overripe；兼容旧模型的 mature）
const CLASS_ALIASES = {
  unripe: 'unripe',
  ripe: 'mature',
  mature: 'mature',
  overripe: 'overripe',
};
const DEFAULT_MODEL_CLASS_NAMES = ['unripe', 'ripe', 'overripe'];

const DEFAULT_INPUT_SIZE = config.INFER.inputSize || 640;

/** 端侧模型输出类别顺序（来自 config.INFER.deviceClassNames，缺省 YOLO11n 的 unripe/ripe/overripe） */
function getModelClassNames() {
  const names = config.INFER && config.INFER.deviceClassNames;
  if (Array.isArray(names) && names.length) return names.slice();
  return DEFAULT_MODEL_CLASS_NAMES.slice();
}

/**
 * 模型类别名 / 类别下标 → 内部标准标签 unripe|mature|overripe
 * @param {string} [rawLabel] 模型原始类别名，如 'ripe'
 * @param {number} [clsIndex] 类别下标（原始类别名为空或未知时按内部顺序兜底）
 */
function mapLabel(rawLabel, clsIndex) {
  const key = String(rawLabel === undefined || rawLabel === null ? '' : rawLabel)
    .trim()
    .toLowerCase();
  if (CLASS_ALIASES[key]) return CLASS_ALIASES[key];
  const idx = Math.round(Number(clsIndex));
  if (isFinite(idx) && idx >= 0 && idx < CLASS_LABELS.length) return CLASS_LABELS[idx];
  return 'unripe';
}

function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

function fsManager() {
  if (!hasWx() || typeof wx.getFileSystemManager !== 'function') return null;
  try {
    return wx.getFileSystemManager();
  } catch (e) {
    return null;
  }
}

function userDataPath() {
  if (!hasWx() || !wx.env || !wx.env.USER_DATA_PATH) return '';
  return String(wx.env.USER_DATA_PATH).replace(/\/+$/, '');
}

/** 端侧模型文件名：由 config.INFER.deviceModelUrl 末段决定（默认 apple_ripeness.onnx） */
function modelFileName() {
  const url = String((config.INFER && config.INFER.deviceModelUrl) || '');
  const clean = url.split('?')[0].split('#')[0];
  const name = clean.substring(clean.lastIndexOf('/') + 1);
  return name || 'apple_ripeness.onnx';
}

/**
 * 端侧模型缓存路径（用户目录不可用时返回 ''）
 * 缓存文件名跟随 deviceModelUrl：模型 URL/文件名变更（如旧 yolov8n_apple.onnx → apple_ripeness.onnx）
 * 后旧缓存不再命中，会重新下载新模型，避免误用旧权重。
 */
function modelCachePath() {
  const base = userDataPath();
  if (!base) return '';
  return base + '/models/' + modelFileName();
}

/** 模型是否已缓存到本地 */
function isModelCached() {
  const path = modelCachePath();
  const fs = fsManager();
  if (!path || !fs) return false;
  try {
    fs.accessSync(path);
    return true;
  } catch (e) {
    return false;
  }
}

/** 是否运行在微信开发者工具（工具端不支持/不稳定支持端侧推理，统一走云端或演示，避免无谓等待） */
function isDevtools() {
  if (!hasWx()) return false;
  try {
    if (typeof wx.getDeviceInfo === 'function') {
      const info = wx.getDeviceInfo() || {};
      return String(info.platform || '') === 'devtools';
    }
    if (typeof wx.getSystemInfoSync === 'function') {
      return String((wx.getSystemInfoSync() || {}).platform || '') === 'devtools';
    }
  } catch (e) {
    /* ignore */
  }
  return false;
}

/**
 * 端侧能力探测（同步、无副作用）
 * 支持条件：真机微信（非开发者工具）+ wx.createInferenceSession + wx.createOffscreenCanvas；
 * 模型是否已缓存决定 ready（未缓存时首次识别会先下载 /models/apple_ripeness.onnx）。
 * @returns {{supported:boolean, modelCached:boolean, ready:boolean, reason:string}}
 */
function probe() {
  const devtools = isDevtools();
  const supported =
    hasWx() &&
    !devtools &&
    typeof wx.createInferenceSession === 'function' &&
    typeof wx.createOffscreenCanvas === 'function';
  let reason = '';
  if (!hasWx()) {
    reason = '非微信环境，端侧推理不可用';
  } else if (devtools) {
    reason = '开发者工具不支持端侧推理，使用云端/演示数据';
  } else if (!supported) {
    reason = '当前微信基础库不支持端侧推理能力';
  } else if (!isModelCached()) {
    reason = '端侧模型尚未下载缓存';
  }
  return { supported: supported, modelCached: supported && isModelCached(), ready: supported && isModelCached(), reason: reason };
}

function isSupported() {
  return probe().supported;
}

function apiBase() {
  return String(config.API.baseUrl || '').replace(/\/+$/, '');
}

function localPathError(code, message) {
  return { code: code, message: message };
}

/**
 * 确保端侧 ONNX 模型已缓存（首次使用会下载到 USER_DATA_PATH）
 * @returns {Promise<string>} 模型本地路径
 */
function ensureModel() {
  return new Promise((resolve, reject) => {
    const path = modelCachePath();
    const fs = fsManager();
    if (!path || !fs) {
      return reject(localPathError('NO_FS', '当前环境没有可写的用户目录，无法缓存端侧模型'));
    }
    if (isModelCached()) return resolve(path);
    if (typeof wx.downloadFile !== 'function') {
      return reject(localPathError('NO_DOWNLOAD', '当前基础库不支持下载模型文件'));
    }
    const url = apiBase() + (config.INFER.deviceModelUrl || '/models/apple_ripeness.onnx');
    if (!apiBase()) return reject(localPathError('NO_SERVER', '未配置推理服务地址，无法下载端侧模型'));

    wx.downloadFile({
      url: url,
      timeout: 60000,
      success(res) {
        if (res.statusCode !== 200 || !res.tempFilePath) {
          return reject(localPathError('DOWNLOAD', '端侧模型下载失败（' + (res.statusCode || '未知') + '）'));
        }
        try {
          const dir = path.slice(0, path.lastIndexOf('/'));
          try {
            fs.mkdirSync(dir, true);
          } catch (e) {
            /* 目录可能已存在 */
          }
          fs.saveFile({
            tempFilePath: res.tempFilePath,
            filePath: path,
            success() {
              resolve(path);
            },
            fail() {
              reject(localPathError('SAVE', '端侧模型保存失败'));
            },
          });
        } catch (e) {
          reject(localPathError('SAVE', '端侧模型保存失败'));
        }
      },
      fail() {
        reject(localPathError('NETWORK', '端侧模型下载失败，请检查网络或推理服务是否在线'));
      },
    });
  });
}

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function round(v, digits) {
  const p = Math.pow(10, digits === undefined ? 4 : digits);
  return Math.round(Number(v) * p) / p;
}

/**
 * letterbox 缩放参数（保持比例、居中补边）
 * @returns {{scale:number, padX:number, padY:number, width:number, height:number, inputSize:number}}
 */
function letterbox(srcW, srcH, dstSize) {
  const dst = Math.max(1, Math.round(Number(dstSize) || DEFAULT_INPUT_SIZE));
  const sw = Math.max(1, Number(srcW) || 1);
  const sh = Math.max(1, Number(srcH) || 1);
  const scale = Math.min(dst / sw, dst / sh);
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  return {
    scale: scale,
    padX: Math.floor((dst - width) / 2),
    padY: Math.floor((dst - height) / 2),
    width: width,
    height: height,
    inputSize: dst,
  };
}

/**
 * RGBA 像素 → YOLO 输入张量（CHW，RGB，0~1）
 * @param {Uint8ClampedArray|Uint8Array|Array<number>} rgba 长度 = w*h*4
 * @param {number} width
 * @param {number} height
 * @returns {Float32Array}
 */
function rgbaToTensor(rgba, width, height) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const out = new Float32Array(3 * w * h);
  const plane = w * h;
  const len = Math.min(rgba ? rgba.length : 0, w * h * 4);
  for (let i = 0; i < len; i += 4) {
    const p = i >> 2;
    out[p] = (rgba[i] || 0) / 255;
    out[plane + p] = (rgba[i + 1] || 0) / 255;
    out[plane * 2 + p] = (rgba[i + 2] || 0) / 255;
  }
  return out;
}

/** 将任意嵌套数组 / TypedArray / ArrayBuffer 拍平为数值数组 */
function flattenNumbers(data) {
  if (!data) return [];
  if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
    return Array.prototype.slice.call(new Float32Array(data));
  }
  if (typeof Float32Array !== 'undefined' && data instanceof Float32Array) {
    return Array.prototype.slice.call(data);
  }
  if (data.buffer && typeof data.length === 'number' && typeof data.BYTES_PER_ELEMENT === 'number') {
    return Array.prototype.slice.call(data);
  }
  if (Array.isArray(data)) {
    const out = [];
    const stack = [data];
    while (stack.length) {
      const cur = stack.pop();
      for (let i = 0; i < cur.length; i++) {
        const v = cur[i];
        if (Array.isArray(v)) stack.push(v);
        else out.push(Number(v));
      }
    }
    return out;
  }
  if (data.data) return flattenNumbers(data.data);
  return [];
}

/** 两个框（左上角 x,y + w,h，像素坐标）的 IoU */
function iou(a, b) {
  if (!a || !b) return 0;
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const iw = Math.min(ax2, bx2) - Math.max(a.x, b.x);
  const ih = Math.min(ay2, by2) - Math.max(a.y, b.y);
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 按类别 NMS
 * @param {Array<{x:number,y:number,w:number,h:number,conf:number,cls:number}>} boxes 像素坐标
 * @param {number} iouThreshold
 * @param {number} maxDet
 * @returns {Array} 保留框（按 conf 降序）
 */
function nms(boxes, iouThreshold, maxDet) {
  const thr = iouThreshold === undefined ? config.INFER.iouThreshold || 0.7 : Number(iouThreshold);
  const limit = Math.max(1, Math.round(Number(maxDet) || config.INFER.maxDet || 100));
  const sorted = (boxes || [])
    .filter((b) => b && isFinite(b.x) && isFinite(b.y) && b.w > 0 && b.h > 0)
    .sort((a, b) => b.conf - a.conf);
  const kept = [];
  for (let i = 0; i < sorted.length; i++) {
    const candidate = sorted[i];
    let suppressed = false;
    for (let k = 0; k < kept.length; k++) {
      const winner = kept[k];
      if (winner.cls !== candidate.cls) continue;
      if (iou(winner, candidate) > thr) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(candidate);
      if (kept.length >= limit) break;
    }
  }
  return kept;
}

/**
 * YOLO11 / YOLOv8 输出解码（纯函数；两者检测头输出布局一致）
 * 支持两种常见布局：
 *  - 'v8'（默认）：[1, 4+nc, anchors]，通道优先（Ultralytics YOLOv8 / YOLO11 导出默认）
 *  - 'v5'：[1, anchors, 5+nc]，带 objectness
 * 类别标签经 mapLabel 归一化：模型 names 中的 'ripe' 会输出为内部标签 'mature'。
 * @param {Array|TypedArray|ArrayBuffer} output 模型原始输出
 * @param {Object} opts { numClasses=3, classNames, inputSize=640, confThreshold, iouThreshold, maxDet,
 *                        layout, letterbox:{scale,padX,padY}, imageWidth, imageHeight }
 * @returns {Array} 归一化 left/top 检测框 [{id,cls,label,conf,x,y,w,h}]，label 为 unripe|mature|overripe
 */
function decodeYoloOutput(output, opts) {
  const o = opts || {};
  const classNames = Array.isArray(o.classNames) && o.classNames.length ? o.classNames : getModelClassNames();
  const numClasses = Math.max(1, Number(o.numClasses) || classNames.length || CLASS_LABELS.length);
  const layout = o.layout === 'v5' ? 'v5' : 'v8';
  const confThreshold =
    o.confThreshold === undefined ? Number(config.INFER.confThreshold) || 0.25 : Number(o.confThreshold);
  const iouThreshold = o.iouThreshold === undefined ? Number(config.INFER.iouThreshold) || 0.7 : Number(o.iouThreshold);
  const maxDet = o.maxDet === undefined ? Number(config.INFER.maxDet) || 100 : Number(o.maxDet);
  const imageWidth = Math.max(1, Number(o.imageWidth) || Number(o.inputSize) || DEFAULT_INPUT_SIZE);
  const imageHeight = Math.max(1, Number(o.imageHeight) || Number(o.inputSize) || DEFAULT_INPUT_SIZE);
  const lb = o.letterbox || letterbox(imageWidth, imageHeight, o.inputSize || DEFAULT_INPUT_SIZE);
  const scale = Number(lb.scale) > 0 ? Number(lb.scale) : 1;
  const padX = Number(lb.padX) || 0;
  const padY = Number(lb.padY) || 0;

  const data = flattenNumbers(output);
  const attrs = layout === 'v5' ? 5 + numClasses : 4 + numClasses;
  const anchors = Math.floor(data.length / attrs);
  if (!data.length || anchors <= 0) return [];

  const raw = [];
  for (let a = 0; a < anchors; a++) {
    let bestCls = -1;
    let bestScore = 0;
    let cx;
    let cy;
    let bw;
    let bh;
    if (layout === 'v5') {
      const base = a * attrs;
      const objectness = Number(data[base + 4]) || 0;
      if (objectness <= 0) continue;
      for (let c = 0; c < numClasses; c++) {
        const score = (Number(data[base + 5 + c]) || 0) * objectness;
        if (score > bestScore) {
          bestScore = score;
          bestCls = c;
        }
      }
      cx = Number(data[base]) || 0;
      cy = Number(data[base + 1]) || 0;
      bw = Number(data[base + 2]) || 0;
      bh = Number(data[base + 3]) || 0;
    } else {
      for (let c = 0; c < numClasses; c++) {
        const score = Number(data[(4 + c) * anchors + a]) || 0;
        if (score > bestScore) {
          bestScore = score;
          bestCls = c;
        }
      }
      cx = Number(data[a]) || 0;
      cy = Number(data[anchors + a]) || 0;
      bw = Number(data[2 * anchors + a]) || 0;
      bh = Number(data[3 * anchors + a]) || 0;
    }
    if (bestCls < 0 || bestScore < confThreshold || bw <= 0 || bh <= 0) continue;
    // letterbox 坐标 → 原图像素坐标（左上角）
    raw.push({
      cls: bestCls,
      conf: bestScore,
      x: (cx - bw / 2 - padX) / scale,
      y: (cy - bh / 2 - padY) / scale,
      w: bw / scale,
      h: bh / scale,
    });
  }

  const kept = nms(raw, iouThreshold, maxDet);
  return kept.map((box, index) => {
    const x = clamp(box.x / imageWidth, 0, 1);
    const y = clamp(box.y / imageHeight, 0, 1);
    const w = clamp(box.w / imageWidth, 0, 1 - x);
    const h = clamp(box.h / imageHeight, 0, 1 - y);
    // 原始类别名（如 'ripe'）→ 内部标准标签（'mature'）；未识别的类别名按下标兜底
    const rawName = classNames[box.cls] !== undefined ? classNames[box.cls] : '';
    const label = mapLabel(rawName, box.cls);
    return {
      id: index,
      cls: CLASS_LABELS.indexOf(label),
      label: label,
      conf: round(box.conf, 4),
      x: round(x, 4),
      y: round(y, 4),
      w: round(w, 4),
      h: round(h, 4),
    };
  });
}

/** 通过 offscreen canvas 把图片画成 letterbox 输入并取像素 */
function prepareInput(filePath, inputSize, imageSize) {
  return new Promise((resolve, reject) => {
    if (!hasWx() || typeof wx.createOffscreenCanvas !== 'function') {
      return reject(localPathError('NO_CANVAS', '当前环境不支持端侧图片预处理'));
    }
    let canvas;
    try {
      canvas = wx.createOffscreenCanvas({ type: '2d', width: inputSize, height: inputSize });
    } catch (e) {
      return reject(localPathError('NO_CANVAS', '端侧图片预处理失败'));
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return reject(localPathError('NO_CANVAS', '端侧图片预处理失败'));
    const img = typeof canvas.createImage === 'function' ? canvas.createImage() : null;
    if (!img) return reject(localPathError('NO_CANVAS', '端侧图片预处理失败'));
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(localPathError('IMAGE_TIMEOUT', '读取图片超时'));
      }
    }, 8000);
    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    }
    img.onerror = function () {
      fail(localPathError('IMAGE', '图片解码失败，无法在端侧处理'));
    };
    img.onload = function () {
      if (settled) return;
      try {
        const srcW = Math.max(1, Number(imageSize && imageSize.width) || img.width || 1);
        const srcH = Math.max(1, Number(imageSize && imageSize.height) || img.height || 1);
        const lb = letterbox(srcW, srcH, inputSize);
        ctx.fillStyle = '#727272';
        ctx.fillRect(0, 0, inputSize, inputSize);
        ctx.drawImage(img, lb.padX, lb.padY, lb.width, lb.height);
        const imageData = typeof ctx.getImageData === 'function' ? ctx.getImageData(0, 0, inputSize, inputSize) : null;
        if (!imageData || !imageData.data) {
          return fail(localPathError('NO_IMAGEDATA', '端侧无法读取图片像素'));
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          tensor: rgbaToTensor(imageData.data, inputSize, inputSize),
          letterbox: lb,
          imageWidth: srcW,
          imageHeight: srcH,
        });
      } catch (e) {
        fail(localPathError('PREPROCESS', '端侧图片预处理失败'));
      }
    };
    try {
      img.src = filePath;
    } catch (e) {
      fail(localPathError('IMAGE', '图片读取失败'));
    }
  });
}

/** 创建并运行端侧推理 session */
function runSession(modelPath, input, inputSize) {
  return new Promise((resolve, reject) => {
    if (!hasWx() || typeof wx.createInferenceSession !== 'function') {
      return reject(localPathError('UNSUPPORTED', '当前基础库不支持端侧推理'));
    }
    let session;
    let settled = false;
    let timer = null;
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (session && typeof session.destroy === 'function') session.destroy();
      } catch (e) {
        /* ignore */
      }
      fn(value);
    }
    try {
      session = wx.createInferenceSession({ model: modelPath, precisionLevel: 0, allowNPU: false, allowQuantize: false });
    } catch (e) {
      return reject(localPathError('SESSION', '端侧模型加载失败'));
    }
    timer = setTimeout(() => finish(reject, localPathError('TIMEOUT', '端侧推理超时')), 20000);
    const onOutput = (res) => {
      try {
        const outputs = (res && res.outputs) || [];
        const first = outputs[0];
        if (!first || (!first.data && !first.length)) {
          return finish(reject, localPathError('OUTPUT', '端侧推理没有返回有效结果'));
        }
        finish(resolve, first.data || first);
      } catch (e) {
        finish(reject, localPathError('OUTPUT', '端侧推理输出解析失败'));
      }
    };
    const start = () => {
      try {
        const request = {
          inputs: [{ name: 'images', shape: [1, 3, inputSize, inputSize], data: input }],
        };
        const maybe = session.run(request, onOutput);
        if (maybe && typeof maybe.then === 'function') {
          maybe.then(onOutput).catch((err) => finish(reject, localPathError('RUN', '端侧推理失败：' + reasonText(err))));
        }
      } catch (e) {
        finish(reject, localPathError('RUN', '端侧推理失败'));
      }
    };
    try {
      if (typeof session.onError === 'function') {
        session.onError((err) => finish(reject, localPathError('RUN', '端侧推理失败：' + reasonText(err))));
      }
      if (typeof session.onLoad === 'function') session.onLoad(start);
      else start();
    } catch (e) {
      finish(reject, localPathError('RUN', '端侧推理初始化失败'));
    }
  });
}

function reasonText(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  return String(err.message || err.errMsg || err.code || '未知错误');
}

/**
 * 端侧识别入口：能力/模型/预处理/推理任一环节失败都会 reject，由 services/detect.js 决定降级
 * @param {string} filePath 图片本地路径
 * @param {{width:number,height:number}} [imageSize] 原图尺寸
 * @returns {Promise<{detections:Array, image:{width,height}, elapsedMs:number, letterbox:Object}>}
 */
function predict(filePath, imageSize) {
  const started = Date.now();
  const capability = probe();
  if (!capability.supported) {
    return Promise.reject(localPathError('UNSUPPORTED', capability.reason || '当前基础库不支持端侧推理'));
  }
  const inputSize = DEFAULT_INPUT_SIZE;
  return ensureModel()
    .then((modelPath) => prepareInput(filePath, inputSize, imageSize).then((input) => ({ modelPath: modelPath, input: input })))
    .then((bundle) => {
      const classNames = getModelClassNames();
      return runSession(bundle.modelPath, bundle.input.tensor, inputSize).then((output) => {
        const detections = decodeYoloOutput(output, {
          numClasses: classNames.length,
          classNames: classNames,
          inputSize: inputSize,
          confThreshold: config.INFER.confThreshold,
          iouThreshold: config.INFER.iouThreshold,
          maxDet: config.INFER.maxDet,
          letterbox: bundle.input.letterbox,
          imageWidth: bundle.input.imageWidth,
          imageHeight: bundle.input.imageHeight,
        });
        return {
          detections: detections,
          image: { width: bundle.input.imageWidth, height: bundle.input.imageHeight },
          elapsedMs: Math.max(1, Date.now() - started),
        };
      });
    })
    .catch((err) => {
      throw {
        code: (err && err.code) || 'DEVICE',
        message: (err && err.message) || '端侧推理不可用',
      };
    });
}

module.exports = {
  CLASS_LABELS,
  CLASS_NAMES,
  CLASS_ALIASES,
  isSupported,
  probe,
  ensureModel,
  predict,
  mapLabel,
  getModelClassNames,
  modelFileName,
  isDevtools,
  letterbox,
  rgbaToTensor,
  decodeYoloOutput,
  nms,
  iou,
  modelCachePath,
  isModelCached,
};
