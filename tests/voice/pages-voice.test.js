// tests/voice/pages-voice.test.js — 语音播报页面集成单测（mock wx + Page，不需要微信开发者工具）
// 运行：node tests/voice/pages-voice.test.js
// 覆盖：结果页首次展示自动播报（仅一次）、手动播报、开关关闭不播；我的页语音开关持久化 / 试听 / 后端不可用提示
const assert = require('assert');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const storage = require(path.join(MP, 'utils/storage'));

/* ---------------- mock wx ---------------- */
const store = new Map();
const log = { audios: [], toasts: [], requests: [], nav: [] };
const mock = { audioBehavior: 'play', requestHandler: null }; // play(播放完) | playing(仅 onPlay) | error

function makeAudio() {
  let playCb = null;
  let endedCb = null;
  let errorCb = null;
  const audio = {
    src: '',
    volume: 1,
    obeyMuteSwitch: true,
    stopped: false,
    destroyed: false,
    onPlay(cb) {
      playCb = cb;
    },
    onEnded(cb) {
      endedCb = cb;
    },
    onError(cb) {
      errorCb = cb;
    },
    play() {
      setTimeout(() => {
        if (mock.audioBehavior === 'play') {
          if (playCb) playCb();
          setTimeout(() => {
            if (endedCb) endedCb();
          }, 10);
        } else if (mock.audioBehavior === 'playing') {
          if (playCb) playCb();
        } else if (mock.audioBehavior === 'error' && errorCb) {
          errorCb({ errMsg: 'audio error' });
        }
      }, 0);
    },
    stop() {
      audio.stopped = true;
    },
    destroy() {
      audio.destroyed = true;
    },
    __fireEnded() {
      if (endedCb) endedCb();
    },
  };
  log.audios.push(audio);
  return audio;
}

global.wx = {
  getStorageSync(key) {
    return store.has(key) ? store.get(key) : '';
  },
  setStorageSync(key, value) {
    store.set(key, value);
  },
  removeStorageSync(key) {
    store.delete(key);
  },
  getStorageInfoSync() {
    return { keys: Array.from(store.keys()) };
  },
  showToast(options) {
    log.toasts.push((options && options.title) || '');
  },
  showModal(options) {
    if (options && options.success) options.success({ confirm: true });
  },
  showLoading() {},
  hideLoading() {},
  vibrateShort() {},
  navigateTo(options) {
    log.nav.push(options.url);
  },
  switchTab(options) {
    log.nav.push(options.url);
  },
  navigateBack() {},
  getWindowInfo() {
    return { pixelRatio: 2, windowWidth: 375 };
  },
  getSystemInfoSync() {
    return { pixelRatio: 2 };
  },
  request(options) {
    log.requests.push(options);
    setTimeout(() => {
      const handler = mock.requestHandler || defaultRequest;
      handler(options);
    }, 0);
  },
  previewImage() {},
  enableAlertBeforeUnload() {},
  disableAlertBeforeUnload() {},
  getFileSystemManager() {
    return {
      accessSync() {
        throw new Error('ENOENT');
      },
      saveFile(options) {
        if (options && options.success) options.success({ savedFilePath: '/mock/saved.jpg' });
      },
    };
  },
  createInnerAudioContext: makeAudio,
  setInnerAudioOption() {},
};

function defaultRequest(options) {
  options.success({
    statusCode: 200,
    data: {
      ok: true,
      integrations: { voice: { tts: 'ok', asr: 'ok', languages: ['zh-CN'] } },
    },
  });
}

/* ---------------- Page 实例化 ---------------- */
function loadPage(file) {
  let def = null;
  global.Page = (cfg) => {
    def = cfg;
  };
  const abs = path.join(MP, 'pages', file, 'index.js');
  delete require.cache[require.resolve(abs)];
  require(abs);
  assert.ok(def, file + ' 未调用 Page()');
  return function instantiate() {
    const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
    Object.keys(def).forEach((key) => {
      if (key !== 'data') page[key] = def[key];
    });
    page.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach((key) => {
        page.data[key] = patch[key];
      });
      if (typeof cb === 'function') setTimeout(cb, 0);
    };
    page.getTabBar = function () {
      return { data: { selected: -1 }, setData() {} };
    };
    page.createSelectorQuery = function () {
      const q = {
        select() {
          return q;
        },
        selectAll() {
          return q;
        },
        fields() {
          return q;
        },
        exec(cb) {
          setTimeout(() => cb([{ node: null, width: 375, height: 200 }]), 0);
        },
      };
      return q;
    };
    return page;
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 30));
}

const voice = require(path.join(MP, 'services/voice.js'));
const PENDING_KEY = 'gs:pendingResult';

function fakeResult(id) {
  const counts = { unripe: 8, mature: 14, overripe: 3 };
  const total = 25;
  return {
    id: id || 'rec_voice_test',
    plotId: 'plot_1',
    plotName: '东坡 3 号园',
    varietyKey: 'fuji',
    varietyName: '红富士',
    regionKey: config.DEFAULT_REGION,
    createdAt: '12/14 10:30',
    createdAtTs: Date.now(),
    image: '/images/samples/orchard_ripe.jpg',
    imageWidth: 720,
    imageHeight: 405,
    source: 'camera',
    engine: 'demo',
    engineLabel: '演示数据',
    counts: counts,
    total: total,
    ratios: { unripe: 8 / 25, mature: 14 / 25, overripe: 3 / 25 },
    yieldKg: 5.5,
    avgWeightG: 220,
    advice: {
      title: '建议 3 天内采第一批',
      summary: '适熟比例 56%，已到开摘线。',
      confidence: 0.82,
      evidence: [],
      risks: [],
      actions: [],
    },
    detections: [],
  };
}

/* ---------------- 用例 ---------------- */
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed += 1;
    failures.push({ name: name, error: err });
    console.log('  ✗ ' + name + ' → ' + (err && err.message));
  }
}

(async function main() {
  console.log('语音播报页面集成测试开始（mock wx）');
  storage.remove('voiceConfig');
  voice.resetAvailabilityCache();
  const makeResultPage = loadPage('result');
  const makeMinePage = loadPage('mine');

  await test('结果页：detect 默认开启 → 首次展示 600ms 后自动播报一次', async () => {
    log.audios.length = 0;
    store.set(PENDING_KEY, fakeResult('rec_auto_1'));
    const page = makeResultPage();
    page.onLoad({});
    assert.strictEqual(page.data.loading, false);
    await wait(200);
    assert.strictEqual(log.audios.length, 0, '600ms 前不应开始播报');
    await wait(600);
    assert.strictEqual(log.audios.length, 1, '应自动播报一次');
    assert.ok(log.audios[0].src.indexOf(config.API.baseUrl + '/api/tts?text=') === 0);
    const spoken = decodeURIComponent(log.audios[0].src.split('?text=')[1]);
    assert.ok(spoken.indexOf('东坡 3 号园') >= 0, spoken);
    assert.ok(spoken.indexOf('25') > 0 && spoken.indexOf('成熟果 14') > 0, spoken);
    assert.ok(spoken.indexOf('本次巡检') > 0, spoken);
    page.onUnload();
  });

  await test('结果页：同一结果不重复自动播报，新结果可再播', async () => {
    log.audios.length = 0;
    store.set(PENDING_KEY, fakeResult('rec_auto_2'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(750);
    assert.strictEqual(log.audios.length, 1, '首次应播报一次');
    // 同一结果再次触发
    page.scheduleAutoSpeak(page.data.result);
    await wait(750);
    assert.strictEqual(log.audios.length, 1, '同一结果不应重复播报');
    // 新结果（不同 id）
    const next = fakeResult('rec_auto_3');
    next.plotName = '南岭 1 号园';
    page.render(next, false);
    await wait(750);
    assert.strictEqual(log.audios.length, 2, '新结果应再播一次');
    page.onUnload();
  });

  await test('结果页：detect 开关关闭时不自动播报，手动按钮仍可播报', async () => {
    log.audios.length = 0;
    voice.setEnabled('detect', false);
    store.set(PENDING_KEY, fakeResult('rec_auto_off'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(750);
    assert.strictEqual(log.audios.length, 0, '开关关闭时不应自动播报');
    page.onSpeakVoice();
    await wait(60);
    assert.strictEqual(log.audios.length, 1, '手动按钮应可强制播报');
    voice.setEnabled('detect', true);
    page.onUnload();
  });

  await test('结果页：播放失败静默降级，不弹 toast 也不报错', async () => {
    log.audios.length = 0;
    log.toasts.length = 0;
    mock.audioBehavior = 'error';
    store.set(PENDING_KEY, fakeResult('rec_auto_fail'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(750);
    assert.strictEqual(log.audios.length, 1);
    assert.strictEqual(page.data.voicePlaying, false);
    assert.strictEqual(log.toasts.length, 0, '自动播报失败不应打扰用户');
    mock.audioBehavior = 'play';
    page.onUnload();
  });

  await test('结果页：播报中状态保持到 onEnded 才结束（onPlay 不提前完成、不销毁音频）', async () => {
    log.audios.length = 0;
    log.toasts.length = 0;
    mock.audioBehavior = 'playing';
    store.set(PENDING_KEY, fakeResult('rec_auto_state'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(750);
    assert.strictEqual(log.audios.length, 1);
    assert.strictEqual(page.data.voicePlaying, true, '开始播放后应显示播报中');
    assert.strictEqual(log.audios[0].destroyed, false, 'onPlay 后不应销毁音频');
    await wait(80);
    assert.strictEqual(page.data.voicePlaying, true, '未 onEnded 前应保持播报中（不得在 onPlay 后显示完成）');
    assert.strictEqual(log.audios[0].destroyed, false);
    log.audios[0].__fireEnded();
    await wait(40);
    assert.strictEqual(page.data.voicePlaying, false, 'onEnded 后才结束播报中');
    assert.strictEqual(log.audios[0].destroyed, true, 'onEnded 后销毁音频');
    mock.audioBehavior = 'play';
    page.onUnload();
  });

  await test('结果页：手动播报 TTS 不可用 → 可读提示（说明需从普通桌面终端启动后端）', async () => {
    log.audios.length = 0;
    log.toasts.length = 0;
    mock.audioBehavior = 'error';
    voice.setEnabled('detect', false);
    store.set(PENDING_KEY, fakeResult('rec_manual_fail'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(720);
    assert.strictEqual(log.audios.length, 0, 'detect 关闭时不自动播报');
    page.onSpeakVoice();
    await wait(80);
    assert.strictEqual(log.audios.length, 1);
    assert.strictEqual(page.data.voicePlaying, false);
    assert.ok(
      log.toasts.some((t) => t.indexOf('后端') >= 0 && t.indexOf('桌面') >= 0),
      '手动失败提示应可读（说明后端需从普通桌面终端启动）：' + log.toasts.join('|')
    );
    mock.audioBehavior = 'play';
    voice.setEnabled('detect', true);
    page.onUnload();
  });

  await test('结果页：离开页面（onUnload）中断播报并销毁音频', async () => {
    log.audios.length = 0;
    mock.audioBehavior = 'playing';
    store.set(PENDING_KEY, fakeResult('rec_auto_unload'));
    const page = makeResultPage();
    page.onLoad({});
    await wait(750);
    assert.strictEqual(log.audios.length, 1);
    assert.strictEqual(log.audios[0].destroyed, false);
    page.onUnload();
    await wait(40);
    assert.strictEqual(log.audios[0].stopped, true, '卸载应 stop 音频');
    assert.strictEqual(log.audios[0].destroyed, true, '卸载应销毁音频');
    assert.strictEqual(page.data.voicePlaying, false);
    mock.audioBehavior = 'play';
  });

  await test('我的页：语音开关三项默认值 + 切换持久化到 gs:voiceConfig', async () => {
    storage.remove('voiceConfig');
    const page = makeMinePage();
    page.onLoad({});
    page.onShow();
    await wait(40);
    assert.strictEqual(page.data.voiceItems.length, 3);
    const byKey = {};
    page.data.voiceItems.forEach((item) => {
      byKey[item.key] = item;
    });
    assert.strictEqual(byKey.detect.value, true);
    assert.strictEqual(byKey.weather.value, true);
    assert.strictEqual(byKey.price.value, false);
    assert.ok(byKey.detect.name.indexOf('识别') >= 0);

    log.toasts.length = 0;
    page.onToggleVoice({ currentTarget: { dataset: { key: 'price' } }, detail: { value: true } });
    assert.strictEqual(storage.get('voiceConfig', {}).price, true, '开关应持久化');
    assert.strictEqual(page.data.voiceItems.filter((i) => i.key === 'price')[0].value, true);
    assert.strictEqual(log.toasts.length, 1, '切换后应有 toast');

    page.onToggleVoice({ currentTarget: { dataset: { key: 'detect' } }, detail: { value: false } });
    assert.strictEqual(storage.get('voiceConfig', {}).detect, false);
    assert.strictEqual(voice.getConfig().detect, false);
    voice.setEnabled('detect', true);
    voice.setEnabled('price', false);
  });

  await test('我的页：语音服务可用时显示就绪说明', async () => {
    voice.resetAvailabilityCache();
    mock.requestHandler = null;
    const page = makeMinePage();
    page.onLoad({});
    page.onShow();
    await wait(60);
    assert.strictEqual(page.data.voiceStatus.checked, true);
    assert.strictEqual(page.data.voiceStatus.tts, true);
    assert.ok(page.data.voiceStatus.text.indexOf('语音服务已就绪') >= 0, page.data.voiceStatus.text);
  });

  await test('我的页：后端未启用语音时给出说明，开关仍可保存', async () => {
    voice.resetAvailabilityCache();
    mock.requestHandler = (o) => {
      if (String(o.url || '').indexOf('/api/integrations') >= 0) {
        o.success({ statusCode: 200, data: { ok: true, integrations: {} } });
      } else {
        o.fail({ errMsg: 'request:fail' });
      }
    };
    const page = makeMinePage();
    page.onLoad({});
    page.onShow();
    await wait(60);
    assert.strictEqual(page.data.voiceStatus.tts, false);
    assert.ok(page.data.voiceStatus.text.indexOf('Windows SAPI') >= 0, page.data.voiceStatus.text);
    log.toasts.length = 0;
    page.onToggleVoice({ currentTarget: { dataset: { key: 'weather' } }, detail: { value: true } });
    assert.strictEqual(voice.getConfig().weather, true, '不可用时开关仍应保存');
    assert.ok(log.toasts[log.toasts.length - 1].indexOf('自动跳过') >= 0, log.toasts.join('|'));
    mock.requestHandler = null;
    voice.resetAvailabilityCache();
  });

  await test('我的页：试听按钮强制播报固定示例文本', async () => {
    log.audios.length = 0;
    mock.audioBehavior = 'play';
    voice.setEnabled('detect', false);
    voice.setEnabled('weather', false);
    voice.setEnabled('price', false);
    const page = makeMinePage();
    page.onLoad({});
    page.onShow();
    await wait(20);
    page.onVoicePreview();
    await wait(60);
    assert.strictEqual(log.audios.length, 1, '全部开关关闭时试听仍应播报（force）');
    const spoken = decodeURIComponent(log.audios[0].src.split('?text=')[1]);
    assert.ok(spoken.indexOf('语音播报测试') >= 0, spoken);
    assert.strictEqual(page.data.voicePlaying, false);
    voice.setEnabled('detect', true);
    voice.setEnabled('weather', true);
    voice.setEnabled('price', false);
  });

  console.log('\n共 ' + (passed + failed) + ' 项：通过 ' + passed + '，失败 ' + failed);
  if (failed) {
    failures.forEach((f) =>
      console.log('  - ' + f.name + '：' + (f.error && f.error.stack ? f.error.stack.split('\n')[0] : f.error))
    );
    process.exit(1);
  }
  console.log('语音播报页面集成测试全部通过 ✓');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
