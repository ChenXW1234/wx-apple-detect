// data/poi-fixtures.js — 产区参考市场（高德服务不可用时的离线参考，非伪造实时报价）
// 名称取产区常见果品交易市场/批发市场，坐标为产区中心附近的近似位置；距离由前端按地块坐标直线计算。
const config = require('../config/index');

function num(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

// 每个产区生成 3 个参考点：产区市场 + 县级苹果交易市场 + 地级农产品批发市场
function buildReferenceMarkets(regionKey, center) {
  const region = config.getRegion(regionKey);
  const lat = center && isFinite(Number(center.lat)) ? Number(center.lat) : region.lat;
  const lon = center && isFinite(Number(center.lon)) ? Number(center.lon) : region.lon;
  const district = region.district || region.short;
  const city = region.city || region.short;
  const rows = [
    {
      name: region.market || district + '果品批发市场',
      address: city + district + '产区果品交易区（参考位置，请以导航为准）',
      dLat: 0.028,
      dLon: -0.021,
      tag: '批发市场',
      qtype: '购物服务;市场',
    },
    {
      name: district + '苹果交易市场',
      address: city + district + '苹果交易市场（参考位置，请以导航为准）',
      dLat: -0.017,
      dLon: 0.031,
      tag: '苹果收购',
      qtype: '购物服务;市场',
    },
    {
      name: city + '农产品批发市场',
      address: city + '城区农产品批发市场（参考位置，请以导航为准）',
      dLat: 0.045,
      dLon: 0.052,
      tag: '果品交易',
      qtype: '购物服务;市场',
    },
  ];
  return rows.map((row, i) => ({
    id: 'ref_' + region.key + '_' + (i + 1),
    name: row.name,
    address: row.address,
    lat: Math.round((lat + row.dLat) * 1e6) / 1e6,
    lon: Math.round((lon + row.dLon) * 1e6) / 1e6,
    tag: row.tag,
    qtype: row.qtype,
    tel: '',
    quote: null,
    reference: true,
  }));
}

module.exports = { buildReferenceMarkets, num };
