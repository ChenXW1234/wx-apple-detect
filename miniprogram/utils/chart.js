// utils/chart.js — canvas 2d 折线图 / 环形图绘制（尺寸均为 CSS px，dpr 由调用方处理）
const FONT = '10px -apple-system, "PingFang SC", sans-serif';

function inferRange(values) {
  let min = Math.min.apply(null, values);
  let max = Math.max.apply(null, values);
  if (!isFinite(min) || !isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (max - min < 1e-6) {
    min = min - 1;
    max = max + 1;
  }
  const pad = (max - min) * 0.14;
  return { min: min - pad, max: max + pad };
}

/**
 * 折线图
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w CSS 宽
 * @param {number} h CSS 高
 * @param {Object} opts { history:number[], forecast:number[], labels:string[], color, forecastColor, showArea, showLastDot, valueFmt, min, max }
 */
function drawLine(ctx, w, h, opts) {
  const o = opts || {};
  const history = (o.history || []).filter((v) => isFinite(v));
  const forecast = (o.forecast || []).filter((v) => isFinite(v));
  const all = history.concat(forecast);
  if (!all.length) return;
  const color = o.color || '#2F7A45';
  const forecastColor = o.forecastColor || '#C79A3B';
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const innerW = Math.max(10, w - padL - padR);
  const innerH = Math.max(10, h - padT - padB);
  const range = o.min !== undefined && o.max !== undefined
    ? { min: o.min, max: o.max }
    : inferRange(all);
  const n = all.length;
  const stepX = n > 1 ? innerW / (n - 1) : innerW;
  const xOf = (i) => padL + stepX * i;
  const yOf = (v) => padT + innerH - ((v - range.min) / (range.max - range.min)) * innerH;
  const fmt = o.valueFmt || ((v) => Number(v).toFixed(2));

  ctx.clearRect(0, 0, w, h);
  ctx.font = FONT;
  ctx.lineWidth = 1;

  // 网格 + y 轴刻度
  const gridCount = 3;
  for (let g = 0; g <= gridCount; g++) {
    const gy = padT + (innerH / gridCount) * g;
    ctx.strokeStyle = 'rgba(231,227,216,0.9)';
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(w - padR, gy);
    ctx.stroke();
    const val = range.max - ((range.max - range.min) / gridCount) * g;
    ctx.fillStyle = '#9AA398';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmt(val), padL - 6, gy);
  }

  // x 轴标签
  const labels = o.labels || [];
  if (labels.length) {
    const idxs = n <= 4 ? labels.map((_, i) => i) : [0, Math.floor((n - 1) / 2), n - 1];
    ctx.fillStyle = '#9AA398';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    idxs.forEach((i, k) => {
      if (!labels[i]) return;
      const align = k === 0 ? 'left' : k === idxs.length - 1 ? 'right' : 'center';
      ctx.textAlign = align;
      const x = k === 0 ? padL : k === idxs.length - 1 ? w - padR : xOf(i);
      ctx.fillText(labels[i], x, h - padB + 6);
    });
  }

  const histLen = history.length;
  if (!histLen) return;

  // 历史折线 + 面积
  ctx.beginPath();
  history.forEach((v, i) => {
    const x = xOf(i);
    const y = yOf(v);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  if (o.showArea !== false) {
    const grad = ctx.createLinearGradient(0, padT, 0, padT + innerH);
    grad.addColorStop(0, hexToRgba(color, 0.26));
    grad.addColorStop(1, hexToRgba(color, 0.02));
    ctx.save();
    ctx.lineTo(xOf(histLen - 1), padT + innerH);
    ctx.lineTo(xOf(0), padT + innerH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    history.forEach((v, i) => {
      const x = xOf(i);
      const y = yOf(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 历史/预测分界点
  if (histLen > 0) {
    const lx = xOf(histLen - 1);
    const ly = yOf(history[histLen - 1]);
    ctx.beginPath();
    ctx.arc(lx, ly, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 预测虚线
  if (forecast.length) {
    const pts = [{ x: xOf(histLen - 1), y: yOf(history[histLen - 1]) }].concat(
      forecast.map((v, i) => ({ x: xOf(histLen + i), y: yOf(v) }))
    );
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = forecastColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.restore();
  }
}

function hexToRgba(hex, alpha) {
  const h = String(hex || '#2F7A45').replace('#', '');
  const full = h.length === 3 ? h.replace(/(.)/g, '$1$1') : h;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

/**
 * 环形图（可多段）
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w CSS 宽（正方形取 min）
 * @param {number} h CSS 高
 * @param {Array<{value:number,color:string}>} segments 值 0~1
 * @param {Object} opts { trackColor, thickness, centerText, subText, gap }
 */
function drawRing(ctx, w, h, segments, opts) {
  const o = opts || {};
  const size = Math.min(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const thickness = o.thickness || Math.max(10, size * 0.13);
  const radius = (size - thickness) / 2 - 2;
  const gap = o.gap === undefined ? 0.02 : o.gap;
  const trackColor = o.trackColor || '#F0EEE5';

  ctx.clearRect(0, 0, w, h);

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = trackColor;
  ctx.lineWidth = thickness;
  ctx.stroke();

  const total = (segments || []).reduce((s, seg) => s + (seg.value > 0 ? seg.value : 0), 0);
  const denom = total > 1.001 ? total : 1;
  let angle = -Math.PI / 2;
  (segments || []).forEach((seg) => {
    if (!seg || !(seg.value > 0)) return;
    const sweep = (seg.value / denom) * Math.PI * 2;
    const start = angle + gap / 2;
    const end = angle + sweep - gap / 2;
    if (end > start) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, end);
      ctx.strokeStyle = seg.color || '#2F7A45';
      ctx.lineWidth = thickness;
      ctx.lineCap = 'butt';
      ctx.stroke();
    }
    angle += sweep;
  });

  const center = o.centerText === undefined ? '' : o.centerText;
  const sub = o.subText || '';
  if (center) {
    ctx.fillStyle = o.centerColor || '#1F2A20';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fs = Math.max(14, Math.round(size * 0.16));
    ctx.font = '700 ' + fs + 'px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(center, cx, cy - (sub ? size * 0.045 : 0));
  }
  if (sub) {
    ctx.fillStyle = '#6E7A6F';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = Math.max(10, Math.round(size * 0.07)) + 'px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(sub, cx, cy + size * 0.09);
  }
}

module.exports = { drawLine, drawRing, hexToRgba };
