// utils/font-scale.js — 适老化全局字号（小 / 默认 / 大）
// 原理：页面 WXML 用 <page-meta page-style="{{pageMetaStyle}}"> 在 page 根节点写 CSS 变量 --fs，
// 全项目 WXSS 的 font-size 统一为 calc(<原字号> * var(--fs, 1))，从而整体放大/缩小文字。
// 所有函数容错；模块顶层不调用 wx，可在 Node 单测环境直接 require。
const config = require('../config/index');
const storage = require('./storage');

const FALLBACK_OPTIONS = [
  { key: 'small', label: '小', scale: 0.92 },
  { key: 'normal', label: '默认', scale: 1 },
  { key: 'large', label: '大', scale: 1.18 },
];
const FONT_CFG = config.FONT_SCALE || {};
const OPTIONS = Array.isArray(FONT_CFG.options) && FONT_CFG.options.length ? FONT_CFG.options : FALLBACK_OPTIONS;
const DEFAULT_KEY = FONT_CFG.default || 'normal';
const SETTINGS_KEY = 'settings';

function optionOf(key) {
  for (let i = 0; i < OPTIONS.length; i++) {
    if (OPTIONS[i] && OPTIONS[i].key === key) return OPTIONS[i];
  }
  return null;
}

/** 规范化字号 key：非法值回退默认（normal） */
function normalizeKey(key) {
  if (optionOf(key)) return key;
  if (optionOf(DEFAULT_KEY)) return DEFAULT_KEY;
  return OPTIONS[0].key;
}

function readSettings() {
  try {
    const value = storage.get(SETTINGS_KEY, {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    return {};
  }
}

/** 当前字号 key（读 gs:settings.fontScale，损坏值回退 normal） */
function getKey() {
  const settings = readSettings();
  return normalizeKey(settings.fontScale);
}

/** 字号选项 { key, label, scale }；非法 key 回退默认项 */
function getOption(key) {
  const normalized = normalizeKey(key === undefined || key === null || key === '' ? getKey() : key);
  return optionOf(normalized) || OPTIONS[0];
}

/** 字号倍率：small 0.92 / normal 1 / large 1.18 */
function getScale(key) {
  const option = getOption(key);
  const scale = Number(option.scale);
  return isFinite(scale) && scale > 0 ? scale : 1;
}

/** page-meta 的 page-style 值：'--fs:1.18' */
function style(key) {
  return '--fs:' + String(getScale(key));
}

/** 把当前字号写入页面：setData({ pageMetaStyle })，返回 page-style 值 */
function apply(page) {
  const pageStyle = style();
  if (page && typeof page.setData === 'function') {
    try {
      page.setData({ pageMetaStyle: pageStyle });
    } catch (e) {
      /* 页面已销毁等场景静默忽略 */
    }
  }
  return pageStyle;
}

/** 切换字号：写 gs:settings.fontScale，返回新的 page-style 值 */
function setKey(key) {
  const normalized = normalizeKey(key);
  const settings = readSettings();
  settings.fontScale = normalized;
  try {
    storage.set(SETTINGS_KEY, settings);
  } catch (e) {
    /* 存储失败时仍返回样式，页面按本次选择即时生效 */
  }
  return style(normalized);
}

module.exports = {
  getKey,
  getOption,
  getScale,
  style,
  apply,
  setKey,
  options: OPTIONS,
  defaultKey: normalizeKey(DEFAULT_KEY),
};
