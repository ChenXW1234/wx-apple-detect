// utils/format.js — 数字 / 日期 / 单位格式化
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

// 0.543 -> '54.3%'
function percent(v, digits) {
  const d = digits === undefined ? 1 : digits;
  const n = Number(v);
  if (!isFinite(n)) return '--';
  return (n * 100).toFixed(d) + '%';
}

// 2.1 -> '+2.1%'，-1.2 -> '-1.2%'
function signedPct(v, digits) {
  const d = digits === undefined ? 1 : digits;
  const n = Number(v);
  if (!isFinite(n)) return '--';
  return (n > 0 ? '+' : '') + n.toFixed(d) + '%';
}

function money(v) {
  const n = Number(v);
  if (!isFinite(n)) return '--';
  return n.toFixed(2);
}

function kgText(kg) {
  const n = Number(kg);
  if (!isFinite(n)) return '--';
  if (n >= 1000) return (n / 1000).toFixed(2) + ' 吨';
  if (n >= 100) return n.toFixed(0) + ' kg';
  return n.toFixed(1) + ' kg';
}

function dateParts(input) {
  const d = input instanceof Date ? input : new Date(input);
  return {
    y: d.getFullYear(),
    m: d.getMonth() + 1,
    d: d.getDate(),
    hh: d.getHours(),
    mm: d.getMinutes(),
    w: d.getDay(),
  };
}

function weekdayCN(input) {
  return WEEKDAYS[dateParts(input).w];
}

// '12-14 08:00'
function mdhm(input) {
  const p = dateParts(input);
  return pad2(p.m) + '-' + pad2(p.d) + ' ' + pad2(p.hh) + ':' + pad2(p.mm);
}

// '2026-12-14 10:32'
function ymdhm(input) {
  const p = dateParts(input);
  return p.y + '-' + pad2(p.m) + '-' + pad2(p.d) + ' ' + pad2(p.hh) + ':' + pad2(p.mm);
}

// '2026-12-14'
function ymd(input) {
  const p = dateParts(input);
  return p.y + '-' + pad2(p.m) + '-' + pad2(p.d);
}

// '12/14'
function md(input) {
  const p = dateParts(input);
  return pad2(p.m) + '/' + pad2(p.d);
}

// 相对日期文案：今天 / 明天 / 12/16
function relativeDay(input, now) {
  const base = now ? new Date(now) : new Date();
  const d = new Date(input);
  const one = 24 * 3600 * 1000;
  const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
  const day1 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day1 - day0) / one);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  return md(d);
}

// 时间戳 -> 今天/昨天/更早
function relativeGroup(ts, now) {
  const base = now ? new Date(now) : new Date();
  const d = new Date(ts);
  const one = 24 * 3600 * 1000;
  const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
  const day1 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day0 - day1) / one);
  if (diff <= 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff <= 7) return '最近 7 天';
  return '更早';
}

function greeting(now) {
  const h = (now ? new Date(now) : new Date()).getHours();
  if (h < 6) return '凌晨好';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function round(v, digits) {
  const p = Math.pow(10, digits || 0);
  return Math.round(Number(v) * p) / p;
}

module.exports = {
  pad2,
  percent,
  signedPct,
  money,
  kgText,
  weekdayCN,
  mdhm,
  ymdhm,
  ymd,
  md,
  relativeDay,
  relativeGroup,
  greeting,
  clamp,
  round,
};
