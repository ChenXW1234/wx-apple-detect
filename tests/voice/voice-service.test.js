// tests/voice/voice-service.test.js — 语音服务 Node 单测（mock 全局 wx，不需要微信开发者工具）
// 运行：node tests/voice/voice-service.test.js
// 覆盖：开关默认值/持久化、speak 开关与后端降级、TTS 请求与播放、文本模板、录音、ASR 成功/失败/超时、能力探测
const assert = require('assert');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));

/* ---------------- mock 状态 ---------------- */
const store = new Map();
const mock = {
  audioBehavior: 'play', // play(完整播放：onPlay+onEnded) | playing(仅 onPlay，保持播放中) | error | silent
  audios: [],
  innerAudioOptions: [],
  requests: [],
  uploads: [],
  recordOptions: null,
  recorderStarts: 0,
  recorderStopCalls: 0,
  recordOnStop: null,
  recordOnError: null,
  requestHandler: null,
  uploadHandler: null,
  recordStopHandler: null,
};

function makeAudio() {
  let playCb = null;
  let endedCb = null;
  let errorCb = null;
  const audio = {
    src: '',
    autoplay: false,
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
          if (endedCb) endedCb();
        } else if (mock.audioBehavior === 'playing') {
          if (playCb) playCb();
        } else if (mock.audioBehavior === 'error') {
          if (errorCb) errorCb({ errMsg: 'innerAudioContext: error', errCode: 1004 });
        }
        // silent：不给任何回调，用于测试 stop / 超时
      }, 0);
    },
    stop() {
      audio.stopped = true;
    },
    destroy() {
      audio.destroyed = true;
    },
    // 测试控制：手动触发事件
    __firePlay() {
      if (playCb) playCb();
    },
    __fireEnded() {
      if (endedCb) endedCb();
    },
    __fireError(err) {
      if (errorCb) errorCb(err || { errMsg: 'innerAudioContext: error', errCode: 1004 });
    },
  };
  mock.audios.push(audio);
  return audio;
}

let recorderManager = null;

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
  request(options) {
    mock.requests.push(options);
    setTimeout(() => {
      const handler = mock.requestHandler || defaultRequest;
      handler(options);
    }, 0);
  },
  uploadFile(options) {
    mock.uploads.push(options);
    setTimeout(() => {
      const handler = mock.uploadHandler || defaultUpload;
      handler(options);
    }, 0);
  },
  createInnerAudioContext: makeAudio,
  setInnerAudioOption(options) {
    mock.innerAudioOptions.push(Object.assign({}, options));
  },
  getRecorderManager() {
    if (recorderManager) return recorderManager;
    recorderManager = {
      start(options) {
        mock.recordOptions = options;
        mock.recorderStarts += 1;
      },
      stop() {
        mock.recorderStopCalls += 1;
        setTimeout(() => {
          const handler =
            mock.recordStopHandler ||
            (() => {
              if (mock.recordOnStop) mock.recordOnStop({ tempFilePath: '/tmp/voice.wav', duration: 1500 });
            });
          handler();
        }, 0);
      },
      onStop(cb) {
        mock.recordOnStop = cb;
      },
      onError(cb) {
        mock.recordOnError = cb;
      },
    };
    return recorderManager;
  },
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

function defaultUpload(options) {
  options.success({
    statusCode: 200,
    data: JSON.stringify({ ok: true, text: '这周能不能摘', confidence: 0.82, engine: 'sapi-zh-CN' }),
  });
}

/* ---------------- 加载被测服务（必须在 mock wx 之后） ---------------- */
const voice = require(path.join(MP, 'services/voice.js'));
const api = require(path.join(MP, 'services/api.js'));
const storage = require(path.join(MP, 'utils/storage.js'));

/* ---------------- 轻量测试框架 ---------------- */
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

function resetAudio() {
  mock.audioBehavior = 'play';
  voice.stop();
  mock.audios.length = 0;
  mock.innerAudioOptions.length = 0;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 15));
}

/* ---------------- 用例 ---------------- */
(async function main() {
  console.log('语音服务单测开始（mock wx）');

  await test('开关默认值：detect/weather 开，price 关', () => {
    storage.remove('voiceConfig');
    const cfg = voice.getConfig();
    assert.deepStrictEqual(cfg, { detect: true, weather: true, price: false, enabled: true });
    assert.strictEqual(voice.VOICE_TYPES.length, 3);
    assert.ok(voice.TYPE_LABELS.detect && voice.TYPE_LABELS.weather && voice.TYPE_LABELS.price);
  });

  await test('setEnabled 持久化到 gs:voiceConfig 且非法 key 忽略', () => {
    voice.setEnabled('price', true);
    assert.strictEqual(voice.getConfig().price, true);
    assert.strictEqual(storage.get('voiceConfig', {}).price, true);
    assert.strictEqual(getRawStore().price, true, 'key 应为 gs:voiceConfig');
    voice.setEnabled('detect', false);
    assert.strictEqual(voice.getConfig().detect, false);
    assert.strictEqual(voice.getConfig().enabled, true, 'weather 仍开启');
    voice.setEnabled('unknown', true);
    assert.deepStrictEqual(Object.keys(storage.get('voiceConfig', {})).sort(), ['detect', 'price']);
    voice.setEnabled('detect', true);
    voice.setEnabled('price', false);
  });

  await test('speak：开关关闭时返回 disabled，且不创建音频实例', async () => {
    resetAudio();
    voice.setEnabled('weather', false);
    const res = await voice.speak('明天有霜冻', { type: 'weather' });
    assert.strictEqual(res.played, false);
    assert.strictEqual(res.code, 'DISABLED');
    assert.strictEqual(res.reason, 'disabled', '契约 reason 应为 disabled');
    assert.strictEqual(mock.audios.length, 0, '关闭的开关不应创建音频');
    voice.setEnabled('weather', true);
  });

  await test('speak：空文本直接兜底', async () => {
    resetAudio();
    const res = await voice.speak('   ');
    assert.strictEqual(res.played, false);
    assert.strictEqual(res.code, 'EMPTY');
    assert.strictEqual(mock.audios.length, 0);
  });

  await test('speak：onPlay 不结束播放（不销毁音频），onEnded 才 resolve 成功', async () => {
    resetAudio();
    mock.audioBehavior = 'playing'; // 只触发 onPlay
    let settled = null;
    const p = voice
      .speak('今天晴，气温 6 摄氏度。', { type: 'detect' })
      .then((r) => {
        settled = r;
        return r;
      });
    await delay(30);
    assert.strictEqual(settled, null, 'onPlay 后不应 resolve（否则页面提前显示播报完成）');
    const audio = mock.audios[0];
    assert.ok(audio, '应创建音频实例');
    assert.strictEqual(audio.destroyed, false, 'onPlay 后不能销毁音频（无声根因）');
    assert.strictEqual(audio.stopped, false);
    const expectPrefix = config.API.baseUrl + '/api/tts?text=';
    assert.ok(audio.src.indexOf(expectPrefix) === 0, 'TTS URL 前缀错误：' + audio.src);
    assert.strictEqual(decodeURIComponent(audio.src.slice(expectPrefix.length)), '今天晴，气温 6 摄氏度。');
    assert.strictEqual(audio.obeyMuteSwitch, false, '适老化应静音键也播报');
    const lastPlaying = voice.getLastResult();
    assert.strictEqual(lastPlaying.result.played, true);
    assert.strictEqual(lastPlaying.result.playing, true, 'onPlay 后状态应为 playing:true');
    // 真正播完：onEnded 才结束并销毁
    audio.__fireEnded();
    const res = await p;
    assert.strictEqual(res.played, true);
    assert.strictEqual(res.playing, false);
    assert.strictEqual(res.code, 'OK');
    assert.strictEqual(audio.destroyed, true, 'onEnded 结束后才销毁音频');
    assert.strictEqual(mock.innerAudioOptions.length >= 1, true, '播放前应调用 setInnerAudioOption');
    const opt = mock.innerAudioOptions[0];
    assert.strictEqual(opt.obeyMuteSwitch, false, '应设置静音键也播报');
    assert.strictEqual(opt.mixWithOther, true, '应设置可与其他音频混播');
  });

  await test('speak：同一时刻只保留一条音频（新播报先停旧并销毁）', async () => {
    resetAudio();
    mock.audioBehavior = 'playing';
    const first = voice.speak('第一条', { type: 'detect' });
    await delay(25);
    assert.strictEqual(mock.audios.length, 1);
    const second = voice.speak('第二条', { type: 'detect' });
    const firstResult = await first;
    assert.strictEqual(firstResult.code, 'STOPPED', '旧播报应被 stop');
    assert.strictEqual(firstResult.played, false);
    assert.strictEqual(mock.audios.length, 2);
    assert.strictEqual(mock.audios[0].stopped, true);
    assert.strictEqual(mock.audios[0].destroyed, true);
    await delay(25);
    mock.audios[1].__fireEnded();
    const res2 = await second;
    assert.strictEqual(res2.played, true);
    assert.strictEqual(mock.audios[1].destroyed, true);
    voice.stop();
    resetAudio();
  });

  await test('speak：播放失败静默 played:false（不 reject）且给出可读提示', async () => {
    resetAudio();
    mock.audioBehavior = 'error';
    const res = await voice.speak('测试播放失败', { type: 'detect' });
    assert.strictEqual(res.played, false);
    assert.strictEqual(res.playing, false);
    assert.strictEqual(res.code, 'PLAY_ERROR');
    assert.ok(res.reason.length > 0);
    assert.ok(res.message && res.message.indexOf('后端') >= 0, '失败提示应说明后端语音服务问题：' + res.message);
    const last = voice.getLastResult();
    assert.strictEqual(last.result.played, false);
    assert.strictEqual(mock.audios[0].destroyed, true, '失败后应释放音频实例');
  });

  await test('speak：长时间无回调走超时（默认 60s，可用 timeoutMs 覆盖测试），销毁音频', async () => {
    resetAudio();
    mock.audioBehavior = 'silent';
    assert.strictEqual(voice.PLAY_TIMEOUT_MS, 60000, '默认播放超时应为 60 秒（长播报不中断）');
    const res = await voice.speak('超时测试', { type: 'detect', timeoutMs: 30 });
    assert.strictEqual(res.played, false);
    assert.strictEqual(res.code, 'TIMEOUT');
    assert.strictEqual(res.playing, false);
    assert.ok(res.message.length > 0);
    assert.strictEqual(mock.audios[0].destroyed, true);
  });

  await test('speak：后端未启用时跳过（不创建音频）', async () => {
    resetAudio();
    const enabledBackup = config.API.enabled;
    config.API.enabled = false;
    try {
      const res = await voice.speak('后端关闭时不应播报', { type: 'detect' });
      assert.strictEqual(res.played, false);
      assert.strictEqual(res.code, 'BACKEND_DISABLED');
      assert.ok(res.message.length > 0);
      assert.strictEqual(mock.audios.length, 0);
    } finally {
      config.API.enabled = enabledBackup;
    }
  });

  await test('buildDetectionText：完整字段含数量/占比/建议且 ≤120 字', () => {
    const text = voice.buildDetectionText(
      {
        counts: { unripe: 10, mature: 15, overripe: 3 },
        total: 28,
        ratios: { unripe: 10 / 28, mature: 15 / 28, overripe: 3 / 28 },
        advice: { title: '建议 3 天内采第一批' },
      },
      { name: '东坡 3 号园' }
    );
    assert.ok(text.indexOf('东坡 3 号园') === 0, '应以地块名开头：' + text);
    assert.ok(text.indexOf('28') > 0 && text.indexOf('成熟果 15') > 0, text);
    assert.ok(/成熟比例约 54%/.test(text), text);
    assert.ok(text.indexOf('建议 3 天内采第一批') > 0, text);
    assert.ok(text.length <= voice.MAX_SPEECH_CHARS, '超长：' + text.length);
  });

  await test('buildDetectionText：缺字段与过熟提醒容错', () => {
    const empty = voice.buildDetectionText();
    assert.ok(empty.length > 8 && empty.length <= 120, empty);
    const over = voice.buildDetectionText({
      counts: { unripe: 2, mature: 4, overripe: 6 },
      total: 12,
    });
    assert.ok(over.indexOf('过熟果偏多') > 0, over);
    assert.ok(over.indexOf('建议：') > 0);
  });

  await test('buildWeatherText：有预警给防冻建议，无预警给未来三天建议', () => {
    const alert = voice.buildWeatherText(
      {
        now: { text: '晴', temp: 6 },
        daily: [{ text: '晴', tempMin: -3, tempMax: 5 }],
        alerts: [{ type: 'frost', title: '霜冻预警', detail: '最低气温 -3℃，共 2 天低于 0℃，注意晚熟果防冻。' }],
      },
      { name: '南岭 1 号园' }
    );
    assert.ok(alert.indexOf('霜冻预警') > 0, alert);
    assert.ok(alert.indexOf('防冻') > 0, alert);
    assert.ok(alert.length <= 120, alert);

    const calm = voice.buildWeatherText({
      now: { text: '多云', temp: 10 },
      daily: [
        { text: '多云', tempMin: 5, tempMax: 14, rainProb: 10, rainMm: 0, windLevel: 3 },
        { text: '晴', tempMin: 4, tempMax: 15, rainProb: 5, rainMm: 0, windLevel: 2 },
      ],
      alerts: [],
    });
    assert.ok(calm.indexOf('未来三天') > 0, calm);
    assert.ok(calm.indexOf('摄氏度') > 0, calm);
    assert.ok(calm.length <= 120, calm);
  });

  await test('buildPriceText：上涨/下降/持平与趋势建议，缺行情兜底', () => {
    const up = voice.buildPriceText({
      varietyName: '红富士',
      current: 3.65,
      changePct: 2.1,
      changeAmount: 0.08,
      forecast: [{ price: 3.7 }, { price: 3.83 }],
    });
    assert.ok(up.indexOf('红富士') === 0, up);
    assert.ok(up.indexOf('3.65') > 0 && up.indexOf('上涨 2.1%') > 0, up);
    assert.ok(up.indexOf('等两三天') > 0, up);
    assert.ok(up.length <= 120, up);

    const down = voice.buildPriceText({
      varietyName: '嘎啦',
      current: 2.6,
      changePct: -2.5,
      forecast: [{ price: 2.5 }, { price: 2.4 }],
    });
    assert.ok(down.indexOf('下降 2.5%') > 0, down);
    assert.ok(down.indexOf('尽早出货') > 0, down);

    const flat = voice.buildPriceText({ varietyName: '秦冠', current: 2.2, changePct: 0, forecast: [] });
    assert.ok(flat.indexOf('基本持平') > 0, flat);
    assert.ok(flat.indexOf('随采随卖') > 0, flat);

    const empty = voice.buildPriceText({});
    assert.ok(empty.indexOf('暂时没有获取到当地行情') >= 0, empty);
  });

  await test('buildBriefText：简报字段齐全、支持字符串与超长截断', () => {
    const text = voice.buildBriefText({
      plot: { name: '南岭 1 号园' },
      detection: {
        counts: { mature: 8, unripe: 4, overripe: 2 },
        total: 14,
        ratios: { mature: 8 / 14, unripe: 4 / 14, overripe: 2 / 14 },
        advice: { title: '建议 3 天内采第一批' },
      },
      dateText: '12/14',
    });
    assert.ok(text.indexOf('南岭 1 号园') === 0, text);
    assert.ok(text.indexOf('12/14') > 0, text);
    assert.ok(text.indexOf('共 14 个果') > 0 && text.indexOf('成熟 8 个') > 0, text);
    assert.ok(/成熟比例约 57%/.test(text), text);
    assert.ok(text.indexOf('建议 3 天内采第一批') > 0, text);
    assert.ok(text.length <= 120, text);

    assert.strictEqual(voice.buildBriefText('简短一句话'), '简短一句话。');
    const longText = voice.buildBriefText({ plot: { name: '' }, total: 0, adviceText: '很长的建议'.repeat(50) });
    assert.ok(longText.length <= 120, '超长简报应截断：' + longText.length);
  });

  await test('transcribe：成功解析文本，携带 audio 字段与 hints', async () => {
    mock.uploads.length = 0;
    mock.uploadHandler = null;
    const res = await voice.transcribe('/tmp/voice.wav', ['这周能不能摘', '现在卖还是再等等']);
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(res.text, '这周能不能摘');
    assert.strictEqual(res.confidence, 0.82);
    const upload = mock.uploads[0];
    assert.strictEqual(upload.url, config.API.baseUrl + '/api/asr');
    assert.strictEqual(upload.name, 'audio');
    assert.deepStrictEqual(JSON.parse(upload.formData.hints), ['这周能不能摘', '现在卖还是再等等']);
  });

  await test('transcribe：后端 ok:false 透传原因', async () => {
    mock.uploadHandler = (o) => o.success({ statusCode: 200, data: JSON.stringify({ ok: false, reason: '没有听清，请再说一遍' }) });
    const res = await voice.transcribe('/tmp/voice.wav', []);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, '没有听清，请再说一遍');
    mock.uploadHandler = null;
  });

  await test('transcribe：超时 / 网络失败 / 无文件都兜底不抛', async () => {
    mock.uploadHandler = (o) => o.fail({ errMsg: 'uploadFile:fail timeout' });
    const timeout = await voice.transcribe('/tmp/voice.wav', []);
    assert.strictEqual(timeout.ok, false);
    assert.strictEqual(timeout.code, 'TIMEOUT');
    assert.ok(timeout.reason.indexOf('超时') > 0);

    mock.uploadHandler = (o) => o.fail({ errMsg: 'uploadFile:fail network error' });
    const network = await voice.transcribe('/tmp/voice.wav', []);
    assert.strictEqual(network.ok, false);
    assert.strictEqual(network.code, 'NETWORK');

    const noFile = await voice.transcribe('', []);
    assert.strictEqual(noFile.ok, false);
    assert.strictEqual(noFile.code, 'NO_AUDIO');

    mock.uploadHandler = null;
  });

  await test('transcribe：返回非 JSON 时兜底为格式错误', async () => {
    mock.uploadHandler = (o) => o.success({ statusCode: 200, data: '<html>404</html>' });
    const res = await voice.transcribe('/tmp/voice.wav', []);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'BAD_JSON');
    mock.uploadHandler = null;
  });

  await test('isAvailable：解析 /api/integrations 的 voice 能力', async () => {
    voice.resetAvailabilityCache();
    mock.requests.length = 0;
    mock.requestHandler = (o) =>
      o.success({
        statusCode: 200,
        data: { ok: true, integrations: { voice: { tts: 'ok', asr: 'unavailable', languages: ['zh-CN'] } } },
      });
    const res = await voice.isAvailable(true);
    assert.strictEqual(res.tts, true, JSON.stringify(res));
    assert.strictEqual(res.asr, false);
    assert.ok(res.reason.indexOf('识别') > 0, res.reason);
    assert.ok(mock.requests.length === 1);
  });

  await test('isAvailable：integrations 失败时回退 /api/health', async () => {
    voice.resetAvailabilityCache();
    api.resetHealthCache();
    mock.requests.length = 0;
    mock.requestHandler = (o) => {
      if (String(o.url || '').indexOf('/api/integrations') >= 0) {
        o.fail({ errMsg: 'request:fail' });
      } else {
        o.success({
          statusCode: 200,
          data: { ok: true, integrations: { voice: { tts: 'ok', asr: 'ok' } } },
        });
      }
    };
    const res = await voice.isAvailable(true);
    assert.strictEqual(res.tts, true, JSON.stringify(res));
    assert.strictEqual(res.asr, true);
    assert.ok(mock.requests.length >= 2, '应先试 integrations 再回退 health');
  });

  await test('isAvailable：后端全挂时返回 false 不抛错，且 30 秒内走缓存', async () => {
    voice.resetAvailabilityCache();
    api.resetHealthCache();
    mock.requests.length = 0;
    mock.requestHandler = (o) => o.fail({ errMsg: 'request:fail' });
    const res = await voice.isAvailable(true);
    assert.strictEqual(res.tts, false);
    assert.strictEqual(res.asr, false);
    assert.ok(res.reason.length > 0);
    const count = mock.requests.length;
    const cached = await voice.isAvailable();
    assert.strictEqual(cached.tts, false);
    assert.strictEqual(mock.requests.length, count, '缓存期内不应重复请求');
    mock.requestHandler = null;
  });

  await test('startRecord：不支持录音环境时兜底（在初始化录音管理器之前）', async () => {
    const backup = global.wx.getRecorderManager;
    delete global.wx.getRecorderManager;
    try {
      const res = await voice.startRecord();
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.code, 'UNSUPPORTED');
    } finally {
      global.wx.getRecorderManager = backup;
    }
  });

  await test('startRecord/stopRecord：wav 16k 单声道参数与录音结果', async () => {
    mock.recorderStarts = 0;
    mock.recorderStopCalls = 0;
    mock.recordOptions = null;
    mock.recordStopHandler = null;
    const started = await voice.startRecord();
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    assert.strictEqual(mock.recorderStarts, 1);
    assert.strictEqual(mock.recordOptions.format, 'wav');
    assert.strictEqual(mock.recordOptions.sampleRate, 16000);
    assert.strictEqual(mock.recordOptions.numberOfChannels, 1);
    const stopped = await voice.stopRecord();
    assert.strictEqual(stopped.ok, true, JSON.stringify(stopped));
    assert.strictEqual(stopped.filePath, '/tmp/voice.wav');
    assert.strictEqual(stopped.duration, 1500);
    assert.strictEqual(mock.recorderStopCalls, 1);
  });

  await test('stopRecord：未在录音时兜底 NOT_RECORDING', async () => {
    const res = await voice.stopRecord();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'NOT_RECORDING');
  });

  await test('stop()：播放中可随时停止并 resolve stopped', async () => {
    resetAudio();
    mock.audioBehavior = 'silent';
    const pending = voice.speak('正在播报的一句很长的话。', { type: 'detect' });
    voice.stop();
    const res = await pending;
    assert.strictEqual(res.played, false);
    assert.strictEqual(res.code, 'STOPPED');
    assert.strictEqual(mock.audios[0].stopped, true);
    resetAudio();
  });

  console.log('\n共 ' + (passed + failed) + ' 项：通过 ' + passed + '，失败 ' + failed);
  if (failed) {
    failures.forEach((f) => console.log('  - ' + f.name + '：' + (f.error && f.error.stack ? f.error.stack.split('\n')[0] : f.error)));
    process.exit(1);
  }
  console.log('语音服务单测全部通过 ✓');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});

function getRawStore() {
  return store.get('gs:voiceConfig') || {};
}
