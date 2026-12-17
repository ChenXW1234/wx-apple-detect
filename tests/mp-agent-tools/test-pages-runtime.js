// Node 页面运行时测试：mock wx + Page，跑 agent / mine / sources / poster 生命周期与交互
// 覆盖：Appily 文案与兜底、示例记录只读上下文、mine 账号登录/同步/资料(头像+昵称)/清空/退出、sources 新分区、poster 双路径。
// 运行：node tests/mp-agent-tools/test-pages-runtime.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + (e && (e.stack || e.message)));
  }
}

/* ---------------- mock 存储 / 后端 ---------------- */
const store = Object.create(null);
const log = { toast: [], nav: [], switchTab: [], album: [], reLaunch: [], modal: 0, loading: 0, modalInput: '', modalEditable: [] };
function resetLog() {
  log.toast.length = 0;
  log.nav.length = 0;
  log.switchTab.length = 0;
  log.album.length = 0;
  log.reLaunch.length = 0;
  log.modal = 0;
  log.loading = 0;
  log.modalInput = '';
  log.modalEditable.length = 0;
}

function clone(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch (e) {
    return v;
  }
}

function fakeCtx() {
  const target = {
    measureText: (s) => ({ width: String(s).length * 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return new Proxy(target, {
    get(o, k) {
      if (k in o) return o[k];
      return () => {};
    },
    set(o, k, v) {
      o[k] = v;
      return true;
    },
  });
}

function makeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext() {
      return fakeCtx();
    },
    createImage() {
      const img = { onload: null, onerror: null };
      Object.defineProperty(img, 'src', {
        set(v) {
          img._src = v;
          setTimeout(() => {
            if (img.onload) img.onload();
          }, 0);
        },
      });
      return img;
    },
  };
}

/* 迷你 auth 后端（dev 模式）：登录 / me / profile / data / avatar / logout */
const authSrv = {
  users: Object.create(null),
  tokens: Object.create(null),
  seq: 0,
  down: false,
  healthDown: false,
  loginCalls: 0,
  dataPuts: 0,
  profilePuts: 0,
  avatarUploads: 0,
  logoutCalls: 0,
  reset() {
    this.users = Object.create(null);
    this.tokens = Object.create(null);
    this.seq = 0;
    this.down = false;
    this.healthDown = false;
    this.loginCalls = 0;
    this.dataPuts = 0;
    this.profilePuts = 0;
    this.avatarUploads = 0;
    this.logoutCalls = 0;
  },
  issueToken(u) {
    const t = 'rt_' + u.id + '_' + ++this.seq;
    this.tokens[t] = u.key;
    return t;
  },
  byToken(token) {
    const key = this.tokens[token];
    return key ? this.users[key] || null : null;
  },
  userByClientId(clientId) {
    return this.users['dev:' + clientId] || null;
  },
};
function pubUser(u) {
  return {
    id: u.id,
    nickname: u.nickname,
    username: u.username || '',
    avatar: u.avatar,
    regionKey: u.regionKey,
    mode: 'dev',
    createdAt: '2026-12-15 10:00',
    lastLoginAt: '2026-12-15 11:00',
  };
}
function extractToken(header) {
  const h = header || {};
  const raw = h.Authorization || h.authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(String(raw));
  return m ? m[1] : '';
}
function cleanNick(v) {
  return (
    Array.from(String(v == null ? '' : v).trim())
      .slice(0, 12)
      .join('') || '果农'
  );
}
function authRoute(method, urlPath, body, token) {
  const json = (status, data) => ({ status: status, data: data });
  if (urlPath === '/api/auth/login' && method === 'POST') {
    authSrv.loginCalls += 1;
    if (!body.clientId || String(body.clientId).length < 8) return json(200, { ok: false, reason: 'clientId 无效' });
    const key = 'dev:' + body.clientId;
    let u = authSrv.users[key];
    const isNew = !u;
    if (!u) {
      u = { key: key, id: ++authSrv.seq, nickname: '果农', username: '', password: '', avatar: '', regionKey: '', data: { plots: [], records: [], activities: [], settings: {}, voiceConfig: {} } };
      authSrv.users[key] = u;
    }
    return json(200, { ok: true, token: authSrv.issueToken(u), mode: 'dev', isNew: isNew, user: pubUser(u) });
  }
  const u = authSrv.byToken(token);
  if (urlPath === '/api/auth/credentials' && method === 'POST') {
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    const username = String(body.username == null ? '' : body.username).trim();
    const password = String(body.password == null ? '' : body.password);
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return json(200, { ok: false, reason: '用户名需为 3~20 位字母、数字或下划线' });
    if (password.length < 6 || password.length > 32) return json(200, { ok: false, reason: '密码长度需为 6~32 位' });
    const owner = Object.keys(authSrv.users)
      .map((k) => authSrv.users[k])
      .filter((x) => x.username === username && x !== u)[0];
    if (owner) return json(200, { ok: false, reason: '用户名已存在' });
    u.username = username;
    u.password = password;
    return json(200, { ok: true, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/me' && method === 'GET') {
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    return json(200, { ok: true, user: pubUser(u), data: clone(u.data) });
  }
  if (urlPath === '/api/auth/profile' && method === 'PUT') {
    authSrv.profilePuts += 1;
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    if (body.nickname !== undefined) u.nickname = cleanNick(body.nickname);
    if (body.avatar !== undefined) u.avatar = String(body.avatar || '');
    if (body.regionKey !== undefined) u.regionKey = String(body.regionKey || '');
    return json(200, { ok: true, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/data' && method === 'PUT') {
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    if (!Array.isArray(body.plots) || !Array.isArray(body.records) || !Array.isArray(body.activities)) {
      return json(200, { ok: false, reason: 'plots/records/activities 必须为数组' });
    }
    authSrv.dataPuts += 1;
    u.data = { plots: clone(body.plots), records: clone(body.records), activities: clone(body.activities), settings: clone(body.settings || {}), voiceConfig: clone(body.voiceConfig || {}) };
    return json(200, { ok: true });
  }
  if (urlPath === '/api/auth/logout' && method === 'POST') {
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    authSrv.logoutCalls += 1;
    delete authSrv.tokens[token];
    return json(200, { ok: true });
  }
  return json(404, { ok: false, reason: '未知接口' });
}

global.wx = {
  getStorageSync: (k) => (k in store ? store[k] : ''),
  setStorageSync: (k, v) => {
    store[k] = v;
  },
  removeStorageSync: (k) => {
    delete store[k];
  },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  showToast: (o) => log.toast.push((o && o.title) || ''),
  showModal: (o) => {
    log.modal += 1;
    const editable = !!o.editable;
    log.modalEditable.push(editable);
    if (o.success) setTimeout(() => o.success({ confirm: true, cancel: false, content: editable ? log.modalInput : undefined }), 0);
  },
  showLoading: () => (log.loading += 1),
  hideLoading: () => {},
  vibrateShort: () => {},
  navigateTo: (o) => log.nav.push(o.url),
  reLaunch: (o) => log.reLaunch.push(o.url),
  switchTab: (o) => log.switchTab.push(o.url),
  navigateBack: () => {},
  nextTick: (fn) => setTimeout(fn, 0),
  getWindowInfo: () => ({ pixelRatio: 2, windowWidth: 375 }),
  getSystemInfoSync: () => ({ pixelRatio: 2 }),
  login: (o) => setTimeout(() => o.success && o.success({ code: 'rt_code' }), 0),
  request: (o) => {
    const urlPath = String(o.url || '').replace(/^https?:\/\/[^/]+/, '');
    const method = String(o.method || 'GET').toUpperCase();
    const body = o.data && typeof o.data === 'object' ? o.data : {};
    const token = extractToken(o.header);
    setTimeout(() => {
      if (urlPath.indexOf('/api/auth/') === 0) {
        if (authSrv.down) return o.fail && o.fail({ errMsg: 'request:fail' });
        const out = authRoute(method, urlPath, body, token);
        return o.success && o.success({ statusCode: out.status, data: out.data });
      }
      if (urlPath === '/api/health') {
        if (authSrv.healthDown) return o.fail && o.fail({ errMsg: 'request:fail' });
        return o.success && o.success({ statusCode: 200, data: { ok: true, device: 'cpu', models: { engine: 'two-stage' } } });
      }
      return o.success && o.success({ statusCode: 200, data: { ok: true } });
    }, 3);
  },
  uploadFile: (o) => {
    setTimeout(() => {
      if (authSrv.down) return o.fail && o.fail({ errMsg: 'uploadFile:fail' });
      if (o.name !== 'image') return o.success && o.success({ statusCode: 200, data: JSON.stringify({ ok: false, reason: '字段名必须为 image' }) });
      const u = authSrv.byToken(extractToken(o.header));
      if (!u) return o.success && o.success({ statusCode: 401, data: JSON.stringify({ ok: false, reason: '登录已失效' }) });
      authSrv.avatarUploads += 1;
      u.avatar = '/api/avatar/' + u.id + '?v=' + Date.now();
      return o.success && o.success({ statusCode: 200, data: JSON.stringify({ ok: true, avatar: u.avatar }) });
    }, 3);
  },
  getImageInfo: (o) => {
    setTimeout(() => o.success({ width: 720, height: 405, path: o.src }), 0);
  },
  canvasToTempFilePath: (o) => {
    setTimeout(() => o.success({ tempFilePath: 'wxfile://tmp/poster_test.jpg' }), 0);
  },
  saveImageToPhotosAlbum: (o) => {
    log.album.push(o.filePath);
    setTimeout(() => o.success && o.success({}), 0);
  },
  previewImage: () => {},
  openSetting: (o) => {
    if (o.success) o.success({ authSetting: { 'scope.writePhotosAlbum': true } });
  },
  requestSubscribeMessage: (o) => {
    if (o.success) o.success({});
  },
};

/* ---------------- Page 实例化 ---------------- */
function instantiate(pageDir, options) {
  let def = null;
  global.Page = (o) => {
    def = o;
  };
  const file = path.join(MP, 'pages', pageDir, 'index.js');
  delete require.cache[require.resolve(file)];
  require(file);
  assert.ok(def, '页面未调用 Page()');
  const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
  Object.keys(def).forEach((k) => {
    if (k !== 'data') page[k] = def[k];
  });
  page.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach((k) => {
      if (k.indexOf('.') > -1) {
        const parts = k.split('.');
        let obj = page.data;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!obj[parts[i]] || typeof obj[parts[i]] !== 'object') obj[parts[i]] = {};
          obj = obj[parts[i]];
        }
        obj[parts[parts.length - 1]] = patch[k];
      } else {
        page.data[k] = patch[k];
      }
    });
    if (typeof cb === 'function') setTimeout(cb, 0);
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
        setTimeout(() => cb([{ node: makeCanvas(), width: 686, height: 1098 }]), 0);
      },
    };
    return q;
  };
  page.getTabBar = function () {
    return {
      data: { selected: -1 },
      setData(d) {
        this.data.selected = d.selected;
      },
    };
  };
  if (typeof page.onLoad === 'function') page.onLoad(options || {});
  return page;
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ---------------- 共享模块与种子辅助 ---------------- */
const storageMod = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const account = require(path.join(MP, 'services/account.js'));
const apiSvc = require(path.join(MP, 'services/api.js'));
const config = require(path.join(MP, 'config/index.js'));
const BASE = String(config.API.baseUrl || '').replace(/\/+$/, '');

async function freshAll() {
  Object.keys(store).forEach((k) => delete store[k]);
  resetLog();
  authSrv.reset();
  account.__resetState();
  await wait(5);
}

/** 示例数据夹具：resetDemo（plots=3/records=4）+ seedAppVersion 标记（页面内 ensureApp 不再迁移示例） */
function seedDemoFixture() {
  seed.resetDemo();
  storageMod.set('seedAppVersion', seed.APP_VERSION || 5);
}

/** 直接布置本机数据（不触发 account 变更钩子；等一拍让异步钩子与 applyingRemote 释放跑完） */
async function setLocal(data) {
  const orig = account.onLocalDataChanged;
  account.onLocalDataChanged = function () {};
  try {
    const d = data || {};
    if (d.plots !== undefined) storageMod.set('plots', clone(d.plots));
    if (d.records !== undefined) storageMod.set('records', clone(d.records));
    if (d.activities !== undefined) storageMod.set('activities', clone(d.activities));
    if (d.settings !== undefined) storageMod.set('settings', clone(d.settings));
    if (d.voiceConfig !== undefined) storageMod.set('voiceConfig', clone(d.voiceConfig));
    await wait(18);
  } finally {
    account.onLocalDataChanged = orig;
  }
}

function plotOf(id, name) {
  return { id: id, name: name, varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai', regionName: '山东 · 烟台栖霞', areaMu: 5, treeCount: 200 };
}
function recordOf(id, plotId, plotName) {
  return {
    id: id,
    plotId: plotId,
    plotName: plotName,
    varietyKey: 'fuji',
    varietyName: '红富士',
    regionKey: 'yantai',
    createdAt: '2026-12-15 09:00',
    createdAtTs: 1766000000000,
    counts: { unripe: 3, mature: 6, overripe: 1 },
    total: 10,
    ratios: { unripe: 0.3, mature: 0.6, overripe: 0.1 },
    advice: { code: 'harvest_now', level: 'go', title: '建议 2 天内采第一批', summary: '适熟比例 60%，已到开摘线。', daysToPick: 2, evidence: [], risks: [], actions: [] },
  };
}
function activityOf(id, plotId) {
  return { id: id, plotId: plotId, type: 'prune', typeName: '修剪', title: '冬季修剪', date: '2026-12-14' };
}

/* ---------------- 用例 ---------------- */
(async () => {
  console.log('\n== 0. 种子新语义与静态约束 ==');
  await freshAll();
  await check('seed 新语义：resetApp 为空 / resetDemo 为示例 / buildDemo 只读不写存储', () => {
    seed.resetApp();
    assert.deepStrictEqual(storageMod.get('plots', []), [], 'resetApp 后空用户无地块');
    assert.deepStrictEqual(storageMod.get('records', []), []);
    assert.deepStrictEqual(storageMod.get('activities', []), []);
    assert.strictEqual(storageMod.get('settings', {}).nickname, '果农');
    assert.strictEqual(seed.buildDemo().records.length, 4, 'buildDemo 应提供 4 条只读示例记录');
    assert.deepStrictEqual(storageMod.get('records', []), [], 'buildDemo 不写 storage');
    seed.resetDemo();
    assert.strictEqual(storageMod.get('plots', []).length, 3);
    assert.strictEqual(storageMod.get('records', []).length, 4);
    assert.ok(seed.DEMO_IDS && seed.DEMO_IDS.records.length === 4);
  });
  await check('静态：mine/agent/poster 不再调用 seed.ensure()/seed.reset()（防止新用户被写入示例）', () => {
    const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8');
    const mineJs = read('pages/mine/index.js');
    assert.ok(!/seed\.ensure\(\)/.test(mineJs), 'mine 仍调用 seed.ensure()');
    assert.ok(mineJs.indexOf('ensureApp') > -1, 'mine 应使用 ensureApp');
    assert.ok(mineJs.indexOf('resetApp') > -1, 'mine 清空数据应使用 resetApp');
    assert.ok(mineJs.indexOf("title: '清空本机数据'") > -1, '菜单文案应为「清空本机数据」');
    assert.ok(mineJs.indexOf('清除演示数据') === -1, '不应残留「清除演示数据」');
    const agentJs = read('pages/agent/index.js');
    assert.ok(!/seed\.ensure\(\)/.test(agentJs), 'agent 仍调用 seed.ensure()');
    assert.ok(agentJs.indexOf('ensureApp') > -1, 'agent 应使用 ensureApp');
    assert.ok(agentJs.indexOf('buildDemo') > -1, 'agent 应支持 buildDemo 示例记录只读兜底');
    const posterJs = read('pages/poster/index.js');
    assert.ok(!/seed\.ensure\(\)/.test(posterJs), 'poster 仍调用 seed.ensure()');
    assert.ok(posterJs.indexOf('ensureApp') > -1, 'poster 应使用 ensureApp');
    const mineWxml = read('pages/mine/index.wxml');
    assert.ok(mineWxml.indexOf('清空本机数据') > -1);
    assert.ok(mineWxml.indexOf('清除演示数据') === -1);
  });

  console.log('\n== 1. pages/agent 生命周期与交互（Appily） ==');
  await freshAll();
  seedDemoFixture();
  const agentPage = instantiate('agent');
  await check('onShow 后上下文 chips / 欢迎语 / 推荐问题就绪', async () => {
    agentPage.onShow();
    await wait(120);
    assert.ok(agentPage.data.greeting, '欢迎语存在');
    assert.ok(agentPage.data.chips.length >= 2, 'chips 至少 2 个，实际 ' + agentPage.data.chips.length);
    assert.ok(agentPage.data.suggestions.length >= 3);
    assert.ok(agentPage.data.plotNames.length === 3);
    assert.strictEqual(agentPage.data.hasDetection, true);
  });
  await check('欢迎语自称 Appily（果识的农事智能助手），不出现旧名', () => {
    const conclusion = agentPage.data.greeting.conclusion;
    assert.ok(conclusion.indexOf('我是 Appily') === 0, '欢迎语应以「我是 Appily」开头：' + conclusion);
    assert.ok(conclusion.indexOf('果识的农事智能助手') > -1, '欢迎语应说明「果识的农事智能助手」');
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(conclusion), '欢迎语不应出现旧名');
  });
  await check('页面静态：3 处 ai-name=Appily / 3 处头像 A / 标题与分享标题统一', () => {
    const agentWxml = fs.readFileSync(path.join(MP, 'pages/agent/index.wxml'), 'utf8');
    const agentJson = JSON.parse(fs.readFileSync(path.join(MP, 'pages/agent/index.json'), 'utf8'));
    const agentJs = fs.readFileSync(path.join(MP, 'pages/agent/index.js'), 'utf8');
    const agentWxss = fs.readFileSync(path.join(MP, 'pages/agent/index.wxss'), 'utf8');
    assert.strictEqual((agentWxml.match(/class="ai-name">Appily</g) || []).length, 3, '欢迎语/回答/输入中 3 处 ai-name 应为 Appily');
    assert.strictEqual((agentWxml.match(/class="ai-avatar">A</g) || []).length, 3, '3 处头像应为 A');
    assert.ok(agentWxml.indexOf('果识智能体') === -1, 'WXML 仍残留 果识智能体');
    assert.ok(!/class="ai-avatar">果</.test(agentWxml), '头像仍为「果」');
    assert.strictEqual(agentJson.navigationBarTitleText, 'Appily 农事助手', '导航标题应为 Appily 农事助手');
    assert.ok(agentJs.indexOf('这次没连上 Appily') > -1, '失败兜底文案应为「这次没连上 Appily」');
    assert.ok(agentJs.indexOf('Appily 农事助手 · 一拍识熟 · 知天卖果') > -1, '分享标题应含 Appily 农事助手');
    const all = agentWxml + agentJs + JSON.stringify(agentJson) + agentWxss;
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手|农事智能体/.test(all), 'agent 目录不应残留旧智能体名');
    assert.ok(!/智能体/.test(agentWxml), 'WXML 不应再出现「智能体」旧称');
  });
  await check('发送问题：用户气泡 + 打字中 + 结构化回答', async () => {
    agentPage.onInput({ detail: { value: '这周能不能摘？' } });
    agentPage.onSend();
    assert.strictEqual(agentPage.data.typing, true, '应显示打字中');
    assert.strictEqual(agentPage.data.messages.length, 1, '应有 1 条用户消息');
    assert.strictEqual(agentPage.data.messages[0].kind, 'user');
    await wait(700);
    assert.strictEqual(agentPage.data.typing, false, '回答后关闭打字中');
    assert.strictEqual(agentPage.data.messages.length, 2, '应有用户 + 助手两条');
    const ai = agentPage.data.messages[1];
    assert.strictEqual(ai.role, 'assistant');
    assert.ok(ai.conclusion && ai.conclusion.length > 4);
    assert.ok(ai.evidence.length >= 1);
    assert.ok(ai.actions.length >= 1);
    assert.ok(ai.refsText.length >= 2);
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(ai.conclusion + ai.evidence.join('')), '回答不应出现旧智能体名');
  });
  await check('推荐问题 chip 点击直接提问', async () => {
    const before = agentPage.data.messages.length;
    agentPage.onSuggestionTap({ currentTarget: { dataset: { q: '现在卖还是再等等？' } } });
    assert.strictEqual(agentPage.data.typing, true);
    await wait(700);
    assert.ok(agentPage.data.messages.length >= before + 2);
    const last = agentPage.data.messages[agentPage.data.messages.length - 1];
    assert.ok(last.conclusion.length > 2);
  });
  await check('切换地块重算上下文', async () => {
    agentPage.onPlotChange({ detail: { value: 1 } });
    await wait(120);
    assert.strictEqual(agentPage.data.plotIndex, 1);
    assert.ok(agentPage.data.plotLabel.length > 0);
  });
  await check('跨页入口：?recordId= 使用记录详情的记录上下文', async () => {
    const p = instantiate('agent', { recordId: 'rec_demo_2' });
    p.onShow();
    await wait(120);
    assert.ok(p._context && p._context.record, '应加载记录上下文');
    assert.strictEqual(p._context.record.id, 'rec_demo_2');
    assert.strictEqual(p.data.hasDetection, true);
    assert.ok(p.data.chips.length >= 2);
  });
  await check('跨页入口：?regionKey/varietyKey 影响天气/行情上下文', async () => {
    const p = instantiate('agent', { regionKey: 'aksu', varietyKey: 'gala' });
    p.onShow();
    await wait(120);
    assert.ok(p._context && p._context.weather && p._context.market);
    assert.strictEqual(p._context.weather.regionKey, 'aksu', '地区偏好应作用于天气');
    // 有识别记录时，行情品种以记录所属地块为准（fuji），避免建议与识别结果错配
    assert.strictEqual(p._context.market.varietyKey, 'fuji');
    assert.strictEqual(p._context.record.id, 'rec_demo_1');
  });
  await check('清空对话（确认后清空）', async () => {
    agentPage.onClear();
    await wait(60);
    assert.deepStrictEqual(agentPage.data.messages, []);
    assert.deepStrictEqual(storageMod.get('agentHistory', null) || [], []);
  });
  await check('打字中清空：迟到的回答不会冒出来', async () => {
    agentPage.data.input = '这周能不能摘？';
    agentPage.onSend();
    assert.strictEqual(agentPage.data.typing, true);
    agentPage.onClear();
    await wait(650);
    assert.deepStrictEqual(agentPage.data.messages, [], '清空后不应出现迟到回答');
    assert.strictEqual(agentPage.data.typing, false);
    assert.deepStrictEqual(storageMod.get('agentHistory', null) || [], []);
  });
  await check('空输入发送给出提示不崩溃', () => {
    const n = log.toast.length;
    agentPage.data.input = '';
    agentPage.onSend();
    assert.ok(log.toast.length > n, '应有空输入 toast');
    assert.strictEqual(agentPage.data.typing, false);
  });
  await check('ask 失败兜底文案为「这次没连上 Appily」', async () => {
    const agentSvc = require(path.join(MP, 'services/agent.js'));
    const originalAsk = agentSvc.ask;
    agentSvc.ask = () => Promise.reject(new Error('mock failure'));
    try {
      agentPage.data.input = '这周能不能摘？';
      agentPage.onSend();
      await wait(80);
      const list = agentPage.data.messages;
      const last = list[list.length - 1];
      assert.strictEqual(last.conclusion, '这次没连上 Appily，请稍后再问一次。', '失败兜底文案不符：' + last.conclusion);
      assert.ok(last.conclusion.indexOf('Appily') > -1);
      assert.ok(!/智能体/.test(last.conclusion), '失败兜底不应出现旧称');
      assert.strictEqual(agentPage.data.typing, false, '失败后应关闭打字中');
    } finally {
      agentSvc.ask = originalAsk;
    }
  });
  await check('示例记录只读上下文：rec_demo_x 走 seed.buildDemo()，不写 storage', async () => {
    seed.resetApp(); // 空用户：storage 中无任何记录
    const p = instantiate('agent', { recordId: 'rec_demo_2' });
    p.onShow();
    await wait(150);
    assert.ok(p._context && p._context.record, '应从 buildDemo 取到示例记录');
    assert.strictEqual(p._context.record.id, 'rec_demo_2');
    assert.strictEqual(p.data.hasDetection, true);
    assert.strictEqual(p.data.plotLabel, '示例记录 · 只读', '地块 chip 应提示示例只读');
    assert.deepStrictEqual(storageMod.get('plots', []), [], '示例记录不得写入用户地块');
    assert.deepStrictEqual(storageMod.get('records', []), [], '示例记录不得写入用户记录');
    p.onInput({ detail: { value: '这周能不能摘？' } });
    p.onSend();
    await wait(650);
    const last = p.data.messages[p.data.messages.length - 1];
    assert.ok(last && last.conclusion.length > 4, '应能基于示例记录回答');
    assert.deepStrictEqual(storageMod.get('records', []), [], '问答后仍不写用户记录');
  });

  console.log('\n== 2. pages/mine 账号 / 同步 / 资料 / 清空 / 退出 ==');
  await freshAll();
  seed.resetApp();
  await account.login(); // 模拟用户已在登录页登录（新流程：无 token 由登录页处理，不再自动注册）
  await setLocal({
    plots: [plotOf('plot_u1', '我的东园'), plotOf('plot_u2', '我的南园'), plotOf('plot_u3', '我的西园')],
    records: [recordOf('rec_u1', 'plot_u1', '我的东园'), recordOf('rec_u2', 'plot_u1', '我的东园'), recordOf('rec_u3', 'plot_u2', '我的南园'), recordOf('rec_u4', 'plot_u3', '我的西园')],
    activities: [activityOf('act_u1', 'plot_u1'), activityOf('act_u2', 'plot_u2')],
    settings: { nickname: '果农', regionKey: 'yantai', varietyKey: 'fuji', activePlotId: 'plot_u1' },
  });
  await account.syncNow(); // 登录后先把本机数据推到 mock 个人库，模拟真实同步
  const minePage = instantiate('mine');
  await check('onShow：恢复登录态（dev）→ 徽标/同步时间/用户名/位置/服务器/统计/订阅/字号就绪', async () => {
    minePage.onShow();
    await wait(260);
    assert.strictEqual(minePage.data.stats.length, 3);
    assert.strictEqual(minePage.data.stats[0].value, 4, '识别次数 4');
    assert.strictEqual(minePage.data.stats[1].value, 3, '地块数 3');
    assert.strictEqual(minePage.data.stats[2].value, 2, '农事记录数 2');
    assert.strictEqual(minePage.data.subscribeItems.length, 3);
    assert.strictEqual(minePage.data.voiceItems.length, 3);
    assert.strictEqual(minePage.data.fontOptions.length, 3);
    assert.strictEqual(minePage.data.user.nickname, '果农', '默认昵称应为「果农」');
    assert.strictEqual(minePage.data.user.avatar, '/images/logo.png', '无头像时 logo 兜底');
    assert.strictEqual(minePage.data.nicknameEditing, false);
    assert.ok(minePage.data.user.regionName.length > 0);
    // 账号：自动登录为 dev 账号并已同步
    const acct = minePage.data.account;
    assert.strictEqual(acct.loggedIn, true, '应自动登录');
    assert.strictEqual(acct.mode, 'dev');
    assert.strictEqual(acct.badgeText, '开发者模式 · 已同步', '徽标不符：' + acct.badgeText);
    assert.strictEqual(acct.showLoginBtn, false);
    assert.strictEqual(acct.showSyncBtn, true);
    assert.ok(/^已同步 /.test(acct.syncText), '应显示已同步时间：' + acct.syncText);
    assert.strictEqual(acct.syncing, false);
    // 用户名：未绑定显示「未设置用户名」
    assert.strictEqual(acct.usernameText, '未设置用户名', '未绑定用户名应提示未设置');
    assert.strictEqual(acct.hasUsername, false);
    assert.strictEqual(acct.loginBtnText, '登录 / 注册');
    // 位置：不再把参考产区当定位；未设置统一地点 → 提示点击设置
    assert.strictEqual(minePage.data.locationText, '尚未设置位置 · 点击设置', '无位置应提示设置：' + minePage.data.locationText);
    assert.strictEqual(minePage.data.locationSource, 'none');
    // 服务器：进入页面强制健康检查 → 已连接 + 当前地址
    assert.strictEqual(minePage.data.server.state, 'online', '健康检查应已执行：' + JSON.stringify(minePage.data.server));
    assert.strictEqual(minePage.data.server.stateText, '服务器已连接');
    assert.strictEqual(minePage.data.server.baseUrl, BASE);
    assert.ok(minePage.data.server.detail.indexOf('健康检查通过') > -1, '应显示健康检查结果：' + minePage.data.server.detail);
    // 新用户：本机非示例数据已推到个人库
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.ok(u, '服务端应建立 dev 账号');
    assert.strictEqual(u.data.plots.length, 3);
    assert.strictEqual(u.data.records.length, 4);
    assert.strictEqual(u.data.activities.length, 2);
    assert.strictEqual(u.nickname, '果农');
    assert.ok(storageMod.get('auth', {}).token, '应保存登录 token');
  });
  await check('开启订阅（无模板 ID 模拟成功）', async () => {
    const item = minePage.data.subscribeItems.filter((i) => i.key === 'price')[0];
    assert.strictEqual(item.value, false);
    minePage.onToggleSubscribe({ currentTarget: { dataset: { key: 'price' } }, detail: { value: true } });
    await wait(60);
    const after = minePage.data.subscribeItems.filter((i) => i.key === 'price')[0];
    assert.strictEqual(after.value, true, '模拟成功应保持开启');
    assert.ok(log.toast.join('|').indexOf('已开启') > -1);
  });
  await check('关闭订阅立即生效', async () => {
    minePage.onToggleSubscribe({ currentTarget: { dataset: { key: 'price' } }, detail: { value: false } });
    const after = minePage.data.subscribeItems.filter((i) => i.key === 'price')[0];
    assert.strictEqual(after.value, false);
  });
  await check('推理服务状态 ping 显示在线 + 延迟', async () => {
    minePage.onAction({ currentTarget: { dataset: { action: 'health' } } });
    await wait(80);
    assert.strictEqual(minePage.data.health.state, 'online');
    assert.ok(/ms/.test(minePage.data.health.latencyText), '应有延迟显示：' + minePage.data.health.latencyText);
  });
  await check('功能列表跳转海报 / 数据来源', () => {
    minePage.onAction({ currentTarget: { dataset: { action: 'poster' } } });
    minePage.onAction({ currentTarget: { dataset: { action: 'sources' } } });
    assert.deepStrictEqual(log.nav.slice(-2), ['/pages/poster/index', '/pages/sources/index']);
  });
  await check('关于弹窗 / 分享配置（保留）', () => {
    const modalBefore = log.modal;
    minePage.onAction({ currentTarget: { dataset: { action: 'about' } } });
    assert.ok(log.modal > modalBefore);
    const share = minePage.onShareAppMessage();
    assert.ok(share.title.indexOf('果识') > -1);
    assert.strictEqual(share.path, '/pages/home/index');
  });

  console.log('\n== 2b. pages/mine 资料编辑（头像 + 昵称） ==');
  await check('静态：资料弹层控件与事件齐全（chooseAvatar / type=nickname / maxlength 12 / 防穿透）', () => {
    const wxml = fs.readFileSync(path.join(MP, 'pages/mine/index.wxml'), 'utf8');
    const js = fs.readFileSync(path.join(MP, 'pages/mine/index.js'), 'utf8');
    assert.ok(wxml.indexOf('bindtap="onEditNickname"') > -1, '缺少点击昵称/头像打开弹层');
    assert.ok(wxml.indexOf('catchtap="onEditNickname"') > -1, '缺少「编辑」按钮事件');
    assert.ok(wxml.indexOf('open-type="chooseAvatar"') > -1, '缺少头像选择按钮 open-type=chooseAvatar');
    assert.ok(wxml.indexOf('bindchooseavatar="onChooseAvatar"') > -1, '缺少 bindchooseavatar');
    assert.ok(wxml.indexOf('type="nickname"') > -1, '昵称输入应为 type=nickname');
    assert.ok(wxml.indexOf('catchtouchmove="onNicknameMaskMove"') > -1, '遮罩缺少 catchtouchmove 阻止穿透');
    assert.ok(wxml.indexOf('class="nick-mask"') > -1 && wxml.indexOf('catchtap="noop"') > -1, '弹层结构不完整');
    assert.ok(wxml.indexOf('placeholder="请输入昵称，最多 12 个字"') > -1, 'placeholder 文案不符');
    assert.ok(/maxlength="\{\{nicknameMax\}\}"/.test(wxml), '输入框未绑定 maxlength=12');
    assert.ok(wxml.indexOf('bindinput="onNicknameInput"') > -1);
    assert.ok(wxml.indexOf('bindtap="onCancelNickname"') > -1);
    assert.ok(wxml.indexOf('bindtap="onSaveNickname"') > -1);
    assert.ok(wxml.indexOf('登录 / 注册') > -1, '缺少登录按钮');
    assert.ok(wxml.indexOf('微信登录 / 注册') === -1, '旧登录按钮文案应移除');
    assert.ok(wxml.indexOf('退出登录') > -1, '缺少退出登录入口');
    // 用户名展示与去绑定入口
    assert.ok(wxml.indexOf('onGoBind') > -1 && wxml.indexOf('account.usernameText') > -1, '缺少用户名行/去设置入口');
    assert.ok(js.indexOf('未设置用户名') > -1, 'JS 应包含「未设置用户名」');
    // 位置行（点击跳位置页）+ 服务器诊断/设置入口
    assert.ok(wxml.indexOf('onLocationTap') > -1 && wxml.indexOf('locationText') > -1, '缺少位置行');
    assert.ok(
      wxml.indexOf('服务器连接') > -1 &&
        wxml.indexOf('onSetServer') > -1 &&
        wxml.indexOf('onCheckServer') > -1 &&
        wxml.indexOf('onResetServer') > -1 &&
        wxml.indexOf('设置服务器地址') > -1,
      '缺少服务器诊断与设置入口'
    );
    [
      'onEditNickname',
      'onChooseAvatar',
      'onNicknameInput',
      'onSaveNickname',
      'onCancelNickname',
      'onNicknameMaskMove',
      'noop',
      'onLoginTap',
      'onSyncTap',
      'onLogoutTap',
      'onGoBind',
      'onLocationTap',
      'onCheckServer',
      'onSetServer',
      'onResetServer',
      'applyLocation',
      'checkServer',
      'validateServerInput',
      'saveServerAddress',
    ].forEach((fn) => {
      assert.ok(new RegExp('(?:^|[^\\w$])' + fn + '\\s*\\(').test(js), '缺少处理函数 ' + fn);
    });
    // 旧默认昵称不应再出现
    const all = wxml + js + fs.readFileSync(path.join(MP, 'pages/mine/index.wxss'), 'utf8');
    assert.ok(all.indexOf('栖霞果农') === -1, '「我的」页仍残留旧默认昵称「栖霞果农」');
  });
  await check('打开编辑层回填昵称与头像；选择头像即时预览；取消不改', () => {
    const before = storageMod.get('settings', {}).nickname;
    minePage.onEditNickname();
    assert.strictEqual(minePage.data.nicknameEditing, true, '应打开编辑层');
    assert.strictEqual(minePage.data.nicknameDraft, '果农', '编辑层应回填当前昵称');
    assert.strictEqual(minePage.data.profileAvatarPreview, '/images/logo.png');
    minePage.onChooseAvatar({ detail: { avatarUrl: 'wxfile://tmp/avatar_rt.jpg' } });
    assert.strictEqual(minePage.data.profileAvatarPath, 'wxfile://tmp/avatar_rt.jpg');
    assert.strictEqual(minePage.data.profileAvatarPreview, 'wxfile://tmp/avatar_rt.jpg');
    minePage.onNicknameInput({ detail: { value: '老李果园' } });
    assert.strictEqual(minePage.data.nicknameDraft, '老李果园');
    assert.strictEqual(minePage.data.nicknameCount, 4);
    minePage.onCancelNickname();
    assert.strictEqual(minePage.data.nicknameEditing, false, '取消应关闭编辑层');
    assert.strictEqual(minePage.data.nicknameDraft, '');
    assert.strictEqual(minePage.data.profileAvatarPath, '');
    assert.strictEqual(minePage.data.user.nickname, '果农', '取消不应改显示昵称');
    assert.strictEqual(storageMod.get('settings', {}).nickname, before, '取消不应写存储');
  });
  await check('保存昵称：trim → 即时更新 → 写 settings 并同步服务端 → toast「资料已更新」', async () => {
    const toastBefore = log.toast.length;
    minePage.onEditNickname();
    minePage.onNicknameInput({ detail: { value: '  老李果园  ' } });
    minePage.onSaveNickname();
    assert.strictEqual(minePage.data.nicknameEditing, false, '保存后应关闭编辑层');
    assert.strictEqual(minePage.data.user.nickname, '老李果园', '保存后应立即更新显示（trim 后）');
    await wait(120);
    assert.strictEqual(storageMod.get('settings', {}).nickname, '老李果园', '应写入 settings.nickname');
    assert.ok(log.toast.slice(toastBefore).indexOf('资料已更新') > -1, '应 toast「资料已更新」');
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.strictEqual(u.nickname, '老李果园', '昵称应同步到服务端 profile');
    assert.ok(storageMod.get('settings', {}).regionKey, '保存昵称不应丢失 settings 其他字段');
  });
  await check('保存头像：chooseAvatar 临时路径 → 上传 /api/auth/avatar → 显示服务端地址', async () => {
    const uploadsBefore = authSrv.avatarUploads;
    minePage.onEditNickname();
    minePage.onChooseAvatar({ detail: { avatarUrl: 'wxfile://tmp/avatar_rt.jpg' } });
    minePage.onNicknameInput({ detail: { value: '老李果园' } });
    minePage.onSaveNickname();
    await wait(160);
    assert.strictEqual(authSrv.avatarUploads, uploadsBefore + 1, '应调用一次头像上传');
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.ok(/^\/api\/avatar\/\d+\?v=/.test(u.avatar), '服务端应保存头像路径：' + u.avatar);
    assert.strictEqual(storageMod.get('settings', {}).avatar, u.avatar, 'settings.avatar 应为服务端路径');
    assert.strictEqual(minePage.data.user.avatar, BASE + u.avatar, '用户卡应显示 API.baseUrl + avatar');
    assert.ok(log.toast.join('|').indexOf('资料已更新') > -1);
  });
  await check('资料持久化：重新进入「我的」显示自定义昵称与头像', async () => {
    const p = instantiate('mine');
    p.onShow();
    await wait(80);
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.strictEqual(p.data.user.nickname, '老李果园');
    assert.strictEqual(p.data.user.avatar, BASE + u.avatar);
  });
  await check('空白昵称保存回退「果农」并同步', async () => {
    minePage.onEditNickname();
    minePage.onNicknameInput({ detail: { value: '   ' } });
    minePage.onSaveNickname();
    assert.strictEqual(minePage.data.user.nickname, '果农', '空白应回退「果农」');
    await wait(120);
    assert.strictEqual(storageMod.get('settings', {}).nickname, '果农');
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.strictEqual(u.nickname, '果农', '回退后的昵称也应同步');
  });
  await check('超长昵称：输入与保存均按字符截断为 12 个，中英文一致', async () => {
    minePage.onEditNickname();
    minePage.onNicknameInput({ detail: { value: '一二三四五六七八九十甲乙丙丁' } });
    assert.strictEqual(minePage.data.nicknameDraft, '一二三四五六七八九十甲乙', '中文应截断到 12 字');
    assert.strictEqual(minePage.data.nicknameCount, 12);
    minePage.onNicknameInput({ detail: { value: 'ABCDEFGHIJKLMNOP' } });
    assert.strictEqual(minePage.data.nicknameDraft, 'ABCDEFGHIJKL', '英文应截断到 12 字符');
    // 绕过输入事件直接塞入超长草稿，保存时仍兜底截断
    minePage.setData({ nicknameDraft: '一二三四五六七八九十甲乙丙丁戊' });
    minePage.onSaveNickname();
    assert.strictEqual(minePage.data.user.nickname, '一二三四五六七八九十甲乙');
    await wait(120);
    assert.strictEqual(Array.from(storageMod.get('settings', {}).nickname).length, 12);
  });
  await check('type=nickname 选择微信昵称（blur 回填）生效', () => {
    minePage.onEditNickname();
    minePage.onNicknameBlur({ detail: { value: '微信昵称用户' } });
    assert.strictEqual(minePage.data.nicknameDraft, '微信昵称用户');
    minePage.onCancelNickname();
    assert.strictEqual(minePage.data.user.nickname, '一二三四五六七八九十甲乙');
  });
  await check('切换字号 / 语音开关 / 区域不会重置昵称', async () => {
    minePage.onEditNickname();
    minePage.onNicknameInput({ detail: { value: '张大叔' } });
    minePage.onSaveNickname();
    await wait(100);
    assert.strictEqual(minePage.data.user.nickname, '张大叔');

    // 字号切换
    const fontBefore = storageMod.get('settings', {}).fontScale;
    minePage.onPickFontScale({ currentTarget: { dataset: { key: 'large' } } });
    assert.strictEqual(minePage.data.user.nickname, '张大叔', '切字号后昵称不应被重置');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '张大叔');
    minePage.onPickFontScale({ currentTarget: { dataset: { key: fontBefore || 'normal' } } });

    // 语音开关
    const voiceSvc = require(path.join(MP, 'services/voice.js'));
    const voiceBefore = voiceSvc.getConfig();
    const voiceKey = (minePage.data.voiceItems[0] && minePage.data.voiceItems[0].key) || 'detect';
    minePage.onToggleVoice({ currentTarget: { dataset: { key: voiceKey } }, detail: { value: true } });
    assert.strictEqual(minePage.data.user.nickname, '张大叔', '切语音开关后昵称不应被重置');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '张大叔');
    minePage.onToggleVoice({ currentTarget: { dataset: { key: voiceKey } }, detail: { value: !!voiceBefore[voiceKey] } });
    assert.strictEqual(minePage.data.user.nickname, '张大叔');

    // 区域切换（首页/设置改 regionKey 后 my 页刷新）
    const settings = storageMod.get('settings', {});
    const regionBefore = settings.regionKey;
    const varietyBefore = settings.varietyKey;
    storageMod.set('settings', Object.assign({}, settings, { regionKey: 'luochuan', varietyKey: 'gala' }));
    minePage.refresh();
    assert.strictEqual(minePage.data.user.nickname, '张大叔', '切区域后昵称不应被重置');
    assert.ok(minePage.data.user.regionName.indexOf('洛川') > -1, '区域应更新为洛川');
    const restored = storageMod.get('settings', {});
    restored.regionKey = regionBefore;
    restored.varietyKey = varietyBefore;
    storageMod.set('settings', restored);
    minePage.refresh();
    assert.strictEqual(minePage.data.user.nickname, '张大叔');
  });
  await check('切走页面（onHide）收起编辑层且不改资料', () => {
    minePage.onEditNickname();
    minePage.onNicknameInput({ detail: { value: '未保存内容' } });
    assert.strictEqual(minePage.data.nicknameEditing, true);
    minePage.onHide();
    assert.strictEqual(minePage.data.nicknameEditing, false, 'onHide 应收起编辑层');
    assert.strictEqual(minePage.data.user.nickname, '张大叔', 'onHide 不应改昵称');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '张大叔');
  });
  await check('清空本机数据：保留登录态/字号/语音/服务器地址，个人库同步为空，示例只读保留', async () => {
    // 让设备偏好有值：字号大 + 语音开关 + 服务器地址
    minePage.onPickFontScale({ currentTarget: { dataset: { key: 'large' } } });
    const voiceSvc = require(path.join(MP, 'services/voice.js'));
    voiceSvc.setEnabled('price', true);
    storageMod.set('settings', Object.assign({}, storageMod.get('settings', {}), { apiBaseOverride: 'http://192.168.5.5:8787' }));
    minePage.refresh();
    const clientIdBefore = storageMod.get('authClientId', '');
    const authBefore = storageMod.get('auth', {});
    const tokenBefore = authBefore.token;
    log.toast.length = 0;
    const modalBefore = log.modal;
    minePage.onAction({ currentTarget: { dataset: { action: 'clear' } } });
    assert.ok(log.modal > modalBefore, '清空本机数据应二次确认');
    await wait(180);
    assert.deepStrictEqual(storageMod.get('plots', []), [], '本机地块应清空');
    assert.deepStrictEqual(storageMod.get('records', []), [], '本机记录应清空');
    assert.deepStrictEqual(storageMod.get('activities', []), [], '本机农事应清空');
    assert.strictEqual(minePage.data.stats[0].value, 0, '统计应回到 0');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '张大叔', '账号资料（昵称）属于账号，清空数据后保留');
    const clearUser = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.ok(clearUser.avatar, '账号头像仍在个人资料中');
    assert.strictEqual(storageMod.get('settings', {}).avatar, clearUser.avatar, '头像资料保留');
    assert.strictEqual(storageMod.get('settings', {}).fontScale, 'large', '字号设备偏好应保留');
    assert.strictEqual(voiceSvc.getConfig().price, true, '语音开关设备偏好应保留');
    assert.strictEqual(String(storageMod.get('settings', {}).apiBaseOverride || ''), 'http://192.168.5.5:8787', '服务器地址应保留');
    const authAfter = storageMod.get('auth', {});
    assert.ok(authAfter && authAfter.token, '清空数据不应退出登录');
    assert.strictEqual(storageMod.get('authClientId', ''), clientIdBefore, 'clientId 应保留');
    assert.strictEqual(minePage.data.account.loggedIn, true, '仍为登录态');
    assert.strictEqual(minePage.data.account.badgeText, '开发者模式 · 已同步');
    assert.strictEqual(minePage.data.user.nickname, '张大叔', '账号昵称保留');
    assert.strictEqual(minePage.data.user.avatar, apiSvc.baseUrl() + clearUser.avatar, '账号头像保留');
    // 云端个人库为空
    const u = authSrv.userByClientId(clientIdBefore);
    assert.strictEqual(u.data.plots.length, 0, '云端地块应同步为空');
    assert.strictEqual(u.data.records.length, 0);
    assert.strictEqual(u.data.activities.length, 0);
    assert.ok(log.toast.join('|').indexOf('已清空本机数据并同步') > -1, '应提示已清空并同步：' + log.toast.join('|'));
    // 示例只读保留
    assert.strictEqual(seed.buildDemo().records.length, 4, '示例记录只读保留');
    assert.strictEqual(seed.buildDemo().plots.length, 3);
    // 字号恢复默认 + 清掉测试用的服务器地址（避免影响后续页面渲染与请求地址）
    minePage.onPickFontScale({ currentTarget: { dataset: { key: 'normal' } } });
    voiceSvc.setEnabled('price', false);
    const cleanSettings = storageMod.get('settings', {});
    delete cleanSettings.apiBaseOverride;
    storageMod.set('settings', cleanSettings);
    void tokenBefore;
  });
  await check('退出登录（二次确认）：清本机、保留 dev clientId、保留示例/字号/服务器地址；跳登录页且不自动重登', async () => {
    await setLocal({ settings: Object.assign({}, storageMod.get('settings', {}), { fontScale: 'large', apiBaseOverride: 'http://192.168.1.88:8787' }) });
    log.toast.length = 0;
    log.reLaunch.length = 0;
    const loginCallsBeforeLogout = authSrv.loginCalls;
    minePage.onLogoutTap();
    await wait(170);
    assert.ok(authSrv.logoutCalls >= 1, '应通知服务端 logout');
    assert.deepStrictEqual(log.reLaunch, ['/pages/login/index'], '退出后应 wx.reLaunch 登录页');
    assert.strictEqual(authSrv.loginCalls, loginCallsBeforeLogout, '退出后不应自动重登');
    assert.ok(!storageMod.get('auth', null), '应清除 auth');
    assert.ok(storageMod.get('authClientId', ''), 'dev 模式退出应保留 clientId（否则原个人库会变成新账号）');
    assert.deepStrictEqual(storageMod.get('plots', []), []);
    assert.strictEqual(minePage.data.account.loggedIn, false);
    assert.strictEqual(minePage.data.account.badgeText, '未登录');
    assert.strictEqual(minePage.data.account.showLoginBtn, true);
    assert.strictEqual(minePage.data.account.showSyncBtn, false);
    assert.strictEqual(minePage.data.user.nickname, '果农');
    assert.strictEqual(storageMod.get('settings', {}).fontScale, 'large', '字号设备偏好保留');
    assert.strictEqual(storageMod.get('settings', {}).apiBaseOverride, 'http://192.168.1.88:8787', '服务器地址保留');
    assert.ok(log.toast.join('|').indexOf('已退出登录') > -1);
    // 恢复默认服务器地址（验证「恢复默认」入口，并让后续用例使用默认地址）
    log.toast.length = 0;
    minePage.onResetServer();
    await wait(80);
    assert.strictEqual(String(storageMod.get('settings', {}).apiBaseOverride || ''), '', '恢复默认应清空 apiBaseOverride');
    assert.ok(log.toast.join('|').indexOf('已恢复默认地址并重新检测') > -1, log.toast.join('|'));
    assert.strictEqual(apiSvc.baseUrl(), BASE, '恢复默认后 api.baseUrl 应为默认地址');
    // 再次登录：新流程在登录页完成（account.login）；mine onShow 恢复并拉取个人库
    log.toast.length = 0;
    const relogin = await account.login();
    assert.ok(relogin && relogin.ok, '应可在登录页重新登录');
    minePage.onShow();
    await wait(220);
    assert.strictEqual(minePage.data.account.loggedIn, true);
    assert.strictEqual(minePage.data.account.badgeText, '开发者模式 · 已同步');
    assert.strictEqual(minePage.data.stats[0].value, 0, '新账号为空数据');
    assert.ok(storageMod.get('authClientId', ''), '应生成新的 clientId');
  });
  await check('离线模式：徽标「离线模式 · 仅本机」+ 登录按钮；恢复网络点击登录可重连', async () => {
    await freshAll();
    seed.resetApp();
    await setLocal({ plots: [plotOf('plot_off1', '离线前的果园')], settings: { nickname: '离线果农', regionKey: 'yantai' } });
    authSrv.down = true;
    const p = instantiate('mine');
    p.onShow();
    await wait(180);
    assert.strictEqual(p.data.account.loggedIn, false);
    assert.strictEqual(p.data.server.state, 'online', '账号服务器离线但健康检查可达时应显示已连接');
    assert.ok(p.data.server.baseUrl.length > 0);
    // 新流程：无 token 且未登录时进入登录页，mine 显示未登录（离线降级由 account 单测覆盖）
    assert.strictEqual(p.data.account.badgeText, '未登录');
    assert.strictEqual(p.data.account.showLoginBtn, true, '未登录应显示登录按钮');
    assert.deepStrictEqual(storageMod.get('plots', []).map((x) => x.id), ['plot_off1'], '离线保留本机数据');
    // 新流程：离线时登录按钮跳登录页；直接调用 account.login() 模拟登录页流程
    log.toast.length = 0;
    const failRes = await account.login();
    assert.strictEqual(failRes.ok, false, '离线时登录应失败');
    p.onShow();
    await wait(120);
    assert.strictEqual(p.data.account.loggedIn, false);
    // 恢复网络 → 在登录页登录成功（本机数据保留并上传）
    authSrv.down = false;
    log.toast.length = 0;
    const okRes = await account.login();
    assert.ok(okRes && okRes.ok, '恢复后登录应成功');
    p.onShow();
    await wait(240);
    assert.strictEqual(p.data.account.loggedIn, true);
    assert.strictEqual(p.data.account.offline, false);
    assert.strictEqual(p.data.account.badgeText, '开发者模式 · 已同步');
    assert.strictEqual(p.data.user.nickname, '离线果农', '新用户昵称应保留');
    assert.deepStrictEqual(storageMod.get('plots', []).map((x) => x.id), ['plot_off1'], '本机地块应保留并上传');
    const u = authSrv.userByClientId(storageMod.get('authClientId', ''));
    assert.ok(u && u.data.plots.length === 1, '登录后应推送本机数据');
    // 点击同步
    log.toast.length = 0;
    p.onSyncTap();
    await wait(100);
    assert.ok(log.toast.join('|').indexOf('已同步') > -1, '手动同步应提示已同步：' + log.toast.join('|'));
  });

  console.log('\n== 2c. pages/mine 位置显示 5 种 source / 跳位置页 / 服务器诊断与地址设置 ==');
  await freshAll();
  seed.resetApp();
  await setLocal({
    plots: [plotOf('plot_loc1', '我的东园')],
    settings: { nickname: '位置果农', regionKey: 'yantai', activePlotId: 'plot_loc1' },
  });
  await account.login();
  const locSvc = require(path.join(MP, 'services/location.js'));
  const locPage = instantiate('mine');
  await check('位置显示规则：none→尚未设置；region/reference→参考位置；gps→我的位置(地址/城市优先)；manual→自定义位置；plot→当前地块；点击跳位置页', async () => {
    locPage.onShow();
    await wait(170);
    const origGet = locSvc.getCurrent;
    const setLoc = (loc) => {
      locSvc.getCurrent = () => loc;
      locPage.applyLocation();
    };
    try {
      setLoc(null);
      assert.strictEqual(locPage.data.locationText, '尚未设置位置 · 点击设置', '空位置应提示设置');
      assert.strictEqual(locPage.data.locationSource, 'none');
      setLoc({ source: 'none', regionName: '尚未选择位置' });
      assert.strictEqual(locPage.data.locationText, '尚未设置位置 · 点击设置');
      setLoc({ source: 'region', regionName: '山西 · 临汾吉县' });
      assert.strictEqual(locPage.data.locationText, '参考位置：山西 · 临汾吉县', '区域来源必须标注「参考位置」');
      assert.strictEqual(locPage.data.locationSource, 'region');
      setLoc({ source: 'reference', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '参考位置：山东 · 烟台栖霞');
      setLoc({ source: 'gps', address: '山东省烟台市栖霞市庄园街道', city: '烟台市', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '我的位置：山东省烟台市栖霞市庄园街道', 'gps 优先真实地址');
      assert.strictEqual(locPage.data.locationSource, 'gps');
      setLoc({ source: 'gps', city: '烟台市', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '我的位置：烟台市', '无地址时用城市');
      setLoc({ source: 'manual', address: '我的果园（村口）', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '自定义位置：我的果园（村口）');
      assert.strictEqual(locPage.data.locationSource, 'manual');
      setLoc({ source: 'plot', address: '栖霞市某村', city: '烟台市', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '当前地块：栖霞市某村');
      assert.strictEqual(locPage.data.locationSource, 'plot');
      setLoc({ source: 'plot', regionName: '山东 · 烟台栖霞' });
      assert.strictEqual(locPage.data.locationText, '当前地块：山东 · 烟台栖霞');
      setLoc({ source: 'weird-source', address: '不应显示' });
      assert.strictEqual(locPage.data.locationText, '尚未设置位置 · 点击设置', '未知来源不得冒充定位');
    } finally {
      locSvc.getCurrent = origGet;
      locPage.applyLocation();
    }
  });
  await check('位置真实链路：统一位置存储 gps/manual/plot；无位置→尚未设置；不再用 settings.regionKey 冒充定位', async () => {
    // 无统一地点 → 未设置（即使 settings.regionKey 有参考产区）
    storageMod.remove('location');
    locPage.applyLocation();
    assert.strictEqual(locPage.data.locationText, '尚未设置位置 · 点击设置', '有 regionKey 也不能当定位：' + locPage.data.locationText);
    assert.strictEqual(locPage.data.locationSource, 'none');
    // gps → 我的位置
    storageMod.set('location', {
      source: 'gps',
      lat: 37.3,
      lon: 121.2,
      address: '山东省烟台市栖霞市庄园街道',
      city: '烟台市',
      regionName: '山东 · 烟台栖霞',
    });
    locPage.applyLocation();
    assert.ok(locPage.data.locationText.indexOf('我的位置：') === 0, 'gps 应显示我的位置：' + locPage.data.locationText);
    assert.ok(locPage.data.locationText.indexOf('山东省烟台市栖霞市庄园街道') > -1, '应优先真实地址：' + locPage.data.locationText);
    assert.strictEqual(locPage.data.locationSource, 'gps');
    // manual → 自定义位置
    storageMod.set('location', {
      source: 'manual',
      lat: 37.31,
      lon: 121.21,
      address: '我的果园（村口）',
      city: '烟台市',
      regionName: '山东 · 烟台栖霞',
    });
    locPage.applyLocation();
    assert.strictEqual(locPage.data.locationText, '自定义位置：我的果园（村口）');
    assert.strictEqual(locPage.data.locationSource, 'manual');
    // 无统一地点但活动地块带坐标 → 当前地块
    storageMod.remove('location');
    await setLocal({
      plots: [
        Object.assign(plotOf('plot_loc2', '带坐标的东园'), {
          lat: 37.32,
          lon: 121.22,
          address: '栖霞市庄园街道东园',
          city: '烟台市',
        }),
      ],
      settings: Object.assign({}, storageMod.get('settings', {}), { activePlotId: 'plot_loc2', regionKey: 'yantai' }),
    });
    locPage.applyLocation();
    assert.strictEqual(locPage.data.locationText, '当前地块：栖霞市庄园街道东园');
    assert.strictEqual(locPage.data.locationSource, 'plot');
    // 点击整行跳位置页
    log.nav.length = 0;
    locPage.onLocationTap();
    assert.deepStrictEqual(log.nav, ['/pages/location/index'], '点击位置行应跳转位置页 /pages/location/index');
  });
  await check('服务器状态：进入页面 getHealth(true) → 已连接；失败显示原因 + 4 条排查 + 重试恢复', async () => {
    locPage.onShow();
    await wait(170);
    assert.strictEqual(locPage.data.server.state, 'online', '健康检查通过应显示已连接：' + JSON.stringify(locPage.data.server));
    assert.strictEqual(locPage.data.server.stateText, '服务器已连接');
    assert.strictEqual(locPage.data.server.baseUrl, BASE);
    assert.ok(locPage.data.server.detail.indexOf('健康检查通过') > -1, locPage.data.server.detail);
    authSrv.healthDown = true;
    log.toast.length = 0;
    locPage.onCheckServer();
    await wait(120);
    assert.strictEqual(locPage.data.server.state, 'offline');
    assert.strictEqual(locPage.data.server.stateText, '无法连接服务器');
    assert.ok(locPage.data.server.detail.indexOf('无法连接服务器：') > -1, '应显示失败原因：' + locPage.data.server.detail);
    assert.strictEqual(locPage.data.server.tips.length, 4, '应给出 4 条排查建议');
    const tips = locPage.data.server.tips.join('');
    assert.ok(tips.indexOf('start.cmd') > -1, '排查应提示启动后端：' + tips);
    assert.ok(tips.indexOf('WiFi') > -1, '排查应提示同 WiFi');
    assert.ok(tips.indexOf('8788') > -1, '排查应提示放行 8788');
    assert.ok(log.toast.join('|').indexOf('无法连接服务器') > -1, '手动重试失败应 toast：' + log.toast.join('|'));
    authSrv.healthDown = false;
    log.toast.length = 0;
    locPage.onCheckServer();
    await wait(120);
    assert.strictEqual(locPage.data.server.state, 'online');
    assert.ok(log.toast.join('|').indexOf('服务器已连接') > -1, log.toast.join('|'));
  });
  await check('设置服务器地址：可编辑弹窗 → 校验 http(s) / 去尾斜杠 → 写 settings.apiBaseOverride → 重新检测；可恢复默认', async () => {
    const fontBefore = storageMod.get('settings', {}).fontScale;
    log.toast.length = 0;
    log.modalEditable.length = 0;
    log.modalInput = 'ftp://192.168.1.77:8787';
    locPage.onSetServer();
    await wait(70);
    assert.deepStrictEqual(log.modalEditable, [true], '设置服务器地址应使用可编辑弹窗');
    assert.ok(log.toast.join('|').indexOf('http:// 或 https://') > -1, '非法协议应提示：' + log.toast.join('|'));
    assert.strictEqual(String(storageMod.get('settings', {}).apiBaseOverride || ''), '', '非法地址不应保存');
    log.toast.length = 0;
    log.modalInput = 'http://';
    locPage.onSetServer();
    await wait(70);
    assert.strictEqual(String(storageMod.get('settings', {}).apiBaseOverride || ''), '', '非法地址不应保存');
    assert.ok(log.toast.join('|').indexOf('地址格式不正确') > -1, log.toast.join('|'));
    // 合法地址（带尾斜杠 → 去掉）
    log.toast.length = 0;
    log.modalInput = 'http://192.168.1.77:8787/';
    locPage.onSetServer();
    await wait(160);
    assert.strictEqual(storageMod.get('settings', {}).apiBaseOverride, 'http://192.168.1.77:8787', '应保存去尾斜杠的地址');
    assert.strictEqual(storageMod.get('settings', {}).fontScale, fontBefore, '应保留其它 settings 字段');
    assert.strictEqual(locPage.data.server.baseUrl, 'http://192.168.1.77:8787', '应刷新显示当前地址');
    assert.strictEqual(locPage.data.server.canReset, true, '应显示恢复默认');
    assert.ok(log.toast.join('|').indexOf('已保存并重新检测') > -1, '应提示已保存并重新检测：' + log.toast.join('|'));
    assert.strictEqual(apiSvc.baseUrl(), 'http://192.168.1.77:8787', 'api.baseUrl 应使用覆盖地址');
    // 恢复默认
    log.toast.length = 0;
    locPage.onResetServer();
    await wait(160);
    assert.strictEqual(String(storageMod.get('settings', {}).apiBaseOverride || ''), '', '恢复默认应清空覆盖');
    assert.strictEqual(apiSvc.baseUrl(), BASE);
    assert.strictEqual(locPage.data.server.baseUrl, BASE);
    assert.strictEqual(locPage.data.server.canReset, false);
    assert.ok(log.toast.join('|').indexOf('已恢复默认地址并重新检测') > -1, log.toast.join('|'));
    log.modalInput = '';
  });
  await check('用户名行：绑定后显示用户名与「修改」，点击跳登录页；未绑定时「去设置」跳登录页', async () => {
    assert.strictEqual(locPage.data.account.usernameText, '未设置用户名');
    log.nav.length = 0;
    locPage.onGoBind();
    assert.deepStrictEqual(log.nav, ['/pages/login/index'], '去设置用户名应跳登录页');
    const bind = await account.bindCredentials({ username: 'laoge', password: 'secret88' });
    assert.strictEqual(bind.ok, true, '绑定应成功：' + bind.reason);
    locPage.onShow();
    await wait(160);
    assert.strictEqual(locPage.data.account.hasUsername, true);
    assert.strictEqual(locPage.data.account.usernameText, 'laoge', '应显示已绑定用户名');
    assert.strictEqual(locPage.data.account.mode, 'dev', '绑定后当前会话仍为开发者模式');
    log.nav.length = 0;
    locPage.onGoBind();
    assert.deepStrictEqual(log.nav, ['/pages/login/index'], '修改用户名应跳登录页');
  });

  console.log('\n== 2d. pages/mine 未登录 / 游客状态与登录入口 ==');
  await freshAll();
  seed.resetApp();
  await setLocal({
    plots: [plotOf('plot_guest1', '游客的果园')],
    records: [recordOf('rec_guest1', 'plot_guest1', '游客的果园')],
    settings: { nickname: '游客果农', regionKey: 'yantai', activePlotId: 'plot_guest1' },
  });
  const guestPage = instantiate('mine');
  await check('未登录：不自动注册；「未登录」+「登录 / 注册」跳登录页；服务器状态与未设置位置可见', async () => {
    guestPage.onShow();
    await wait(180);
    assert.strictEqual(authSrv.loginCalls, 0, '未登录进入 mine 不应自动登录/注册');
    assert.strictEqual(guestPage.data.account.loggedIn, false);
    assert.strictEqual(guestPage.data.account.guest, false);
    assert.strictEqual(guestPage.data.account.badgeText, '未登录');
    assert.strictEqual(guestPage.data.account.showLoginBtn, true);
    assert.strictEqual(guestPage.data.account.showSyncBtn, false);
    assert.strictEqual(guestPage.data.account.loginBtnText, '登录 / 注册');
    assert.strictEqual(guestPage.data.account.usernameText, '未设置用户名');
    assert.strictEqual(guestPage.data.stats[0].value, 1, '本机数据仍可统计');
    assert.strictEqual(guestPage.data.server.state, 'online', '未登录也应显示服务器连接状态');
    assert.strictEqual(guestPage.data.locationText, '尚未设置位置 · 点击设置', '未设置位置不应显示参考产区');
    log.nav.length = 0;
    guestPage.onLoginTap();
    assert.deepStrictEqual(log.nav, ['/pages/login/index'], '未登录按钮应跳登录页');
  });
  await check('游客：continueAsGuest 后徽标/提示为仅本机；不同步、不自动登录；点登录/同步跳登录页', async () => {
    account.continueAsGuest();
    authSrv.dataPuts = 0;
    log.nav.length = 0;
    guestPage.onShow();
    await wait(180);
    assert.strictEqual(authSrv.loginCalls, 0, '游客不应自动登录');
    assert.strictEqual(authSrv.dataPuts, 0, '游客不应上传数据');
    assert.ok(!storageMod.get('auth', null), '游客不写 token');
    assert.strictEqual(guestPage.data.account.loggedIn, false);
    assert.strictEqual(guestPage.data.account.guest, true);
    assert.strictEqual(guestPage.data.account.badgeText, '游客模式 · 仅本机');
    assert.strictEqual(guestPage.data.account.showLoginBtn, true);
    assert.ok(guestPage.data.account.syncText.indexOf('不会同步') > -1, guestPage.data.account.syncText);
    assert.ok(guestPage.data.account.hint.indexOf('游客') > -1, guestPage.data.account.hint);
    assert.strictEqual(guestPage.data.stats[0].value, 1, '游客仍可查看本机数据');
    guestPage.onLoginTap();
    assert.deepStrictEqual(log.nav, ['/pages/login/index'], '游客登录按钮应跳登录页');
    guestPage.onSyncTap();
    await wait(80);
    assert.deepStrictEqual(log.nav.slice(-1), ['/pages/login/index'], '游客点同步应引导去登录页');
    assert.strictEqual(authSrv.dataPuts, 0, '游客点同步也不应上传');
  });

  console.log('\n== 3. pages/sources ==');
  await check('页面数据齐全（模型 / 隐私 / 账号与个人数据 / 位置与高德 / 版本）', () => {
    const sourcesPage = instantiate('sources');
    const d = sourcesPage.data;
    assert.strictEqual(d.version, '1.1.0');
    assert.strictEqual(d.model.metrics[0].value, '0.974');
    assert.strictEqual(d.model.metrics[1].value, '0.781');
    assert.strictEqual(d.model.metrics[2].value, '0.783 / 0.999');
    assert.strictEqual(d.model.dataset[0].value, '1,406');
    assert.strictEqual(d.model.dataset[1].value, '1~3');
    assert.strictEqual(d.model.dataset[2].value, '3');
    assert.strictEqual(d.model.pipeline.length, 3);
    assert.ok(d.weather.plan.length >= 2);
    assert.ok(d.price.plan.length >= 2);
    assert.ok(d.algo.rules.length >= 4);
    assert.ok(d.algo.disclaimer.indexOf('专业农技指导') > -1);
    assert.ok(d.privacy.points.length >= 3);
    assert.ok(d.privacy.clearPath.indexOf('清空本机数据') > -1, '清除路径应更新为清空本机数据');
    assert.ok(d.elderly && d.elderly.voice && d.elderly.font, '应保留语音/字号说明');
    // 账号与个人数据
    assert.ok(d.account && d.account.intro && d.account.intro.indexOf('个人数据库') > -1, '缺少账号与个人数据说明');
    assert.ok(d.account.points.join('').indexOf('openid') > -1, '应说明微信 openid 身份');
    assert.ok(d.account.points.join('').indexOf('clientId') > -1, '应说明本机 clientId');
    assert.ok(d.account.points.length >= 5, '账号说明要点应完整');
    assert.ok(d.account.server.indexOf('/api/auth/data') > -1, '应说明同步接口');
    assert.ok(d.account.security.indexOf('server/.env') > -1, '应说明密钥只在后端');
    // 位置与高德
    assert.ok(d.location && d.location.intro.indexOf('地块') > -1, '缺少位置与高德说明');
    assert.ok(d.location.points.join('').indexOf('高德') > -1, '应说明高德仅接收坐标');
    assert.ok(d.location.points.join('').indexOf('坐标') > -1);
    assert.ok(d.location.wechat.indexOf('getLocation') > -1 && d.location.wechat.indexOf('chooseLocation') > -1, '应说明微信位置权限');
    assert.strictEqual(sourcesPage.onShareAppMessage().path, '/pages/sources/index');
    const wxml = fs.readFileSync(path.join(MP, 'pages/sources/index.wxml'), 'utf8');
    assert.ok(wxml.indexOf('账号与个人数据') > -1 && wxml.indexOf('位置与高德地图') > -1, 'WXML 应包含新分区');
  });

  console.log('\n== 4. pages/poster ==');
  await freshAll();
  seedDemoFixture();
  let posterPage = null;
  await check('onLoad 后离屏不可用 -> 降级页面画布并生成临时图', async () => {
    posterPage = instantiate('poster');
    await wait(300);
    assert.strictEqual(posterPage.data.mode, 'canvas', '无离屏画布应降级 canvas');
    assert.ok(posterPage.data.posterPath, '应导出临时图片路径');
    assert.ok(posterPage.data.records.length === 4);
    assert.ok(posterPage.data.selected && posterPage.data.selected.matureText.indexOf('%') > -1);
    assert.ok(posterPage.data.notice.indexOf('页面画布') > -1);
  });
  await check('保存到相册（授权通过）', async () => {
    const before = log.album.length;
    posterPage.onSave();
    await wait(80);
    assert.ok(log.album.length > before, '应调用相册保存');
    assert.ok(log.toast.join('|').indexOf('已保存到相册') > -1);
  });
  await check('切换记录重新渲染', async () => {
    const before = posterPage.data.recordIndex;
    posterPage.onTapRecord({ currentTarget: { dataset: { index: 2 } } });
    await wait(250);
    assert.notStrictEqual(posterPage.data.recordIndex, before);
    assert.ok(posterPage.data.posterPath);
  });
  await check('按 recordId 打开时选中指定记录', async () => {
    const recs = storageMod.get('records', []);
    const target = recs.filter((r) => r.id === 'rec_demo_2')[0];
    assert.ok(target, '演示记录 rec_demo_2 存在');
    const p2 = instantiate('poster', { recordId: 'rec_demo_2' });
    await wait(300);
    assert.strictEqual(p2.data.records[p2.data.recordIndex].id, 'rec_demo_2');
    assert.strictEqual(p2.data.mode, 'canvas');
  });
  await check('分享配置带 recordId', () => {
    const share = posterPage.onShareAppMessage();
    assert.ok(share.path.indexOf('/pages/poster/index?recordId=') === 0);
    assert.ok(share.title.indexOf('果识') > -1);
  });
  await check('无记录时显示空状态而不是崩溃（新用户空数据）', async () => {
    storageMod.set('records', []);
    const p3 = instantiate('poster');
    await wait(80);
    assert.strictEqual(p3.data.mode, 'none');
    assert.deepStrictEqual(p3.data.records, []);
    p3.onActionEmpty();
    assert.deepStrictEqual(log.switchTab.slice(-1), ['/pages/detect/index']);
    seedDemoFixture();
  });
  await check('相册授权被拒时引导 openSetting', async () => {
    const origSave = global.wx.saveImageToPhotosAlbum;
    const origOpen = global.wx.openSetting;
    let opened = 0;
    global.wx.saveImageToPhotosAlbum = (o) => setTimeout(() => o.fail && o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }), 0);
    global.wx.openSetting = (o) => {
      opened += 1;
      if (o.success) o.success({ authSetting: { 'scope.writePhotosAlbum': true } });
    };
    try {
      posterPage.onSave();
      await wait(100);
      assert.strictEqual(opened, 1, '应引导打开设置页，实际 ' + opened);
    } finally {
      global.wx.saveImageToPhotosAlbum = origSave;
      global.wx.openSetting = origOpen;
    }
  });
  await check('离屏画布可用时优先走 offscreen 图片预览', async () => {
    global.wx.createOffscreenCanvas = () => makeCanvas();
    try {
      const p4 = instantiate('poster');
      await wait(300);
      assert.strictEqual(p4.data.mode, 'image', '应使用离屏画布生成的图片预览');
      assert.ok(p4.data.posterPath, '应导出临时图片');
      assert.strictEqual(p4.data.notice, '', '不应显示降级提示');
    } finally {
      delete global.wx.createOffscreenCanvas;
    }
  });

  console.log('\n' + '='.repeat(56));
  console.log('运行时测试完成：PASS ' + passed + ' / FAIL ' + failed);
  console.log('='.repeat(56));
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('页面运行时测试异常中止：', e);
  process.exit(1);
});


