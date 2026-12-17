// services/api.js — 推理服务 HTTP 封装（唯一的网络出口）
const config = require('../config/index');

function hasWx() {
  return typeof wx !== 'undefined' && !!wx && typeof wx.request === 'function';
}

function baseUrl() {
  // 允许在登录页/我的页临时修改服务器地址（settings.apiBaseOverride），无需改代码。
  var override = '';
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function') {
      var s = wx.getStorageSync('gs:settings') || {};
      override = String((s && s.apiBaseOverride) || '').trim();
    }
  } catch (e) {}
  // 旧 WiFi IP 的覆盖值自动失效：电脑 DHCP 换 IP 后，之前保存的旧地址会把小程序指到不可达主机。
  // 仅忽略已知旧 IP（172.18.128.221），用户自定义的其它地址仍照常使用。
  if (/^https?:\/\/172\.18\.128\.221(?::\d+)?(?:\/|$)/i.test(override)) override = '';
  var raw = /^https?:\/\//i.test(override) ? override : config.API.baseUrl || '';
  return String(raw).replace(/\/+$/, '');
}

function serverHint() {
  return '当前服务器：' + baseUrl() + '。请确认：①电脑已启动 server\\start.cmd；②手机与电脑在同一 WiFi；③开发者工具已勾选「不校验合法域名」；④防火墙允许 8788 端口。可在登录页/我的页修改服务器地址。';
}

function isBackendEnabled() {
  return !!config.API.enabled && !!baseUrl();
}

function request(options) {
  const opt = options || {};
  return new Promise((resolve, reject) => {
    if (!hasWx()) {
      return reject({ code: 'NO_WX', message: '当前环境不支持网络请求' });
    }
    wx.request({
      url: opt.url || baseUrl() + opt.path,
      method: opt.method || 'GET',
      data: opt.data || {},
      header: opt.header || { 'content-type': 'application/json' },
      timeout: opt.timeout || config.API.timeout,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
        } else {
          reject({ code: res.statusCode, message: '服务返回异常（' + res.statusCode + '）', data: res.data });
        }
      },
      fail() {
        reject({ code: 'NETWORK', message: '无法连接后端服务。' + serverHint(), hint: serverHint(), baseUrl: baseUrl() });
      },
    });
  });
}

let healthCache = { at: 0, value: null };

function getHealth(force) {
  if (!isBackendEnabled()) {
    return Promise.reject({ code: 'DISABLED', message: '推理服务未启用' });
  }
  const now = Date.now();
  if (!force && healthCache.value && now - healthCache.at < 30000) {
    return Promise.resolve(healthCache.value);
  }
  return request({ path: config.API.healthPath, timeout: 4000 }).then((data) => {
    healthCache = { at: now, value: data };
    return data;
  });
}

/**
 * 上传图片做检测
 * @param {string} filePath 本地图片路径
 * @param {Object} fields { plotId, variety, engine }
 * @returns {Promise<Object>} 后端 /api/detect 原始响应
 */
function uploadDetect(filePath, fields) {
  return new Promise((resolve, reject) => {
    if (!isBackendEnabled()) {
      return reject({ code: 'DISABLED', message: '推理服务未启用' });
    }
    if (!hasWx() || typeof wx.uploadFile !== 'function') {
      return reject({ code: 'NO_WX', message: '当前环境不支持图片上传' });
    }
    wx.uploadFile({
      url: baseUrl() + config.API.detectPath,
      filePath: filePath,
      name: 'image',
      formData: fields || {},
      timeout: 25000,
      success(res) {
        let data = res.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            return reject({ code: 'BAD_JSON', message: '识别服务返回格式异常' });
          }
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && data && data.ok) {
          resolve(data);
        } else {
          reject({
            code: res.statusCode,
            message: (data && (data.error || data.detail)) || '识别服务处理失败',
          });
        }
      },
      fail() {
        reject({ code: 'NETWORK', message: '无法连接识别服务。' + serverHint(), hint: serverHint(), baseUrl: baseUrl() });
      },
    });
  });
}

function resetHealthCache() {
  healthCache = { at: 0, value: null };
}

module.exports = {
  request,
  getHealth,
  uploadDetect,
  isBackendEnabled,
  resetHealthCache,
  baseUrl,
};
