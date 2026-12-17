// pages/location/index.js — 位置设置：统一位置（GPS / 地图选点 / 预设产区）
// 只更新统一位置（location），不改动果园地块；附近收购点页「设为地块位置」才写回地块。
const location = require('../../services/location');
const geo = require('../../services/geo');
const config = require('../../config/index');
const ui = require('../../utils/ui');
const fontScale = require('../../utils/font-scale');

const PRESETS = config.REGIONS.map((r) => ({
  key: r.key,
  name: r.name,
  short: r.short || r.district || r.city || r.name,
  market: r.market || '',
}));

function formatLocation(loc) {
  const source = loc && loc.source ? loc.source : 'none';
  const hasCoord = source !== 'none' && location.hasCoords(loc);
  let name = '';
  let address = '';
  if (source === 'none') {
    name = location.NO_LOCATION_NAME || '尚未选择位置';
  } else if (source === 'region') {
    name = loc.regionName || (loc.regionKey ? config.getRegion(loc.regionKey).name : '预设产区');
    address = '参考位置（预设产区中心），不是实时定位';
  } else {
    name = location.getLabel(loc);
    address = loc.address || '';
    // 名称已含地址时不重复展示
    if (address && address === name) address = '';
  }
  let regionLabel = '';
  if (loc && loc.regionKey) {
    const region = config.getRegion(loc.regionKey);
    regionLabel = region ? region.name : '';
  }
  return {
    source: source,
    sourceLabel: location.sourceLabel(source),
    name: name,
    address: address,
    city: loc && loc.city ? loc.city : '',
    coordText: hasCoord ? location.coordText(loc.lat, loc.lon) : '',
    hasCoord: hasCoord,
    regionKey: loc && loc.regionKey ? loc.regionKey : '',
    regionLabel: regionLabel,
    pendingAddress: source === 'gps' && !!loc && loc.regionName === (location.PENDING_ADDRESS_NAME || '我的位置（地址待确认）'),
  };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    current: {
      source: 'none',
      sourceLabel: '未设置',
      name: '尚未选择位置',
      address: '',
      city: '',
      coordText: '',
      hasCoord: false,
      regionKey: '',
      regionLabel: '',
      pendingAddress: false,
    },
    presets: PRESETS,
    locating: false,
    choosing: false,
    busy: false,
    tip: '',
    note: '选择位置后，首页天气、行情参考与附近收购点都会使用它；不会改动你的果园地块。如需把当前位置绑定到果园，请到附近收购点页点「设为地块位置」，或在果园编辑页选点。',
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refresh();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refresh();
  },

  refresh() {
    let loc = null;
    try {
      loc = location.getCurrent();
    } catch (e) {
      loc = null;
    }
    const current = formatLocation(loc);
    const presets = PRESETS.map((p) => Object.assign({}, p, { selected: current.source === 'region' && current.regionKey === p.key }));
    this.setData({
      current: current,
      presets: presets,
      busy: !!this.data.locating || !!this.data.choosing,
    });
  },

  goBack() {
    wx.navigateBack({
      delta: 1,
      fail() {
        wx.reLaunch({
          url: '/pages/home/index',
          fail() {
            /* 极端情况：首页也打不开时保持当前页 */
          },
        });
      },
    });
  },

  finishSuccess(message) {
    ui.toast(message, 'success');
    this.setData({ locating: false, choosing: false, busy: false });
    this.refresh();
    setTimeout(() => this.goBack(), 350);
  },

  // A. 使用当前位置（GPS）
  onUseGps() {
    if (this.data.busy) return;
    this.setData({ locating: true, busy: true, tip: '' });
    Promise.resolve(location.ensurePrompt({ force: true, applyToActivePlot: false }))
      .then((res) => {
        if (res && res.allowed && res.location) {
          const loc = res.location;
          let msg = '已更新为我的位置';
          if (loc.source === 'manual') msg = '已用地图确认位置';
          else if (res.addressPending) msg = '已使用当前位置（地址待确认）';
          this.finishSuccess(msg);
          return;
        }
        const reason = res && res.reason;
        this.setData({ locating: false, busy: false });
        if (reason === 'denied' || reason === 'permission_denied') {
          this.setData({ tip: '未获得定位权限。可点「在地图上选择位置」，或直接选择预设产区。' });
          ui.toast('未授权定位，可改用地图选点或预设产区');
        } else if (reason === 'unsupported') {
          this.setData({ tip: '当前环境不支持定位，请使用地图选点或预设产区。' });
          ui.toast('当前环境不支持定位');
        } else {
          this.setData({ tip: '定位失败。可稍后重试，或在地图上手动选点 / 选择预设产区。' });
          ui.toast('定位失败，请改用地图选点或预设产区');
        }
      })
      .catch(() => {
        this.setData({ locating: false, busy: false, tip: '定位失败，请稍后重试或改用地图选点。' });
        ui.toast('定位失败，请稍后重试');
      });
  },

  // B. 在地图上选择位置
  onChooseMap() {
    if (this.data.busy) return;
    if (typeof wx.chooseLocation !== 'function') {
      ui.toast('当前环境不支持地图选点，请选择预设产区');
      return;
    }
    this.setData({ choosing: true, busy: true, tip: '' });
    wx.chooseLocation({
      success: (res) => {
        const lat = res && Number(res.latitude);
        const lon = res && Number(res.longitude);
        if (!isFinite(lat) || !isFinite(lon) || !res) {
          this.setData({ choosing: false, busy: false });
          ui.toast('没有取到位置，请重试');
          return;
        }
        const address = String(res.address || '').trim();
        const name = String(res.name || '').trim();
        const regionName = name || address || '地图选点位置';
        const fullAddress = address || name || '';
        try {
          location.setCurrent(
            { lat: lat, lon: lon, address: fullAddress, city: '', regionName: regionName, source: 'manual' },
            { source: 'manual', applyToActivePlot: false }
          );
        } catch (e) {
          this.setData({ choosing: false, busy: false });
          ui.toast('保存位置失败，请重试');
          return;
        }
        // 异步补城市（失败不影响已选位置）
        this.enrichCity(lat, lon, regionName, fullAddress);
        this.finishSuccess('已选择位置');
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        this.setData({ choosing: false, busy: false });
        if (msg.indexOf('cancel') >= 0) return;
        this.setData({ tip: '地图选点失败，可重试或直接选择预设产区。' });
        ui.toast('地图选点失败，请重试或选择预设产区');
      },
    });
  },

  /** 地图选点后异步用后端逆地理补 city / 地址（只更新同一个坐标，不覆盖用户所选名称） */
  enrichCity(lat, lon, regionName, address) {
    geo
      .reverseGeocode({ lat: lat, lon: lon })
      .then((res) => {
        const city = res && res.city;
        if (!city) return;
        try {
          const cur = location.getCurrent();
          if (cur.source !== 'manual' || !location.hasCoords(cur)) return;
          if (Math.abs(Number(cur.lat) - lat) > 1e-4 || Math.abs(Number(cur.lon) - lon) > 1e-4) return;
          const cityName = city.name || city.district || '';
          const fullAddress = address || geo.cityAddressText(city) || cityName;
          location.setCurrent(
            { lat: lat, lon: lon, address: fullAddress, city: cityName, regionName: regionName, source: 'manual' },
            { source: 'manual', applyToActivePlot: false }
          );
        } catch (e) {
          /* ignore */
        }
      })
      .catch(() => {
        /* 逆地理失败不强求 */
      });
  },

  // C. 选择预设产区（18 个）
  onPickRegion(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || this.data.busy) return;
    const region = PRESETS.filter((p) => p.key === key)[0];
    if (!region) return;
    try {
      location.useRegion(key, { applyToActivePlot: false });
    } catch (err) {
      ui.toast('选择预设产区失败，请重试');
      return;
    }
    this.finishSuccess('已选择预设产区：' + region.name);
  },

  onGoNearby() {
    wx.navigateTo({
      url: '/pages/nearby/index',
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  onShareAppMessage() {
    return {
      title: '果识 · 选择位置',
      path: '/pages/location/index',
    };
  },
});
