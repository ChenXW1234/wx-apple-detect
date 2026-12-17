// tests/account/account.test.js — account 服务单测（Node + mock wx，不访问真实网络）
// 覆盖：自动登录/新用户空数据、新用户推 profile+本机数据、老用户拉取、401 重登一次、离线降级、
//       登录错误、profile（昵称 trim/空回退/超长、头像上传成功/失败/401 重试）、push 防抖、
//       applyRemote 防循环、示例过滤、logout 清本机保留设备偏好、dev 重置 clientId、wechat 退出后恢复、
//       syncNow / 状态 / lastSyncAt / resolveAvatar。
// 运行：node tests/account/account.test.js
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const req = (rel) => require(path.join(MP, rel));

const config = req('config/index');
const storage = req('utils/storage');
const account = req('services/account');

const BASE = String(config.API.baseUrl || '').replace(/\/+$/, '');
const DEMO_PLOT_IDS = ['plot_1', 'plot_2', 'plot_3'];
const DEMO_RECORD_IDS = ['rec_demo_1', 'rec_demo_2', 'rec_demo_3', 'rec_demo_4'];

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + (e && (e.stack || e.message)));
  }
}

/* ------------------------------------------------------------------ *
 * mock 存储与 mock 后端
 * ------------------------------------------------------------------ */
const store = Object.create(null);

function clone(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch (e) {
    return v;
  }
}

const server = {
  wechatEnabled: false,
  down: false,
  loginFailReason: '',
  avatarFail: false,
  avatarNetworkFail: false,
  failNext: null,
  users: Object.create(null),
  tokens: Object.create(null),
  seq: 0,
  calls: [],
  loginCalls: 0,
  meCalls: 0,
  dataPuts: 0,
  profilePuts: 0,
  avatarUploads: 0,
  logoutCalls: 0,
  pwdLoginCalls: 0,
  registerCalls: 0,
  credentialsCalls: 0,
  reset(opts) {
    const o = opts || {};
    this.wechatEnabled = !!o.wechatEnabled;
    this.down = !!o.down;
    this.loginFailReason = '';
    this.avatarFail = false;
    this.avatarNetworkFail = false;
    this.failNext = null;
    this.users = Object.create(null);
    this.tokens = Object.create(null);
    this.seq = 0;
    this.calls = [];
    this.loginCalls = 0;
    this.meCalls = 0;
    this.dataPuts = 0;
    this.profilePuts = 0;
    this.avatarUploads = 0;
    this.logoutCalls = 0;
    this.pwdLoginCalls = 0;
    this.registerCalls = 0;
    this.credentialsCalls = 0;
  },
  addUser(key, data) {
    const d = data || {};
    const u = {
      key: key,
      id: ++this.seq,
      nickname: d.nickname || '果农',
      username: d.username || '',
      password: d.password || '',
      avatar: d.avatar || '',
      regionKey: d.regionKey || '',
      mode: d.mode || 'dev',
      data: {
        plots: clone(d.plots || []),
        records: clone(d.records || []),
        activities: clone(d.activities || []),
        settings: clone(d.settings || {}),
        voiceConfig: clone(d.voiceConfig || {}),
      },
    };
    this.users[key] = u;
    return u;
  },
  addPasswordUser(username, password, data) {
    return this.addUser('pw:' + username, Object.assign({ mode: 'password', username: username, password: password }, data || {}));
  },
  userByUsername(username) {
    const name = String(username == null ? '' : username);
    const list = Object.values(this.users);
    for (let i = 0; i < list.length; i++) {
      if (list[i].username && list[i].username === name) return list[i];
    }
    return null;
  },
  issueToken(u) {
    const token = 'tok_' + u.id + '_' + ++this.seq;
    this.tokens[token] = u.key;
    return token;
  },
  userByToken(token) {
    const key = this.tokens[token];
    return key ? this.users[key] || null : null;
  },
  userByKey(key) {
    return this.users[key] || null;
  },
  invalidateTokens() {
    this.tokens = Object.create(null);
  },
  dataCallCount() {
    return this.calls.filter((c) => c.method === 'PUT' && c.path === '/api/auth/data').length;
  },
  meCallCount() {
    return this.calls.filter((c) => c.method === 'GET' && c.path === '/api/auth/me').length;
  },
  profileCallCount() {
    return this.calls.filter((c) => c.method === 'PUT' && c.path === '/api/auth/profile').length;
  },
  avatarCallCount() {
    return this.calls.filter((c) => c.path === '/api/auth/avatar').length;
  },
};

function publicUser(u) {
  return {
    id: u.id,
    nickname: u.nickname,
    username: u.username || '',
    avatar: u.avatar,
    regionKey: u.regionKey,
    mode: u.mode,
    createdAt: '2026-12-15 10:00',
    lastLoginAt: '2026-12-15 11:00',
  };
}

function cleanNick(v) {
  const s = Array.from(String(v == null ? '' : v).trim())
    .slice(0, 12)
    .join('');
  return s || '果农';
}

function extractToken(header) {
  const h = header || {};
  const raw = h.Authorization || h.authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(String(raw));
  return m ? m[1] : '';
}

function routeRequest(method, urlPath, body, token) {
  const json = (status, data) => ({ status: status, data: data });
  if (urlPath === '/api/auth/login' && method === 'POST') {
    // 第六轮：body 含 username/password → 密码登录（不自动注册）；否则走原 code/clientId 逻辑
    if (body.username !== undefined || body.password !== undefined) {
      server.pwdLoginCalls += 1;
      if (server.loginFailReason) return json(200, { ok: false, reason: server.loginFailReason });
      const u = server.userByUsername(body.username);
      if (!u || !u.password || u.password !== String(body.password || '')) {
        return json(200, { ok: false, reason: '用户名或密码错误' });
      }
      const tk = server.issueToken(u);
      return json(200, { ok: true, token: tk, mode: 'password', isNew: false, user: publicUser(u) });
    }
    server.loginCalls += 1;
    if (server.loginFailReason) return json(200, { ok: false, reason: server.loginFailReason });
    if (server.wechatEnabled) {
      if (!body.code || body.code === 'bad_code') return json(200, { ok: false, reason: '微信登录失败：code 无效' });
      const key = 'wx:' + body.code;
      let u = server.userByKey(key);
      const isNew = !u;
      if (!u) {
        u = server.addUser(key, { mode: 'wechat' });
        if (body.nickname) u.nickname = cleanNick(body.nickname);
      }
      const tk = server.issueToken(u);
      return json(200, { ok: true, token: tk, mode: 'wechat', isNew: isNew, user: publicUser(u) });
    }
    if (!body.clientId || String(body.clientId).length < 8) return json(200, { ok: false, reason: 'clientId 无效' });
    const key = 'dev:' + body.clientId;
    let u = server.userByKey(key);
    const isNew = !u;
    if (!u) {
      u = server.addUser(key, { mode: 'dev' });
      if (body.nickname) u.nickname = cleanNick(body.nickname);
    }
    const tk = server.issueToken(u);
    return json(200, { ok: true, token: tk, mode: 'dev', isNew: isNew, user: publicUser(u) });
  }

  if (urlPath === '/api/auth/register' && method === 'POST') {
    server.registerCalls += 1;
    const username = String(body.username == null ? '' : body.username).trim();
    const password = String(body.password == null ? '' : body.password);
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return json(200, { ok: false, reason: '用户名需为 3~20 位字母、数字或下划线' });
    if (password.length < 6 || password.length > 32) return json(200, { ok: false, reason: '密码长度需为 6~32 位' });
    if (server.userByUsername(username)) return json(200, { ok: false, reason: '用户名已存在' });
    const u = server.addPasswordUser(username, password, { nickname: cleanNick(body.nickname) });
    const tk = server.issueToken(u);
    return json(200, { ok: true, token: tk, mode: 'password', isNew: true, user: publicUser(u) });
  }

  if (urlPath === '/api/auth/credentials' && method === 'POST') {
    server.credentialsCalls += 1;
    const u = server.userByToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    const username = String(body.username == null ? '' : body.username).trim();
    const password = String(body.password == null ? '' : body.password);
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return json(200, { ok: false, reason: '用户名需为 3~20 位字母、数字或下划线' });
    if (password.length < 6 || password.length > 32) return json(200, { ok: false, reason: '密码长度需为 6~32 位' });
    const owner = server.userByUsername(username);
    if (owner && owner !== u) return json(200, { ok: false, reason: '用户名已存在' });
    u.username = username;
    u.password = password;
    return json(200, { ok: true, user: publicUser(u) });
  }

  if (urlPath === '/api/auth/me' && method === 'GET') {
    server.meCalls += 1;
    const u = server.userByToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    return json(200, { ok: true, user: publicUser(u), data: clone(u.data) });
  }

  if (urlPath === '/api/auth/profile' && method === 'PUT') {
    server.profilePuts += 1;
    const u = server.userByToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    if (body.nickname !== undefined) u.nickname = cleanNick(body.nickname);
    if (body.avatar !== undefined) u.avatar = String(body.avatar || '');
    if (body.regionKey !== undefined) u.regionKey = String(body.regionKey || '');
    return json(200, { ok: true, user: publicUser(u) });
  }

  if (urlPath === '/api/auth/data' && method === 'PUT') {
    const u = server.userByToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    if (!Array.isArray(body.plots) || !Array.isArray(body.records) || !Array.isArray(body.activities)) {
      return json(200, { ok: false, reason: 'plots/records/activities 必须为数组' });
    }
    server.dataPuts += 1;
    u.data = {
      plots: clone(body.plots),
      records: clone(body.records),
      activities: clone(body.activities),
      settings: clone(body.settings || {}),
      voiceConfig: clone(body.voiceConfig || {}),
    };
    return json(200, {
      ok: true,
      updatedAt: Date.now(),
      counts: { plots: body.plots.length, records: body.records.length, activities: body.activities.length },
    });
  }

  if (urlPath === '/api/auth/logout' && method === 'POST') {
    const u = server.userByToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    server.logoutCalls += 1;
    delete server.tokens[token];
    return json(200, { ok: true });
  }

  return json(404, { ok: false, reason: '未知接口 ' + urlPath });
}

const wxLogin = { code: 'wx_code_1', fail: false };

global.wx = {
  getStorageSync: (k) => (k in store ? store[k] : ''),
  setStorageSync: (k, v) => {
    store[k] = v;
  },
  removeStorageSync: (k) => {
    delete store[k];
  },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  login: (o) => {
    setTimeout(() => {
      if (wxLogin.fail) {
        if (o.fail) o.fail({ errMsg: 'login:fail mock' });
      } else if (o.success) {
        o.success({ code: wxLogin.code });
      }
    }, 0);
  },
  request: (o) => {
    const url = String(o.url || '');
    const urlPath = url.replace(/^https?:\/\/[^/]+/, '');
    const method = String(o.method || 'GET').toUpperCase();
    const body = o.data && typeof o.data === 'object' ? o.data : {};
    const token = extractToken(o.header);
    server.calls.push({ method: method, path: urlPath, token: token, body: clone(body) });
    setTimeout(() => {
      if (server.down) return o.fail && o.fail({ errMsg: 'request:fail mock' });
      const nf = server.failNext;
      if (nf && nf.path === urlPath && (!nf.method || nf.method === method)) {
        if (nf.kind === 'network') return o.fail && o.fail({ errMsg: 'request:fail mock' });
        if (nf.kind === '401') {
          if (typeof nf.times === 'number') {
            nf.times -= 1;
            if (nf.times <= 0) server.failNext = null;
          }
          return o.success && o.success({ statusCode: 401, data: { ok: false, reason: nf.reason || '登录已失效' } });
        }
        if (nf.kind === 'okfalse') {
          if (typeof nf.times === 'number') {
            nf.times -= 1;
            if (nf.times <= 0) server.failNext = null;
          }
          return o.success && o.success({ statusCode: 200, data: { ok: false, reason: nf.reason || '操作失败' } });
        }
      }
      const out = routeRequest(method, urlPath, body, token);
      if (o.success) o.success({ statusCode: out.status, data: out.data });
    }, 2);
  },
  uploadFile: (o) => {
    server.calls.push({ method: 'POST', path: '/api/auth/avatar', token: extractToken(o.header), body: { name: o.name } });
    setTimeout(() => {
      if (server.down || server.avatarNetworkFail) return o.fail && o.fail({ errMsg: 'uploadFile:fail mock' });
      if (o.name !== 'image') return o.success && o.success({ statusCode: 200, data: JSON.stringify({ ok: false, reason: '字段名必须为 image' }) });
      if (server.avatarFail) return o.success && o.success({ statusCode: 200, data: JSON.stringify({ ok: false, reason: '图片过大或格式不支持' }) });
      const u = server.userByToken(extractToken(o.header));
      if (!u) return o.success && o.success({ statusCode: 401, data: JSON.stringify({ ok: false, reason: '登录已失效' }) });
      server.avatarUploads += 1;
      u.avatar = '/api/avatar/' + u.id + '?v=' + Date.now();
      return o.success && o.success({ statusCode: 200, data: JSON.stringify({ ok: true, avatar: u.avatar }) });
    }, 2);
  },
};

/* ------------------------------------------------------------------ *
 * 测试辅助
 * ------------------------------------------------------------------ */
function clearStore() {
  Object.keys(store).forEach((k) => delete store[k]);
}

async function fresh(opts) {
  clearStore();
  account.__resetState();
  server.reset(opts || {});
  wxLogin.code = 'wx_code_1';
  wxLogin.fail = false;
}

async function setLocal(data) {
  // 直接布置本机数据（模拟上一会话已有数据）：临时屏蔽 storage → account 的变更钩子，
  // 并等一拍让异步通知与 applyingRemote 释放定时器跑完，避免布置动作本身触发防抖推送。
  const orig = account.onLocalDataChanged;
  account.onLocalDataChanged = function () {};
  try {
    const d = data || {};
    if (d.plots !== undefined) storage.set('plots', clone(d.plots));
    if (d.records !== undefined) storage.set('records', clone(d.records));
    if (d.activities !== undefined) storage.set('activities', clone(d.activities));
    if (d.settings !== undefined) storage.set('settings', clone(d.settings));
    if (d.voiceConfig !== undefined) storage.set('voiceConfig', clone(d.voiceConfig));
    await wait(18);
  } finally {
    account.onLocalDataChanged = orig;
  }
}

function extraPlot(id) {
  return { id: id || 'plot_custom_1', name: '我的第一块果园', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai', lat: 37.3, lon: 121.2 };
}
function extraRecord(id, plotId) {
  return {
    id: id || 'rec_custom_1',
    plotId: plotId || 'plot_custom_1',
    plotName: '我的第一块果园',
    varietyKey: 'fuji',
    varietyName: '红富士',
    createdAt: '2026-12-15 09:00',
    createdAtTs: 1766000000000,
    counts: { unripe: 2, mature: 5, overripe: 1 },
    total: 8,
    ratios: { unripe: 0.25, mature: 0.625, overripe: 0.125 },
  };
}
function extraActivity(id, plotId) {
  return { id: id || 'act_custom_1', plotId: plotId || 'plot_custom_1', type: 'prune', typeName: '修剪', title: '冬季修剪', date: '2026-12-15' };
}
function demoLocal() {
  return {
    plots: [{ id: 'plot_1', name: '示例地块 1' }, { id: 'plot_2', name: '示例地块 2' }, { id: 'plot_3', name: '示例地块 3' }],
    records: DEMO_RECORD_IDS.map((id, i) => ({ id: id, plotId: 'plot_1', total: 10 + i })),
    activities: [{ id: 'act_1', plotId: 'plot_1', title: '示例活动 1' }, { id: 'act_2', plotId: 'plot_2', title: '示例活动 2' }],
  };
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function assertStatusShape(st) {
  ['ready', 'loggedIn', 'mode', 'user', 'syncing', 'lastSyncAt', 'lastError', 'offline', 'guest'].forEach((k) => {
    assert.ok(k in st, 'status 缺少字段 ' + k);
  });
  assert.ok(['wechat', 'dev', 'password', 'offline', 'guest', 'none'].indexOf(st.mode) > -1, 'mode 非法：' + st.mode);
}

/* ------------------------------------------------------------------ *
 * 用例
 * ------------------------------------------------------------------ */
(async () => {
  console.log('\n== 0. 纯函数 ==');
  await test('resolveAvatar：空→logo / 服务端相对路径拼 baseUrl / 包内图与临时路径原样', () => {
    assert.strictEqual(account.resolveAvatar(''), '/images/logo.png');
    assert.strictEqual(account.resolveAvatar(null), '/images/logo.png');
    assert.strictEqual(account.resolveAvatar('/api/avatar/3?v=123'), BASE + '/api/avatar/3?v=123');
    assert.strictEqual(account.resolveAvatar('/images/logo.png'), '/images/logo.png');
    assert.strictEqual(account.resolveAvatar('wxfile://tmp/a.jpg'), 'wxfile://tmp/a.jpg');
    assert.strictEqual(account.resolveAvatar('http://tmp/b.jpg'), 'http://tmp/b.jpg');
    assert.strictEqual(account.resolveAvatar('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  });

  await test('collectLocalData：示例 plot_1..3 / rec_demo_* / act_* 绝不进入快照', async () => {
    await fresh();
    await setLocal(
      Object.assign(demoLocal(), {
        plots: demoLocal().plots.concat([extraPlot('plot_custom_1')]),
        records: demoLocal().records.concat([extraRecord('rec_custom_1', 'plot_custom_1')]),
        activities: demoLocal().activities.concat([extraActivity('act_custom_1', 'plot_custom_1')]),
        settings: { nickname: '老张', regionKey: 'yantai' },
        voiceConfig: { detect: true, price: true },
      })
    );
    const snap = account.collectLocalData();
    assert.deepStrictEqual(snap.plots.map((p) => p.id), ['plot_custom_1']);
    assert.deepStrictEqual(snap.records.map((r) => r.id), ['rec_custom_1']);
    assert.deepStrictEqual(snap.activities.map((a) => a.id), ['act_custom_1']);
    assert.strictEqual(snap.settings.nickname, '老张');
    assert.strictEqual(snap.voiceConfig.price, true);
    // 指向示例地块的自定义记录/活动也不上传
    await setLocal({
      records: [{ id: 'rec_x', plotId: 'plot_2' }, extraRecord('rec_custom_2', 'plot_custom_x')],
      activities: [{ id: 'act_x', plotId: 'plot_3' }],
    });
    const snap2 = account.collectLocalData();
    assert.deepStrictEqual(snap2.records.map((r) => r.id), ['rec_custom_2']);
    assert.deepStrictEqual(snap2.activities, []);
  });

  await test('applyServerData：过滤示例、镜像用户资料、保留设备偏好、不产生推送', async () => {
    await fresh();
    await setLocal({ settings: { fontScale: 'large', subscription: { harvest: true, weather: false, price: true }, nickname: '旧昵称' }, voiceConfig: { detect: true } });
    storage.set('auth', { token: 'tok_x', mode: 'dev', user: { id: 1, nickname: '服务端昵称', avatar: '/api/avatar/1?v=1', regionKey: 'luochuan' }, lastSyncAt: 0 });
    const res = account.applyServerData({
      plots: [{ id: 'plot_1' }, { id: 'plot_srv_1', name: '云端果园' }],
      records: [{ id: 'rec_demo_2' }, { id: 'rec_srv_1', plotId: 'plot_srv_1' }],
      activities: [{ id: 'act_1' }, { id: 'act_srv_1', plotId: 'plot_srv_1' }],
      settings: { regionKey: 'yantai', activePlotId: 'plot_srv_1' },
      voiceConfig: {},
    });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_srv_1']);
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_srv_1']);
    assert.deepStrictEqual(storage.get('activities', []).map((a) => a.id), ['act_srv_1']);
    const s = storage.get('settings', {});
    assert.strictEqual(s.fontScale, 'large', '字号设备偏好应保留');
    assert.strictEqual(s.subscription.price, true, '订阅设备偏好应保留');
    assert.strictEqual(s.nickname, '服务端昵称', '昵称应以用户资料为准');
    assert.strictEqual(s.avatar, '/api/avatar/1?v=1');
    assert.strictEqual(s.regionKey, 'luochuan', '用户地区优先');
    assert.strictEqual(s.activePlotId, 'plot_srv_1');
    assert.strictEqual(storage.get('voiceConfig', { detect: true }).detect, true, '语音开关服务端为空时保留本机');
  });

  console.log('\n== 1. restore / 一键登录 / 新用户 ==');
  await test('微信/开发者一键登录（login）：新用户空数据、创建个人库、记录同步时间', async () => {
    await fresh();
    // 新装空存储
    const lr = await account.login();
    assert.strictEqual(lr.ok, true, '一键登录应成功');
    const st = lr.status;
    assertStatusShape(st);
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'dev');
    assert.strictEqual(st.offline, false);
    assert.strictEqual(st.ready, true);
    assert.strictEqual(st.user.nickname, '果农');
    assert.ok(st.lastSyncAt > 0, '应有 lastSyncAt');
    assert.strictEqual(server.loginCalls, 1);
    assert.strictEqual(server.users['dev:' + storage.get('authClientId', '')] !== undefined, true, '服务端应建立 dev 账号');
    const auth = storage.get('auth', {});
    assert.ok(auth.token, '应保存 token');
    assert.strictEqual(auth.mode, 'dev');
    assert.ok(server.users['dev:' + storage.get('authClientId', '')].data.plots.length === 0, '个人库初始为空');
    assert.deepStrictEqual(storage.get('plots', []), []);
    assert.deepStrictEqual(storage.get('records', []), []);
    const loginCall = server.calls.filter((c) => c.path === '/api/auth/login')[0];
    assert.ok(loginCall.body.clientId && loginCall.body.clientId.length >= 8, '登录应带 clientId');
    assert.strictEqual(loginCall.body.code, 'wx_code_1', '登录应带 wx.login code');
    const h = storage.get('settings', {});
    assert.strictEqual(h.nickname, '果农');
    // 已有 token 后 restore 走 GET me，不重复登录
    const st2 = await account.restore();
    assert.strictEqual(st2.loggedIn, true);
    assert.strictEqual(server.loginCalls, 1, '已有 token 时 restore 走 GET me，不重复登录');
  });

  await test('wx.login 失败仍带 clientId 完成 dev 登录', async () => {
    await fresh();
    wxLogin.fail = true;
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    assert.strictEqual(account.getStatus().loggedIn, true);
    const loginCall = server.calls.filter((c) => c.path === '/api/auth/login')[0];
    assert.ok(loginCall.body.clientId, 'wx.login 失败仍应带 clientId');
    assert.strictEqual(loginCall.body.code, undefined, '无 code 时不应带 code');
    const cid = storage.get('authClientId', '');
    assert.ok(cid.length >= 8 && cid.length <= 64, 'clientId 长度应在 8~64');
    assert.strictEqual(storage.get('authClientId', ''), cid, 'clientId 稳定保存在本机');
  });

  await test('新用户本机有自定义数据：推 profile + 非示例数据，示例不上传，本机保留', async () => {
    await fresh();
    await setLocal(
      Object.assign(demoLocal(), {
        plots: demoLocal().plots.concat([extraPlot()]),
        records: demoLocal().records.concat([extraRecord()]),
        activities: demoLocal().activities.concat([extraActivity()]),
        settings: { nickname: '老张果园', regionKey: 'yantai', varietyKey: 'fuji', fontScale: 'large' },
      })
    );
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    const st = lr.status;
    assert.strictEqual(st.loggedIn, true);
    const u = server.users['dev:' + storage.get('authClientId', '')];
    assert.ok(u, '服务端应创建账号');
    assert.strictEqual(u.nickname, '老张果园', '自定义昵称应推到 profile');
    assert.ok(server.profileCallCount() >= 1, '应调用 PUT /api/auth/profile');
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_custom_1'], '只上传非示例地块');
    assert.deepStrictEqual(u.data.records.map((r) => r.id), ['rec_custom_1'], '只上传非示例记录');
    assert.deepStrictEqual(u.data.activities.map((a) => a.id), ['act_custom_1']);
    assert.strictEqual(u.data.settings.nickname, '老张果园');
    // 本机仍是用户数据（示例不混入个人数据）
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_custom_1']);
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_custom_1']);
    assert.strictEqual(storage.get('settings', {}).nickname, '老张果园');
    assert.ok(st.lastSyncAt > 0);
  });

  await test('login({nickname})：新用户默认昵称使用登录参数并同步到本机', async () => {
    await fresh();
    await setLocal({ settings: { nickname: '果农', regionKey: 'yantai' } });
    const res = await account.login({ nickname: '李叔' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.isNew, true);
    const u = server.users['dev:' + storage.get('authClientId', '')];
    assert.strictEqual(u.nickname, '李叔');
    assert.strictEqual(storage.get('settings', {}).nickname, '李叔', '刷新后本机昵称应与服务端一致');
  });

  await test('新用户登录：本机自定义昵称 / 地区 / 未登录时选择的头像在登录时推送到 profile', async () => {
    await fresh();
    await setLocal({
      settings: {
        nickname: '本机昵称',
        regionKey: 'luochuan',
        varietyKey: 'fuji',
        avatar: 'wxfile://tmp/pending_avatar.jpg',
      },
    });
    const res = await account.login();
    assert.strictEqual(res.ok, true);
    const u = server.users['dev:' + storage.get('authClientId', '')];
    assert.strictEqual(u.nickname, '本机昵称', '自定义昵称应推送到 profile');
    assert.strictEqual(u.regionKey, 'luochuan', '本机地区应推送到 profile');
    assert.strictEqual(server.avatarUploads, 1, '未登录时选择的本地头像应在登录时上传');
    assert.ok(/^\/api\/avatar\/\d+\?v=/.test(u.avatar), '服务端应保存头像：' + u.avatar);
    assert.strictEqual(storage.get('settings', {}).avatar, u.avatar, '本机头像应更新为服务端路径');
    assert.strictEqual(storage.get('settings', {}).nickname, '本机昵称');
    assert.strictEqual(account.getStatus().user.avatar, u.avatar);
  });

  await test('老用户登录：拉取服务端数据覆盖本机（设备偏好保留）', async () => {
    await fresh();
    const u = server.addUser('dev:fixed_client_1', {
      nickname: '云端用户',
      regionKey: 'luochuan',
      plots: [{ id: 'plot_cloud_1', name: '云端果园' }],
      records: [{ id: 'rec_cloud_1', plotId: 'plot_cloud_1' }],
      activities: [{ id: 'act_cloud_1', plotId: 'plot_cloud_1' }],
      settings: { regionKey: 'luochuan', nickname: '云端用户', activePlotId: 'plot_cloud_1' },
      voiceConfig: { detect: true, weather: true, price: true },
    });
    storage.set('authClientId', 'fixed_client_1');
    storage.set('auth', { token: server.issueToken(u), mode: 'dev', user: publicUser(u), lastSyncAt: 0 });
    await setLocal({
      plots: [extraPlot('plot_local_old')],
      records: [extraRecord('rec_local_old', 'plot_local_old')],
      settings: { nickname: '本机旧昵称', regionKey: 'yantai', fontScale: 'large', activePlotId: 'plot_local_old' },
      voiceConfig: { detect: false, price: false },
    });
    const st = await account.restore();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'dev');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_cloud_1'], '老用户应以服务端为准');
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_cloud_1']);
    const s = storage.get('settings', {});
    assert.strictEqual(s.nickname, '云端用户');
    assert.strictEqual(s.regionKey, 'luochuan');
    assert.strictEqual(s.activePlotId, 'plot_cloud_1');
    assert.strictEqual(s.fontScale, 'large', '服务端没有字号时保留本机设备偏好');
    assert.strictEqual(storage.get('voiceConfig', {}).price, true, '服务端语音配置应生效');
    assert.strictEqual(typeof st.lastSyncAt, 'number');
    assert.ok(st.lastSyncAt > 0, '拉取成功应更新 lastSyncAt');
  });

  await test('本机有未同步改动（dirty）时 restore 先推后拉，不丢本机改动', async () => {
    await fresh();
    const u = server.addUser('dev:dirty_client_1', {
      nickname: '旧账号',
      plots: [{ id: 'plot_server_1', name: '云端旧数据' }],
      settings: { nickname: '旧账号', activePlotId: 'plot_server_1' },
    });
    storage.set('authClientId', 'dirty_client_1');
    storage.set('auth', { token: server.issueToken(u), mode: 'dev', user: publicUser(u), lastSyncAt: 0, dirty: true });
    await setLocal({
      plots: [extraPlot('plot_offline_new')],
      records: [extraRecord('rec_offline_new', 'plot_offline_new')],
      settings: { nickname: '离线新地块', activePlotId: 'plot_offline_new' },
    });
    const st = await account.restore();
    assert.strictEqual(st.loggedIn, true);
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_offline_new'], '应先推送本机改动');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_offline_new'], '不应被服务端旧数据覆盖');
    assert.strictEqual(storage.get('auth', {}).dirty, undefined, '同步成功后 dirty 应清除');
  });

  await test('restore 无 token 不自动登录/不联网；并发 restore 复用同一 Promise', async () => {
    await fresh();
    const p1 = account.restore();
    const p2 = account.restore();
    assert.strictEqual(p1, p2, '并发调用应返回同一 Promise');
    const st = await p1;
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.guest, false);
    assert.strictEqual(st.mode, 'none');
    assert.strictEqual(st.ready, true);
    assert.strictEqual(server.loginCalls, 0, 'restore 不应自动注册/登录');
    assert.strictEqual(server.calls.length, 0, 'restore 无 token 不应发起任何网络请求');
    assert.ok(!storage.get('authClientId', ''), 'restore 无 token 不应生成 clientId');
    assert.ok(!storage.get('auth', null));
  });

  console.log('\n== 2. 离线降级 / 登录错误 ==');
  await test('无 token 时 restore 不联网；离线登录进入 offline 并保留本机；恢复后可登录', async () => {
    await fresh({ down: true });
    await setLocal({ plots: [extraPlot('plot_keep')], settings: { nickname: '本机昵称' } });
    const st = await account.restore();
    assertStatusShape(st);
    assert.strictEqual(st.offline, false, 'restore 无 token 时不主动联网');
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.ready, true);
    assert.strictEqual(server.loginCalls, 0, 'restore 不应自动注册/登录');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_keep'], '不得清本机数据');
    assert.ok(!storage.get('auth', null));
    // 离线状态点登录 → 失败进入离线态，本机保留
    const fail = await account.login();
    assert.strictEqual(fail.ok, false);
    assert.strictEqual(fail.mode, 'offline');
    assert.strictEqual(account.getStatus().offline, true);
    assert.ok(fail.reason.length > 0, '应有失败原因');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_keep'], '离线不得清本机数据');
    assert.strictEqual(storage.get('settings', {}).nickname, '本机昵称');
    // 恢复网络 → 登录成功
    server.down = false;
    const res = await account.login();
    assert.strictEqual(res.ok, true);
    const st2 = account.getStatus();
    assert.strictEqual(st2.offline, false);
    assert.strictEqual(st2.loggedIn, true);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_keep'], '新用户本机数据应保留');
  });

  await test('已登录但离线：保留 token 与本机数据，syncNow 返回 ok:false；恢复后重登同步', async () => {
    await fresh();
    const u = server.addUser('dev:offline_client_1', { nickname: '离线用户', plots: [{ id: 'plot_srv', name: '云端' }] });
    storage.set('authClientId', 'offline_client_1');
    storage.set('auth', { token: server.issueToken(u), mode: 'dev', user: publicUser(u), lastSyncAt: 0 });
    server.down = true;
    await setLocal({ plots: [extraPlot('plot_local_ok')], settings: { nickname: '本机' } });
    const st = await account.restore();
    assert.strictEqual(st.loggedIn, true, '离线应保留登录态');
    assert.strictEqual(st.offline, true);
    assert.strictEqual(st.mode, 'dev');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_local_ok'], '离线保留本机数据，不拉取');
    const sync = await account.syncNow();
    assert.strictEqual(sync.ok, false);
    assert.ok(sync.reason.length > 0);
    // 网络恢复后再登录（同 clientId → 老用户）→ 拉取服务端
    server.down = false;
    const res = await account.login();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(account.getStatus().offline, false);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_srv', 'plot_local_ok'], '恢复后老用户合并保留服务端与本机记录');
  });

  await test('登录被服务端拒绝：ok:false + 原因，不进入离线态，不抛异常', async () => {
    await fresh();
    server.loginFailReason = '微信登录失败：invalid code';
    const res = await account.login();
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.indexOf('微信登录失败') > -1, '应透出原因：' + res.reason);
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.offline, false);
    assert.strictEqual(st.mode, 'none');
    assert.ok(st.lastError.indexOf('微信登录失败') > -1, '应透出原因：' + st.lastError);
    assert.ok(!storage.get('auth', null), '失败不应写入 auth');
  });

  await test('登录网络失败：ok:false、mode=offline、保留本机', async () => {
    await fresh({ down: true });
    await setLocal({ plots: [extraPlot('plot_keep2')] });
    const res = await account.login();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.mode, 'offline');
    assert.ok(res.reason.length > 0);
    assert.strictEqual(account.getStatus().offline, true);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_keep2']);
  });

  await test('微信模式登录失败（配置了 AppSecret 但 code 无效）不静默降级', async () => {
    await fresh({ wechatEnabled: true });
    wxLogin.code = 'bad_code';
    const res = await account.login();
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.indexOf('微信登录失败') > -1, '应返回服务端失败原因：' + res.reason);
    assert.ok(!storage.get('auth', null));
  });

  console.log('\n== 3. 401 自动重登一次 ==');
  await test('restore：token 失效 → 清 auth 自动重登 → 重试 GET me 成功', async () => {
    await fresh();
    const u = server.addUser('dev:expired_client_1', {
      nickname: '老用户',
      plots: [{ id: 'plot_srv_401', name: '云端果园' }],
      settings: { nickname: '老用户', activePlotId: 'plot_srv_401' },
    });
    storage.set('authClientId', 'expired_client_1');
    storage.set('auth', { token: 'tok_invalid_xxx', mode: 'dev', user: { id: u.id, nickname: '老用户' }, lastSyncAt: 0 });
    const st = await account.restore();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.offline, false);
    assert.strictEqual(server.loginCalls, 1, '应自动重新登录一次');
    assert.strictEqual(server.meCallCount(), 2, 'GET me 应重试一次，实际 ' + server.meCallCount());
    const newToken = storage.get('auth', {}).token;
    assert.ok(newToken && newToken !== 'tok_invalid_xxx', '应保存新 token');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_srv_401'], '重登后应拉取到服务端数据');
  });

  await test('重登后仍 401 时最多重试一次，不死循环', async () => {
    await fresh();
    const u = server.addUser('dev:always401_client', { nickname: '用户' });
    storage.set('authClientId', 'always401_client');
    storage.set('auth', { token: 'tok_invalid_yyy', mode: 'dev', user: { id: u.id, nickname: '用户' }, lastSyncAt: 0 });
    server.failNext = { path: '/api/auth/me', method: 'GET', kind: '401', times: 99, reason: '登录已失效' };
    const st = await account.restore();
    assert.strictEqual(st.ready, true);
    assert.strictEqual(server.loginCalls, 1, '只自动重登一次');
    assert.strictEqual(server.meCallCount(), 2, 'GET me 只重试一次，实际 ' + server.meCallCount());
    assert.ok(st.lastError.length > 0);
  });

  await test('401 发生在推送：自动重登并重试 PUT data 一次', async () => {
    await fresh();
    const u = server.addUser('dev:push401_client', { nickname: '推送用户' });
    storage.set('authClientId', 'push401_client');
    storage.set('auth', { token: server.issueToken(u), mode: 'dev', user: publicUser(u), lastSyncAt: 1 });
    await account.refreshData();
    server.invalidateTokens(); // 现有 token 失效
    await setLocal({ plots: [extraPlot('plot_push_401')] });
    const res = await account.pushData();
    assert.strictEqual(res.ok, true, '重登后推送应成功：' + JSON.stringify(res));
    assert.strictEqual(server.loginCalls, 1);
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_push_401'], '重试后服务端应收到数据');
    assert.strictEqual(account.getStatus().loggedIn, true);
  });

  console.log('\n== 4. updateProfile（昵称 / 头像） ==');
  async function loginFreshDev() {
    await fresh();
    const res = await account.login();
    assert.strictEqual(res.ok, true, '一键登录应成功');
    return res.status;
  }

  await test('昵称 trim / 空回退「果农」/ 超长截断 12 字符，并同步服务端与本机', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    let res = await account.updateProfile({ nickname: '  小王果园  ' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.synced, true);
    assert.strictEqual(u.nickname, '小王果园');
    assert.strictEqual(storage.get('settings', {}).nickname, '小王果园');
    assert.strictEqual(account.getStatus().user.nickname, '小王果园');

    res = await account.updateProfile({ nickname: '   ' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(u.nickname, '果农', '空白应回退「果农」');
    assert.strictEqual(storage.get('settings', {}).nickname, '果农');

    res = await account.updateProfile({ nickname: '一二三四五六七八九十甲乙丙丁戊' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(u.nickname, '一二三四五六七八九十甲乙', '应按字符截断 12');
    assert.strictEqual(Array.from(storage.get('settings', {}).nickname).length, 12);

    res = await account.updateProfile({ nickname: 'ABCDEFGHIJKLMNOP' });
    assert.strictEqual(u.nickname, 'ABCDEFGHIJKL', '英文按字符截断 12');
  });

  await test('资料离线/未登录：保留本机并返回原因', async () => {
    await fresh();
    // 未登录：仅本机
    let res = await account.updateProfile({ nickname: '本机昵称' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.localOnly, true);
    assert.strictEqual(storage.get('settings', {}).nickname, '本机昵称');
    // 已登录但离线
    await loginFreshDev();
    server.down = true;
    res = await account.updateProfile({ nickname: '离线昵称' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.localOnly, true);
    assert.ok(res.reason.indexOf('本机') > -1, '应提示已保存在本机：' + res.reason);
    assert.strictEqual(storage.get('settings', {}).nickname, '离线昵称', '本地应即时更新');
    assert.strictEqual(account.getStatus().offline, true);
  });

  await test('头像上传成功：wx.uploadFile 字段 image + Authorization，本地取服务端路径', async () => {
    const st = await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    const res = await account.updateProfile({ nickname: '头像用户', avatarTempPath: 'wxfile://tmp/avatar_a.jpg' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.avatarFailed, undefined);
    assert.strictEqual(server.avatarUploads, 1);
    const call = server.calls.filter((c) => c.path === '/api/auth/avatar')[0];
    assert.strictEqual(call.body.name, 'image', '上传字段名必须为 image');
    assert.ok(call.token, '上传应带 Bearer token');
    assert.ok(/^\/api\/avatar\/\d+\?v=/.test(u.avatar), '服务端应返回头像路径：' + u.avatar);
    assert.strictEqual(storage.get('settings', {}).avatar, u.avatar, '本地 settings.avatar 应为服务端路径');
    assert.strictEqual(account.getStatus().user.avatar, u.avatar);
    assert.strictEqual(account.resolveAvatar(u.avatar), BASE + u.avatar, '显示地址应拼 baseUrl');
    assert.strictEqual(u.nickname, '头像用户');
    assert.ok(st.lastSyncAt > 0);
  });

  await test('头像上传失败：保留本机临时头像并提示，昵称仍同步', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    server.avatarFail = true;
    const res = await account.updateProfile({ nickname: '失败昵称', avatarTempPath: 'wxfile://tmp/avatar_b.jpg' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.avatarFailed, true);
    assert.ok(res.reason.indexOf('头像上传失败') > -1, '应说明头像失败：' + res.reason);
    assert.strictEqual(storage.get('settings', {}).avatar, 'wxfile://tmp/avatar_b.jpg', '本地应保留临时头像用于显示');
    assert.strictEqual(storage.get('settings', {}).nickname, '失败昵称');
    assert.strictEqual(u.nickname, '失败昵称', '昵称仍应同步成功');
    assert.strictEqual(server.avatarUploads, 0);
  });

  await test('头像上传 401：自动重登后重试上传成功', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    server.invalidateTokens();
    const res = await account.updateProfile({ nickname: '重登头像', avatarTempPath: 'wxfile://tmp/avatar_c.jpg' });
    assert.strictEqual(res.ok, true, '重登后应成功：' + JSON.stringify(res));
    assert.strictEqual(server.loginCalls, 2, '上传 401 应触发一次重登（含初始自动登录共 2 次）');
    assert.strictEqual(server.avatarUploads, 1);
    assert.ok(/^\/api\/avatar\//.test(u.avatar));
    assert.strictEqual(storage.get('settings', {}).avatar, u.avatar);
  });

  console.log('\n== 5. 防抖推送 / applyRemote 防循环 ==');
  await test('onLocalDataChanged：1.5s 防抖，多次变更只推送一次', async () => {
    await loginFreshDev();
    const basePuts = server.dataPuts;
    await setLocal({ plots: [extraPlot('plot_d1')] });
    account.onLocalDataChanged();
    await wait(250);
    await setLocal({ plots: [extraPlot('plot_d1'), extraPlot('plot_d2')] });
    account.onLocalDataChanged();
    await wait(250);
    await setLocal({ plots: [extraPlot('plot_d1'), extraPlot('plot_d2'), extraPlot('plot_d3')] });
    account.onLocalDataChanged();
    await wait(500); // 距首次触发约 1.0s，尚未到 1.5s
    assert.strictEqual(server.dataPuts, basePuts, '防抖期内不应推送');
    await wait(900); // 距最后一次触发约 1.4s... 再等一点
    await wait(400);
    assert.strictEqual(server.dataPuts, basePuts + 1, '防抖结束后只推送一次，实际 ' + (server.dataPuts - basePuts));
    const u = server.users['dev:' + storage.get('authClientId', '')];
    assert.strictEqual(u.data.plots.length, 3, '快照应包含最新数据');
    assert.ok(storage.get('auth', {}).lastSyncAt > 0);
  });

  await test('applyServerData 期间不触发推送（模拟 storage 钩子），不形成循环', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    // 服务端准备一份新数据
    u.data.plots = [extraPlot('plot_from_server')];
    u.data.settings = { nickname: '服务端昵称', activePlotId: 'plot_from_server' };
    const basePuts = server.dataPuts;
    const origSet = storage.set;
    const flags = [];
    storage.set = function (key, value) {
      const ret = origSet(key, value);
      if (['plots', 'records', 'activities', 'settings', 'voiceConfig'].indexOf(key) > -1) {
        flags.push(account.isApplyingRemote());
        account.onLocalDataChanged(); // 模拟 Lead 在 storage.js 里的钩子
      }
      return ret;
    };
    try {
      const res = await account.refreshData();
      assert.strictEqual(res.ok, true);
    } finally {
      storage.set = origSet;
    }
    assert.ok(flags.length > 0, '应观察到 applyServerData 的写入');
    assert.ok(flags.every((f) => f === true), 'applyServerData 期间 applyingRemote 应为 true');
    await wait(1900);
    assert.strictEqual(server.dataPuts, basePuts, 'applyRemote 期间与之后都不应触发推送，实际多推 ' + (server.dataPuts - basePuts));
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_from_server']);
  });

  await test('推送失败 → 离线 + dirty；恢复后先推后拉保住本机数据', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    server.down = true;
    await setLocal({ plots: [extraPlot('plot_offline_kept')] });
    const res = await account.pushData();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(account.getStatus().offline, true);
    assert.strictEqual(storage.get('auth', {}).dirty, true, '推送失败应标记 dirty');
    server.down = false;
    const st = await account.restore();
    assert.strictEqual(st.offline, false);
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_offline_kept'], '恢复后应先推本机改动');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_offline_kept']);
    assert.strictEqual(storage.get('auth', {}).dirty, undefined);
  });

  console.log('\n== 6. syncNow / 状态 / lastSyncAt ==');
  await test('syncNow：未登录直接 ok:false；登录后推送成功并更新 lastSyncAt', async () => {
    await fresh();
    let res = await account.syncNow();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, '未登录');
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    const u = server.users['dev:' + storage.get('authClientId', '')];
    const putsBefore = server.dataPuts;
    await setLocal({ plots: [extraPlot('plot_sync_now')] });
    res = await account.syncNow();
    assert.strictEqual(res.ok, true, '同步应成功');
    assert.strictEqual(server.dataPuts, putsBefore + 1);
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_sync_now']);
    const st = account.getStatus();
    assert.ok(st.lastSyncAt > 0);
    assert.strictEqual(st.syncing, false);
    assert.strictEqual(st.lastError, '');
    assert.strictEqual(st.offline, false);
  });

  await test('status 字段完整且 lastError 在成功后清空', async () => {
    await fresh();
    let st = account.getStatus();
    assertStatusShape(st);
    assert.strictEqual(st.ready, false);
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.guest, false);
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    st = account.getStatus();
    assertStatusShape(st);
    assert.strictEqual(st.ready, true);
    assert.strictEqual(st.lastError, '');
    assert.strictEqual(st.syncing, false);
    assert.strictEqual(st.loggedIn, true);
    assert.ok(st.user && st.user.nickname === '果农');
  });

  console.log('\n== 7. logout ==');
  await test('dev 模式退出：清本机用户数据、保留示例/设备偏好与 clientId，二次登录恢复原账号数据', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    const oldClientId = storage.get('authClientId', '');
    await setLocal({
      plots: [extraPlot('plot_logout')],
      records: [extraRecord('rec_logout', 'plot_logout')],
      activities: [extraActivity('act_logout', 'plot_logout')],
      settings: {
        nickname: '待退出用户',
        avatar: '/api/avatar/1?v=9',
        regionKey: 'luochuan',
        varietyKey: 'gala',
        activePlotId: 'plot_logout',
        fontScale: 'large',
        subscription: { harvest: true, weather: false, price: true },
        subscribedAt: '2026-12-15',
      },
      voiceConfig: { detect: true, weather: false, price: true },
    });
    storage.set('agentHistory', [{ id: 'm1', role: 'user', text: 'hi' }]);
    storage.set('weatherCacheKeep', { x: 1 });
    // 先把用户数据推到云端（模拟已同步），退出后旧账号的云端数据应保留
    assert.strictEqual((await account.pushData()).ok, true);
    assert.strictEqual(u.data.plots.length, 1, '退出前云端应有 1 块地');
    const res = await account.logout();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(server.logoutCalls, 1, '应通知服务端 logout');
    assert.ok(!storage.get('auth', null), '应清除 auth');
    assert.strictEqual(storage.get('authClientId', ''), oldClientId, 'dev 模式退出应保留 clientId（否则原个人库会变成新账号）');
    assert.deepStrictEqual(storage.get('plots', []), [], '用户地块应清空');
    assert.deepStrictEqual(storage.get('records', []), []);
    assert.deepStrictEqual(storage.get('activities', []), []);
    assert.deepStrictEqual(storage.get('agentHistory', []), []);
    const s = storage.get('settings', {});
    assert.strictEqual(s.nickname, '果农', '昵称回到默认');
    assert.strictEqual(s.avatar, '', '头像清空');
    assert.strictEqual(s.activePlotId, '', '当前地块清空');
    assert.strictEqual(s.fontScale, 'large', '字号设备偏好保留');
    assert.strictEqual(s.subscription.price, true, '订阅设备偏好保留');
    assert.strictEqual(s.regionKey, config.DEFAULT_REGION, '地区回到默认');
    assert.deepStrictEqual(storage.get('voiceConfig', {}), { detect: true, weather: false, price: true }, '语音设备偏好保留');
    assert.deepStrictEqual(storage.get('weatherCacheKeep', null), { x: 1 }, '其它缓存保留');
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.mode, 'none');
    assert.strictEqual(st.user, null);
    assert.strictEqual(st.offline, false);
    assert.strictEqual(st.guest, false);
    // 退出登录不会自动重登（等待一小段时间，登录次数不变、auth 仍为空）
    const loginCallsAfterLogout = server.loginCalls;
    await wait(150);
    assert.strictEqual(server.loginCalls, loginCallsAfterLogout, '退出登录不应自动重登');
    assert.ok(!storage.get('auth', null));
    // 再次登录 → 仍用同一 clientId → 原账号，服务端个人库数据恢复
    const res2 = await account.login();
    assert.strictEqual(res2.ok, true);
    assert.strictEqual(res2.isNew, false, '保留 clientId 后应识别为原账号');
    const newClientId = storage.get('authClientId', '');
    assert.strictEqual(newClientId, oldClientId, 'clientId 不应变化');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_logout'], '二次登录应恢复原账号地块');
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_logout'], '二次登录应恢复原账号记录');
    assert.strictEqual(server.userByKey('dev:' + oldClientId).data.plots.length, 1, '旧账号服务端数据应保留');
    assert.strictEqual(server.users['dev:' + newClientId].id, u.id, '二次登录应是同一用户');
  });

  await test('退出时后端离线/失败也能完成本地退出', async () => {
    await loginFreshDev();
    await setLocal({ plots: [extraPlot('plot_logout_offline')], settings: { nickname: '离线退出', fontScale: 'small' } });
    server.down = true;
    const res = await account.logout();
    assert.strictEqual(res.ok, true);
    assert.ok(!storage.get('auth', null));
    assert.deepStrictEqual(storage.get('plots', []), []);
    assert.strictEqual(storage.get('settings', {}).fontScale, 'small');
    assert.strictEqual(account.getStatus().loggedIn, false);
    assert.strictEqual(account.getStatus().offline, false);
  });

  await test('微信模式：退出保留 clientId，再登录同一 openid 从云端恢复资料与数据', async () => {
    await fresh({ wechatEnabled: true });
    await setLocal({
      plots: [extraPlot('plot_wx_1')],
      records: [extraRecord('rec_wx_1', 'plot_wx_1')],
      settings: { nickname: '微信果农', regionKey: 'yantai' },
    });
    const first = await account.login();
    assert.strictEqual(first.ok, true);
    let st = first.status;
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'wechat');
    let u = server.userByKey('wx:wx_code_1');
    assert.ok(u, '应为 wx:wx_code_1 建账号');
    assert.strictEqual(u.nickname, '微信果农');
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_wx_1']);
    const cidBefore = storage.get('authClientId', '');
    assert.ok(cidBefore, 'clientId 仍生成并保存');
    await account.logout();
    assert.strictEqual(storage.get('authClientId', ''), cidBefore, '微信模式退出不应重置 clientId');
    assert.deepStrictEqual(storage.get('plots', []), []);
    assert.ok(!storage.get('auth', null));
    // 再次登录：同 openid → 老用户 → 拉取恢复
    const res = await account.login();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.isNew, false, '同 openid 应识别为老用户');
    assert.strictEqual(res.mode, 'wechat');
    assert.strictEqual(server.loginCalls, 2);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_wx_1'], '应恢复云端地块');
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_wx_1']);
    assert.strictEqual(storage.get('settings', {}).nickname, '微信果农');
    assert.strictEqual(account.getStatus().user.nickname, '微信果农');
    assert.strictEqual(storage.get('auth', {}).mode, 'wechat');
    u = server.userByKey('wx:wx_code_1');
    assert.strictEqual(u.nickname, '微信果农');
  });

  console.log('\n== 8. 退出/清空后本机同步为空 ==');
  await test('清空本机后 pushData 推空快照（服务端个人库清空），示例数据不参与', async () => {
    await loginFreshDev();
    const u = server.users['dev:' + storage.get('authClientId', '')];
    await setLocal({ plots: [extraPlot('plot_before_clear')], records: [extraRecord('rec_before_clear', 'plot_before_clear')] });
    assert.strictEqual((await account.pushData()).ok, true);
    assert.strictEqual(u.data.plots.length, 1);
    // 模拟「清空本机数据」：本机清空（保留示例读取能力），再推空
    await setLocal({
      plots: [],
      records: [],
      activities: [],
      settings: { nickname: '果农', regionKey: config.DEFAULT_REGION, varietyKey: config.DEFAULT_VARIETY, activePlotId: '' },
    });
    const res = await account.pushData();
    assert.strictEqual(res.ok, true);
    assert.strictEqual(u.data.plots.length, 0, '服务端地块应清空');
    assert.strictEqual(u.data.records.length, 0);
    assert.strictEqual(u.data.activities.length, 0);
    // 示例数据即使被写入本机，也不会回传到快照
    await setLocal(Object.assign(demoLocal(), { plots: demoLocal().plots.concat([extraPlot('plot_after_clear')]) }));
    assert.strictEqual((await account.pushData()).ok, true);
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_after_clear'], '示例地块仍被过滤');
  });

  console.log('\n' + '='.repeat(60));
  console.log('account 服务测试：通过 ' + passed + ' / ' + (passed + failed) + '，失败 ' + failed);
  console.log('='.repeat(60));
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('account 测试异常中止：', e);
  process.exit(1);
});
