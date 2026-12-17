// pages/detect/index.js — 识别页：拍照/相册 → 选地块 → 识别 → 跳结果页
const detectService = require('../../services/detect');
const fmt = require('../../utils/format');
const storage = require('../../utils/storage');
const ui = require('../../utils/ui');
const tabbar = require('../../utils/tabbar');
const config = require('../../config/index');

const fontScale = require('../../utils/font-scale');
const STEPS = [
  { title: '读取图片', hint: '正在读取照片信息…' },
  { title: '检测果实', hint: '正在定位画面中的每一颗苹果…' },
  { title: '成熟度分级', hint: '正在判断未熟 / 适熟 / 过熟…' },
  { title: '生成建议', hint: '正在结合天气与行情生成农事建议…' },
];

function tryRequire(path) {
  try {
    return require(path);
  } catch (e) {
    return null;
  }
}

function sourceLabel(source) {
  if (source === 'camera') return '相机拍摄';
  if (source === 'album') return '相册照片';
  return '示例照片';
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    engine: { mode: 'demo', label: '检测中', detail: '正在检测可用识别引擎…', loading: true },
    steps: STEPS,
    stepIndex: 0,
    samples: detectService.DEMO_SAMPLES.map((item) => ({
      key: item.key,
      title: item.title,
      image: item.image,
      imageWidth: item.imageWidth,
      imageHeight: item.imageHeight,
      total: item.total,
      counts: item.counts,
      matureText: fmt.percent(item.matureRatio, 0),
    })),
    plots: [],
    plotNames: [],
    plotIndex: 0,
    plotName: '未关联地块',
    plotAddress: '',
    hasPlot: false,
    samplingAreas: config.SAMPLING_AREAS,
    samplingArea: '',
    selected: null,
    recognizing: false,
    error: null,
    recent: [],
    recentLoading: true,
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this._plot = null;
    this._timers = [];
    this.loadEngineStatus(false);
    this.loadPlots();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    tabbar.syncTabBar(this, 2);
    this.loadPlots();
    this.loadRecent();
  },

  onHide() {
    this.clearTimers();
  },

  onUnload() {
    this.clearTimers();
  },

  clearTimers() {
    (this._timers || []).forEach((t) => {
      clearTimeout(t);
      clearInterval(t);
    });
    this._timers = [];
    this._stepTimer = null;
  },

  loadEngineStatus(force) {
    if (this.data.engine.loading && this._engineLoading) return;
    this._engineLoading = true;
    if (force) this.setData({ engine: Object.assign({}, this.data.engine, { loading: true, detail: '正在重新检测…' }) });
    detectService
      .getEngineStatus(!!force)
      .then((status) => {
        this._engineLoading = false;
        this.setData({
          engine: {
            mode: status.mode,
            label: status.label,
            detail: status.detail,
            loading: false,
          },
        });
      })
      .catch(() => {
        this._engineLoading = false;
        this.setData({
          engine: {
            mode: 'demo',
            label: '演示数据',
            detail: '识别引擎状态未知 · 示例照片可体验',
            loading: false,
          },
        });
      });
  },

  onRefreshEngine() {
    if (this.data.engine.loading) return;
    ui.haptic();
    this.loadEngineStatus(true);
  },

  loadPlots() {
    let list = [];
    const plots = tryRequire('../../services/plots');
    if (plots && typeof plots.list === 'function') {
      try {
        list = plots.list() || [];
      } catch (e) {
        list = [];
      }
    }
    if (!list || !list.length) list = storage.get('plots', []) || [];
    const names = list.map((p) => p.name || '未命名地块');
    let index = this.data.plotIndex;
    const currentId = this._plot && this._plot.id;
    if (currentId) {
      const found = list.findIndex((p) => p && p.id === currentId);
      if (found >= 0) index = found;
    }
    let activeId = '';
    try {
      const plotsSvc = tryRequire('../../services/plots');
      if (plotsSvc && typeof plotsSvc.getActiveId === 'function') activeId = plotsSvc.getActiveId() || '';
    } catch (e) {
      activeId = '';
    }
    if (!activeId) {
      const settings = storage.get('settings', {}) || {};
      activeId = settings.activePlotId || '';
    }
    if (activeId) {
      const activeIndex = list.findIndex((p) => p && p.id === activeId);
      if (activeIndex >= 0) index = activeIndex;
    }
    if (!(index >= 0 && index < list.length)) index = 0;
    this._plot = list[index] || null;
    this.setData({
      plots: list,
      plotNames: names,
      plotIndex: index,
      plotName: this._plot ? this._plot.name : '未关联地块',
      plotAddress: (this._plot && this._plot.address) || '',
      hasPlot: !!this._plot,
    });
  },

  onPlotChange(e) {
    const index = Number(e.detail.value) || 0;
    const plot = this.data.plots[index] || null;
    this._plot = plot;
    this.setData({
      plotIndex: index,
      plotName: plot ? plot.name : '未关联地块',
      plotAddress: (plot && plot.address) || '',
      hasPlot: !!plot,
    });
    this.persistActivePlot(plot && plot.id);
    ui.haptic();
  },

  persistActivePlot(id) {
    if (!id) return;
    try {
      const plotsSvc = tryRequire('../../services/plots');
      if (plotsSvc && typeof plotsSvc.setActiveId === 'function') {
        plotsSvc.setActiveId(id);
        return;
      }
    } catch (e) {
      /* fallthrough */
    }
    try {
      const settings = storage.get('settings', {}) || {};
      settings.activePlotId = id;
      storage.set('settings', settings);
    } catch (e) {
      /* ignore */
    }
  },

  onSamplingTap(e) {
    const value = e.currentTarget.dataset.value || '';
    this.setData({ samplingArea: this.data.samplingArea === value ? '' : value });
    ui.haptic();
  },

  onCreatePlot() {
    wx.navigateTo({ url: '/pages/plot-edit/index' });
  },

  loadRecent() {
    let records = [];
    const service = tryRequire('../../services/records');
    if (service && typeof service.list === 'function') {
      try {
        records = service.list() || [];
      } catch (e) {
        records = [];
      }
    }
    if (!records || !records.length) records = storage.get('records', []) || [];
    const recent = records
      .slice()
      .sort((a, b) => (b.createdAtTs || 0) - (a.createdAtTs || 0))
      .slice(0, 3)
      .map((r) => ({
        id: r.id,
        image: r.image || '/images/samples/orchard_ripe.jpg',
        plotName: r.plotName || '未关联地块',
        createdAt: r.createdAt || fmt.ymdhm(r.createdAtTs || Date.now()),
        total: r.total || 0,
        counts: r.counts || { unripe: 0, mature: 0, overripe: 0 },
        matureText: fmt.percent((r.ratios && r.ratios.mature) || 0, 1),
        engineLabel: r.engineLabel || detectService.ENGINE_LABELS[r.engine] || '',
      }));
    this.setData({ recent: recent, recentLoading: false });
  },

  onAllRecords() {
    wx.switchTab({ url: '/pages/records/index' });
  },

  onRecentTap(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/record-detail/index?id=' + id });
  },

  onCamera() {
    this.chooseImage('camera');
  },

  onAlbum() {
    this.chooseImage('album');
  },

  chooseImage(source) {
    if (this.data.recognizing) {
      ui.toast('正在识别中，请稍候');
      return;
    }
    if (typeof wx === 'undefined' || typeof wx.chooseMedia !== 'function') {
      ui.toast('当前微信版本不支持选择照片');
      return;
    }
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: [source],
      sizeType: ['compressed'],
      success(res) {
        const file = (res && res.tempFiles && res.tempFiles[0]) || null;
        if (!file) return;
        const item = {
          path: file.tempFilePath,
          width: Number(file.width) || 0,
          height: Number(file.height) || 0,
          source: source === 'camera' ? 'camera' : 'album',
          sampleKey: '',
        };
        self.setSelected(item);
      },
      fail(err) {
        const message = (err && err.errMsg) || '';
        if (message.indexOf('cancel') === -1) {
          ui.toast('打开相机或相册失败，请检查微信授权设置');
        }
      },
    });
  },

  setSelected(item) {
    if (!item || !item.path) return;
    this.setData({
      selected: {
        path: item.path,
        width: item.width || 0,
        height: item.height || 0,
        source: item.source,
        sampleKey: item.sampleKey || '',
        sourceLabel: sourceLabel(item.source),
        tag: item.sampleKey ? '演示数据' : '',
      },
      error: null,
    });
    if (!item.width || !item.height) {
      this.readImageSize(item.path);
    }
  },

  readImageSize(path) {
    if (typeof wx === 'undefined' || typeof wx.getImageInfo !== 'function') return;
    const self = this;
    wx.getImageInfo({
      src: path,
      success(res) {
        if (!self.data.selected || self.data.selected.path !== path) return;
        self.setData({
          'selected.width': Number(res.width) || 0,
          'selected.height': Number(res.height) || 0,
        });
      },
      fail() {
        /* 尺寸读不到不影响识别（后端会返回真实尺寸） */
      },
    });
  },

  onSampleTap(e) {
    if (this.data.recognizing) {
      ui.toast('正在识别中，请稍候');
      return;
    }
    const key = e.currentTarget.dataset.key;
    const sample = (this.data.samples || []).find((s) => s.key === key);
    if (!sample) return;
    ui.haptic();
    this.setSelected({
      path: sample.image,
      width: sample.imageWidth,
      height: sample.imageHeight,
      source: 'sample',
      sampleKey: sample.key,
    });
    this.startRecognize();
  },

  onPreviewSelected() {
    if (!this.data.selected || !this.data.selected.path) return;
    wx.previewImage({
      urls: [this.data.selected.path],
      current: this.data.selected.path,
      fail() {
        ui.toast('照片预览失败，请重试');
      },
    });
  },

  onResetSelected() {
    if (this.data.recognizing) return;
    this.setData({ selected: null, error: null, stepIndex: 0 });
  },

  onStartRecognize() {
    this.startRecognize();
  },

  startRecognize() {
    const selected = this.data.selected;
    if (!selected || !selected.path) {
      ui.toast('请先拍照或选择照片');
      return;
    }
    if (this.data.recognizing) return;
    if (!this._plot && !this._noPlotConfirmed) {
      const self = this;
      ui.confirm({
        title: '还没有选择地块',
        content: '识别记录会按地块归档，建议先创建/选择地块。也可以先体验识别，记录暂不归属地块。',
        confirmText: '去创建',
        cancelText: '继续识别',
      }).then((go) => {
        if (go) {
          wx.navigateTo({ url: '/pages/plot-edit/index' });
        } else {
          self._noPlotConfirmed = true;
          self.startRecognize();
        }
      });
      return;
    }
    ui.haptic();
    this.setData({ recognizing: true, error: null, stepIndex: 0 });
    this.startStepTimer();
    const startedAt = Date.now();
    const self = this;
    detectService
      .run({
        filePath: selected.path,
        imageWidth: selected.width,
        imageHeight: selected.height,
        source: selected.source,
        sampleKey: selected.sampleKey,
        plot: this._plot,
      })
      .then((result) => {
        // 演示数据返回很快，至少保留 760ms 让进度步骤可感知
        const wait = Math.max(0, 760 - (Date.now() - startedAt));
        const timer = setTimeout(() => {
          self.stopStepTimer();
          self.setData({ stepIndex: 3 });
          const navTimer = setTimeout(() => {
            self.finishWithResult(result);
          }, 280);
          self._timers.push(navTimer);
        }, wait);
        self._timers.push(timer);
      })
      .catch((err) => {
        self.stopStepTimer();
        self.setData({ recognizing: false, stepIndex: 0, error: self.buildError(err, selected) });
      });
  },

  startStepTimer() {
    this.stopStepTimer();
    const self = this;
    this._stepTimer = setInterval(() => {
      const next = Math.min(2, self.data.stepIndex + 1);
      if (next !== self.data.stepIndex) self.setData({ stepIndex: next });
    }, 340);
    this._timers.push(this._stepTimer);
  },

  stopStepTimer() {
    if (this._stepTimer) {
      clearInterval(this._stepTimer);
      this._stepTimer = null;
    }
  },

  buildError(err, selected) {
    const code = err && err.code;
    const reasons = (err && err.reasons) || [];
    const rawMessage = String((err && err.message) || '');
    const reasonText = reasons.join('；');
    let title = '识别失败';
    let message = '识别过程出现异常，请重试。';
    let showDemo = false;
    if (/models not loaded|ultralytics|ModuleNotFound|load_error/i.test(rawMessage + ' ' + reasonText)) {
      title = '后端已连接，但模型未加载';
      showDemo = true;
      message =
        '后端进程已连通，但模型加载失败。请关闭旧后端，双击项目根目录的「重启果识后端.cmd」（用项目 .venv 启动）后再试。';
    } else if (code === 'NO_ENGINE' || code === 'NETWORK' || code === 'DISABLED') {
      title = '推理服务未连接';
      showDemo = true;
      message =
        selected && selected.source === 'sample'
          ? '演示数据读取失败，请重试；若仍失败可稍后重启小程序。'
          : '相机照片需要电脑端推理服务（172.18.141.69:8788）。请先启动识别服务后重试；也可以直接点下方示例照片体验完整流程。';
    } else if (code === 'NO_IMAGE') {
      title = '没有可识别的照片';
      message = '请重新拍照或从相册选择一张清晰的苹果照片。';
    } else if (code === 'BAD_JSON') {
      title = '识别结果格式异常';
      message = '服务返回的数据无法解析，请确认后端版本与小程序一致后重试。';
      showDemo = true;
    } else if (err && err.message) {
      message = err.message;
      showDemo = true;
    }
    return {
      title: title,
      message: message,
      detail: reasons.length ? reasons.join('；') : '',
      showDemo: showDemo,
    };
  },

  onRetry() {
    if (!this.data.selected) {
      this.setData({ error: null });
      return;
    }
    this.startRecognize();
  },

  onUseSample() {
    const sample = (this.data.samples || [])[0];
    if (!sample) {
      ui.toast('示例照片缺失');
      return;
    }
    this.setSelected({
      path: sample.image,
      width: sample.imageWidth,
      height: sample.imageHeight,
      source: 'sample',
      sampleKey: sample.key,
    });
    this.startRecognize();
  },

  finishWithResult(result) {
    if (!result) {
      this.setData({ recognizing: false, error: { title: '识别失败', message: '没有拿到识别结果，请重试。', showDemo: true, detail: '' } });
      return;
    }
    const plot = this._plot;
    if (plot) {
      result.plotId = result.plotId || plot.id;
      result.plotName = plot.name;
      result.varietyKey = plot.varietyKey;
      result.varietyName = plot.varietyName;
      result.regionKey = plot.regionKey;
      result.plotAddress = plot.address || '';
    }
    result.samplingArea = this.data.samplingArea || result.samplingArea || '';
    let stored = true;
    try {
      wx.setStorageSync('gs:pendingResult', result);
    } catch (e) {
      stored = false;
    }
    if (!stored) {
      this.setData({
        recognizing: false,
        error: {
          title: '结果暂存失败',
          message: '识别结果数据过大，无法写入本机缓存。请换一张照片或清理存储空间后重试。',
          detail: '',
          showDemo: false,
        },
      });
      return;
    }
    this.setData({ recognizing: false });
    const self = this;
    wx.navigateTo({
      url: '/pages/result/index',
      fail() {
        self.setData({
          recognizing: false,
          error: {
            title: '结果页打开失败',
            message: '请稍后重试；若持续失败请退出小程序重新进入。',
            detail: '',
            showDemo: false,
          },
        });
      },
    });
  },
});
