// services/market.js — 行情服务
// 主行情：用户提供的 CSV 批发市场真实数据（经本机后端 /api/market/quotes 读取）；
// getPrice/trendOf 等旧函数保留给离线参考与兼容调用，不再作为行情页主展示。
const config = require('../config/index');
const fixtures = require('../data/price-fixtures');
const fmt = require('../utils/format');
const api = require('./api');

function _marketError(data) {
  const err = { code: 'MARKET', message: (data && data.reason) || '行情数据暂不可用' };
  return err;
}

/**
 * 拉取用户 CSV 行情（真实记录；批发市场价，元/公斤）。
 * @param {{region?:string, variety?:string, city?:string, province?:string, address?:string, limit?:number}} [options]
 * @returns {Promise<Object>} 后端 /api/market/quotes 响应；ok:false 时 reject 可读错误
 */
function getQuotes(options) {
  const opt = options || {};
  const data = {};
  ['region', 'variety', 'city', 'province', 'address'].forEach((k) => {
    if (opt[k] !== undefined && opt[k] !== null && String(opt[k]) !== '') data[k] = String(opt[k]);
  });
  data.limit = Number(opt.limit) || 10;
  if (!api || typeof api.request !== 'function') {
    return Promise.reject({ code: 'MARKET', message: '行情服务未就绪' });
  }
  return api
    .request({ path: '/api/market/quotes', method: 'GET', data: data, timeout: 15000 })
    .then((res) => {
      if (!res || res.ok === false) throw _marketError(res);
      return res;
    })
    .catch((err) => {
      if (err && err.message) throw err;
      throw { code: 'MARKET', message: '行情数据暂不可用，请检查网络或稍后重试' };
    });
}

/** CSV 行情元信息（数据范围、可选品种等） */
function getMeta() {
  if (!api || typeof api.request !== 'function') {
    return Promise.reject({ code: 'MARKET', message: '行情服务未就绪' });
  }
  return api.request({ path: '/api/market/meta', method: 'GET', timeout: 10000 }).then((res) => {
    if (!res || res.ok === false) throw _marketError(res);
    return res;
  });
}

/** 最新行情：北京新发地公开报价（元/斤，今天/最近一天；用于解决 CSV 历史数据日期过旧） */
function getLive(force) {
  if (!api || typeof api.request !== 'function') {
    return Promise.reject({ code: 'MARKET', message: '行情服务未就绪' });
  }
  return api
    .request({ path: '/api/market/live', method: 'GET', data: force ? { force: 1 } : {}, timeout: 16000 })
    .then((res) => {
      if (!res || res.ok === false) throw _marketError(res);
      return res;
    });
}

/**
 * @param {string} [regionKey]
 * @param {string} [varietyKey]
 * @param {Date|string} [baseDate]
 * @returns {Promise<Object>} Market
 */
function getPrice(regionKey, varietyKey, baseDate) {
  const r = regionKey || config.DEFAULT_REGION;
  const v = varietyKey || config.DEFAULT_VARIETY;
  return Promise.resolve(fixtures.buildMarket(r, v, baseDate));
}

function getChangeText(market) {
  if (!market) return '';
  const up = Number(market.changeAmount) >= 0;
  return (
    '较昨日 ' + (up ? '+' : '') + fmt.money(market.changeAmount) + ' 元/斤（' +
    (up ? '+' : '') + Number(market.changePct).toFixed(1) + '%）'
  );
}

/** 涨跌方向：up/down/flat，供样式使用 */
function trendOf(value) {
  const n = Number(value);
  if (n > 0.05) return 'up';
  if (n < -0.05) return 'down';
  return 'flat';
}

function getTrendText(market) {
  if (!market) return '';
  const last = market.forecast && market.forecast.length ? market.forecast[market.forecast.length - 1].price : market.current;
  const pct = market.current ? ((last - market.current) / market.current) * 100 : 0;
  if (pct >= 3) return '7 日预测上涨 ' + fmt.signedPct(pct) + '，可择机出货';
  if (pct <= -3) return '7 日预测下跌 ' + fmt.signedPct(pct) + '，建议尽早销售';
  return '7 日预测平稳（' + fmt.signedPct(pct) + '），随采随卖';
}

/** 价格走势图数据：历史 + 预测 */
function getChartData(market) {
  const m = market || {};
  const history = (m.history || []).map((h) => Number(h.price));
  const forecast = (m.forecast || []).map((h) => Number(h.price));
  const labels = (m.history || []).map((h) => h.date).concat((m.forecast || []).map((h) => h.date));
  return { history: history, forecast: forecast, labels: labels };
}

module.exports = { getPrice, getQuotes, getMeta, getLive, getChangeText, getTrendText, getChartData, trendOf };
