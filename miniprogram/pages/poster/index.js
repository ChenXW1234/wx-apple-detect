// pages/poster/index.js — 分享海报
// 主路径：services/poster.render 用离屏画布生成图片预览；
// 降级：离屏不可用时切到页面 <canvas type="2d"> 节点绘制（services/poster.buildCanvas）。
const config = require('../../config/index');
const storage = require('../../utils/storage');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');
const seed = require('../../data/seed');
const weatherSvc = require('../../services/weather');
const marketSvc = require('../../services/market');
const posterSvc = require('../../services/poster');

const fontScale = require('../../utils/font-scale');
function sortRecords(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr.filter((r) => r && r.id).sort((a, b) => Number(b.createdAtTs || 0) - Number(a.createdAtTs || 0));
}

function recordViewModel(record) {
  const total = Number(record.total) || 0;
  const counts = record.counts || {};
  const mature =
    record.ratios && isFinite(Number(record.ratios.mature))
      ? Number(record.ratios.mature)
      : total
        ? (Number(counts.mature) || 0) / total
        : 0;
  return {
    id: record.id,
    label: fmt.md(record.createdAtTs || Date.now()) + ' ' + (record.plotName || '地块'),
    plotName: record.plotName || '未命名地块',
    varietyName: record.varietyName || '苹果',
    dateText: record.createdAt || fmt.ymdhm(record.createdAtTs || Date.now()),
    matureText: fmt.percent(mature),
    totalText: total + ' 个果',
  };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    records: [],
    recordIndex: 0,
    selected: null,
    posterPath: '',
    mode: 'image',
    loading: true,
    rendering: false,
    notice: '',
    error: '',
    version: config.APP.version,
    brand: config.APP.name,
    slogan: config.APP.slogan,
  },

  onLoad(options) {
    this.setData({ pageMetaStyle: fontScale.style() });
    this._options = options || {};
    this._input = null;
    this._rendering = false;
    this._canvasPath = '';
    try {
      // 新用户空数据：只做应用初始化/迁移，不写入示例地块与记录；示例记录不支持生成海报
      if (typeof seed.ensureApp === 'function') seed.ensureApp();
    } catch (e) {
      /* 存储兜底 */
    }
    this.loadRecords();
  },

  onUnload() {
    this._rendering = false;
  },

  loadRecords() {
    const all = sortRecords(storage.get('records', []));
    if (!all.length) {
      this.setData({ records: [], loading: false, mode: 'none', error: '' });
      return;
    }
    let wantId = this._options.recordId || this._options.detectionId || '';
    if (wantId) {
      try {
        wantId = decodeURIComponent(String(wantId));
      } catch (e) {
        wantId = String(wantId);
      }
    }
    let index = 0;
    if (wantId) {
      const found = all.findIndex((r) => r.id === wantId);
      if (found >= 0) index = found;
    }
    const models = all.map(recordViewModel);
    this.setData({ records: models, recordIndex: index, selected: models[index], loading: true });
    this.build(all[index]);
  },

  build(record) {
    const plotsRaw = storage.get('plots', []);
    const plots = Array.isArray(plotsRaw) ? plotsRaw : [];
    const plot = record.plotId ? plots.filter((p) => p && p.id === record.plotId)[0] || null : null;
    const regionKey = record.regionKey || (plot && plot.regionKey) || config.DEFAULT_REGION;
    const varietyKey = record.varietyKey || (plot && plot.varietyKey) || config.DEFAULT_VARIETY;
    Promise.all([
      weatherSvc.getForecast(regionKey).catch(() => null),
      marketSvc.getPrice(regionKey, varietyKey).catch(() => null),
    ]).then((arr) => {
      this._input = { record: record, plot: plot, weather: arr[0], market: arr[1] };
      this.setData({ loading: true, posterPath: '', error: '', notice: '' });
      this._canvasPath = '';
      this.renderPoster();
    });
  },

  onTapRecord(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!isFinite(index) || index < 0 || index >= this.data.records.length || index === this.data.recordIndex) return;
    const all = sortRecords(storage.get('records', []));
    const record = all[index];
    if (!record) return;
    this.setData({ recordIndex: index, selected: this.data.records[index], loading: true, error: '', notice: '' });
    this.build(record);
  },

  renderPoster() {
    if (!this._input || this._rendering) return;
    this._rendering = true;
    this.setData({ rendering: true });
    posterSvc
      .render(this._input)
      .then((path) => {
        this._rendering = false;
        this.setData({ posterPath: path, mode: 'image', rendering: false, loading: false, notice: '' });
      })
      .catch(() => {
        // 离屏画布不可用：降级为页面 canvas 节点绘制
        this.setData({ notice: '当前环境不支持离屏画布，已改用页面画布绘制', rendering: true });
        this.drawOnCanvas();
      });
  },

  drawOnCanvas() {
    this.setData({ mode: 'canvas', posterPath: '', loading: false }, () => {
      const kick = () => this.runCanvasDraw(false);
      if (typeof wx !== 'undefined' && wx && typeof wx.nextTick === 'function') {
        wx.nextTick(kick);
      } else {
        setTimeout(kick, 60);
      }
    });
  },

  runCanvasDraw(retried) {
    posterSvc
      .buildCanvas(this, this._input || {})
      .then((path) => {
        this._rendering = false;
        this._canvasPath = path;
        this.setData({ rendering: false, posterPath: path, mode: 'canvas' });
      })
      .catch((err) => {
        const code = err && err.code;
        // 画布节点刚创建时可能查不到，稍后重试一次
        if (!retried && (code === 'NO_CANVAS_NODE' || code === 'TIMEOUT')) {
          setTimeout(() => this.runCanvasDraw(true), 160);
          return;
        }
        this._rendering = false;
        this.setData({
          rendering: false,
          mode: 'error',
          error: '海报生成失败，请点「重新生成」；也可以直接截图本页分享',
        });
      });
  },

  onRetry() {
    this._rendering = false;
    if (!this._input) {
      this.loadRecords();
      return;
    }
    this.setData({ loading: true, error: '', notice: '', posterPath: '' });
    this.renderPoster();
  },

  onPreview() {
    const path = this.data.posterPath;
    if (!path) {
      ui.toast('海报还在生成，请稍候');
      return;
    }
    if (typeof wx !== 'undefined' && wx.previewImage) {
      wx.previewImage({ urls: [path], current: path });
    }
  },

  /* ---------------- 保存到相册 ---------------- */

  onSave() {
    if (this.data.rendering) {
      ui.toast('海报生成中，请稍候');
      return;
    }
    const path = this.data.posterPath || this._canvasPath;
    if (!path) {
      this.onRetry();
      ui.toast('正在重新生成海报');
      return;
    }
    ui.loading('保存中');
    if (typeof wx === 'undefined' || !wx.saveImageToPhotosAlbum) {
      ui.hideLoading();
      ui.toast('当前环境不支持保存到相册');
      return;
    }
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => {
        ui.hideLoading();
        ui.toast('已保存到相册', 'success');
      },
      fail: (err) => {
        ui.hideLoading();
        const msg = (err && (err.errMsg || err.errmsg)) || '';
        if (/auth|deny|authorize|permission/i.test(msg)) {
          ui.confirm({
            title: '需要相册权限',
            content: '保存海报需要「保存到相册」权限。是否前往设置开启？',
            confirmText: '去开启',
          }).then((ok) => {
            if (!ok) return;
            wx.openSetting({
              success(res) {
                if (res && res.authSetting && res.authSetting['scope.writePhotosAlbum']) {
                  ui.toast('权限已开启，请再次保存');
                } else {
                  ui.toast('未开启权限，暂时无法保存');
                }
              },
            });
          });
        } else {
          ui.toast('保存失败，请重试');
        }
      },
    });
  },

  onActionEmpty() {
    if (typeof wx !== 'undefined' && wx.switchTab) {
      wx.switchTab({ url: '/pages/detect/index' });
    }
  },

  onShareAppMessage() {
    const record = this.data.records[this.data.recordIndex];
    const path = record ? '/pages/poster/index?recordId=' + record.id : '/pages/poster/index';
    return {
      title: this.data.brand + ' · ' + this.data.slogan,
      path: path,
      imageUrl: this.data.posterPath || '/images/logo.png',
    };
  },
});
