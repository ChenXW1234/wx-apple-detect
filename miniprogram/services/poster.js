// services/poster.js — 分享海报绘制（750 x 1200）
// 主路径：wx.createOffscreenCanvas({type:'2d'}) 离屏画布绘制后导出图片；
// 降级路径：poster 页提供 <canvas type="2d" id="poster-canvas"> 节点，
//           drawToCanvas(canvas, ctx, input) / buildCanvas(page, input) 直接在该节点绘制。
// drawPoster(ctx, data, imageInfo) 只依赖 canvas 2d 上下文，可被 Node 用假 ctx 单测。
const config = require('../config/index');
const fmt = require('../utils/format');
const decision = require('./decision');

const WIDTH = 750;
const HEIGHT = 1200;
const LOGO_PATH = '/images/logo.png';

const COLORS = {
  primary: '#2F7A45',
  primaryDeep: '#1C4A2B',
  primarySoft: '#E8F2EA',
  accent: '#C94F45',
  gold: '#C79A3B',
  warn: '#D9822B',
  bg: '#F6F4EC',
  card: '#FFFFFF',
  text: '#1F2A20',
  text2: '#6E7A6F',
  text3: '#9AA398',
  line: '#E7E3D8',
  unripe: '#7FA35C',
  mature: '#C94F45',
  overripe: '#8C6239',
};

const LEVEL_COLOR = {
  go: COLORS.primary,
  trial: COLORS.gold,
  urgent: COLORS.accent,
  wait: COLORS.text2,
};

/* ------------------------------------------------------------------ *
 * 纯绘制工具
 * ------------------------------------------------------------------ */

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, fill) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function fillCircle(ctx, cx, cy, r, fill) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function measure(ctx, text) {
  try {
    return ctx.measureText(String(text)).width;
  } catch (e) {
    return String(text).length * 12;
  }
}

/** 单行截断，超出加省略号 */
function truncate(ctx, text, maxWidth) {
  const str = String(text == null ? '' : text);
  if (measure(ctx, str) <= maxWidth) return str;
  let out = str;
  while (out.length > 1 && measure(ctx, out + '…') > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + '…';
}

/** 按宽度切行，最多 maxLines 行，最后一行超长加省略号 */
function wrapLines(ctx, text, maxWidth, maxLines) {
  const str = String(text == null ? '' : text);
  const lines = [];
  let current = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str.charAt(i);
    const next = current + ch;
    if (measure(ctx, next) > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines) break;
    } else {
      current = next;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === maxLines) {
    const joined = lines.join('');
    if (joined.length < str.length) lines[maxLines - 1] = truncate(ctx, lines[maxLines - 1] + str.slice(joined.length), maxWidth);
  }
  return lines;
}

/** 等比裁切铺满目标区域（圆角裁剪） */
function drawCover(ctx, img, iw, ih, x, y, w, h, radius) {
  if (!img || !iw || !ih) return false;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = Math.max(0, (iw - sw) / 2);
  const sy = Math.max(0, (ih - sh) / 2);
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  ctx.restore();
  return true;
}

function text(ctx, str, x, y, font, color, align) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

/* ------------------------------------------------------------------ *
 * 数据整理（纯函数）
 * ------------------------------------------------------------------ */

function safeRatio(part, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(1, Number(part) / Number(total)));
}

function weatherLineOf(weather) {
  if (!weather) return '天气：示例数据暂缺';
  if (weather.daily && weather.daily.length) {
    const d = weather.daily[0];
    return '天气：' + d.text + ' ' + d.tempMin + '~' + d.tempMax + '℃ · ' + d.windDir + d.windLevel + '级';
  }
  if (weather.now) {
    return '天气：' + weather.now.text + ' ' + weather.now.temp + '℃ · ' + weather.now.windDir + weather.now.windLevel + '级';
  }
  return '天气：示例数据暂缺';
}

function marketLineOf(market) {
  if (!market) return '行情：示例数据暂缺';
  return (
    '行情：' +
    (market.varietyName || '苹果') +
    ' ' +
    market.current +
    ' 元/斤 · 较昨日 ' +
    fmt.signedPct(market.changePct)
  );
}

/**
 * 把记录/结果 + 地块 + 天气 + 行情整理成海报绘制数据
 * @param {Object} input { record|detection, plot, weather, market, advice }
 * @returns {Object}
 */
function buildData(input) {
  const src = input || {};
  const record = src.record || src.detection || null;
  const plot = src.plot || null;
  const weather = src.weather || null;
  const market = src.market || null;
  const counts = (record && record.counts) || { unripe: 0, mature: 0, overripe: 0 };
  const total = Number(record && record.total) || counts.unripe + counts.mature + counts.overripe || 0;
  const ratios = {
    unripe: record && record.ratios ? Number(record.ratios.unripe) || 0 : safeRatio(counts.unripe, total),
    mature: record && record.ratios ? Number(record.ratios.mature) || 0 : safeRatio(counts.mature, total),
    overripe: record && record.ratios ? Number(record.ratios.overripe) || 0 : safeRatio(counts.overripe, total),
  };

  let advice = src.advice || (record && record.advice) || null;
  if (!advice && record) {
    try {
      advice = decision.buildDetectionAdvice(record, {
        weather: weather,
        market: market,
        plot: plot,
        engine: record.engine || 'cloud',
        now: record.createdAtTs ? new Date(record.createdAtTs) : new Date(),
      });
    } catch (e) {
      advice = null;
    }
  }

  const createdAt = record && record.createdAt ? String(record.createdAt) : fmt.ymdhm(new Date());
  const createdAtTs = (record && record.createdAtTs) || Date.now();
  const level = (advice && advice.level) || 'wait';
  const plotName = (plot && plot.name) || (record && record.plotName) || '未命名地块';
  const varietyName = (plot && plot.varietyName) || (record && record.varietyName) || '苹果';
  const regionName = (plot && plot.regionName) || config.getRegion((record && record.regionKey) || config.DEFAULT_REGION).name;

  return {
    brand: config.APP.name,
    slogan: config.APP.slogan,
    version: config.APP.version,
    createdAt: createdAt,
    dateShort: fmt.md(createdAtTs),
    plotName: plotName,
    varietyName: varietyName,
    regionName: regionName,
    image: (record && record.image) || '',
    imageWidth: Number(record && record.imageWidth) || 0,
    imageHeight: Number(record && record.imageHeight) || 0,
    counts: {
      unripe: Number(counts.unripe) || 0,
      mature: Number(counts.mature) || 0,
      overripe: Number(counts.overripe) || 0,
    },
    total: total,
    detections: record && Array.isArray(record.detections) ? record.detections.slice(0, 80) : [],
    ratios: ratios,
    percent: {
      unripe: fmt.percent(ratios.unripe),
      mature: fmt.percent(ratios.mature),
      overripe: fmt.percent(ratios.overripe),
    },
    adviceTitle: (advice && advice.title) || (record ? '成熟度判定待复检' : '暂无识别记录'),
    adviceSummary:
      (advice && advice.summary) ||
      (record ? '建议 3 天内复检一次，观察适熟比例变化。' : '先到「识别」页拍一张果树照片，获取三档成熟度占比。'),
    adviceLevel: level,
    confidence: (advice && advice.confidence) || 0.5,
    weatherLine: weatherLineOf(weather),
    marketLine: marketLineOf(market),
    footnote: '示例数据仅供参考 · 微信搜索 果识',
  };
}

/* ------------------------------------------------------------------ *
 * 海报布局绘制（纯 canvas 2d，不依赖 wx）
 * ------------------------------------------------------------------ */

/**
 * 绘制整张海报
 * @param {Object} ctx canvas 2d 上下文
 * @param {Object} data buildData 的结果
 * @param {Object} imageInfo { image, width, height, logo }
 */
function drawPoster(ctx, data, imageInfo) {
  const d = data || buildData(null);
  const info = imageInfo || {};
  const photo = info.image || null;
  const pw = Number(info.width) || d.imageWidth || 0;
  const ph = Number(info.height) || d.imageHeight || 0;

  // 背景
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  /* ---- 品牌头 ---- */
  const header = ctx.createLinearGradient(0, 0, WIDTH, 244);
  header.addColorStop(0, COLORS.primary);
  header.addColorStop(0.62, '#276B3D');
  header.addColorStop(1, COLORS.primaryDeep);
  ctx.fillStyle = header;
  ctx.fillRect(0, 0, WIDTH, 244);

  ctx.globalAlpha = 0.12;
  fillCircle(ctx, 646, 26, 128, '#FFFFFF');
  fillCircle(ctx, 706, 214, 78, '#FFFFFF');
  ctx.globalAlpha = 1;

  // 品牌 logo（无图时用文字兜底）
  if (info.logo) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(82, 84, 34, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(info.logo, 48, 50, 68, 68);
    ctx.restore();
  } else {
    fillCircle(ctx, 82, 84, 34, 'rgba(255,255,255,0.92)');
    text(ctx, '果', 82, 86, 'bold 36px sans-serif', COLORS.primary, 'center');
  }

  text(ctx, d.brand, 136, 72, 'bold 52px sans-serif', '#FFFFFF', 'left');
  text(ctx, d.slogan, 138, 118, '22px sans-serif', 'rgba(255,255,255,0.82)', 'left');
  text(ctx, d.createdAt, WIDTH - 36, 68, '22px sans-serif', 'rgba(255,255,255,0.9)', 'right');
  text(ctx, '成熟度识别报告', WIDTH - 36, 108, '20px sans-serif', 'rgba(255,255,255,0.66)', 'right');

  /* ---- 记录照片卡 ---- */
  fillRoundRect(ctx, 36, 262, 678, 414, 26, COLORS.card);
  const px = 48;
  const py = 274;
  const pwid = 654;
  const phei = 390;
  let hasPhoto = false;
  try {
    hasPhoto = drawCover(ctx, photo, pw, ph, px, py, pwid, phei, 20);
  } catch (e) {
    hasPhoto = false;
  }
  if (!hasPhoto) {
    const fallback = ctx.createLinearGradient(px, py, px + pwid, py + phei);
    fallback.addColorStop(0, COLORS.unripe);
    fallback.addColorStop(1, COLORS.gold);
    fillRoundRect(ctx, px, py, pwid, phei, 20, fallback);
    text(ctx, '🍎', px + pwid / 2, py + phei / 2 - 24, '86px sans-serif', 'rgba(255,255,255,0.9)', 'center');
    text(ctx, '暂无记录照片', px + pwid / 2, py + phei / 2 + 58, '24px sans-serif', 'rgba(255,255,255,0.92)', 'center');
  } else {
    // 照片上叠加三档检测色块（与下方占比条一致）
    if (Array.isArray(d.detections) && d.detections.length) {
      ctx.save();
      roundRectPath(ctx, px, py, pwid, phei, 20);
      ctx.clip();
      d.detections.forEach((det) => {
        if (!det || !(Number(det.w) > 0) || !(Number(det.h) > 0)) return;
        ctx.strokeStyle = COLORS[det.label] || COLORS.mature;
        ctx.lineWidth = 2;
        ctx.strokeRect(
          px + Math.max(0, Math.min(1, Number(det.x) || 0)) * pwid,
          py + Math.max(0, Math.min(1, Number(det.y) || 0)) * phei,
          Math.min(1, Number(det.w)) * pwid,
          Math.min(1, Number(det.h)) * phei
        );
      });
      ctx.restore();
    }
    // 照片底部压暗，保证文字可读
    ctx.save();
    roundRectPath(ctx, px, py, pwid, phei, 20);
    ctx.clip();
    const shade = ctx.createLinearGradient(0, py + phei - 150, 0, py + phei);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.62)');
    ctx.fillStyle = shade;
    ctx.fillRect(px, py + phei - 150, pwid, 150);
    ctx.restore();
  }
  text(ctx, truncate(ctx, d.plotName, 420), 76, py + phei - 66, 'bold 32px sans-serif', '#FFFFFF', 'left');
  text(
    ctx,
    truncate(ctx, d.varietyName + ' · ' + d.regionName, 560),
    76,
    py + phei - 30,
    '22px sans-serif',
    'rgba(255,255,255,0.88)',
    'left'
  );

  /* ---- 三档数量与占比 ---- */
  fillRoundRect(ctx, 36, 700, 678, 184, 26, COLORS.card);
  text(ctx, '本次识别共 ' + d.total + ' 个果', 60, 736, '22px sans-serif', COLORS.text2, 'left');
  text(ctx, '适熟占比 ' + d.percent.mature, WIDTH - 60, 736, 'bold 24px sans-serif', COLORS.mature, 'right');

  const cols = [
    { key: 'unripe', label: '未熟', color: COLORS.unripe, cx: 149 },
    { key: 'mature', label: '适熟', color: COLORS.mature, cx: 375 },
    { key: 'overripe', label: '过熟', color: COLORS.overripe, cx: 601 },
  ];
  cols.forEach((col) => {
    text(ctx, String(d.counts[col.key]), col.cx, 782, 'bold 46px sans-serif', col.color, 'center');
    text(
      ctx,
      col.label + ' ' + d.percent[col.key],
      col.cx,
      814,
      '22px sans-serif',
      COLORS.text2,
      'center'
    );
  });

  const barX = 60;
  const barY = 836;
  const barW = 630;
  const barH = 16;
  fillRoundRect(ctx, barX, barY, barW, barH, 8, '#EFECE2');
  if (d.total > 0) {
    ctx.save();
    roundRectPath(ctx, barX, barY, barW, barH, 8);
    ctx.clip();
    let cursor = barX;
    ['unripe', 'mature', 'overripe'].forEach((key) => {
      const w = Math.round(barW * (Number(d.ratios[key]) || 0));
      if (w > 0) {
        ctx.fillStyle = COLORS[key];
        ctx.fillRect(cursor, barY, w, barH);
        cursor += w;
      }
    });
    ctx.restore();
  }

  /* ---- 建议结论 ---- */
  fillRoundRect(ctx, 36, 908, 678, 146, 24, COLORS.primarySoft);
  const levelColor = LEVEL_COLOR[d.adviceLevel] || COLORS.primary;
  const chipLabel = '建议';
  ctx.font = '20px sans-serif';
  const chipW = measure(ctx, chipLabel) + 28;
  fillRoundRect(ctx, 56, 926, chipW, 30, 15, levelColor);
  text(ctx, chipLabel, 56 + chipW / 2, 942, '20px sans-serif', '#FFFFFF', 'center');
  text(
    ctx,
    truncate(ctx, d.adviceTitle, 480),
    56,
    988,
    'bold 30px sans-serif',
    COLORS.primaryDeep,
    'left'
  );
  text(ctx, '置信度 ' + Math.round((Number(d.confidence) || 0.5) * 100) + '%', WIDTH - 56, 988, '20px sans-serif', COLORS.text2, 'right');
  const summaryLines = wrapLines(ctx, d.adviceSummary, 620, 1);
  text(ctx, summaryLines[0] || '', 56, 1024, '21px sans-serif', COLORS.text2, 'left');

  /* ---- 天气 / 行情 ---- */
  text(ctx, truncate(ctx, d.weatherLine, 664), 36, 1078, '21px sans-serif', COLORS.text2, 'left');
  text(ctx, truncate(ctx, d.marketLine, 664), 36, 1104, '21px sans-serif', COLORS.text2, 'left');

  /* ---- 底部 ---- */
  ctx.strokeStyle = COLORS.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(36, 1128);
  ctx.lineTo(WIDTH - 36, 1128);
  ctx.stroke();

  if (info.logo) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(50, 1164, 13, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(info.logo, 37, 1151, 26, 26);
    ctx.restore();
  } else {
    fillCircle(ctx, 50, 1164, 13, COLORS.unripe);
  }
  text(ctx, d.footnote, 72, 1164, '20px sans-serif', COLORS.text3, 'left');
  text(ctx, 'v' + d.version, WIDTH - 36, 1164, '20px sans-serif', COLORS.text3, 'right');
}

/** 兜底海报：绘制失败时至少给出可保存的提示图 */
function drawFallbackPoster(ctx, data) {
  const d = data || buildData(null);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const header = ctx.createLinearGradient(0, 0, WIDTH, 260);
  header.addColorStop(0, COLORS.primary);
  header.addColorStop(1, COLORS.primaryDeep);
  ctx.fillStyle = header;
  ctx.fillRect(0, 0, WIDTH, 260);
  text(ctx, d.brand, 48, 110, 'bold 64px sans-serif', '#FFFFFF', 'left');
  text(ctx, d.slogan, 50, 172, '28px sans-serif', 'rgba(255,255,255,0.85)', 'left');
  text(ctx, '海报生成遇到问题', WIDTH / 2, 460, 'bold 44px sans-serif', COLORS.text, 'center');
  text(ctx, '请返回重试，或截图本页数据', WIDTH / 2, 530, '26px sans-serif', COLORS.text2, 'center');
  text(ctx, d.plotName + ' · ' + d.varietyName, WIDTH / 2, 620, '28px sans-serif', COLORS.text2, 'center');
  text(ctx, '适熟 ' + d.percent.mature, WIDTH / 2, 700, 'bold 52px sans-serif', COLORS.mature, 'center');
  text(ctx, d.footnote, WIDTH / 2, 1140, '22px sans-serif', COLORS.text3, 'center');
}

/* ------------------------------------------------------------------ *
 * wx 环境：图片加载 / 离屏渲染 / 页面画布渲染
 * ------------------------------------------------------------------ */

function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

/** 给可能挂起的 wx 异步流程加超时，失败时让页面走降级路径 */
function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject({ code: 'TIMEOUT', message: message || '生成超时' });
    }, ms || 6000);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function getImageInfo(src) {
  return new Promise((resolve, reject) => {
    if (!src || !hasWx() || typeof wx.getImageInfo !== 'function') {
      return reject({ code: 'NO_IMAGE', message: '没有可用的图片' });
    }
    wx.getImageInfo({
      src: src,
      success(res) {
        if (res && res.width) resolve(res);
        else reject({ code: 'BAD_IMAGE_INFO', message: '图片信息异常' });
      },
      fail(err) {
        reject(err || { code: 'GET_IMAGE_FAIL', message: '读取图片失败' });
      },
    });
  });
}

function loadCanvasImage(canvas, src) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.createImage !== 'function') {
      return reject({ code: 'NO_CANVAS_IMAGE', message: '当前画布不支持加载图片' });
    }
    const img = canvas.createImage();
    img.onload = () => resolve(img);
    img.onerror = () => reject({ code: 'IMAGE_DECODE_FAIL', message: '图片解码失败' });
    img.src = src;
  });
}

/** 依次尝试候选路径加载图片，全部失败返回 null（海报不因缺图而失败） */
function prepareImage(canvas, src) {
  if (!src) return Promise.resolve(null);
  return getImageInfo(src)
    .then((info) => {
      const candidates = [];
      if (info.path) candidates.push(info.path);
      if (src !== info.path) candidates.push(src);
      const tryNext = (idx) => {
        if (idx >= candidates.length) return Promise.reject({ code: 'LOAD_FAIL' });
        return loadCanvasImage(canvas, candidates[idx]).catch(() => tryNext(idx + 1));
      };
      return tryNext(0).then((image) => ({ image: image, width: info.width, height: info.height }), () => null);
    })
    .catch(() => null);
}

function canvasToTempFilePath(canvas) {
  return new Promise((resolve, reject) => {
    if (!hasWx() || typeof wx.canvasToTempFilePath !== 'function') {
      return reject({ code: 'NO_EXPORT', message: '当前环境不支持导出图片' });
    }
    wx.canvasToTempFilePath({
      canvas: canvas,
      x: 0,
      y: 0,
      width: WIDTH,
      height: HEIGHT,
      destWidth: WIDTH,
      destHeight: HEIGHT,
      fileType: 'jpg',
      quality: 0.92,
      success(res) {
        if (res && res.tempFilePath) resolve(res.tempFilePath);
        else reject({ code: 'EXPORT_EMPTY', message: '导出图片为空' });
      },
      fail(err) {
        reject(err || { code: 'EXPORT_FAIL', message: '导出图片失败' });
      },
    });
  });
}

function drawToCanvas(canvas, ctx, input) {
  const data = buildData(input);
  return Promise.all([prepareImage(canvas, data.image), prepareImage(canvas, LOGO_PATH)]).then((arr) => {
    const photo = arr[0];
    const logo = arr[1];
    const imageInfo = {
      image: photo ? photo.image : null,
      width: photo ? photo.width : 0,
      height: photo ? photo.height : 0,
      logo: logo ? logo.image : null,
    };
    try {
      drawPoster(ctx, data, imageInfo);
    } catch (e) {
      try {
        drawFallbackPoster(ctx, data);
      } catch (err) {
        // 极端情况下也保持 resolve，页面有错误提示兜底
      }
    }
    return data;
  });
}

/**
 * 离屏画布渲染（优先路径）
 * @param {Object} input { record|detection, plot, weather, market, advice }
 * @returns {Promise<string>} 临时图片路径
 */
function render(input) {
  return new Promise((resolve, reject) => {
    if (!hasWx() || typeof wx.createOffscreenCanvas !== 'function') {
      return reject({ code: 'NO_OFFSCREEN', message: '当前基础库不支持离屏画布' });
    }
    let canvas = null;
    try {
      canvas = wx.createOffscreenCanvas({ type: '2d', width: WIDTH, height: HEIGHT });
    } catch (e) {
      return reject({ code: 'NO_OFFSCREEN', message: '离屏画布创建失败' });
    }
    if (!canvas || typeof canvas.getContext !== 'function') {
      return reject({ code: 'NO_OFFSCREEN_CONTEXT', message: '离屏画布不可用' });
    }
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return reject({ code: 'NO_CONTEXT', message: '画布上下文不可用' });
    withTimeout(
      drawToCanvas(canvas, ctx, input).then(() => canvasToTempFilePath(canvas)),
      3500,
      '离屏画布生成超时'
    )
      .then(resolve)
      .catch(reject);
  });
}

/**
 * 页面画布渲染（降级路径，SPEC 契约 buildCanvas）
 * @param {Object} page 页面实例（需含 #poster-canvas 节点）
 * @param {Object} input
 * @returns {Promise<string>} 临时图片路径
 */
function buildCanvas(page, input) {
  return new Promise((resolve, reject) => {
    if (!page || typeof page.createSelectorQuery !== 'function') {
      return reject({ code: 'NO_PAGE', message: '缺少页面实例' });
    }
    page
      .createSelectorQuery()
      .select('#poster-canvas')
      .fields({ node: true, size: true })
      .exec((res) => {
        const info = res && res[0];
        if (!info || !info.node) {
          return reject({ code: 'NO_CANVAS_NODE', message: '未找到海报画布节点' });
        }
        const canvas = info.node;
        canvas.width = WIDTH;
        canvas.height = HEIGHT;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject({ code: 'NO_CONTEXT', message: '画布上下文不可用' });
        withTimeout(
          drawToCanvas(canvas, ctx, input).then(() => canvasToTempFilePath(canvas)),
          9000,
          '页面画布生成超时'
        )
          .then(resolve)
          .catch(reject);
      });
  });
}

module.exports = {
  WIDTH,
  HEIGHT,
  COLORS,
  buildData,
  drawPoster,
  drawFallbackPoster,
  drawToCanvas,
  render,
  buildCanvas,
  canvasToTempFilePath,
  prepareImage,
  getImageInfo,
  _internal: { roundRectPath, fillRoundRect, truncate, wrapLines, drawCover, measure, weatherLineOf, marketLineOf },
};
