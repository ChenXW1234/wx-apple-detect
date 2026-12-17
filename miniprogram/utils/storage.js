// utils/storage.js — 本地存储封装（Node 单测环境自动降级为内存实现）
// 用户数据 key（plots/records/activities/settings/voiceConfig）变更后通知账号服务做防抖同步；
// 认证类 key（auth/authClientId）不触发同步，避免登录过程回环。
const PREFIX = 'gs:';
const memory = Object.create(null);
const SYNC_KEYS = ['plots', 'records', 'activities', 'settings', 'voiceConfig'];

function hasWx() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function';
}

function fullKey(key) {
  return PREFIX + key;
}

function notifyAccount(key) {
  if (SYNC_KEYS.indexOf(key) < 0) return;
  // 仅真机/开发者工具环境触发；Node 单测内存模式不触发，避免测试互相干扰。
  if (!hasWx() || typeof setTimeout !== 'function') return;
  setTimeout(() => {
    try {
      const account = require('../services/account');
      if (account && typeof account.onLocalDataChanged === 'function') account.onLocalDataChanged();
    } catch (e) {
      /* 账号服务不可用时忽略 */
    }
  }, 0);
}

function get(key, fallback) {
  const k = fullKey(key);
  try {
    if (hasWx()) {
      const v = wx.getStorageSync(k);
      return v === '' || v === undefined || v === null ? fallback : v;
    }
    return k in memory ? memory[k] : fallback;
  } catch (e) {
    return fallback;
  }
}

function set(key, value) {
  const k = fullKey(key);
  try {
    if (hasWx()) {
      wx.setStorageSync(k, value);
    } else {
      memory[k] = value;
    }
    notifyAccount(key);
    return true;
  } catch (e) {
    return false;
  }
}

function remove(key) {
  const k = fullKey(key);
  try {
    if (hasWx()) {
      wx.removeStorageSync(k);
    } else {
      delete memory[k];
    }
  } catch (e) {
    /* ignore */
  }
  notifyAccount(key);
}

function clearAll() {
  try {
    if (hasWx()) {
      const info = wx.getStorageInfoSync();
      (info.keys || []).forEach((k) => {
        if (k.indexOf(PREFIX) === 0) wx.removeStorageSync(k);
      });
    } else {
      Object.keys(memory).forEach((k) => delete memory[k]);
    }
  } catch (e) {
    /* ignore */
  }
}

// 仅供 Node 单测：重置内存态
function __resetMemory() {
  Object.keys(memory).forEach((k) => delete memory[k]);
}

module.exports = { get, set, remove, clearAll, __resetMemory, SYNC_KEYS };
