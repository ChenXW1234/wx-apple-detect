// tests/home-page/weather-place-name.test.js — 首页天气卡片地点名不再回退为最近参考苹果县
const assert = require('assert');
const path = require('path');
const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const fixtures = require(path.join(MP, 'data/weather-fixtures'));
const vm = require(path.join(MP, 'pages/home/viewmodel'));

const now = new Date();
const jixian = config.getRegion('jixian');
const weather = fixtures.buildWeather('jixian', now);

function homeWith(location) {
  return vm.buildHomeVM({ regionKey: 'jixian', location: location, weather: weather, records: [], plots: [], now: now });
}

const gps = homeWith({
  source: 'gps', lat: 36.09, lon: 114.36, city: '文峰区',
  address: '河南省安阳市文峰区文明大道东段72号', regionName: '河南省安阳市文峰区', regionKey: 'jixian',
});
assert.strictEqual(gps.weather.location.name, '文峰区', 'GPS 天气卡片应显示真实城市，不是最近参考县');
assert.ok(gps.weather.location.name.indexOf('吉县') === -1, 'GPS 不应显示吉县');
assert.ok(gps.weather.location.line.indexOf('安阳') > -1, '地址行应为真实地址');
assert.strictEqual(gps.weather.location.positionLabel, '当前定位');
assert.strictEqual(gps.presetLabel, '切换参考产区', 'GPS 时顶部不显示参考产区短名（避免出现吉县）');
assert.ok(gps.presetLabel.indexOf('吉县') === -1);

const gpsNoCity = homeWith({
  source: 'gps', lat: 36.09, lon: 114.36, city: '', address: '河南省安阳市文峰区文明大道', regionName: '我的位置（地址待确认）', regionKey: 'jixian',
});
assert.strictEqual(gpsNoCity.weather.location.name, '安阳市', '无 city 时应从地址提取城市');

const ref = homeWith({ source: 'region', regionKey: 'jixian', regionName: '山西 · 临汾吉县' });
assert.strictEqual(ref.weather.location.name, jixian.short || jixian.name, '参考产区可显示参考产区短名');
assert.strictEqual(ref.weather.location.positionLabel, '按参考产区');
assert.strictEqual(ref.presetLabel, '参考产区 ' + (jixian.short || jixian.name), '明确选择参考产区时顶部显示参考产区名');

const none = homeWith({ source: 'none', regionKey: '' });
assert.strictEqual(none.weather.location.positionLabel, '按参考产区', '未设置位置按参考产区天气并标注');
assert.strictEqual(none.presetLabel, '切换参考产区');

console.log('首页天气地点名测试通过 ✓（GPS 文峰区 / 地址提取安阳市 / 参考产区 / 未设置）');
