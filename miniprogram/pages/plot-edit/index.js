// pages/plot-edit/index.js — 新增 / 编辑地块（任意果园位置；参考产区可选）
const plotsSvc = require('../../services/plots');
const recordsSvc = require('../../services/records');
const geo = require('../../services/geo');
const location = require('../../services/location');
const config = require('../../config/index');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');

const fontScale = require('../../utils/font-scale');
const VARIETIES = config.VARIETIES.map((v) => ({ key: v.key, name: v.name }));
const REGION_LIST = config.REGIONS.map((r) => ({ key: r.key, name: r.name }));
// 地区 picker 首项「不指定」：不限制果园所在地，绑定坐标后自动推导就近参考产区
const REGION_OPTIONS = [{ key: '', name: '不指定（用地图/定位）' }].concat(REGION_LIST);
const NO_REGION_HINT = '可留空：绑定位置后自动匹配就近参考产区；只填地址时天气按当前地区设置兜底。';

// 关闭返回：正常返回上一页；无上一页时回到果园
function backToOrchard() {
  wx.navigateBack({
    delta: 1,
    fail() {
      wx.redirectTo({
        url: '/pages/orchard/index',
        fail() {
          /* 极端情况：返回与重定向都失败时保持当前页，用户可手动返回 */
        },
      });
    },
  });
}

function emptyLocation() {
  return { lat: null, lon: null, address: '', city: '', district: '' };
}

function kmText(meters) {
  const n = Number(meters);
  if (!isFinite(n) || n < 0) return '';
  if (n < 1000) return Math.round(n) + ' m';
  return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + ' km';
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    mode: 'create',
    id: '',
    varieties: VARIETIES,
    regions: REGION_OPTIONS,
    varietyIndex: 0,
    regionIndex: 0,
    varietyName: VARIETIES[0].name,
    regionName: REGION_OPTIONS[0].name,
    // 参考产区状态（由坐标 / 手动选择推导）
    regionSource: '',
    regionKey: '',
    saveRegionName: '',
    refRegionText: '',
    regionHint: NO_REGION_HINT,
    form: { name: '', treeAge: '', areaMu: '', treeCount: '', note: '' },
    errors: {},
    recordCount: 0,
    yieldText: '',
    submitting: false,
    // 果园位置（地块固定属性，绑定一次长期使用；支持任意坐标或仅手填地址）
    location: emptyLocation(),
    hasLocation: false,
    hasAddressText: false,
    coordText: '',
    locText: '',
    locationVia: '',
    cityQuery: '',
    cityResults: [],
    citySearching: false,
    cityTip: '',
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    // 仅当用户主动选点/定位/搜索城市后才同步统一地点；编辑旧地块未改位置不覆盖
    this._globalSource = null;
    const id = options && options.id;
    if (id) {
      this.loadPlot(id);
      return;
    }
    const varietyIndex = Math.max(0, VARIETIES.findIndex((v) => v.key === config.DEFAULT_VARIETY));
    this.setData({
      mode: 'create',
      varietyIndex: varietyIndex,
      varietyName: (VARIETIES[varietyIndex] || VARIETIES[0]).name,
      regionIndex: 0,
      regionName: REGION_OPTIONS[0].name,
    });
    this.syncRegionState();
    wx.setNavigationBarTitle({
      title: '新增地块',
      fail() {
        /* 标题设置失败不影响功能 */
      },
    });
  },

  loadPlot(id) {
    const plot = plotsSvc.get(id);
    if (!plot) {
      ui.toast('地块不存在或已删除');
      setTimeout(backToOrchard, 700);
      return;
    }
    const varietyIndex = Math.max(0, VARIETIES.findIndex((v) => v.key === plot.varietyKey));
    const loc = {
      lat: plot.lat,
      lon: plot.lon,
      address: plot.address || '',
      city: plot.city || '',
      district: plot.district || '',
    };
    // 旧数据没有 regionSource：有 regionKey 的视为手动选择；regionSource='nearest' 回显为「不指定」
    const keyIndex = REGION_LIST.findIndex((r) => r.key === plot.regionKey);
    const isManual = plot.regionSource === 'manual' || (!plot.regionSource && keyIndex >= 0);
    const regionIndex = isManual && keyIndex >= 0 ? keyIndex + 1 : 0;
    this.setData({
      mode: 'edit',
      id: plot.id,
      varietyIndex: varietyIndex,
      varietyName: (VARIETIES[varietyIndex] || VARIETIES[0]).name,
      regionIndex: regionIndex,
      regionName: (REGION_OPTIONS[regionIndex] || REGION_OPTIONS[0]).name,
      form: {
        name: plot.name || '',
        // 0 视为「未填写」，回显为空（避免 0 亩触发面积校验失败）
        treeAge: Number(plot.treeAge) ? String(plot.treeAge) : '',
        areaMu: Number(plot.areaMu) ? String(plot.areaMu) : '',
        treeCount: Number(plot.treeCount) ? String(plot.treeCount) : '',
        note: plot.note || '',
      },
      recordCount: recordsSvc.list({ plotId: id }).length,
    });
    this.applyLocation(loc, plot.locationSource || '');
    this.updateYield();
    wx.setNavigationBarTitle({
      title: '编辑地块',
      fail() {
        /* 标题设置失败不影响功能 */
      },
    });
  },

  updateYield() {
    const form = this.data.form;
    const count = Number(form.treeCount) || 0;
    if (!count) {
      this.setData({ yieldText: '' });
      return;
    }
    const kg = plotsSvc.expectedYield({ treeAge: Number(form.treeAge) || 0, treeCount: count });
    this.setData({ yieldText: fmt.kgText(kg) });
  },

  // ---------- 表单 ----------
  onInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    const patch = {};
    patch['form.' + field] = e.detail.value;
    patch['errors.' + field] = '';
    this.setData(patch, () => {
      if (field === 'treeAge' || field === 'treeCount') this.updateYield();
    });
  },

  onVarietyChange(e) {
    const idx = Number(e.detail.value) || 0;
    this.setData({ varietyIndex: idx, varietyName: (VARIETIES[idx] || VARIETIES[0]).name });
  },

  onRegionChange(e) {
    const idx = Number(e.detail.value) || 0;
    const option = REGION_OPTIONS[idx] || REGION_OPTIONS[0];
    this.setData({ regionIndex: idx, regionName: option.name }, () => this.syncRegionState());
  },

  // ---------- 参考产区推导 ----------
  /**
   * 根据「是否手动选参考产区 + 是否已有坐标」推导保存字段：
   * - 手动选产区：regionSource='manual'，regionName=产区名
   * - 不指定 + 有坐标：regionKey=最近参考产区、regionSource='nearest'，regionName=真实城市/地址
   * - 不指定 + 无坐标：regionKey=''（仅手填地址可保存），regionName=手填地址
   */
  deriveRegion() {
    const loc = this.data.location || emptyLocation();
    const has = plotsSvc.hasLocation(loc);
    const idx = Number(this.data.regionIndex) || 0;
    if (idx > 0 && REGION_LIST[idx - 1]) {
      const r = REGION_LIST[idx - 1];
      return {
        regionKey: r.key,
        regionName: r.name,
        regionSource: 'manual',
        refRegionText: '',
        regionHint: '已手动指定参考产区：天气/行情按该产区兜底；地块坐标仍用于天气与附近收购点。',
      };
    }
    if (has) {
      const info = geo.nearestRegionInfo(loc.lat, loc.lon);
      const realName = loc.address || loc.city || plotsSvc.coordText(loc);
      const dist = info ? kmText(info.distanceM) : '';
      return {
        regionKey: info ? info.regionKey : '',
        regionName: realName,
        regionSource: 'nearest',
        refRegionText: info
          ? '就近参考产区：' + info.regionName + (dist ? '（约 ' + dist + '）' : '') + '，仅作天气/行情兜底'
          : '',
        regionHint: '未指定参考产区：已按坐标自动匹配就近参考产区（不限制果园所在地），天气与收购点以坐标为准。',
      };
    }
    return {
      regionKey: '',
      regionName: loc.address || loc.city || '',
      regionSource: '',
      refRegionText: '',
      regionHint:
        loc.address || loc.city ? '未绑定坐标：已按手填地址保存；绑定位置后会自动匹配就近参考产区。' : NO_REGION_HINT,
    };
  },

  syncRegionState() {
    const d = this.deriveRegion();
    this.setData({
      regionSource: d.regionSource,
      regionKey: d.regionKey,
      saveRegionName: d.regionName,
      refRegionText: d.refRegionText,
      regionHint: d.regionHint,
    });
    return d;
  },

  // ---------- 果园位置 ----------
  /** 写入位置并同步展示字段（lat/lon 不合法时视为未绑定坐标，仍可保留手填地址） */
  applyLocation(loc, viaLabel) {
    const src = loc || {};
    const next = {
      lat: src.lat === undefined ? null : src.lat,
      lon: src.lon === undefined ? null : src.lon,
      address: String(src.address || '').trim(),
      city: String(src.city || '').trim(),
      district: String(src.district || '').trim(),
    };
    const hasLocation = plotsSvc.hasLocation(next);
    const coordText = hasLocation ? plotsSvc.coordText(next) : '';
    const locText = next.address || next.city || coordText;
    this.setData({
      location: next,
      hasLocation: hasLocation,
      hasAddressText: !!(next.address || next.city),
      coordText: coordText,
      locText: locText,
      locationVia: viaLabel || '',
      'errors.address': '',
    });
    this.syncRegionState();
  },

  syncLocationText() {
    const loc = this.data.location;
    const coordText = this.data.hasLocation ? plotsSvc.coordText(loc) : '';
    const locText = loc.address || loc.city || coordText;
    this.setData({ coordText: coordText, locText: locText, hasAddressText: !!(loc.address || loc.city) });
  },

  /**
   * 把用户刚选的地点同步为全站统一地点（首页天气/行情/附近跟随）；
   * 只影响 gs:location，不改地块本身（地块在保存时写入）；applyToActivePlot:false。
   * @param {string} source 'manual'（地图选点/城市搜索）| 'gps'（当前定位）| 'region'（地区中心）
   */
  syncGlobalLocation(source) {
    const loc = this.data.location || emptyLocation();
    if (!plotsSvc.hasLocation(loc)) return;
    const src = source === 'gps' ? 'gps' : source === 'region' ? 'region' : 'manual';
    this._globalSource = src;
    try {
      const payload = { lat: loc.lat, lon: loc.lon, address: loc.address || '', city: loc.city || '' };
      if (src === 'region') {
        const idx = Number(this.data.regionIndex) || 0;
        const r = REGION_LIST[idx - 1];
        if (r) {
          payload.regionKey = r.key;
          payload.regionName = r.name;
        }
      }
      location.setCurrent(payload, { applyToActivePlot: false, source: src });
    } catch (e) {
      /* 统一地点服务异常不影响地块保存 */
    }
  },

  /** 已选坐标后异步补地址/城市名（失败静默，不阻塞保存） */
  reverseFill(lat, lon) {
    geo
      .reverseGeocode({ lat: lat, lon: lon })
      .then((res) => {
        const city = res && res.city;
        if (!city) return;
        const loc = this.data.location;
        // 坐标已被用户改成别处时丢弃过期结果
        if (
          !this.data.hasLocation ||
          Math.abs(Number(loc.lat) - Number(lat)) > 1e-6 ||
          Math.abs(Number(loc.lon) - Number(lon)) > 1e-6
        ) {
          return;
        }
        const cityText = geo.cityAddressText(city) || '';
        const patch = {};
        if (!loc.address && cityText) patch['location.address'] = cityText;
        if (!loc.city && (city.name || city.district)) patch['location.city'] = city.name || city.district;
        if (!loc.district && city.district) patch['location.district'] = city.district;
        if (Object.keys(patch).length) {
          this.setData(patch, () => {
            this.syncLocationText();
            this.syncRegionState();
            // 逆地理补到真实城市/地址后同步统一地点（仍只改 gs:location）
            if (this._globalSource && this.data.hasLocation) this.syncGlobalLocation(this._globalSource);
          });
        }
      })
      .catch(() => {
        /* 反查失败保持现状 */
      });
  },

  onChooseLocation() {
    if (this.data.submitting) return;
    if (typeof wx.chooseLocation !== 'function') {
      ui.toast('当前环境不支持地图选点，请搜索城市或填写详细地址');
      return;
    }
    wx.chooseLocation({
      success: (res) => {
        if (!res || typeof res.latitude !== 'number' || typeof res.longitude !== 'number') {
          ui.toast('没有取到位置，请重试');
          return;
        }
        const parts = [];
        if (res.address) parts.push(String(res.address).trim());
        if (res.name && String(res.name).trim() !== String(res.address || '').trim()) parts.push(String(res.name).trim());
        this.applyLocation(
          { lat: res.latitude, lon: res.longitude, address: parts.join(' '), city: '', district: '' },
          '地图选点'
        );
        this.syncGlobalLocation('manual');
        this.reverseFill(res.latitude, res.longitude);
        ui.toast('已选好位置');
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        if (msg.indexOf('cancel') >= 0) return;
        ui.toast('地图选点失败，可改用当前定位或搜索城市');
      },
    });
  },

  onUseCurrentLocation() {
    if (this.data.submitting) return;
    if (typeof wx.getLocation !== 'function') {
      ui.toast('当前环境不支持定位，请用地图选点或搜索城市');
      return;
    }
    ui.loading('定位中');
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        ui.hideLoading();
        if (!res || typeof res.latitude !== 'number' || typeof res.longitude !== 'number') {
          ui.toast('定位失败，请重试');
          return;
        }
        this.applyLocation({ lat: res.latitude, lon: res.longitude, address: '', city: '', district: '' }, '当前定位');
        this.syncGlobalLocation('gps');
        this.reverseFill(res.latitude, res.longitude);
        ui.toast('已使用当前定位');
      },
      fail: () => {
        ui.hideLoading();
        this.onLocateDenied();
      },
    });
  },

  /** 定位被拒绝：引导手动选点或城市搜索，不崩溃 */
  onLocateDenied() {
    wx.showModal({
      title: '没有定位权限',
      content: '可以在地图上手动选点，或直接搜索城市绑定位置；也可以稍后在微信「设置」里开启定位权限。',
      confirmText: '手动选点',
      cancelText: '搜索城市',
      confirmColor: '#2F7A45',
      success: (res) => {
        if (res && res.confirm) this.onChooseLocation();
        else {
          this.setData({ cityTip: '输入城市或产区名称，如「栖霞」「洛川」' });
        }
      },
      fail: () => {
        ui.toast('定位不可用，请搜索城市绑定位置');
      },
    });
  },

  onCityInput(e) {
    this.setData({ cityQuery: (e.detail && e.detail.value) || '', cityTip: '' });
  },

  onSearchCity() {
    const q = String(this.data.cityQuery || '').trim();
    if (!q) {
      ui.toast('请输入城市或产区名称，如「栖霞」');
      return;
    }
    if (this.data.citySearching) return;
    this.setData({ citySearching: true, cityTip: '正在搜索…', cityResults: [] });
    geo
      .searchCity(q)
      .then((res) => {
        const cities = ((res && res.cities) || []).filter(
          (c) => c && isFinite(Number(c.lat)) && isFinite(Number(c.lon))
        );
        this.setData({
          citySearching: false,
          cityResults: cities,
          cityTip: cities.length ? '' : (res && res.reason) || '没有找到匹配的城市，换个关键词试试',
        });
      })
      .catch(() => {
        this.setData({ citySearching: false, cityResults: [], cityTip: '搜索失败，请稍后重试' });
      });
  },

  onPickCity(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const city = this.data.cityResults[idx || 0];
    if (!city) return;
    const cityName = city.name || city.district || '';
    this.setData({ cityResults: [], cityTip: '' });
    this.applyLocation(
      {
        lat: city.lat,
        lon: city.lon,
        address: geo.cityAddressText(city) || '',
        city: cityName,
        district: city.district || '',
      },
      '城市搜索'
    );
    this.syncGlobalLocation('manual');
    ui.toast('已用「' + (cityName || '城市') + '」中心坐标绑定位置');
  },

  // 地区中心兜底：不授权定位、也搜不到城市时，直接用所选手动参考产区的中心坐标
  onUseRegionCenter() {
    const idx = Number(this.data.regionIndex) || 0;
    const r = REGION_LIST[idx - 1];
    if (!r) {
      ui.toast('请先在上方选择参考产区，再用地区中心');
      return;
    }
    const info = config.getRegion(r.key);
    if (!isFinite(Number(info.lat)) || !isFinite(Number(info.lon))) {
      ui.toast('该地区缺少中心坐标，请改用地图选点');
      return;
    }
    const address = geo.cityAddressText({
      adm1: info.province,
      adm2: info.city,
      district: info.district || info.name,
    });
    this.applyLocation(
      {
        lat: info.lat,
        lon: info.lon,
        address: address || '',
        city: info.district || info.city || '',
        district: info.district || '',
      },
      '地区中心'
    );
    this.syncGlobalLocation('region');
    ui.toast('已用「' + r.name + '」中心坐标');
  },

  onClearLocation() {
    if (!this.data.hasLocation && !this.data.locText) return;
    ui.confirm({
      title: '清除果园位置',
      content: '将清除这块地的坐标和填写的位置文字；清除后需重新选点或填写详细地址才能保存。确定清除？',
      confirmText: '清除',
    }).then((ok) => {
      if (!ok) return;
      this.applyLocation(emptyLocation(), '');
      this._globalSource = null; // 清除后不再把后续手填地址同步为统一地点
      ui.toast('已清除位置');
    });
  },

  /** 手填详细地址 / 城市（无需定位，也不限制 18 产区） */
  onLocFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    if (field !== 'address' && field !== 'city') return;
    const value = e.detail && e.detail.value !== undefined && e.detail.value !== null ? String(e.detail.value) : '';
    const patch = { 'errors.address': '' };
    patch['location.' + field] = value;
    if (!this.data.locationVia && value.trim()) patch.locationVia = '手动填写';
    this.setData(patch, () => {
      this.syncLocationText();
      this.syncRegionState();
      // 已有坐标时修正地址/城市，同步统一地点；仅手填地址（无坐标）不更新统一地点
      if (this.data.hasLocation && this._globalSource) this.syncGlobalLocation(this._globalSource);
    });
  },

  onGoNearby() {
    const id = this.data.id;
    wx.navigateTo({
      url: '/pages/nearby/index' + (id ? '?plotId=' + id : ''),
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },

  // ---------- 保存 / 删除 ----------
  onCancel() {
    backToOrchard();
  },

  validate() {
    const form = this.data.form;
    const loc = this.data.location || emptyLocation();
    const errors = {};
    const name = String(form.name || '').trim();
    if (!name) errors.name = '请填写地块名称';
    else if (name.length > 20) errors.name = '名称请控制在 20 个字以内';

    if (form.treeAge !== '') {
      const age = Number(form.treeAge);
      if (!isFinite(age) || age < 0 || age > 60) errors.treeAge = '树龄请填 0~60 年';
    }
    if (form.areaMu !== '') {
      const area = Number(form.areaMu);
      if (!isFinite(area) || area <= 0 || area > 10000) errors.areaMu = '面积请填 0.1~10000 亩';
    }
    if (form.treeCount !== '') {
      const count = Number(form.treeCount);
      if (!isFinite(count) || count < 0 || count > 100000 || count % 1 !== 0) errors.treeCount = '株数请填 0~100000 的整数';
    }
    if (String(form.note || '').length > 100) errors.note = '备注请控制在 100 个字以内';

    // 位置校验：名称必填 +（已绑定位置 或 已填地址），不再强制选择 18 产区
    const hasLocation = plotsSvc.hasLocation(loc);
    const hasAddr = !!(String(loc.address || '').trim() || String(loc.city || '').trim());
    if (!hasLocation && !hasAddr) {
      errors.address = '请绑定果园位置（地图选点 / 当前定位 / 搜索城市），或填写详细地址';
    }

    this.setData({ errors: errors });
    const keys = Object.keys(errors);
    if (keys.length) {
      ui.toast(errors[keys[0]]);
      return false;
    }
    return true;
  },

  onSubmit() {
    if (this.data.submitting) return;
    if (!this.validate()) return;
    const form = this.data.form;
    const variety = this.data.varieties[this.data.varietyIndex] || this.data.varieties[0];
    const loc = this.data.location || emptyLocation();
    const region = this.syncRegionState();
    this.setData({ submitting: true });
    try {
      const saved = plotsSvc.save({
        id: this.data.id || undefined,
        name: String(form.name || '').trim(),
        varietyKey: variety.key,
        treeAge: form.treeAge === '' ? 0 : Number(form.treeAge),
        areaMu: form.areaMu === '' ? 0 : Number(form.areaMu),
        treeCount: form.treeCount === '' ? 0 : Number(form.treeCount),
        note: String(form.note || '').trim(),
        // 位置是地块固定属性：显式 null 表示清除坐标；address/city 可手填
        lat: loc.lat,
        lon: loc.lon,
        address: loc.address || '',
        city: loc.city || '',
        district: loc.district || '',
        locationSource: this.data.locationVia || '',
        // 参考产区：可为空；nearest=就近推导，manual=手动选择
        regionKey: region.regionKey,
        regionName: region.regionName,
        regionSource: region.regionSource,
      });
      // 只有本次编辑中真的选/改了位置，才把地块位置同步为统一位置；
      // 仅改名称等（未改位置）不能覆盖用户当前的统一位置（如 GPS 上海）。
      if (plotsSvc.hasLocation(saved) && this._globalSource) {
        this.syncGlobalLocation(this._globalSource);
      }
      ui.toast(this.data.mode === 'edit' ? '地块已保存' : '地块已创建', 'success');
      setTimeout(backToOrchard, 500);
    } catch (e) {
      this.setData({ submitting: false });
      ui.toast((e && e.message) || '保存失败，请重试');
    }
  },

  onDelete() {
    const id = this.data.id;
    if (!id) return;
    const recordCount = recordsSvc.list({ plotId: id }).length;
    const activityCount = plotsSvc.activities(id).length;
    let content = '删除后不可恢复，历史识别记录会保留在「记录」页。';
    if (recordCount > 0) {
      content =
        '该地块有 ' + recordCount + ' 条识别记录，删除地块后这些记录会保留在「记录」页' +
        (activityCount > 0 ? '，' + activityCount + ' 条农事记录将一并清除' : '') +
        '。确定删除地块？';
    } else if (activityCount > 0) {
      content = '该地块有 ' + activityCount + ' 条农事记录，删除后将一并清除。确定删除地块？';
    }
    ui.confirm({ title: '删除地块', content: content, confirmText: '删除', cancelText: '取消' }).then((ok) => {
      if (!ok) return;
      try {
        plotsSvc.remove(id);
        ui.toast('地块已删除');
        setTimeout(backToOrchard, 500);
      } catch (e) {
        ui.toast('删除失败，请重试');
      }
    });
  },

  onGoRecords() {
    wx.switchTab({
      url: '/pages/records/index',
      fail() {
        ui.toast('页面打开失败，请重试');
      },
    });
  },
});
