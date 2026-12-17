// miniprogram/services/__tests__/detect.test.js
// 识别链路 Node 单测：mock 全局 wx（内存存储 + 文件系统），验证 demo 结果结构、
// 云端响应归一化（engine=det / 旧 two-stage）、YOLO11n 类别映射（ripe→mature）、端侧模型缓存与下载、
// 端侧解码 / NMS / letterbox 纯函数，以及设备→云端→演示降级行为。
// 运行：node miniprogram/services/__tests__/detect.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

/* ---------------- 全局 wx mock ---------------- */
const memory = new Map();
const cachedFiles = new Set(); // 模拟 USER_DATA_PATH 下已存在的文件（端侧模型缓存）
let savedCounter = 0;

function fsMock() {
  return {
    accessSync(filePath) {
      if (!cachedFiles.has(filePath)) throw new Error('ENOENT');
    },
    mkdirSync() {},
    unlinkSync(filePath) {
      cachedFiles.delete(filePath);
    },
    saveFile(options) {
      if (options && options.filePath) {
        // 端侧模型下载后保存到缓存路径
        cachedFiles.add(options.filePath);
        if (typeof options.success === 'function') options.success({ savedFilePath: options.filePath });
        return;
      }
      savedCounter += 1;
      const savedFilePath = '/mock-user-data/saved_' + savedCounter + '.jpg';
      if (options && typeof options.success === 'function') options.success({ savedFilePath: savedFilePath });
    },
  };
}

global.wx = {
  getStorageSync(key) {
    return memory.has(key) ? memory.get(key) : '';
  },
  setStorageSync(key, value) {
    memory.set(key, value);
  },
  removeStorageSync(key) {
    memory.delete(key);
  },
  getStorageInfoSync() {
    return { keys: Array.from(memory.keys()), currentSize: 1, limitSize: 10240 };
  },
  env: { USER_DATA_PATH: '/mock-user-data' },
  getWindowInfo() {
    return { pixelRatio: 2 };
  },
  getFileSystemManager: fsMock,
  // 注意：不提供 uploadFile / request / createInferenceSession —— 模拟“无后端 + 不支持端侧”的离线环境
};

const detect = require('../detect');
const inference = require('../inference');
const seed = require('../../data/seed');
const demo = require('../../data/demo-detections');
const config = require('../../config/index');

/* ---------------- 轻量测试框架 ---------------- */
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed += 1;
    failures.push({ name: name, error: err });
    console.log('  ✗ ' + name + ' → ' + (err && err.message));
  }
}

function near(actual, expected, tolerance, label) {
  const diff = Math.abs(Number(actual) - Number(expected));
  assert.ok(diff <= (tolerance === undefined ? 0.001 : tolerance), (label || '数值') + ' 期望 ' + expected + '，实际 ' + actual);
}

/* ---------------- 用例 ---------------- */
async function main() {
  console.log('识别链路单测开始（离线环境：无后端 / 无端侧推理）');
  seed.ensure();
  // 示例数据可能随模型/演示图更新而替换（如旧果园大图 → 新模型近景图），用例从当前数据动态取值，不写死 key/数量
  const sampleKeys = Object.keys(demo);
  const firstKey = sampleKeys[0];
  const firstSample = demo[firstKey];
  const secondKey = sampleKeys[Math.min(1, sampleKeys.length - 1)];

  await test('DEMO_SAMPLES 覆盖示例照片、图片文件存在且坐标均在 0~1', () => {
    assert.ok(sampleKeys.length >= 1, 'data/demo-detections.js 不应为空');
    // 识别页示例选择规则：显式配置 > closeup_* 近景示例 > 全部示例
    const configured = (config.INFER.demoSampleKeys || []).filter((k) => demo[k]);
    const closeupKeys = sampleKeys.filter((k) => k.indexOf('closeup') === 0);
    const expectedKeys = configured.length ? configured : closeupKeys.length ? closeupKeys : sampleKeys;
    assert.deepStrictEqual(detect.DEMO_SAMPLES.map((s) => s.key), expectedKeys, 'DEMO_SAMPLES 选出的示例 key 应符合约定');
    assert.ok(detect.DEMO_SAMPLES.length >= 1);
    detect.DEMO_SAMPLES.forEach((s) => {
      assert.ok(demo[s.key], 'DEMO_SAMPLES key 不在 demo 数据中: ' + s.key);
      assert.ok(s.title, s.key + ' 缺少展示标题');
      assert.strictEqual(s.image, demo[s.key].image || s.image, s.key + ' 图片路径应与 demo 数据一致');
      assert.ok(s.image.indexOf('/images/') === 0, s.key + ' 图片应为包内路径');
      const file = path.join(__dirname, '..', '..', s.image.replace(/^\//, ''));
      assert.ok(fs.existsSync(file), s.key + ' 示例图片文件缺失: ' + s.image);
      assert.ok(s.total > 0, s.key + ' 应有检测数量');
    });
    Object.keys(demo).forEach((key) => {
      demo[key].detections.forEach((d) => {
        assert.ok(d.x >= 0 && d.x <= 1 && d.y >= 0 && d.y <= 1, key + ' x/y 越界');
        assert.ok(d.x + d.w <= 1.0001 && d.y + d.h <= 1.0001, key + ' 框超出图片范围');
      });
    });
  });

  await test('getEngineStatus 离线时降级为 demo', async () => {
    const status = await detect.getEngineStatus();
    assert.strictEqual(status.mode, 'demo');
    assert.ok(status.label && status.detail);
  });

  await test('配置：YOLO11n 端侧 ONNX 地址 / cloudEngine=det / 模型类别名', () => {
    assert.strictEqual(config.INFER.deviceModelUrl, '/models/apple_ripeness.onnx');
    assert.strictEqual(config.INFER.cloudEngine, 'det');
    assert.deepStrictEqual(config.INFER.deviceClassNames, ['unripe', 'ripe', 'overripe']);
    assert.strictEqual(inference.modelFileName(), 'apple_ripeness.onnx');
    assert.strictEqual(inference.modelCachePath(), '/mock-user-data/models/apple_ripeness.onnx');
  });

  await test('runDemo 返回完整识别结果结构', async () => {
    const result = await detect.runDemo(firstKey);
    const counts = firstSample.counts;
    const total = firstSample.total || counts.unripe + counts.mature + counts.overripe;
    assert.ok(/^det_/.test(result.id), '缺少结果 id');
    assert.strictEqual(result.engine, 'demo');
    assert.strictEqual(result.engineLabel, '演示数据');
    assert.strictEqual(result.source, 'sample');
    assert.strictEqual(result.image, firstSample.image);
    assert.strictEqual(result.imageWidth, firstSample.width);
    assert.strictEqual(result.imageHeight, firstSample.height);
    assert.strictEqual(result.total, total);
    assert.strictEqual(result.counts.unripe, counts.unripe);
    assert.strictEqual(result.counts.mature, counts.mature);
    assert.strictEqual(result.counts.overripe, counts.overripe);
    assert.strictEqual(result.detections.length, total);
    near(result.ratios.mature, total ? counts.mature / total : 0, 0.001, '适熟比例');
    near(result.ratios.unripe + result.ratios.mature + result.ratios.overripe, 1, 0.001, '占比之和');
    near(result.yieldKg, Math.round(((total * config.AVG_APPLE_WEIGHT_G) / 1000) * 10) / 10, 0.05, '预估产量');
    assert.strictEqual(result.avgWeightG, config.AVG_APPLE_WEIGHT_G);
    assert.ok(result.elapsedMs > 0, '耗时缺失');
    assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(result.createdAt), 'createdAt 格式应为 YYYY-MM-DD HH:mm');
    assert.strictEqual(result.isDemo, true);
    // advice 由 decision.buildDetectionAdvice 生成
    const advice = result.advice;
    assert.ok(advice, '缺少 advice');
    assert.ok(advice.code && advice.title && advice.summary, 'advice 缺少结论字段');
    assert.ok(Array.isArray(advice.evidence) && advice.evidence.length > 0, 'advice 缺少依据');
    assert.ok(Array.isArray(advice.risks) && Array.isArray(advice.actions), 'advice 缺少风险/行动');
    assert.ok(advice.confidence >= 0.5 && advice.confidence <= 0.95, '置信度越界');
    assert.ok(advice.market, 'advice 应包含行情结论');
    assert.strictEqual(result.engineFallbackReason.indexOf('离线演示数据'), 0);
    // 检测框结构
    result.detections.forEach((d) => {
      assert.ok(['unripe', 'mature', 'overripe'].indexOf(d.label) >= 0, '未知 label');
      assert.ok(d.conf > 0 && d.conf <= 1, '置信度越界');
    });
  });

  await test('runDemo 对未知 sampleKey 回退第一张示例', async () => {
    const result = await detect.runDemo('not_exists');
    assert.strictEqual(result.image, detect.DEMO_SAMPLES[0].image);
  });

  await test('全部示例照片的 runDemo 结果统计自洽', async () => {
    const keys = detect.DEMO_SAMPLES.map((s) => s.key);
    for (const key of keys) {
      const result = await detect.runDemo(key);
      assert.strictEqual(result.detections.length, result.total, key + ' 检测框数应等于总果数');
      const sum = result.counts.unripe + result.counts.mature + result.counts.overripe;
      assert.strictEqual(sum, result.total, key + ' 三档数量应等于总果数');
    }
  });

  await test('run(示例照片) 无后端时仍走 demo 完整返回', async () => {
    const key = secondKey;
    const sample = demo[key];
    const result = await detect.run({
      filePath: sample.image,
      source: 'sample',
      sampleKey: key,
    });
    assert.strictEqual(result.engine, 'demo');
    assert.strictEqual(result.total, sample.total || sample.counts.unripe + sample.counts.mature + sample.counts.overripe);
    assert.ok(result.advice && result.advice.title);
    assert.ok(result.engineFallbackReason.indexOf('示例照片') >= 0, '应记录示例照片走演示数据的降级原因');
  });

  await test('run(相机照片) 无后端时明确失败（不假装成功）', async () => {
    let caught = null;
    try {
      await detect.run({ filePath: 'wxfile://tmp/camera.jpg', source: 'camera' });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, '相机照片在无后端时必须 reject');
    assert.strictEqual(caught.code, 'NO_ENGINE');
    assert.ok(caught.message.indexOf('识别服务') >= 0, '错误提示应说明推理服务未连接');
    assert.ok(Array.isArray(caught.reasons) && caught.reasons.length > 0, '应记录降级原因');
  });

  await test('后端在线时 run(相机照片) 走云端识别：engine=det 并归一化契约字段', async () => {
    const originUpload = global.wx.uploadFile;
    const originRequest = global.wx.request;
    const uploaded = [];
    global.wx.uploadFile = function (options) {
      uploaded.push({ name: options.name, formData: options.formData, filePath: options.filePath });
      const payload = {
        ok: true,
        engine: 'det', // 新后端默认：YOLO11n 单阶段检测
        device: 'cpu',
        elapsed_ms: 1234,
        image: { width: 1280, height: 720 },
        counts: { unripe: 1, mature: 2, overripe: 0 },
        total: 3,
        ratios: { unripe: 0.3333, mature: 0.6667, overripe: 0 },
        detections: [
          { id: 0, cls: 1, label: 'mature', conf: 0.91, det_label: 'mature', cls_label: 'mature', x: 0.1, y: 0.2, w: 0.05, h: 0.08 },
          { id: 1, cls: 1, label: 'mature', conf: 0.88, det_label: 'mature', cls_label: 'mature', x: 0.4, y: 0.2, w: 0.05, h: 0.08 },
          { id: 2, cls: 0, label: 'unripe', conf: 0.83, det_label: 'unripe', cls_label: 'unripe', x: 0.7, y: 0.4, w: 0.06, h: 0.1 },
        ],
      };
      setTimeout(function () {
        options.success({ statusCode: 200, data: JSON.stringify(payload) });
      }, 0);
    };
    global.wx.request = function (options) {
      setTimeout(function () {
        options.success({ statusCode: 200, data: { ok: true, engine: 'det', device: 'cpu' } });
      }, 0);
    };
    try {
      const status = await detect.getEngineStatus(true);
      assert.strictEqual(status.mode, 'cloud');
      assert.strictEqual(status.label, '云端识别');
      const result = await detect.run({
        filePath: 'wxfile://tmp/camera.jpg',
        imageWidth: 1280,
        imageHeight: 720,
        source: 'camera',
        plotId: 'plot_1',
      });
      assert.strictEqual(uploaded.length, 1);
      assert.strictEqual(uploaded[0].name, 'image');
      assert.strictEqual(uploaded[0].formData.plotId, 'plot_1');
      assert.strictEqual(uploaded[0].formData.variety, 'fuji');
      assert.strictEqual(uploaded[0].formData.engine, 'det', 'upload 表单 engine 应使用 config.INFER.cloudEngine（det）');
      assert.strictEqual(uploaded[0].formData.engine, config.INFER.cloudEngine);
      // 后端返回 engine='det' 时，前端展示仍为「云端识别」
      assert.strictEqual(result.engine, 'cloud');
      assert.strictEqual(result.engineLabel, '云端识别');
      assert.strictEqual(result.total, 3);
      assert.strictEqual(result.counts.mature, 2);
      assert.strictEqual(result.detections.length, 3);
      assert.ok(result.detections.every((d) => d.label !== 'ripe'), '结果中不应出现原始标签 ripe');
      near(result.ratios.mature, 2 / 3, 0.001, '云端适熟比例');
      assert.strictEqual(result.imageWidth, 1280);
      assert.strictEqual(result.imageHeight, 720);
      assert.ok(result.elapsedMs > 0);
      assert.ok(result.advice && result.advice.code, '云端结果也必须补齐 advice');
      assert.ok(result.engineFallbackReason.indexOf('端侧') >= 0, '应记录端侧不可用的降级原因');
    } finally {
      global.wx.uploadFile = originUpload;
      global.wx.request = originRequest;
    }
  });

  await test('cloudEngine 可配置：改为 two-stage 时 upload 表单随配置变化', async () => {
    const originUpload = global.wx.uploadFile;
    const originRequest = global.wx.request;
    const originEngine = config.INFER.cloudEngine;
    const uploaded = [];
    // services/api.js 的 hasWx() 同时检查 wx.request / wx.uploadFile，这里两个都提供
    global.wx.request = function (options) {
      setTimeout(function () {
        options.success({ statusCode: 200, data: { ok: true } });
      }, 0);
    };
    global.wx.uploadFile = function (options) {
      uploaded.push(options.formData);
      const payload = {
        ok: true,
        engine: 'det',
        device: 'cpu',
        elapsed_ms: 10,
        image: { width: 640, height: 480 },
        counts: { unripe: 0, mature: 0, overripe: 0 },
        total: 0,
        ratios: { unripe: 0, mature: 0, overripe: 0 },
        detections: [],
      };
      setTimeout(function () {
        options.success({ statusCode: 200, data: JSON.stringify(payload) });
      }, 0);
    };
    config.INFER.cloudEngine = 'two-stage';
    try {
      const result = await detect.run({ filePath: 'wxfile://tmp/c.jpg', source: 'camera' });
      assert.strictEqual(uploaded.length, 1);
      assert.strictEqual(uploaded[0].engine, 'two-stage');
      assert.strictEqual(result.engine, 'cloud');
      assert.strictEqual(result.total, 0, '0 果也应正常返回（不崩溃）');
      assert.strictEqual(result.detections.length, 0);
    } finally {
      config.INFER.cloudEngine = originEngine;
      global.wx.uploadFile = originUpload;
      global.wx.request = originRequest;
    }
  });

  await test('normalizeCloudResponse 归一化后端契约字段', () => {
    const payload = {
      ok: true,
      engine: 'two-stage',
      device: 'cpu',
      elapsed_ms: 1234,
      image: { width: 1280, height: 720 },
      counts: { unripe: 1, mature: 3, overripe: 1 },
      total: 5,
      ratios: { unripe: 0.2, mature: 0.6, overripe: 0.2 },
      detections: [
        { id: 0, cls: 1, label: 'mature', conf: 0.91, x: 0.1, y: 0.2, w: 0.1, h: 0.2 },
        { id: 1, cls: 0, label: 'unripe', conf: 0.8, x: 0.5, y: 0.5, w: 0.2, h: 0.2 },
        { id: 2, cls: 2, label: 'overripe', conf: 0.7, x: 0.95, y: 0.95, w: 0.2, h: 0.2 },
        { id: 3, cls: 1, label: 'mature', conf: 0.6, x: 0.3, y: 0.3, w: 0.5, h: 0.1 },
      ],
    };
    const out = detect.normalizeCloudResponse(payload, { imageWidth: 0, imageHeight: 0 });
    assert.strictEqual(out.image.width, 1280);
    assert.strictEqual(out.image.height, 720);
    assert.strictEqual(out.counts.mature, 3);
    assert.strictEqual(out.total, 5);
    assert.strictEqual(out.detections.length, 4);
    assert.strictEqual(out.elapsedMs, 1234);
    near(out.ratios.mature, 0.6, 0.001, '适熟比例');
    // 越界框被裁剪到图片范围内
    const clamped = out.detections[2];
    near(clamped.x + clamped.w, 1, 0.0001, '越界框宽度应裁剪');
    near(clamped.y + clamped.h, 1, 0.0001, '越界框高度应裁剪');
  });

  await test('normalizeCloudResponse 兼容 YOLO11 原始类别 ripe / counts.ripe 与 engine=det', () => {
    const payload = {
      ok: true,
      engine: 'det',
      device: 'cpu',
      elapsed_ms: 88,
      image: { width: 800, height: 600 },
      counts: { unripe: 1, ripe: 2, overripe: 0 },
      total: 3,
      ratios: { unripe: 0.3333, ripe: 0.6667, overripe: 0 },
      detections: [
        { id: 0, cls: 1, label: 'ripe', conf: 0.9, x: 0.1, y: 0.1, w: 0.1, h: 0.1 },
        { id: 1, cls: 1, label: 'ripe', conf: 0.85, x: 0.3, y: 0.3, w: 0.1, h: 0.1 },
        { id: 2, cls: 0, label: 'unripe', conf: 0.8, x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      ],
    };
    const out = detect.normalizeCloudResponse(payload, {});
    assert.strictEqual(out.counts.mature, 2, 'counts.ripe 应并入 mature');
    assert.strictEqual(out.counts.unripe, 1);
    assert.strictEqual(out.counts.overripe, 0);
    assert.strictEqual(out.total, 3);
    assert.strictEqual(out.detections.length, 3);
    assert.ok(out.detections.every((d) => d.label !== 'ripe'), '检测框不应残留 ripe 标签');
    assert.strictEqual(out.detections[0].label, 'mature');
    assert.strictEqual(out.detections[0].cls, 1);
    near(out.ratios.mature, 2 / 3, 0.001, '适熟比例');
  });

  await test('aggregate 从检测框统计三档占比', () => {
    const agg = detect.aggregate([
      { label: 'mature' },
      { label: 'mature' },
      { label: 'unripe' },
      { label: 'overripe' },
    ]);
    assert.strictEqual(agg.total, 4);
    assert.strictEqual(agg.counts.mature, 2);
    near(agg.ratios.mature, 0.5, 0.0001, '适熟比例');
    near(agg.ratios.unripe, 0.25, 0.0001, '未熟比例');
  });

  await test('saveTempImage 正常时返回持久路径，异常时返回原路径', async () => {
    const saved = await detect.saveTempImage('wxfile://tmp/a.jpg');
    assert.ok(saved.indexOf('/mock-user-data/saved_') === 0, '应返回 saveFile 的持久路径');
    const original = global.wx.getFileSystemManager;
    global.wx.getFileSystemManager = undefined;
    const fallback = await detect.saveTempImage('wxfile://tmp/b.jpg');
    global.wx.getFileSystemManager = original;
    assert.strictEqual(fallback, 'wxfile://tmp/b.jpg');
    const empty = await detect.saveTempImage('');
    assert.strictEqual(empty, '');
  });

  await test('inference.letterbox 计算等比缩放与补边', () => {
    const lb = inference.letterbox(1280, 720, 640);
    near(lb.scale, 0.5, 0.0001, 'scale');
    assert.strictEqual(lb.width, 640);
    assert.strictEqual(lb.height, 360);
    assert.strictEqual(lb.padX, 0);
    assert.strictEqual(lb.padY, 140);
    const portrait = inference.letterbox(720, 1280, 640);
    near(portrait.scale, 0.5, 0.0001, 'portrait scale');
    assert.strictEqual(portrait.padX, 140);
    assert.strictEqual(portrait.padY, 0);
  });

  await test('inference.nms 按类别抑制重叠框', () => {
    const boxes = [
      { cls: 1, conf: 0.9, x: 10, y: 10, w: 50, h: 50 },
      { cls: 1, conf: 0.8, x: 12, y: 12, w: 50, h: 50 },
      { cls: 0, conf: 0.7, x: 12, y: 12, w: 50, h: 50 },
      { cls: 1, conf: 0.6, x: 200, y: 200, w: 50, h: 50 },
    ];
    const kept = inference.nms(boxes, 0.7, 100);
    assert.strictEqual(kept.length, 3, '同类重叠框应被抑制');
    assert.strictEqual(kept[0].conf, 0.9);
    const limited = inference.nms(boxes, 0.7, 1);
    assert.strictEqual(limited.length, 1);
  });

  await test('inference.decodeYoloOutput 解码 YOLO11/YOLOv8 输出并 NMS', () => {
    // [1, 4+3, anchors=2]，通道优先：cx,cy,w,h,cls0,cls1,cls2
    const output = [
      320, 324, 320, 322, 64, 60, 64, 62, // cx / cy
      0.9, 0.5, 0.05, 0.02, 0.02, 0.01, // 类别分数（cls0 高）
    ];
    const dets = inference.decodeYoloOutput(output, {
      numClasses: 3,
      inputSize: 640,
      confThreshold: 0.25,
      iouThreshold: 0.7,
      maxDet: 100,
      imageWidth: 640,
      imageHeight: 640,
    });
    assert.strictEqual(dets.length, 1, '两个重叠框应合并为一个');
    assert.strictEqual(dets[0].label, 'unripe');
    assert.strictEqual(dets[0].cls, 0);
    near(dets[0].conf, 0.9, 0.001, '置信度');
    near(dets[0].x, 0.45, 0.002, 'x');
    near(dets[0].y, 0.45, 0.002, 'y');
    near(dets[0].w, 0.1, 0.002, 'w');
    near(dets[0].h, 0.1, 0.002, 'h');
  });

  await test('inference.decodeYoloOutput 支持 letterbox 反算原图坐标', () => {
    // 1280x720 原图 letterbox 到 640：scale=0.5，padY=140
    // 通道优先布局：[cx0, cx1, cy0, cy1, w0, w1, h0, h1, c0s0, c0s1, c1s0, c1s1, c2s0, c2s1]
    const data = [
      320, 320,
      404, 404,
      64, 64,
      64, 64,
      0.9, 0.1,
      0.05, 0.5,
      0.02, 0.02,
    ];
    const dets = inference.decodeYoloOutput(data, {
      numClasses: 3,
      inputSize: 640,
      confThreshold: 0.25,
      iouThreshold: 0.7,
      maxDet: 100,
      imageWidth: 1280,
      imageHeight: 720,
    });
    assert.strictEqual(dets.length, 2, '两个框类别不同，应各保留一个');
    // letterbox: x=(320-32-0)/0.5=576 → 576/1280=0.45；y=(404-32-140)/0.5=464 → 464/720≈0.6444
    near(dets[0].x, 0.45, 0.002, 'x 反算');
    near(dets[0].y, 0.6444, 0.002, 'y 反算');
    near(dets[0].w, 128 / 1280, 0.002, 'w 反算');
    near(dets[0].h, 128 / 720, 0.002, 'h 反算');
    assert.ok(dets[1].conf < dets[0].conf, '结果按置信度降序');
  });

  await test('类别映射：YOLO11 的 ripe → 内部 mature，解码结果不残留 ripe', () => {
    assert.strictEqual(inference.mapLabel('ripe', 1), 'mature');
    assert.strictEqual(inference.mapLabel('RIPE', 1), 'mature');
    assert.strictEqual(inference.mapLabel('mature', 1), 'mature');
    assert.strictEqual(inference.mapLabel('unripe', 0), 'unripe');
    assert.strictEqual(inference.mapLabel('overripe', 2), 'overripe');
    assert.strictEqual(inference.mapLabel('', 1), 'mature', '空类别名按内部下标兜底');
    assert.strictEqual(inference.mapLabel('unknown-class', 2), 'overripe');
    assert.deepStrictEqual(inference.getModelClassNames(), ['unripe', 'ripe', 'overripe']);
    // 解码：模型第 2 类（ripe，分数 0.9）→ 输出 label=mature / 内部 cls=1
    const data = [320, 320, 64, 64, 0.05, 0.9, 0.02];
    const dets = inference.decodeYoloOutput(data, { numClasses: 3, inputSize: 640, imageWidth: 640, imageHeight: 640 });
    assert.strictEqual(dets.length, 1);
    assert.strictEqual(dets[0].label, 'mature');
    assert.strictEqual(dets[0].cls, 1);
    near(dets[0].x, 0.45, 0.002, 'x');
    // 显式传入旧模型类别名 ['unripe','mature','overripe'] 同样得到 mature
    const legacy = inference.decodeYoloOutput(data, {
      numClasses: 3,
      classNames: ['unripe', 'mature', 'overripe'],
      inputSize: 640,
      imageWidth: 640,
      imageHeight: 640,
    });
    assert.strictEqual(legacy[0].label, 'mature');
  });

  await test('端侧模型缓存：跟随新 URL，旧 yolov8n 缓存不命中并重新下载', async () => {
    cachedFiles.clear();
    cachedFiles.add('/mock-user-data/models/yolov8n_apple.onnx'); // 旧模型缓存
    assert.strictEqual(inference.isModelCached(), false, '旧缓存不应被当作新模型');
    const downloads = [];
    const originDownload = global.wx.downloadFile;
    global.wx.downloadFile = function (options) {
      downloads.push(options.url);
      setTimeout(function () {
        options.success({ statusCode: 200, tempFilePath: 'wxfile://tmp/apple_ripeness.onnx' });
      }, 0);
    };
    try {
      const modelPath = await inference.ensureModel();
      assert.strictEqual(modelPath, '/mock-user-data/models/apple_ripeness.onnx');
      assert.strictEqual(downloads.length, 1);
      assert.strictEqual(downloads[0], config.API.baseUrl + '/models/apple_ripeness.onnx', '应从新静态路由下载模型');
      assert.strictEqual(inference.isModelCached(), true);
      assert.ok(cachedFiles.has(modelPath), '模型应保存到新缓存路径');
      const again = await inference.ensureModel();
      assert.strictEqual(again, modelPath);
      assert.strictEqual(downloads.length, 1, '已缓存时不应重复下载');
    } finally {
      global.wx.downloadFile = originDownload;
    }
  });

  await test('端侧优先：模型已缓存时 run(相机) 走端侧推理，ripe→mature 且不上传云端', async () => {
    const cachePath = '/mock-user-data/models/apple_ripeness.onnx';
    cachedFiles.add(cachePath);
    const sessionRequests = [];
    let sessionModel = '';
    const origin = {
      createInferenceSession: global.wx.createInferenceSession,
      createOffscreenCanvas: global.wx.createOffscreenCanvas,
      uploadFile: global.wx.uploadFile,
    };
    // YOLO11 输出 [1, 7, anchors=2]（通道优先）：anchor0 = ripe(0.92)，anchor1 = unripe(0.88)
    const output = [320, 160, 320, 320, 64, 64, 64, 64, 0.05, 0.88, 0.92, 0.05, 0.02, 0.02];
    global.wx.createInferenceSession = function (options) {
      sessionModel = options.model;
      return {
        onLoad(cb) {
          setTimeout(cb, 0);
        },
        onError() {},
        run(request, callback) {
          sessionRequests.push(request);
          setTimeout(function () {
            callback({ outputs: [{ data: output, shape: [1, 7, 2] }] });
          }, 0);
        },
        destroy() {},
      };
    };
    global.wx.createOffscreenCanvas = function () {
      return {
        getContext() {
          return {
            fillStyle: '',
            fillRect() {},
            drawImage() {},
            getImageData(x, y, w, h) {
              return { data: new Uint8ClampedArray(w * h * 4) };
            },
          };
        },
        createImage() {
          return {
            width: 1280,
            height: 720,
            onload: null,
            onerror: null,
            set src(v) {
              setTimeout(() => {
                if (this.onload) this.onload();
              }, 0);
            },
            get src() {
              return '';
            },
          };
        },
      };
    };
    let uploadCalled = 0;
    global.wx.uploadFile = function () {
      uploadCalled += 1;
    };
    try {
      const result = await detect.run({
        filePath: 'wxfile://tmp/camera.jpg',
        imageWidth: 1280,
        imageHeight: 720,
        source: 'camera',
      });
      assert.strictEqual(sessionModel, cachePath, '应加载新缓存路径的端侧模型');
      assert.strictEqual(sessionRequests.length, 1);
      assert.deepStrictEqual(sessionRequests[0].inputs[0].shape, [1, 3, 640, 640]);
      assert.strictEqual(sessionRequests[0].inputs[0].data.length, 3 * 640 * 640);
      assert.strictEqual(uploadCalled, 0, '端侧成功后不应再上传云端');
      assert.strictEqual(result.engine, 'device');
      assert.strictEqual(result.engineLabel, '端侧模型');
      assert.strictEqual(result.total, 2);
      assert.strictEqual(result.counts.mature, 1);
      assert.strictEqual(result.counts.unripe, 1);
      assert.strictEqual(result.counts.overripe, 0);
      assert.strictEqual(result.detections.length, 2);
      assert.ok(result.detections.every((d) => d.label !== 'ripe'), '端侧结果不应残留 ripe');
      const matureBox = result.detections.find((d) => d.label === 'mature');
      assert.ok(matureBox, '应有一颗适熟果（ripe→mature）');
      // 1280x720 letterbox 到 640：scale=0.5，padY=140
      near(matureBox.x, 0.45, 0.003, '适熟框 x');
      near(matureBox.y, 296 / 720, 0.004, '适熟框 y');
      near(matureBox.w, 0.1, 0.003, '适熟框 w');
      near(matureBox.h, 128 / 720, 0.004, '适熟框 h');
      assert.ok(result.advice && result.advice.code, '端侧结果也应补齐 advice');
      assert.strictEqual(result.engineFallbackReason, '', '端侧成功不应有降级原因');
      assert.strictEqual(result.imageWidth, 1280);
      assert.strictEqual(result.imageHeight, 720);
    } finally {
      global.wx.createInferenceSession = origin.createInferenceSession;
      global.wx.createOffscreenCanvas = origin.createOffscreenCanvas;
      global.wx.uploadFile = origin.uploadFile;
      cachedFiles.delete(cachePath);
    }
  });

  await test('端侧失败时静默降级云端（设备推理异常不阻塞主链路）', async () => {
    const cachePath = '/mock-user-data/models/apple_ripeness.onnx';
    cachedFiles.add(cachePath);
    const origin = {
      createInferenceSession: global.wx.createInferenceSession,
      createOffscreenCanvas: global.wx.createOffscreenCanvas,
      uploadFile: global.wx.uploadFile,
      request: global.wx.request,
    };
    const uploaded = [];
    global.wx.request = function (options) {
      setTimeout(function () {
        options.success({ statusCode: 200, data: { ok: true, engine: 'det' } });
      }, 0);
    };
    global.wx.createInferenceSession = function () {
      let errorCb = null;
      return {
        onLoad(cb) {
          setTimeout(function () {
            cb();
            setTimeout(function () {
              if (errorCb) errorCb({ errMsg: 'session run failed' });
            }, 0);
          }, 0);
        },
        onError(cb) {
          errorCb = cb;
        },
        run() {
          /* 不返回结果，等待 onError 触发 */
        },
        destroy() {},
      };
    };
    global.wx.createOffscreenCanvas = function () {
      return {
        getContext() {
          return {
            fillStyle: '',
            fillRect() {},
            drawImage() {},
            getImageData(x, y, w, h) {
              return { data: new Uint8ClampedArray(w * h * 4) };
            },
          };
        },
        createImage() {
          return {
            width: 1280,
            height: 720,
            onload: null,
            onerror: null,
            set src(v) {
              setTimeout(() => {
                if (this.onload) this.onload();
              }, 0);
            },
            get src() {
              return '';
            },
          };
        },
      };
    };
    global.wx.uploadFile = function (options) {
      uploaded.push({ formData: options.formData });
      const payload = {
        ok: true,
        engine: 'det',
        device: 'cpu',
        elapsed_ms: 66,
        image: { width: 1280, height: 720 },
        counts: { unripe: 0, mature: 1, overripe: 0 },
        total: 1,
        ratios: { unripe: 0, mature: 1, overripe: 0 },
        detections: [{ id: 0, cls: 1, label: 'mature', conf: 0.9, x: 0.2, y: 0.3, w: 0.1, h: 0.1 }],
      };
      setTimeout(function () {
        options.success({ statusCode: 200, data: JSON.stringify(payload) });
      }, 0);
    };
    try {
      const result = await detect.run({
        filePath: 'wxfile://tmp/camera.jpg',
        imageWidth: 1280,
        imageHeight: 720,
        source: 'camera',
      });
      assert.strictEqual(uploaded.length, 1, '端侧失败后应回退云端');
      assert.strictEqual(uploaded[0].formData.engine, 'det');
      assert.strictEqual(result.engine, 'cloud');
      assert.strictEqual(result.engineLabel, '云端识别');
      assert.strictEqual(result.total, 1);
      assert.strictEqual(result.counts.mature, 1);
      assert.ok(result.engineFallbackReason.indexOf('端侧模型不可用') >= 0, '应记录端侧降级原因');
    } finally {
      global.wx.createInferenceSession = origin.createInferenceSession;
      global.wx.createOffscreenCanvas = origin.createOffscreenCanvas;
      global.wx.uploadFile = origin.uploadFile;
      global.wx.request = origin.request;
      cachedFiles.delete(cachePath);
    }
  });

  await test('端侧不可用时 predict 明确 reject（可安全降级）', async () => {
    let err = null;
    try {
      await inference.predict(firstSample.image, { width: firstSample.width, height: firstSample.height });
    } catch (e) {
      err = e;
    }
    assert.ok(err, '端侧能力不支持时必须 reject');
    assert.strictEqual(err.code, 'UNSUPPORTED');
    assert.ok(err.message.length > 0);
  });

  await test('开发者工具环境不启用端侧（避免工具端推理等待），仍走云端/演示', () => {
    const originDeviceInfo = global.wx.getDeviceInfo;
    const originSession = global.wx.createInferenceSession;
    const originCanvas = global.wx.createOffscreenCanvas;
    global.wx.getDeviceInfo = function () {
      return { platform: 'devtools' };
    };
    global.wx.createInferenceSession = function () {};
    global.wx.createOffscreenCanvas = function () {};
    try {
      const p = inference.probe();
      assert.strictEqual(p.supported, false);
      assert.strictEqual(p.ready, false);
      assert.ok(p.reason.indexOf('开发者工具') >= 0);
      assert.strictEqual(inference.isDevtools(), true);
    } finally {
      global.wx.getDeviceInfo = originDeviceInfo;
      global.wx.createInferenceSession = originSession;
      global.wx.createOffscreenCanvas = originCanvas;
    }
  });

  await test('inference.probe 无基础库能力时安全降级', () => {
    const probe = inference.probe();
    assert.strictEqual(probe.supported, false);
    assert.strictEqual(probe.ready, false);
    assert.ok(probe.reason.length > 0);
  });

  /* ---------------- 汇总 ---------------- */
  console.log('');
  const sample = await detect.runDemo(firstKey);
  console.log(
    'runDemo(' + firstKey + ') 摘要：' +
      'engine=' + sample.engine +
      ' total=' + sample.total +
      ' counts=' + JSON.stringify(sample.counts) +
      ' mature=' + sample.advice.suitableRatio +
      ' yieldKg=' + sample.yieldKg +
      ' detections=' + sample.detections.length +
      ' elapsedMs=' + sample.elapsedMs +
      ' advice=' + sample.advice.title
  );
  console.log('');
  console.log('识别链路单测：通过 ' + passed + ' / ' + (passed + failed));
  if (failed) {
    failures.forEach((f) => {
      console.log('');
      console.log('失败用例：' + f.name);
      console.log(f.error && f.error.stack ? f.error.stack : String(f.error));
    });
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('单测运行失败：', err);
  process.exitCode = 1;
});
