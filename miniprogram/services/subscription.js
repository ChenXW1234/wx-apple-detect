// services/subscription.js — 订阅消息配置与请求
// 演示环境未配置模板 ID 时模拟成功；配置后走 wx.requestSubscribeMessage 真实路径。
// 所有异常都转为结果对象返回，页面无需 try/catch 也能安全提示。
const config = require('../config/index');
const storage = require('../utils/storage');

const CONFIG_KEY = 'subscription';

function itemKeys() {
  return (config.SUBSCRIBE.items || []).map((it) => it.key);
}

function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

function defaultConfig() {
  const out = {};
  (config.SUBSCRIBE.items || []).forEach((it) => {
    out[it.key] = !!it.defaultOn;
  });
  return out;
}

function normalize(input) {
  const base = defaultConfig();
  const cfg = input || {};
  itemKeys().forEach((key) => {
    if (typeof cfg[key] === 'boolean') base[key] = cfg[key];
  });
  return base;
}

/** 模板 ID 是否已配置（非空字符串） */
function templateIdOf(key) {
  const ids = config.SUBSCRIBE.templateIds || {};
  const v = ids[key];
  return typeof v === 'string' ? v.trim() : '';
}

function configuredKeys() {
  return itemKeys().filter((key) => !!templateIdOf(key));
}

/**
 * 读取订阅开关（默认值来自 config.SUBSCRIBE.items）
 * @returns {{harvest:boolean, weather:boolean, price:boolean, enabled:boolean}}
 */
function getConfig() {
  const stored = storage.get(CONFIG_KEY, null);
  const cfg = normalize(stored);
  cfg.enabled = config.SUBSCRIBE.enabled !== false;
  return cfg;
}

/**
 * 保存订阅开关
 * @param {Object} cfg
 * @returns {Object} 保存后的完整配置
 */
function saveConfig(cfg) {
  const merged = normalize(cfg);
  storage.set(CONFIG_KEY, merged);
  const out = normalize(merged);
  out.enabled = config.SUBSCRIBE.enabled !== false;
  return out;
}

function simulatedResult(tip) {
  return { granted: true, simulated: true, tip: tip || '演示环境未配置模板 ID，已模拟订阅成功' };
}

function failedResult(tip, reason) {
  return { granted: false, simulated: false, tip: tip, reason: reason || '' };
}

function doRequest(ids, templates) {
  return new Promise((resolve) => {
    try {
      wx.requestSubscribeMessage({
        tmplIds: ids,
        success(res) {
          const data = res || {};
          const accepted = ids.filter((id) => data[id] === 'accept');
          const rejected = ids.filter((id) => data[id] !== 'accept');
          const granted = accepted.length === ids.length;
          resolve({
            granted: granted,
            simulated: false,
            tip: granted
              ? '订阅成功，符合条件时会通过微信提醒你'
              : '未全部允许（' + rejected.length + ' 项），可在微信「设置 → 订阅消息」中补开',
            templateIds: ids,
            templates: templates,
            accepted: accepted,
            rejected: rejected,
          });
        },
        fail(err) {
          const msg = (err && (err.errMsg || err.errmsg)) || '';
          const code = err && err.errCode;
          let tip = '订阅请求未完成，可稍后在微信设置中开启';
          if (String(msg).indexOf('cancel') > -1) tip = '已取消订阅授权';
          else if (code === 20004) tip = '订阅消息主开关已关闭，请在微信设置中开启';
          else if (code === 20001 || code === 20002) tip = '模板 ID 无效，请检查 config.SUBSCRIBE 配置';
          else if (code === 10005) tip = '订阅接口调用过于频繁，请稍后再试';
          resolve(failedResult(tip, msg));
        },
      });
    } catch (e) {
      resolve(failedResult('当前环境不支持订阅消息，已按演示模式处理', (e && e.message) || ''));
    }
  });
}

/**
 * 请求订阅授权
 * @param {string[]|string} [templates] 模板 key 列表，默认 ['harvest']
 * @returns {Promise<{granted:boolean, simulated:boolean, tip:string}>}
 */
function request(templates) {
  let keys = templates;
  if (!keys) keys = ['harvest'];
  if (typeof keys === 'string') keys = [keys];
  if (!Array.isArray(keys)) keys = ['harvest'];
  keys = keys.map((k) => String(k || '').trim()).filter((k) => k && itemKeys().indexOf(k) > -1);

  if (!config.SUBSCRIBE.enabled) {
    return Promise.resolve(failedResult('订阅提醒功能已关闭', 'disabled'));
  }
  if (!keys.length) {
    return Promise.resolve(failedResult('没有可订阅的提醒类型', 'empty'));
  }

  const ids = keys.map(templateIdOf).filter((v) => !!v);
  if (!ids.length) {
    // 演示环境：未配置模板 ID，按成功模拟，保证交互闭环
    return Promise.resolve(simulatedResult());
  }
  if (!hasWx() || typeof wx.requestSubscribeMessage !== 'function') {
    return Promise.resolve(
      simulatedResult('当前环境不支持订阅消息，已按演示模式处理（配置模板 ID 后真机生效）')
    );
  }
  return doRequest(ids, keys);
}

module.exports = {
  getConfig,
  saveConfig,
  request,
  templateIdOf,
  configuredKeys,
};
