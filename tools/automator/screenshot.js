#!/usr/bin/env node
/**
 * 微信开发者工具自动化截图 + 页面验收（不使用 page.$，避免该 IDE 版本选择器 RPC 挂起）
 *
 * 用法：
 *   cli.bat auto --project <repo> --auto-port 9431 --trust-project
 *   node tools/automator/screenshot.js --ws ws://127.0.0.1:9431 [--only home]
 *
 * 输出：docs/assets/screenshots/*.png + manifest.json
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'docs/assets/screenshots');
const MP = path.join(ROOT, 'miniprogram');

const cp = require('child_process');
const __origSpawn = cp.spawn;
cp.spawn = function (cmd, args, opts) {
  if (typeof cmd === 'string' && /\.(cmd|bat)$/i.test(cmd)) {
    return __origSpawn.call(cp, cmd, args, Object.assign({}, opts, { shell: true }));
  }
  return __origSpawn.apply(cp, arguments);
};
const automator = require(path.join(__dirname, 'node_modules/miniprogram-automator'));
const demo = require(path.join(MP, 'data/demo-detections.js'));
const decision = require(path.join(MP, 'services/decision.js'));
const weatherFixtures = require(path.join(MP, 'data/weather-fixtures.js'));
const priceFixtures = require(path.join(MP, 'data/price-fixtures.js'));
const config = require(path.join(MP, 'config/index.js'));

const TS = (p, ms, label) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('超时: ' + label)), ms))]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const WS = arg('--ws', 'ws://127.0.0.1:9431');
const ONLY = arg('--only', '');
const LAUNCH = process.argv.includes('--launch');

function buildDemoResult() {
  const sample = demo.orchard_ripe;
  const counts = sample.counts;
  const total = sample.total;
  const ratios = {
    unripe: counts.unripe / total,
    mature: counts.mature / total,
    overripe: counts.overripe / total,
  };
  const weather = weatherFixtures.buildWeather('yantai', new Date());
  const market = priceFixtures.buildMarket('yantai', 'fuji', new Date());
  const plot = { id: 'plot_1', name: '东坡 3 号园', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai' };
  const advice = decision.buildDetectionAdvice(
    { counts, total, ratios },
    { weather, market, plot, engine: 'cloud' }
  );
  return {
    image: sample.image,
    imageWidth: sample.width,
    imageHeight: sample.height,
    source: 'sample',
    engine: 'cloud',
    engineLabel: '云端识别',
    elapsedMs: 1876,
    counts,
    total,
    ratios,
    yieldKg: Math.round(total * (config.AVG_APPLE_WEIGHT_G / 1000) * 10) / 10,
    avgWeightG: config.AVG_APPLE_WEIGHT_G,
    detections: sample.detections,
    advice,
    engineFallbackReason: '',
  };
}

// 页面内交互统一通过 evaluate 调页面方法（避免元素选择器 RPC 挂起）
const scripts = {
  tapSample: (key) => {
    const pages = getCurrentPages();
    return pages[pages.length - 1].onSampleTap({ currentTarget: { dataset: { key: key } } });
  },
  marketPrice: () => {
    const pages = getCurrentPages();
    return pages[pages.length - 1].onTabChange({ currentTarget: { dataset: { tab: 'price' } } });
  },
  askSuggestion: (q) => {
    const pages = getCurrentPages();
    const p = pages[pages.length - 1];
    if (p.onSuggestionTap) return p.onSuggestionTap({ currentTarget: { dataset: { q: q || '这周能不能摘？' } } });
    if (p.onSend) return p.onSend();
  },
  scroll: (top) => wx.pageScrollTo({ scrollTop: top, duration: 0 }),
};

async function buildCloudResult() {
  try {
    const file = path.join(MP, 'images/samples/orchard_ripe.jpg');
    const buf = fs.readFileSync(file);
    const form = new FormData();
    form.append('image', new Blob([buf], { type: 'image/jpeg' }), 'orchard_ripe.jpg');
    form.append('plotId', 'plot_1');
    const resp = await fetch('http://127.0.0.1:8787/api/detect', { method: 'POST', body: form });
    const data = await resp.json();
    if (!data || !data.ok) return buildDemoResult();
    const weather = weatherFixtures.buildWeather('yantai', new Date());
    const market = priceFixtures.buildMarket('yantai', 'fuji', new Date());
    const plot = { id: 'plot_1', name: '东坡 3 号园', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai' };
    const advice = decision.buildDetectionAdvice(
      { counts: data.counts, total: data.total, ratios: data.ratios },
      { weather, market, plot, engine: 'cloud' }
    );
    return {
      id: 'rec_cloud_demo',
      plotId: 'plot_1',
      plotName: '东坡 3 号园',
      varietyKey: 'fuji',
      varietyName: '红富士',
      regionKey: 'yantai',
      createdAt: new Date().toISOString().replace('T', ' ').slice(0, 16),
      createdAtTs: Date.now(),
      image: '/images/samples/orchard_ripe.jpg',
      imageWidth: data.image.width,
      imageHeight: data.image.height,
      source: 'sample',
      engine: 'cloud',
      engineLabel: '云端识别',
      elapsedMs: data.elapsed_ms,
      counts: data.counts,
      total: data.total,
      ratios: data.ratios,
      yieldKg: Math.round(data.total * (config.AVG_APPLE_WEIGHT_G / 1000) * 10) / 10,
      avgWeightG: config.AVG_APPLE_WEIGHT_G,
      detections: data.detections,
      advice: advice,
      engineFallbackReason: '',
    };
  } catch (e) {
    console.log('  (真实推理不可用，回退演示数据：' + (e && e.message) + ')');
    return buildDemoResult();
  }
}

const SCENARIOS = [
  { name: '01-home', route: '/pages/home/index', wait: 2000, tab: true },
  { name: '01b-home-lower', route: '/pages/home/index', wait: 1200, scroll: 520, tab: true },
  { name: '01c-home-lower2', route: '/pages/home/index', wait: 1200, scroll: 1180, tab: true },
  { name: '02-detect', route: '/pages/detect/index', wait: 2200, tab: true },
  
  {
    name: '04-result',
    route: '/pages/result/index',
    wait: 2600,
    prepare: async (mp) => {
      await TS(mp.callWxMethod('setStorageSync', 'gs:pendingResult', await buildCloudResult()), 15000, 'setStorage');
    },
  },
  {
    name: '04b-result-lower',
    route: '/pages/result/index',
    wait: 2200,
    scroll: 560,
    prepare: async (mp) => {
      await TS(mp.callWxMethod('setStorageSync', 'gs:pendingResult', await buildCloudResult()), 15000, 'setStorage');
    },
  },
  { name: '06-market-price', route: '/pages/market/index', wait: 2200, tab: true },
  {
    name: '06b-market-price-lower',
    route: '/pages/market/index',
    wait: 1800,
    tab: true,
    interact: async (mp) => {
      await TS(mp.pageScrollTo(560), 15000, 'scroll');
      await sleep(700);
    },
  },
  { name: '07-records', route: '/pages/records/index', wait: 2000, tab: true },
  { name: '08-record-detail', route: '/pages/record-detail/index?id=rec_demo_1', wait: 2600 },
  { name: '09-orchard', route: '/pages/orchard/index', wait: 2000 },
  { name: '10-plot-detail', route: '/pages/plot-detail/index?id=plot_1', wait: 2400 },
  { name: '10b-plot-edit', route: '/pages/plot-edit/index?id=plot_1', wait: 1600 },
  { name: '11-agent', route: '/pages/agent/index', wait: 2000 },
  {
    name: '12-agent-answer',
    route: '/pages/agent/index',
    wait: 1800,
    interact: async (mp) => {
      await TS(mp.evaluate(scripts.askSuggestion, '这周能不能摘？'), 20000, 'ask');
      await sleep(2600);
      await TS(mp.pageScrollTo(600), 15000, 'scroll');
      await sleep(700);
    },
  },
  { name: '13-mine', route: '/pages/mine/index', wait: 2000, tab: true },
  { name: '13b-mine-lower', route: '/pages/mine/index', wait: 1800, scroll: 500, tab: true },
  { name: '14-sources', route: '/pages/sources/index', wait: 1600 },
    { name: '16-nearby', route: '/pages/nearby/index', wait: 2800 },
  { name: '16b-nearby-lower', route: '/pages/nearby/index', wait: 1800, scroll: 420 },
  {
    name: '17-home-large',
    route: '/pages/home/index',
    wait: 2000,
    tab: true,
    prepare: async (mp) => {
      await mp.evaluate(() => {
        const s = wx.getStorageSync('gs:settings') || {};
        s.fontScale = 'large';
        wx.setStorageSync('gs:settings', s);
      });
    },
  },
  {
    name: '18-mine-large',
    route: '/pages/mine/index',
    wait: 2000,
    tab: true,
    prepare: async (mp) => {
      await mp.evaluate(() => {
        const s = wx.getStorageSync('gs:settings') || {};
        s.fontScale = 'large';
        wx.setStorageSync('gs:settings', s);
      });
    },
  },
  {
    name: '18b-mine-large-lower',
    route: '/pages/mine/index',
    wait: 1800,
    scroll: 560,
    tab: true,
    prepare: async (mp) => {
      await mp.evaluate(() => {
        const s = wx.getStorageSync('gs:settings') || {};
        s.fontScale = 'large';
        wx.setStorageSync('gs:settings', s);
      });
    },
  },
  { name: '15-poster', route: '/pages/poster/index', wait: 6500 },
  // ===== 第五轮：自定义果园位置 / 新用户空态 / 示例只读 =====
  {
    name: '19-custom-home',
    route: '/pages/home/index',
    wait: 2400,
    tab: true,
    prepare: async (mp) => {
      await __useCustomPlot(mp);
    },
  },
  {
    name: '20-custom-market',
    route: '/pages/market/index',
    wait: 2400,
    tab: true,
    prepare: async (mp) => {
      await __useCustomPlot(mp);
    },
  },
  {
    name: '21-custom-nearby',
    route: '/pages/nearby/index?plotId=plot_custom',
    wait: 3000,
    prepare: async (mp) => {
      await __useCustomPlot(mp);
    },
  },
  {
    name: '22-custom-plot-detail',
    route: '/pages/plot-detail/index?id=plot_custom',
    wait: 2600,
    prepare: async (mp) => {
      await __useCustomPlot(mp);
    },
  },
  { name: '23-plot-edit-cloud', route: '/pages/plot-edit/index', wait: 2000, prepare: async (mp) => { await __useCustomPlot(mp); } },
  { name: '24-new-home', route: '/pages/home/index', wait: 2400, tab: true, prepare: async (mp) => { await __newAccount(mp); } },
  { name: '25-new-records', route: '/pages/records/index', wait: 2400, tab: true, prepare: async (mp) => { await __newAccount(mp); } },
  { name: '26-new-mine', route: '/pages/mine/index', wait: 2200, tab: true, prepare: async (mp) => { await __newAccount(mp); } },
  { name: '27-new-orchard', route: '/pages/orchard/index', wait: 2000, prepare: async (mp) => { await __newAccount(mp); } },
];

async function currentRoute(mp) {
  try {
    return await TS(
      mp.evaluate(() => {
        const pages = getCurrentPages();
        return pages[pages.length - 1].route;
      }),
      8000,
      'currentRoute'
    );
  } catch (e) {
    return 'unknown';
  }
}

const BACKEND = 'http://127.0.0.1:8787';
const DEMO_NICKNAME = '演示农户';

async function apiJson(method, urlPath, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const resp = await fetch(BACKEND + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await resp.json().catch(() => null);
  return data || { ok: false, reason: 'bad json' };
}

async function readAuth(mp) {
  try {
    return (await mp.callWxMethod('getStorageSync', 'gs:auth')) || null;
  } catch (e) {
    return null;
  }
}

async function devLogin(clientId, nickname) {
  const res = await apiJson('POST', '/api/auth/login', { clientId, nickname });
  if (!res || !res.ok) throw new Error('login failed: ' + ((res && res.reason) || 'unknown'));
  return res;
}

// 演示账号：使用应用启动时自动注册的账号（若无则新登录），把示例数据同步进个人数据库，
// 使「我的」页面真实展示「开发者模式 · 已同步」与登录态。
async function __seedStorage(mp) {
  try {
    const storage = require(path.join(MP, 'utils/storage.js'));
    const seed = require(path.join(MP, 'data/seed.js'));
    storage.__resetMemory();
    seed.ensure();
    const plots = storage.get('plots', []);
    const records = storage.get('records', []);
    const activities = storage.get('activities', []);
    const settings = storage.get('settings', {}) || {};
    const voiceConfig = { detect: true, weather: true, price: false };
    settings.nickname = DEMO_NICKNAME;
    settings.regionKey = settings.regionKey || 'yantai';
    settings.activePlotId = 'plot_1';
    settings.fontScale = 'normal';
    storage.set('settings', settings);

    let auth = await readAuth(mp);
    let token = auth && auth.token;
    let user = (auth && auth.user) || null;
    let mode = (auth && auth.mode) || 'dev';
    if (!token) {
      const clientId = 'shot-demo-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const login = await devLogin(clientId, DEMO_NICKNAME);
      token = login.token;
      user = login.user;
      mode = login.mode;
      await mp.callWxMethod('setStorageSync', 'gs:authClientId', clientId);
    }
    let synced = false;
    try {
      const prof = await apiJson('PUT', '/api/auth/profile', { nickname: DEMO_NICKNAME }, token);
      if (prof && prof.ok && prof.user) {
        user = prof.user;
        synced = true;
      }
      const pushed = await apiJson('PUT', '/api/auth/data', { plots, records, activities, settings, voiceConfig }, token);
      if (!pushed || !pushed.ok) synced = false;
    } catch (e) {
      synced = false;
      console.log('  (演示账号同步失败，仍展示本地示例数据：' + (e && e.message) + ')');
    }
    auth = {
      token,
      mode,
      user: Object.assign({}, user || {}, { nickname: DEMO_NICKNAME }),
      lastSyncAt: synced ? Date.now() : 0,
    };
    const keys = ['plots', 'activities', 'records', 'settings', 'seedVersion', 'agentHistory'];
    for (const key of keys) {
      const value = storage.get(key, null);
      if (value !== null) await mp.callWxMethod('setStorageSync', 'gs:' + key, value);
    }
    await mp.callWxMethod('setStorageSync', 'gs:voiceConfig', voiceConfig);
    await mp.callWxMethod('setStorageSync', 'gs:auth', auth);
    await mp.callWxMethod('setStorageSync', 'gs:prefRegion', 'yantai');
    await mp.callWxMethod('setStorageSync', 'gs:prefVariety', 'fuji');
    return true;
  } catch (e) {
    console.log('  (种子数据注入失败：' + (e && e.message) + ')');
    return false;
  }
}

let __customPlotReady = false;
// 自定义地块：济南长清的一处小院苹果树（地图选点坐标，参考产区自动就近为山西临猗）
async function __useCustomPlot(mp) {
  if (__customPlotReady) return;
  const now = Date.now();
  const customPlot = {
    id: 'plot_custom',
    name: '小院苹果树',
    varietyKey: 'fuji',
    varietyName: '红富士',
    treeAge: 6,
    areaMu: 2,
    treeCount: 60,
    regionKey: 'linyi',
    regionName: '山东省济南市长清区',
    regionSource: 'nearest',
    locationSource: '地图选点',
    lat: 36.5531,
    lon: 116.9932,
    city: '济南市',
    address: '山东省济南市长清区崮云湖街道小院',
    note: '自家庭院旁的 60 棵红富士',
    createdAt: now - 86400000,
    updatedAt: now,
  };
  const plots = ((await mp.callWxMethod('getStorageSync', 'gs:plots')) || []).filter((p) => p && p.id !== 'plot_custom');
  plots.push(customPlot);
  await mp.callWxMethod('setStorageSync', 'gs:plots', plots);
  const settings = (await mp.callWxMethod('getStorageSync', 'gs:settings')) || {};
  settings.activePlotId = 'plot_custom';
  settings.regionKey = 'linyi';
  settings.varietyKey = 'fuji';
  settings.fontScale = 'normal';
  settings.nickname = DEMO_NICKNAME;
  await mp.callWxMethod('setStorageSync', 'gs:settings', settings);
  __customPlotReady = true;
}

let __newAuth = null;
// 新用户空账号：真实登录（dev）→ 空个人库 → 本机空数据；截图展示「新用户空态 + 示例记录只读」。
async function __newAccount(mp) {
  if (!__newAuth) {
    const clientId = 'shot-new-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const login = await devLogin(clientId, '果农');
    __newAuth = { token: login.token, user: login.user, mode: login.mode, clientId };
    await mp.callWxMethod('setStorageSync', 'gs:authClientId', clientId);
  }
  const settings = {
    regionKey: 'yantai',
    varietyKey: 'fuji',
    nickname: '果农',
    activePlotId: '',
    subscription: { harvest: true, weather: true, price: false },
    subscribedAt: '',
    apiBaseOverride: '',
    fontScale: 'normal',
  };
  await mp.callWxMethod('setStorageSync', 'gs:plots', []);
  await mp.callWxMethod('setStorageSync', 'gs:records', []);
  await mp.callWxMethod('setStorageSync', 'gs:activities', []);
  await mp.callWxMethod('setStorageSync', 'gs:agentHistory', []);
  await mp.callWxMethod('setStorageSync', 'gs:settings', settings);
  await mp.callWxMethod('setStorageSync', 'gs:voiceConfig', { detect: true, weather: true, price: false });
  await mp.callWxMethod('setStorageSync', 'gs:prefRegion', 'yantai');
  await mp.callWxMethod('setStorageSync', 'gs:prefVariety', 'fuji');
  await mp.callWxMethod('setStorageSync', 'gs:auth', {
    token: __newAuth.token,
    mode: __newAuth.mode,
    user: Object.assign({}, __newAuth.user, { nickname: '果农' }),
    lastSyncAt: Date.now(),
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const manifest = { startedAt: new Date().toISOString(), ws: WS, scenarios: [], consoleErrors: [] };
  let mp;
  try {
    if (LAUNCH) {
      mp = await automator.launch({
        cliPath: path.join(__dirname, 'cli.cmd'),
        projectPath: ROOT,
        port: 9432,
        timeout: 360000,
        trustProject: true,
        projectConfig: { setting: { urlCheck: false, compileHotReload: false } },
      });
      console.log('  开发者工具已启动并连接');
    } else {
      mp = await TS(automator.connect({ wsEndpoint: WS }), 20000, 'connect');
    }
  } catch (e) {
    console.error('连接开发者工具失败：' + (e && (e.message || e)));
    console.error('请先执行：cli.bat auto --project <repo> --auto-port 9431 --trust-project');
    process.exit(2);
  }
  mp.on('exception', (err) => manifest.consoleErrors.push('exception: ' + JSON.stringify(err)));
  mp.on('console', (msg) => {
    if (msg && msg.type === 'error') manifest.consoleErrors.push('console: ' + JSON.stringify(msg.args || msg));
  });

  const onlyList = ONLY ? ONLY.split(',').map((x) => x.trim()).filter(Boolean) : [];
  const list = onlyList.length ? SCENARIOS.filter((s) => onlyList.some((x) => s.name === x || s.name.indexOf(x) >= 0)) : SCENARIOS;
  for (const sc of list) {
    const t0 = Date.now();
    try {
      if (!manifest.__seeded) { manifest.__seeded = true; await __seedStorage(mp); }
      if (sc.prepare) await sc.prepare(mp);
      await TS(mp.reLaunch(sc.route), 20000, 'reLaunch ' + sc.route);
      await sleep(400);
      if (!sc.scroll) {
        await TS(mp.pageScrollTo(0), 10000, 'scrollTop').catch(() => {});
      }
      await sleep(sc.wait || 1400);
      if (sc.interact) await sc.interact(mp);
      if (sc.scroll) {
        await TS(mp.pageScrollTo(sc.scroll), 15000, 'scroll');
        await sleep(800);
      }
      const expected = String(sc.route).split('?')[0].replace(/^\//, '');
      let route = await currentRoute(mp);
      let retries = 0;
      while (route !== expected && retries < 3) {
        retries += 1;
        console.log('  ! ' + sc.name + ' 路由漂移（' + route + '），重试 ' + retries + '/3');
        await sleep(800);
        await TS(mp.reLaunch(sc.route), 20000, 'reLaunch retry');
        await sleep(1400);
        if (sc.interact) {
          await sc.interact(mp);
          await sleep(600);
        }
        if (sc.scroll) {
          await TS(mp.pageScrollTo(sc.scroll), 15000, 'scroll retry');
          await sleep(800);
        } else {
          await TS(mp.pageScrollTo(0), 10000, 'scrollTop retry').catch(() => {});
        }
        route = await currentRoute(mp);
      }
      if (route !== expected) throw new Error('页面路由不符：期望 ' + expected + '，实际 ' + route);
      const file = path.join(OUT, sc.name + '.png');
      await TS(mp.screenshot({ path: file }), 70000, 'screenshot');
      route = await currentRoute(mp);
      if (route !== expected) throw new Error('截图时页面路由不符：期望 ' + expected + '，实际 ' + route);
      manifest.scenarios.push({
        name: sc.name,
        route: sc.route,
        pagePath: route,
        screenshot: 'docs/assets/screenshots/' + sc.name + '.png',
        ms: Date.now() - t0,
        ok: true,
      });
      console.log('  ✓ ' + sc.name + ' -> ' + route + ' (' + (Date.now() - t0) + 'ms)');
    } catch (e) {
      manifest.scenarios.push({ name: sc.name, route: sc.route, ok: false, error: e && (e.message || String(e)) });
      console.log('  ✗ ' + sc.name + '：' + (e && (e.message || e)));
    }
  }

  manifest.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('\n完成 ' + manifest.scenarios.filter((s) => s.ok).length + '/' + manifest.scenarios.length);
  if (manifest.consoleErrors.length) console.log('运行时告警 ' + manifest.consoleErrors.length + ' 条，见 manifest.json');
  await mp.disconnect().catch(() => {});
}

main();

