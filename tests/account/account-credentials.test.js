// tests/account/account-credentials.test.js — 第六轮：用户名密码 / 绑定凭据 / 游客 / restore / 密码账号 401
// Node + mock wx + mock 后端（不含真实网络）。运行：node tests/account/account-credentials.test.js
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const req = (rel) => require(path.join(MP, rel));

const config = req('config/index');
const storage = req('utils/storage');
const account = req('services/account');

const BASE = String(config.API.baseUrl || '').replace(/\/+$/, '');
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

function clone(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch (e) {
    return v;
  }
}
function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ---------------- mock 存储 / 后端 ---------------- */
const store = Object.create(null);

const server = {
  down: false,
  users: Object.create(null),
  tokens: Object.create(null),
  seq: 0,
  calls: [],
  loginCalls: 0,
  pwdLoginCalls: 0,
  registerCalls: 0,
  credentialsCalls: 0,
  meCalls: 0,
  dataPuts: 0,
  logoutCalls: 0,
  reset() {
    this.down = false;
    this.users = Object.create(null);
    this.tokens = Object.create(null);
    this.seq = 0;
    this.calls = [];
    this.loginCalls = 0;
    this.pwdLoginCalls = 0;
    this.registerCalls = 0;
    this.credentialsCalls = 0;
    this.meCalls = 0;
    this.dataPuts = 0;
    this.logoutCalls = 0;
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
    const list = Object.values(this.users);
    for (let i = 0; i < list.length; i++) {
      if (list[i].username && list[i].username === String(username == null ? '' : username)) return list[i];
    }
    return null;
  },
  issueToken(u) {
    const t = 'tk_' + u.id + '_' + ++this.seq;
    this.tokens[t] = u.key;
    return t;
  },
  byToken(token) {
    const key = this.tokens[token];
    return key ? this.users[key] || null : null;
  },
  invalidateTokens() {
    this.tokens = Object.create(null);
  },
};

function pubUser(u) {
  return {
    id: u.id,
    nickname: u.nickname,
    username: u.username || '',
    avatar: u.avatar || '',
    regionKey: u.regionKey || '',
    mode: u.mode,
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
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

function route(method, urlPath, body, token) {
  const json = (status, data) => ({ status: status, data: data });
  if (urlPath === '/api/auth/login' && method === 'POST') {
    if (body.username !== undefined || body.password !== undefined) {
      server.pwdLoginCalls += 1;
      const u = server.userByUsername(body.username);
      if (!u || !u.password || u.password !== String(body.password || '')) {
        return json(200, { ok: false, reason: '用户名或密码错误' });
      }
      return json(200, { ok: true, token: server.issueToken(u), mode: 'password', isNew: false, user: pubUser(u) });
    }
    server.loginCalls += 1;
    if (!body.clientId || String(body.clientId).length < 8) return json(200, { ok: false, reason: 'clientId 无效' });
    const key = 'dev:' + body.clientId;
    let u = server.users[key];
    const isNew = !u;
    if (!u) {
      u = server.addUser(key, { mode: 'dev' });
      if (body.nickname) u.nickname = cleanNick(body.nickname);
    }
    return json(200, { ok: true, token: server.issueToken(u), mode: 'dev', isNew: isNew, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/register' && method === 'POST') {
    server.registerCalls += 1;
    const username = String(body.username == null ? '' : body.username).trim();
    const password = String(body.password == null ? '' : body.password);
    if (!USERNAME_RE.test(username)) return json(200, { ok: false, reason: '用户名需为 3~20 位字母、数字或下划线' });
    if (password.length < 6 || password.length > 32) return json(200, { ok: false, reason: '密码长度需为 6~32 位' });
    if (server.userByUsername(username)) return json(200, { ok: false, reason: '用户名已存在' });
    const u = server.addPasswordUser(username, password, { nickname: cleanNick(body.nickname) });
    return json(200, { ok: true, token: server.issueToken(u), mode: 'password', isNew: true, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/credentials' && method === 'POST') {
    server.credentialsCalls += 1;
    const u = server.byToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    const username = String(body.username == null ? '' : body.username).trim();
    const password = String(body.password == null ? '' : body.password);
    if (!USERNAME_RE.test(username)) return json(200, { ok: false, reason: '用户名需为 3~20 位字母、数字或下划线' });
    if (password.length < 6 || password.length > 32) return json(200, { ok: false, reason: '密码长度需为 6~32 位' });
    const owner = server.userByUsername(username);
    if (owner && owner !== u) return json(200, { ok: false, reason: '用户名已存在' });
    u.username = username;
    u.password = password;
    return json(200, { ok: true, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/me' && method === 'GET') {
    server.meCalls += 1;
    const u = server.byToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    return json(200, { ok: true, user: pubUser(u), data: clone(u.data) });
  }
  if (urlPath === '/api/auth/profile' && method === 'PUT') {
    const u = server.byToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    if (body.nickname !== undefined) u.nickname = cleanNick(body.nickname);
    if (body.avatar !== undefined) u.avatar = String(body.avatar || '');
    if (body.regionKey !== undefined) u.regionKey = String(body.regionKey || '');
    return json(200, { ok: true, user: pubUser(u) });
  }
  if (urlPath === '/api/auth/data' && method === 'PUT') {
    const u = server.byToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    server.dataPuts += 1;
    u.data = {
      plots: clone(body.plots || []),
      records: clone(body.records || []),
      activities: clone(body.activities || []),
      settings: clone(body.settings || {}),
      voiceConfig: clone(body.voiceConfig || {}),
    };
    return json(200, { ok: true, updatedAt: Date.now(), counts: { plots: u.data.plots.length } });
  }
  if (urlPath === '/api/auth/logout' && method === 'POST') {
    const u = server.byToken(token);
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    server.logoutCalls += 1;
    delete server.tokens[token];
    return json(200, { ok: true });
  }
  return json(404, { ok: false, reason: '未知接口 ' + urlPath });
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
  login: (o) => setTimeout(() => o.success && o.success({ code: 'cred_code_1' }), 0),
  request: (o) => {
    const urlPath = String(o.url || '').replace(/^https?:\/\/[^/]+/, '');
    const method = String(o.method || 'GET').toUpperCase();
    const body = o.data && typeof o.data === 'object' ? o.data : {};
    const token = extractToken(o.header);
    server.calls.push({ method: method, path: urlPath, body: clone(body), token: token });
    setTimeout(() => {
      if (server.down) return o.fail && o.fail({ errMsg: 'request:fail mock' });
      const out = route(method, urlPath, body, token);
      if (o.success) o.success({ statusCode: out.status, data: out.data });
    }, 2);
  },
};

/* ---------------- 辅助 ---------------- */
async function fresh() {
  Object.keys(store).forEach((k) => delete store[k]);
  account.__resetState();
  server.reset();
  await wait(5);
}
async function setLocal(data) {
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
  return { id: id || 'plot_c1', name: '自定义果园', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai' };
}
function extraRecord(id, plotId) {
  return { id: id || 'rec_c1', plotId: plotId || 'plot_c1', total: 5, createdAtTs: 1766000000000 };
}
function extraActivity(id, plotId) {
  return { id: id || 'act_c1', plotId: plotId || 'plot_c1', type: 'prune', typeName: '修剪', title: '修剪' };
}
function demoLocal() {
  return {
    plots: [{ id: 'plot_1' }, { id: 'plot_2' }, { id: 'plot_3' }],
    records: DEMO_RECORD_IDS.map((id, i) => ({ id: id, plotId: 'plot_1', total: 10 + i })),
    activities: [{ id: 'act_1', plotId: 'plot_1' }, { id: 'act_2', plotId: 'plot_2' }],
  };
}
function assertStatus(st) {
  ['ready', 'loggedIn', 'mode', 'user', 'syncing', 'lastSyncAt', 'lastError', 'offline', 'guest'].forEach((k) => {
    assert.ok(k in st, 'status 缺少字段 ' + k);
  });
  assert.ok(['wechat', 'dev', 'password', 'offline', 'guest', 'none'].indexOf(st.mode) > -1, 'mode 非法：' + st.mode);
  assert.strictEqual(typeof st.guest, 'boolean');
}

/* ---------------- 用例 ---------------- */
(async () => {
  console.log('\n== 第六轮 account：restore / 密码 / 注册 / 绑定 / 游客 ==');

  await test('restore 无 token：不自动注册/登录、不发请求、不生成 clientId、不写 auth', async () => {
    await fresh();
    const st = await account.restore();
    assertStatus(st);
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.guest, false);
    assert.strictEqual(st.mode, 'none');
    assert.strictEqual(st.ready, true);
    assert.strictEqual(server.loginCalls, 0);
    assert.strictEqual(server.pwdLoginCalls, 0);
    assert.strictEqual(server.calls.length, 0, 'restore 无 token 不应发起任何网络请求');
    assert.ok(!storage.get('auth', null));
    assert.ok(!storage.get('authClientId', ''), '未登录不应生成 clientId');
    // 兼容别名 bootstrap 同样不自动登录
    await account.bootstrap();
    assert.strictEqual(server.loginCalls, 0, 'bootstrap 不再自动登录');
  });

  await test('restore 有 token（密码账号）：GET me 恢复资料与数据，不重新登录', async () => {
    await fresh();
    const u = server.addPasswordUser('restoreuser', 'secret88', {
      nickname: '恢复用户',
      plots: [{ id: 'plot_restore_1', name: '云端果园' }],
      settings: { nickname: '恢复用户', activePlotId: 'plot_restore_1' },
    });
    storage.set('auth', { token: server.issueToken(u), mode: 'password', user: pubUser(u), lastSyncAt: 0 });
    await setLocal({ plots: [extraPlot('plot_old')] });
    const st = await account.restore();
    assertStatus(st);
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'password');
    assert.strictEqual(st.user.username, 'restoreuser');
    assert.strictEqual(st.offline, false);
    assert.strictEqual(server.pwdLoginCalls, 0, 'restore 不应重新密码登录');
    assert.strictEqual(server.loginCalls, 0, 'restore 不应走一键登录');
    assert.strictEqual(server.meCalls, 1);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_restore_1'], '应拉取服务端数据');
    assert.ok(st.lastSyncAt > 0);
  });

  await test('getStatus：初始 guest=false、dev 登录后 user.username 为空串；绑定后 username 更新', async () => {
    await fresh();
    let st = account.getStatus();
    assertStatus(st);
    assert.strictEqual(st.guest, false);
    assert.strictEqual(st.user, null);
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    st = account.getStatus();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.user.username, '', '未设置用户名时为空串');
    const bind = await account.bindCredentials({ username: 'devuser01', password: 'secret88' });
    assert.strictEqual(bind.ok, true, '绑定应成功：' + bind.reason);
    st = account.getStatus();
    assert.strictEqual(st.user.username, 'devuser01');
    assert.strictEqual(st.mode, 'dev', '绑定后当前会话模式不变');
  });

  await test('loginWithPassword：老用户登录成功 → 拉取覆盖本机、清游客、mode=password、user.username', async () => {
    await fresh();
    server.addPasswordUser('laozhang', 'secret88', {
      nickname: '张师傅',
      plots: [{ id: 'plot_pw_1', name: '密码账号果园' }],
      records: [{ id: 'rec_pw_1', plotId: 'plot_pw_1' }],
      settings: { nickname: '张师傅', activePlotId: 'plot_pw_1' },
    });
    account.continueAsGuest();
    assert.strictEqual(account.isGuest(), true);
    await setLocal({ plots: [extraPlot('plot_guest_old')], settings: { nickname: '游客本机' } });
    const res = await account.loginWithPassword('laozhang', 'secret88');
    assert.strictEqual(res.ok, true, '登录应成功：' + res.reason);
    assert.strictEqual(res.mode, 'password');
    assert.strictEqual(res.isNew, false);
    assert.strictEqual(server.pwdLoginCalls, 1);
    assert.strictEqual(server.loginCalls, 0, '密码登录不应走 wx/clientId 登录');
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'password');
    assert.strictEqual(st.guest, false, '登录后应清游客');
    assert.strictEqual(account.isGuest(), false);
    assert.ok(!storage.get('authGuest', false), '游客标记应清除');
    assert.strictEqual(st.user.username, 'laozhang');
    assert.strictEqual(st.user.nickname, '张师傅');
    assert.strictEqual(storage.get('auth', {}).mode, 'password');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_pw_1', 'plot_guest_old'], '应合并服务端与本机（游客）记录，不丢历史记录');
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_pw_1']);
    assert.strictEqual(storage.get('settings', {}).nickname, '张师傅');
    assert.ok(st.lastSyncAt > 0);
  });

  await test('loginWithPassword：密码错误 / 用户不存在 → 「用户名或密码错误」，不写 auth、保留本机、不自动注册', async () => {
    await fresh();
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    await setLocal({ plots: [extraPlot('plot_keep_pw')] });
    const wrong = await account.loginWithPassword('laozhang', 'wrongpass');
    assert.strictEqual(wrong.ok, false);
    assert.strictEqual(wrong.reason, '用户名或密码错误');
    const missing = await account.loginWithPassword('nobody', 'secret88');
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.reason, '用户名或密码错误');
    assert.ok(!storage.get('auth', null), '失败不写 auth');
    assert.strictEqual(account.getStatus().loggedIn, false);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_keep_pw'], '失败不得清本机数据');
    assert.strictEqual(server.pwdLoginCalls, 2);
    assert.strictEqual(server.registerCalls, 0, '密码登录不得自动注册');
    assert.strictEqual(server.userByUsername('nobody'), null);
  });

  await test('loginWithPassword：客户端校验中文提示（不发请求）+ 网络失败 offline', async () => {
    await fresh();
    const r1 = await account.loginWithPassword('ab', 'secret88');
    assert.strictEqual(r1.ok, false);
    assert.ok(r1.reason.indexOf('用户名') > -1, r1.reason);
    const r2 = await account.loginWithPassword('laozhang', '123');
    assert.strictEqual(r2.ok, false);
    assert.ok(r2.reason.indexOf('密码') > -1, r2.reason);
    const r3 = await account.loginWithPassword('', '');
    assert.strictEqual(r3.ok, false);
    assert.ok(r3.reason.length > 0);
    assert.strictEqual(server.calls.length, 0, '客户端校验失败不应发请求');
    await fresh();
    server.down = true;
    const r4 = await account.loginWithPassword('laozhang', 'secret88');
    assert.strictEqual(r4.ok, false);
    assert.strictEqual(r4.mode, 'offline');
    assert.ok(r4.reason.indexOf('无法连接服务器') > -1, r4.reason);
    assert.strictEqual(account.getStatus().offline, true);
    assert.ok(!storage.get('auth', null));
  });

  await test('registerWithPassword：新用户把本机非示例数据推到新账号；昵称/用户名落库；清游客', async () => {
    await fresh();
    await setLocal(
      Object.assign(demoLocal(), {
        plots: demoLocal().plots.concat([extraPlot('plot_reg_1')]),
        records: demoLocal().records.concat([extraRecord('rec_reg_1', 'plot_reg_1')]),
        activities: demoLocal().activities.concat([extraActivity('act_reg_1', 'plot_reg_1')]),
        settings: { nickname: '旧本机昵称', regionKey: 'luochuan' },
      })
    );
    account.continueAsGuest();
    const res = await account.registerWithPassword({ username: 'newfarmer', password: 'secret88', nickname: '  新果农  ' });
    assert.strictEqual(res.ok, true, '注册应成功：' + res.reason);
    assert.strictEqual(res.mode, 'password');
    assert.strictEqual(res.isNew, true);
    assert.strictEqual(server.registerCalls, 1);
    const u = server.userByUsername('newfarmer');
    assert.ok(u, '服务端应创建账号');
    assert.strictEqual(u.username, 'newfarmer');
    assert.strictEqual(u.nickname, '新果农');
    assert.strictEqual(u.mode, 'password');
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_reg_1'], '应推送本机非示例数据');
    assert.deepStrictEqual(u.data.records.map((r) => r.id), ['rec_reg_1']);
    assert.deepStrictEqual(u.data.activities.map((a) => a.id), ['act_reg_1'], '示例活动不应上传');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_reg_1'], '本机数据保留');
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'password');
    assert.strictEqual(st.guest, false);
    assert.strictEqual(st.user.username, 'newfarmer');
    assert.strictEqual(st.user.nickname, '新果农');
    assert.strictEqual(storage.get('settings', {}).nickname, '新果农');
    assert.strictEqual(account.isGuest(), false);
    assert.ok(st.lastSyncAt > 0);
  });

  await test('registerWithPassword：本机无用户数据 → 空库；昵称空回退「果农」', async () => {
    await fresh();
    await setLocal({ plots: [], records: [], activities: [], settings: { nickname: '果农', regionKey: 'yantai' } });
    const res = await account.registerWithPassword({ username: 'emptyfarmer', password: 'secret88', nickname: '   ' });
    assert.strictEqual(res.ok, true, '注册应成功：' + res.reason);
    const u = server.userByUsername('emptyfarmer');
    assert.strictEqual(u.nickname, '果农');
    assert.deepStrictEqual(u.data.plots, [], '空库');
    assert.deepStrictEqual(u.data.records, []);
    assert.deepStrictEqual(u.data.activities, []);
    assert.deepStrictEqual(storage.get('plots', []), []);
    assert.strictEqual(account.getStatus().user.nickname, '果农');
  });

  await test('registerWithPassword：重复用户名 / 格式错误 / 长昵称截断 / 网络失败中文提示', async () => {
    await fresh();
    server.addPasswordUser('takenname', 'secret88', { nickname: '已存在' });
    let res = await account.registerWithPassword({ username: 'takenname', password: 'secret88', nickname: 'x' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, '用户名已存在');
    res = await account.registerWithPassword({ username: 'bad name!', password: 'secret88' });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.indexOf('用户名') > -1, res.reason);
    res = await account.registerWithPassword({ username: 'goodname', password: '123' });
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.indexOf('密码') > -1, res.reason);
    assert.strictEqual(server.registerCalls, 1, '客户端校验失败不应发注册请求');
    assert.ok(!storage.get('auth', null));
    assert.strictEqual(account.getStatus().loggedIn, false);
    res = await account.registerWithPassword({ username: 'longnick', password: 'secret88', nickname: '一二三四五六七八九十甲乙丙丁戊' });
    assert.strictEqual(res.ok, true, '长昵称应截断后注册成功：' + res.reason);
    assert.strictEqual(server.userByUsername('longnick').nickname, '一二三四五六七八九十甲乙');
    await fresh();
    server.down = true;
    res = await account.registerWithPassword({ username: 'offlineuser', password: 'secret88' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.mode, 'offline');
    assert.ok(res.reason.indexOf('无法连接服务器') > -1, res.reason);
  });

  await test('bindCredentials：dev 账号绑定用户名密码 → uid 不变；退出后密码登录同 uid 且数据保留', async () => {
    await fresh();
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    const devUser = server.users['dev:' + storage.get('authClientId', '')];
    const uid = devUser.id;
    await setLocal({
      plots: [extraPlot('plot_bind_1')],
      records: [extraRecord('rec_bind_1', 'plot_bind_1')],
      settings: { nickname: '绑定用户', regionKey: 'yantai', activePlotId: 'plot_bind_1' },
    });
    assert.strictEqual((await account.pushData()).ok, true);
    const bind = await account.bindCredentials({ username: 'bounduser', password: 'secret88' });
    assert.strictEqual(bind.ok, true, '绑定应成功：' + bind.reason);
    assert.strictEqual(server.credentialsCalls, 1);
    assert.strictEqual(bind.user.username, 'bounduser');
    assert.strictEqual(server.userByUsername('bounduser').id, uid, '绑定不得改变 uid');
    assert.strictEqual(account.getStatus().user.username, 'bounduser');
    assert.strictEqual(storage.get('auth', {}).mode, 'dev', '当前会话模式不变');
    // 退出后用用户名密码登录，仍是同一 uid 且数据保留
    await account.logout();
    await setLocal({ plots: [], records: [], activities: [], settings: { nickname: '果农' } });
    const login = await account.loginWithPassword('bounduser', 'secret88');
    assert.strictEqual(login.ok, true, '绑定后应可用密码登录：' + login.reason);
    assert.strictEqual(login.mode, 'password');
    assert.strictEqual(account.getStatus().user.id, uid, '密码登录仍是同一 uid');
    assert.strictEqual(account.getStatus().user.username, 'bounduser');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_bind_1'], '数据保留并恢复');
    assert.deepStrictEqual(storage.get('records', []).map((r) => r.id), ['rec_bind_1']);
    assert.strictEqual(server.userByUsername('bounduser').data.plots.length, 1);
  });

  await test('bindCredentials：未登录 / 用户名已存在 / 格式错误 / 网络失败兜底', async () => {
    await fresh();
    server.addPasswordUser('occupied', 'secret88', { nickname: '占用者' });
    let r = await account.bindCredentials({ username: 'someone', password: 'secret88' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, '请先登录');
    await account.login();
    r = await account.bindCredentials({ username: 'occupied', password: 'secret88' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, '用户名已存在');
    assert.strictEqual(account.getStatus().user.username, '', '失败不应写入用户名');
    r = await account.bindCredentials({ username: 'ab', password: 'secret88' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.reason.indexOf('用户名') > -1, r.reason);
    r = await account.bindCredentials({ username: 'validname', password: '123' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.reason.indexOf('密码') > -1, r.reason);
    assert.strictEqual(server.credentialsCalls, 1, '仅「用户名已存在」那次发了请求');
    server.down = true;
    r = await account.bindCredentials({ username: 'validname', password: 'secret88' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.reason.indexOf('无法连接服务器') > -1, r.reason);
    assert.strictEqual(account.getStatus().offline, true);
    server.down = false;
  });

  await test('游客：continueAsGuest 仅本机、不联网、不写 auth；登录/退出清游客；已登录调用不改变登录态', async () => {
    await fresh();
    const st = account.continueAsGuest();
    assert.strictEqual(st.guest, true);
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.mode, 'guest');
    assert.strictEqual(account.isGuest(), true);
    assert.ok(!storage.get('auth', null), '游客不写 auth/token');
    assert.strictEqual(server.calls.length, 0, '游客不联网');
    // 游客本地数据不同步
    await setLocal({ plots: [extraPlot('plot_guest_1')] });
    account.onLocalDataChanged();
    assert.strictEqual((await account.syncNow()).ok, false);
    assert.strictEqual((await account.pushData()).ok, false);
    await wait(120);
    assert.strictEqual(server.calls.length, 0, '游客不上传任何数据');
    // 登录后清游客
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    assert.strictEqual(account.isGuest(), false);
    assert.ok(!storage.get('authGuest', false), '登录后应清游客标记');
    assert.strictEqual(account.getStatus().guest, false);
    // 退出也清游客
    await account.logout();
    assert.strictEqual(account.isGuest(), false);
    assert.ok(!storage.get('authGuest', false));
    assert.strictEqual(account.getStatus().guest, false);
    // 已登录时调用 continueAsGuest 不改变登录态
    await account.login();
    const g2 = account.continueAsGuest();
    assert.strictEqual(g2.loggedIn, true);
    assert.strictEqual(g2.guest, false);
    assert.ok(!storage.get('authGuest', false));
  });

  await test('密码账号 401：清 auth、不自动重登、保留本机、提示「登录已失效」；重新密码登录后恢复', async () => {
    await fresh();
    const u = server.addPasswordUser('expiredpw', 'secret88', {
      nickname: '密码过期用户',
      plots: [{ id: 'plot_pw_keep', name: '保留' }],
    });
    storage.set('auth', { token: server.issueToken(u), mode: 'password', user: pubUser(u), lastSyncAt: Date.now() });
    await setLocal({ plots: [extraPlot('plot_pw_local')], settings: { nickname: '本机保留' } });
    server.invalidateTokens();
    const res = await account.refreshData();
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.indexOf('登录已失效') > -1, '应提示重新登录：' + res.reason);
    assert.ok(!storage.get('auth', null), '密码账号 401 应清 auth');
    assert.strictEqual(server.pwdLoginCalls, 0, '不得自动重新密码登录');
    assert.strictEqual(server.loginCalls, 0, '密码账号不得静默重登');
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.mode, 'none');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_pw_local'], '401 清 auth 但保留本机数据');
    // 用密码重新登录后恢复服务端数据
    const relogin = await account.loginWithPassword('expiredpw', 'secret88');
    assert.strictEqual(relogin.ok, true);
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_pw_keep', 'plot_pw_local'], '重新登录后合并服务端与本机记录');
  });

  await test('密码账号 bindCredentials 遇到 401：清 auth、不自动重登、中文提示', async () => {
    await fresh();
    const u = server.addPasswordUser('pwbind', 'secret88', { nickname: '待绑定', username: '' });
    storage.set('auth', { token: server.issueToken(u), mode: 'password', user: pubUser(u), lastSyncAt: Date.now() });
    server.invalidateTokens();
    const r = await account.bindCredentials({ username: 'newbindname', password: 'secret88' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.reason.indexOf('登录已失效') > -1, '应提示登录已失效：' + r.reason);
    assert.ok(!storage.get('auth', null), '401 应清 auth');
    assert.strictEqual(server.pwdLoginCalls, 0, '不得自动重登');
    assert.strictEqual(server.loginCalls, 0);
    assert.strictEqual(account.getStatus().loggedIn, false);
  });

  await test('logout：密码账号退出不重置 clientId、清 guest、不自动重登、保留设备偏好', async () => {
    await fresh();
    const u = server.addPasswordUser('pwlogout', 'secret88', { nickname: '密码用户', plots: [{ id: 'plot_pw_srv' }] });
    storage.set('authClientId', 'pw_client_keep_1');
    storage.set('auth', { token: server.issueToken(u), mode: 'password', user: pubUser(u), lastSyncAt: Date.now() });
    await setLocal({ plots: [extraPlot('plot_pw_srv')], settings: { nickname: '密码用户', fontScale: 'large' } });
    const res = await account.logout();
    assert.strictEqual(res.ok, true);
    assert.ok(!storage.get('auth', null));
    assert.strictEqual(storage.get('authClientId', ''), 'pw_client_keep_1', '密码账号退出不重置 clientId');
    assert.deepStrictEqual(storage.get('plots', []), []);
    assert.strictEqual(storage.get('settings', {}).fontScale, 'large', '设备偏好保留');
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.guest, false);
    assert.strictEqual(st.mode, 'none');
    const callsAfter = server.pwdLoginCalls + server.loginCalls;
    await wait(120);
    assert.strictEqual(server.pwdLoginCalls + server.loginCalls, callsAfter, '退出后不应自动重登');
    assert.ok(!storage.get('auth', null));
  });

  await test('密码账号本地变更可正常防抖推送；取消游客后登录不受影响', async () => {
    await fresh();
    server.addPasswordUser('pushuser', 'secret88', { nickname: '推送用户' });
    const lr = await account.loginWithPassword('pushuser', 'secret88');
    assert.strictEqual(lr.ok, true);
    const u = server.userByUsername('pushuser');
    const base = server.dataPuts;
    await setLocal({ plots: [extraPlot('plot_pw_push')] });
    account.onLocalDataChanged();
    await wait(1700);
    assert.strictEqual(server.dataPuts, base + 1, '应防抖推送一次');
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_pw_push']);
    // 未登录（无 auth）不在本机生成快照推送
    await account.logout();
    const baseAfterLogout = server.dataPuts;
    await setLocal({ plots: [extraPlot('plot_nobody')] });
    account.onLocalDataChanged();
    await wait(200);
    assert.strictEqual(server.dataPuts, baseAfterLogout, '未登录不应推送');
  });

  await test('apiBaseOverride：本机优先——不上传快照、applyServerData 不被服务端覆盖、退出登录保留', async () => {
    await fresh();
    storage.set('settings', { apiBaseOverride: 'http://192.168.1.50:8787', nickname: '本机', fontScale: 'large' });
    // 快照不包含服务器地址（设备级设置）
    const snap = account.collectLocalData();
    assert.strictEqual(snap.settings.apiBaseOverride, undefined, '快照不应上传服务器地址');
    assert.strictEqual(snap.settings.nickname, '本机');
    // applyServerData：服务端 settings 带旧地址也不覆盖本机
    storage.set('auth', { token: 'tk_override_x', mode: 'dev', user: { id: 1, nickname: '本机' }, lastSyncAt: 0 });
    account.applyServerData({
      plots: [],
      records: [],
      activities: [],
      settings: { apiBaseOverride: 'http://10.0.0.9:8787', regionKey: 'yantai' },
      voiceConfig: {},
    });
    assert.strictEqual(storage.get('settings', {}).apiBaseOverride, 'http://192.168.1.50:8787', '服务端旧地址不得覆盖本机');
    assert.strictEqual(storage.get('settings', {}).fontScale, 'large', '设备偏好保留');
    // 退出登录保留服务器地址
    await account.logout();
    assert.strictEqual(storage.get('settings', {}).apiBaseOverride, 'http://192.168.1.50:8787', '退出登录保留服务器地址');
    assert.strictEqual(storage.get('settings', {}).fontScale, 'large');
    // 本机没有 override 时，服务端值也不写入本机
    storage.set('settings', { nickname: '果农' });
    account.applyServerData({ settings: { apiBaseOverride: 'http://10.0.0.9:8787' } });
    assert.strictEqual(storage.get('settings', {}).apiBaseOverride, undefined, '服务端地址不应写入本机');
    // 清空用户数据（保留设备偏好）也不清 apiBaseOverride
    storage.set('settings', { nickname: '果农', apiBaseOverride: 'http://192.168.1.50:8787', fontScale: 'large' });
    await account.logout();
    assert.strictEqual(storage.get('settings', {}).apiBaseOverride, 'http://192.168.1.50:8787', '清空本机用户数据后服务器地址保留');
  });

  await test('网络失败原因：中文 + 当前服务器地址 + 排查/设置入口（微信登录 / 密码登录 / 注册 / 绑定凭据）', async () => {
    await fresh();
    server.down = true;
    const serverUrl = config.API.baseUrl;
    const r1 = await account.login();
    assert.strictEqual(r1.ok, false);
    assert.ok(r1.reason.indexOf('无法连接服务器') > -1, r1.reason);
    assert.ok(r1.reason.indexOf(serverUrl) > -1, '应含当前服务器地址：' + r1.reason);
    assert.ok(r1.reason.indexOf('设置服务器地址') > -1 || r1.reason.indexOf('修改服务器地址') > -1, '应含服务器地址设置入口：' + r1.reason);
    assert.ok(r1.reason.indexOf('WiFi') > -1, '应含排查提示：' + r1.reason);
    const r2 = await account.loginWithPassword('user01', 'secret88');
    assert.strictEqual(r2.ok, false);
    assert.ok(r2.reason.indexOf('无法连接服务器') > -1 && r2.reason.indexOf(serverUrl) > -1, r2.reason);
    const r3 = await account.registerWithPassword({ username: 'reguser', password: 'secret88' });
    assert.strictEqual(r3.ok, false);
    assert.ok(r3.reason.indexOf('无法连接服务器') > -1 && r3.reason.indexOf(serverUrl) > -1, r3.reason);
    // 绑定凭据：需登录后模拟断网
    server.down = false;
    const lr = await account.login();
    assert.strictEqual(lr.ok, true);
    server.down = true;
    const r4 = await account.bindCredentials({ username: 'binduser', password: 'secret88' });
    assert.strictEqual(r4.ok, false);
    assert.ok(r4.reason.indexOf('无法连接服务器') > -1 && r4.reason.indexOf(serverUrl) > -1, r4.reason);
  });

  console.log('\n' + '='.repeat(60));
  console.log('account 凭据/游客/restore 测试：通过 ' + passed + ' / ' + (passed + failed) + '，失败 ' + failed);
  console.log('='.repeat(60));
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('account 凭据测试异常中止：', e);
  process.exit(1);
});
