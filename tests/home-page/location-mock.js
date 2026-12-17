// tests/home-page/location-mock.js — 统一地点 services/location.js 的契约 mock（不依赖真实定位/微信）
// 第七轮语义：source = none | region | gps | manual | plot（reference 为旧值，归一化为 region）
// 通过 pages/home/loader.__setLocationService(mock) 注入，供首页/行情页测试验证「跟随统一地点」。
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const storage = require(path.join(MP, 'utils/storage'));

function clone(o) {
  return Object.assign({}, o);
}

/** 未选择位置（getCurrent 无位置 → source:'none'，regionKey 为空串） */
function noneLocation() {
  return {
    lat: null,
    lon: null,
    city: '',
    address: '',
    regionKey: '',
    regionName: '尚未选择位置',
    source: 'none',
    updatedAt: '',
  };
}

/** 预设参考产区（source:'region'，带产区中心坐标，但不是用户真实定位） */
function regionLocation(regionKey) {
  const region = config.getRegion(regionKey || config.DEFAULT_REGION);
  return {
    lat: Number(region.lat),
    lon: Number(region.lon),
    city: region.city || '',
    address: '',
    regionKey: region.key,
    regionName: region.name,
    source: 'region',
    updatedAt: '12-16 09:00',
  };
}

/** 旧版 reference 值（兼容验证：按预设参考产区处理） */
function referenceLocation(regionKey) {
  const loc = regionLocation(regionKey);
  loc.source = 'reference';
  return loc;
}

/** GPS 定位地点（真实坐标 + 真实地址；regionKey = 就近参考产区） */
function gpsLocation(extra) {
  return Object.assign(
    {
      lat: 36.55,
      lon: 117.12,
      city: '济南市',
      address: '山东省济南市长清区张夏街道',
      regionKey: 'linyi',
      regionName: '山东省济南市长清区',
      source: 'gps',
      updatedAt: '12-16 09:00',
    },
    extra || {}
  );
}

/** 自定义位置（地图选点/城市搜索：source:'manual'，带真实坐标与地点名） */
function manualLocation(extra) {
  return Object.assign(
    {
      lat: 36.55,
      lon: 117.12,
      city: '济南市',
      address: '山东省济南市长清区张夏街道',
      regionKey: 'linyi',
      regionName: '山东省济南市长清区',
      source: 'manual',
      updatedAt: '12-16 09:00',
    },
    extra || {}
  );
}

/** 来自地块的地点（source:'plot'） */
function plotLocation(extra) {
  return Object.assign(
    {
      lat: 36.55,
      lon: 117.12,
      city: '济南市',
      address: '山东省济南市长清区张夏街道',
      regionKey: 'linyi',
      regionName: '山东省济南市长清区',
      source: 'plot',
      updatedAt: '12-16 09:00',
    },
    extra || {}
  );
}

/**
 * 创建 mock location 服务：
 * - 默认 ensurePrompt：允许 → 若 __setGps(loc) 则切到 GPS，否则保持当前；__setPromptResult('deny') 拒绝；
 *   'already' 模拟本应用会话已提示过（already_prompted）。
 * - useRegion → source:'region'（带产区中心坐标），并同步 gs:location + settings.regionKey。
 */
function createLocationMock(initial) {
  const state = {
    current: initial ? clone(initial) : noneLocation(),
    gps: null,
    promptResult: 'allow',
    promptHandler: null,
  };
  const spy = { ensurePrompt: [], useRegion: [], getCurrent: 0, setCurrent: 0 };

  const service = {
    getCurrent() {
      spy.getCurrent += 1;
      return clone(state.current);
    },
    getLocation() {
      return service.getCurrent();
    },
    ensurePrompt(options) {
      const opt = options || {};
      spy.ensurePrompt.push(clone(opt));
      if (state.promptHandler) {
        return Promise.resolve(state.promptHandler(opt, state, service)).then((res) => {
          if (res && res.location) state.current = clone(res.location);
          return res || { allowed: false, location: clone(state.current), reason: 'failed' };
        });
      }
      if (state.promptResult === 'already') {
        return Promise.resolve({ allowed: false, location: clone(state.current), reason: 'already_prompted' });
      }
      if (state.promptResult === 'deny') {
        return Promise.resolve({ allowed: false, location: clone(state.current), reason: 'denied' });
      }
      if (state.gps) state.current = clone(state.gps);
      return Promise.resolve({ allowed: true, location: clone(state.current), reason: '' });
    },
    useRegion(regionKey) {
      spy.useRegion.push(regionKey);
      const loc = regionLocation(regionKey);
      state.current = loc;
      // 模拟真实契约：写 gs:location + settings.regionKey 同步
      storage.set('location', clone(loc));
      const settings = storage.get('settings', {}) || {};
      settings.regionKey = loc.regionKey;
      storage.set('settings', settings);
      return clone(loc);
    },
    setCurrent(loc) {
      spy.setCurrent += 1;
      state.current = clone(loc);
      return clone(state.current);
    },
    setFromPlot(plot) {
      if (!plot) return clone(state.current);
      state.current = plotLocation({
        lat: Number(plot.lat),
        lon: Number(plot.lon),
        city: plot.city || '',
        address: plot.address || '',
        regionKey: plot.regionKey || state.current.regionKey,
        regionName: plot.address || plot.city || plot.regionName || '当前地块位置',
      });
      return clone(state.current);
    },
    subscribe() {
      return function () {};
    },
    // ---- 测试控制 ----
    __spy: spy,
    __state: state,
    __setCurrent(loc) {
      state.current = clone(loc);
    },
    __setGps(loc) {
      state.gps = loc ? clone(loc) : null;
    },
    __setPromptResult(result) {
      state.promptResult = result || 'allow';
    },
    __setPromptHandler(fn) {
      state.promptHandler = fn || null;
    },
  };
  return service;
}

module.exports = {
  clone: clone,
  noneLocation: noneLocation,
  regionLocation: regionLocation,
  referenceLocation: referenceLocation,
  gpsLocation: gpsLocation,
  manualLocation: manualLocation,
  plotLocation: plotLocation,
  createLocationMock: createLocationMock,
};
