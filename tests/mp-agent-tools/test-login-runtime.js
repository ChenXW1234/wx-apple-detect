// Node 页面运行时测试：pages/login（登录 / 注册 / 微信一键登录 / 游客 / 已登录绑定 / 切换账号 / 服务器诊断与地址设置）
// mock wx + Page + 迷你 auth 后端；运行：node tests/mp-agent-tools/test-login-runtime.js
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

/* ---------------- mock 存储 / 日志 ---------------- */
const store = Object.create(null);
const log = {
  toast: [],
  reLaunch: [],
  nav: [],
  modal: 0,
  modalEditable: [],
  modalInput: '',
  modalInputConfirm: true,
  loading: 0,
  reqUrls: [],
};
function resetLog() {
  log.toast.length = 0;
  log.reLaunch.length = 0;
  log.nav.length = 0;
  log.modal = 0;
  log.modalEditable.length = 0;
  log.modalInput = '';
  log.modalInputConfirm = true;
  log.loading = 0;
  log.reqUrls.length = 0;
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

/* ---------------- 迷你 auth 后端 ---------------- */
const server = {
  users: Object.create(null),
  tokens: Object.create(null),
  seq: 0,
  down: false,
  healthDown: false,
  loginCalls: 0,
  pwdLoginCalls: 0,
  registerCalls: 0,
  credentialsCalls: 0,
  dataPuts: 0,
  logoutCalls: 0,
  reset() {
    this.users = Object.create(null);
    this.tokens = Object.create(null);
    this.seq = 0;
    this.down = false;
    this.healthDown = false;
    this.loginCalls = 0;
    this.pwdLoginCalls = 0;
    this.registerCalls = 0;
    this.credentialsCalls = 0;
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
    const t = 'lt_' + u.id + '_' + ++this.seq;
    this.tokens[t] = u.key;
    return t;
  },
  byToken(token) {
    const key = this.tokens[token];
    return key ? this.users[key] || null : null;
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
    createdAt: '2026-12-16 10:00',
    lastLoginAt: '2026-12-16 11:00',
  };
}
function cleanNick(v) {
  return (
    Array.from(String(v == null ? '' : v).trim())
      .slice(0, 12)
      .join('') || '果农'
  );
}
function extractToken(header) {
  const h = header || {};
  const raw = h.Authorization || h.authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(String(raw));
  return m ? m[1] : '';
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
    if (!u) u = server.addUser(key, { mode: 'dev' });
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
  const u = server.byToken(token);
  if (urlPath === '/api/auth/credentials' && method === 'POST') {
    server.credentialsCalls += 1;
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
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    return json(200, { ok: true, user: pubUser(u), data: clone(u.data) });
  }
  if (urlPath === '/api/auth/profile' && method === 'PUT') {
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
    server.dataPuts += 1;
    u.data = {
      plots: clone(body.plots),
      records: clone(body.records),
      activities: clone(body.activities),
      settings: clone(body.settings || {}),
      voiceConfig: clone(body.voiceConfig || {}),
    };
    return json(200, { ok: true });
  }
  if (urlPath === '/api/auth/logout' && method === 'POST') {
    if (!u) return json(401, { ok: false, reason: '登录已失效' });
    server.logoutCalls += 1;
    delete server.tokens[token];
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
    if (o.success) {
      setTimeout(() => {
        if (editable) o.success({ confirm: log.modalInputConfirm, cancel: !log.modalInputConfirm, content: log.modalInput });
        else o.success({ confirm: true, cancel: false });
      }, 0);
    }
  },
  showLoading: () => (log.loading += 1),
  hideLoading: () => {},
  vibrateShort: () => {},
  navigateTo: (o) => log.nav.push(o.url),
  reLaunch: (o) => log.reLaunch.push(o.url),
  navigateBack: () => {},
  nextTick: (fn) => setTimeout(fn, 0),
  getWindowInfo: () => ({ pixelRatio: 2, windowWidth: 375 }),
  getSystemInfoSync: () => ({ pixelRatio: 2 }),
  login: (o) => setTimeout(() => o.success && o.success({ code: 'login_rt_code' }), 0),
  request: (o) => {
    log.reqUrls.push(String(o.url || ''));
    const urlPath = String(o.url || '').replace(/^https?:\/\/[^/]+/, '');
    const method = String(o.method || 'GET').toUpperCase();
    const body = o.data && typeof o.data === 'object' ? o.data : {};
    const token = extractToken(o.header);
    setTimeout(() => {
      if (urlPath === '/api/health') {
        if (server.healthDown) return o.fail && o.fail({ errMsg: 'request:fail' });
        return o.success && o.success({ statusCode: 200, data: { ok: true, device: 'cpu', models: { engine: 'two-stage' } } });
      }
      if (urlPath.indexOf('/api/auth/') === 0) {
        if (server.down) return o.fail && o.fail({ errMsg: 'request:fail' });
        const out = route(method, urlPath, body, token);
        return o.success && o.success({ statusCode: out.status, data: out.data });
      }
      return o.success && o.success({ statusCode: 200, data: { ok: true } });
    }, 3);
  },
  uploadFile: (o) => {
    setTimeout(() => o.fail && o.fail({ errMsg: 'uploadFile:fail' }), 0);
  },
};

/* ---------------- 模块 / 页面实例化 ---------------- */
const storageMod = require(path.join(MP, 'utils/storage.js'));
const account = require(path.join(MP, 'services/account.js'));
const apiSvc = require(path.join(MP, 'services/api.js'));
const config = require(path.join(MP, 'config/index.js'));
const BASE = String(config.API.baseUrl || '').replace(/\/+$/, '');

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
  if (typeof page.onLoad === 'function') page.onLoad(options || {});
  return page;
}

async function freshAll() {
  Object.keys(store).forEach((k) => delete store[k]);
  resetLog();
  server.reset();
  account.__resetState();
  await wait(5);
}
function input(page, field, value) {
  page.onFieldInput({ currentTarget: { dataset: { field: field } }, detail: { value: value } });
}
function tailToast() {
  return log.toast[log.toast.length - 1] || '';
}
const settingsOf = () => storageMod.get('settings', {}) || {};
const overrideOf = () => String(settingsOf().apiBaseOverride || '');

/* ---------------- 用例 ---------------- */
(async () => {
  console.log('\n== pages/login 运行时（第六/七轮） ==');

  await check('静态：页面四件套 / page-meta / 事件与服务器诊断入口齐全', async () => {
    const dir = path.join(MP, 'pages/login');
    ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
      assert.ok(fs.existsSync(path.join(dir, f)), '缺少 ' + f);
    });
    const wxml = fs.readFileSync(path.join(dir, 'index.wxml'), 'utf8');
    const js = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
    const wxss = fs.readFileSync(path.join(dir, 'index.wxss'), 'utf8');
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    assert.strictEqual(json.usingComponents && typeof json.usingComponents === 'object', true, 'json 缺少 usingComponents');
    assert.ok(json.navigationBarTitleText && json.navigationBarTitleText.indexOf('登录') > -1, '导航标题');
    assert.ok(wxml.indexOf('<page-meta page-style="{{pageMetaStyle}}"></page-meta>') === 0, 'WXML 首节点应为 page-meta');
    assert.ok(js.indexOf("require('../../utils/font-scale')") > -1 && js.indexOf('pageMetaStyle') > -1, 'JS 应注入字号');
    assert.ok(!/font-size:\s*\d+rpx/.test(wxss), 'WXSS 字号应全部 calc 化');
    [
      'onTabTap',
      'onFieldInput',
      'onSubmit',
      'onWechatLogin',
      'onGuest',
      'onBindSubmit',
      'onSwitchAccount',
      'onGoHome',
      'onCheckServer',
      'onSetServer',
      'onResetServer',
      'checkServer',
      'saveServerAddress',
      'validateServerInput',
      'failWith',
    ].forEach((fn) => {
      assert.ok(new RegExp('(?:^|[^\\w$])' + fn + '\\s*\\(').test(js), '缺少处理函数 ' + fn);
    });
    ['微信一键登录', '游客体验', '为当前账号设置用户名与密码', '切换账号', '服务器连接', '设置服务器地址', '恢复默认', '登录', '注册'].forEach((txt) => {
      assert.ok(wxml.indexOf(txt) > -1, 'WXML 缺少文案：' + txt);
    });
    ['onWechatLogin', 'onGuest', 'onTabTap', 'onSubmit', 'onBindSubmit', 'onSwitchAccount', 'onSetServer', 'onCheckServer', 'onResetServer'].forEach((fn) => {
      assert.ok(wxml.indexOf(fn) > -1, 'WXML 缺少事件绑定 ' + fn);
    });
    assert.ok(wxml.indexOf('onUnload') === -1, 'WXML 不应绑定 onUnload');
  });

  await check('首屏：未登录 → 登录 tab + 服务器已连接（地址/状态）；无自动登录/跳转', async () => {
    await freshAll();
    const page = instantiate('login');
    page.onShow();
    await wait(120);
    assert.strictEqual(page.data.loggedIn, false);
    assert.strictEqual(page.data.tab, 'login');
    assert.strictEqual(page.data.loading, false);
    assert.strictEqual(server.loginCalls, 0, '进入登录页不应自动登录');
    assert.strictEqual(server.pwdLoginCalls, 0);
    assert.strictEqual(log.reLaunch.length, 0, '进入登录页不应自动跳转');
    assert.strictEqual(page.data.server.state, 'online');
    assert.strictEqual(page.data.server.stateText, '服务器已连接');
    assert.strictEqual(page.data.server.baseUrl, BASE);
    assert.ok(page.data.server.detail.indexOf('健康检查通过') > -1, page.data.server.detail);
    assert.strictEqual(page.data.server.tips.length, 4);
    assert.ok(log.reqUrls.some((u) => u.indexOf('/api/health') > -1), '进入页面应调用健康检查');
  });

  await check('tab 切换：登录 ↔ 注册（清空错误）', async () => {
    await freshAll();
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    page.onTabTap({ currentTarget: { dataset: { tab: 'register' } } });
    assert.strictEqual(page.data.tab, 'register');
    page.setData({ errorMsg: '测试错误', errorIsNetwork: true });
    page.onTabTap({ currentTarget: { dataset: { tab: 'login' } } });
    assert.strictEqual(page.data.tab, 'login');
    assert.strictEqual(page.data.errorMsg, '');
    assert.strictEqual(page.data.errorIsNetwork, false);
    page.onTabTap({ currentTarget: { dataset: { tab: 'unknown' } } });
    assert.strictEqual(page.data.tab, 'login');
  });

  await check('客户端校验：登录用户名/密码、注册确认密码/昵称；中文提示且不发请求', async () => {
    await freshAll();
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    // 空提交
    page.onSubmit();
    assert.strictEqual(page.data.errorMsg, '请输入用户名');
    assert.strictEqual(page.data.errorIsNetwork, false);
    // 用户名格式
    input(page, 'loginForm.username', 'ab');
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    assert.strictEqual(page.data.errorMsg, '用户名需为 3~20 位字母、数字或下划线');
    // 密码格式
    input(page, 'loginForm.username', 'laozhang');
    input(page, 'loginForm.password', '123');
    page.onSubmit();
    assert.strictEqual(page.data.errorMsg, '密码长度需为 6~32 位');
    assert.strictEqual(server.pwdLoginCalls, 0, '校验失败不应发登录请求');
    // 注册：两次密码不一致
    page.onTabTap({ currentTarget: { dataset: { tab: 'register' } } });
    input(page, 'registerForm.username', 'newfarmer');
    input(page, 'registerForm.password', 'secret88');
    input(page, 'registerForm.confirmPassword', 'secret99');
    page.onSubmit();
    assert.strictEqual(page.data.errorMsg, '两次输入的密码不一致');
    assert.strictEqual(server.registerCalls, 0, '校验失败不应发注册请求');
    // 昵称超过 12 字（模拟异常输入）
    page.setData({ 'registerForm.nickname': '一二三四五六七八九十甲乙丙丁' });
    input(page, 'registerForm.confirmPassword', 'secret88');
    page.onSubmit();
    assert.strictEqual(page.data.errorMsg, '昵称最多 12 个字');
    assert.strictEqual(server.registerCalls, 0);
    // 输入时清空错误
    input(page, 'registerForm.nickname', '新果农');
    assert.strictEqual(page.data.errorMsg, '');
    assert.strictEqual(page.data.nicknameCount, 3, '昵称计数');
  });

  await check('密码登录失败：展示后端真实原因「用户名或密码错误」，不写 auth、不跳动', async () => {
    await freshAll();
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    input(page, 'loginForm.username', 'laozhang');
    input(page, 'loginForm.password', 'wrongpass');
    page.onSubmit();
    await wait(120);
    assert.strictEqual(page.data.errorMsg, '用户名或密码错误');
    assert.strictEqual(page.data.errorIsNetwork, false);
    assert.ok(log.toast.indexOf('用户名或密码错误') > -1, '应 toast 真实原因：' + log.toast.join('|'));
    assert.strictEqual(page.data.loading, false);
    assert.ok(!storageMod.get('auth', null), '失败不写 auth');
    assert.strictEqual(page.data.loggedIn, false);
    assert.strictEqual(log.reLaunch.length, 0);
    assert.strictEqual(server.pwdLoginCalls, 1);
    // 防重复提交：loading 中再次点击不会重复请求
    await freshAll();
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    const page2 = instantiate('login');
    page2.onShow();
    await wait(80);
    input(page2, 'loginForm.username', 'laozhang');
    input(page2, 'loginForm.password', 'secret88');
    page2.onSubmit();
    page2.onSubmit();
    page2.onSubmit();
    await wait(160);
    assert.strictEqual(server.pwdLoginCalls, 1, '防重复提交应只发 1 次登录请求');
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index'], '成功应 reLaunch 首页');
    assert.strictEqual(account.getStatus().loggedIn, true);
    assert.strictEqual(account.getStatus().mode, 'password');
    assert.ok(log.toast.indexOf('登录成功') > -1, '成功 toast：' + log.toast.join('|'));
  });

  await check('密码登录成功：toast「登录成功」+ reLaunch 首页 + 拉取个人库；游客标记清除', async () => {
    await freshAll();
    server.addPasswordUser('laozhang', 'secret88', {
      nickname: '张师傅',
      plots: [{ id: 'plot_pw1', name: '密码账号果园' }],
      records: [{ id: 'rec_pw1', plotId: 'plot_pw1', total: 5 }],
      settings: { nickname: '张师傅', activePlotId: 'plot_pw1' },
    });
    account.continueAsGuest();
    assert.strictEqual(account.isGuest(), true);
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    assert.strictEqual(page.data.guest, true, '游客进入登录页应识别游客态');
    input(page, 'loginForm.username', 'laozhang');
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    await wait(180);
    assert.strictEqual(page.data.errorMsg, '');
    assert.ok(log.toast.indexOf('登录成功') > -1, '成功 toast：' + log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    assert.strictEqual(account.getStatus().loggedIn, true);
    assert.strictEqual(account.getStatus().mode, 'password');
    assert.strictEqual(account.getStatus().user.username, 'laozhang');
    assert.strictEqual(account.isGuest(), false, '登录后应清游客标记');
    assert.ok(!storageMod.get('authGuest', false));
    assert.deepStrictEqual(storageMod.get('plots', []).map((p) => p.id), ['plot_pw1'], '应拉取服务端覆盖本机');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '张师傅');
  });

  await check('注册成功：校验通过 → 推送本机非示例数据 → toast「注册成功」+ reLaunch 首页 + mode=password', async () => {
    await freshAll();
    storageMod.set('plots', [{ id: 'plot_local1', name: '我的果园' }]);
    storageMod.set('records', [{ id: 'rec_local1', plotId: 'plot_local1', total: 6 }]);
    storageMod.set('activities', [{ id: 'act_local1', plotId: 'plot_local1', title: '修剪' }]);
    storageMod.set('settings', { nickname: '旧本机昵称', regionKey: 'yantai', fontScale: 'large' });
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    page.onTabTap({ currentTarget: { dataset: { tab: 'register' } } });
    input(page, 'registerForm.username', 'newfarmer');
    input(page, 'registerForm.password', 'secret88');
    input(page, 'registerForm.confirmPassword', 'secret88');
    input(page, 'registerForm.nickname', '新果农');
    page.onSubmit();
    await wait(220);
    assert.strictEqual(page.data.errorMsg, '');
    assert.ok(log.toast.indexOf('注册成功') > -1, '成功 toast：' + log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'password');
    assert.strictEqual(st.user.username, 'newfarmer');
    assert.strictEqual(st.user.nickname, '新果农');
    const u = server.userByUsername('newfarmer');
    assert.ok(u, '服务端应创建账号');
    assert.deepStrictEqual(u.data.plots.map((p) => p.id), ['plot_local1'], '应推送本机非示例数据');
    assert.deepStrictEqual(u.data.records.map((r) => r.id), ['rec_local1']);
    assert.deepStrictEqual(u.data.activities.map((a) => a.id), ['act_local1']);
    assert.deepStrictEqual(storageMod.get('plots', []).map((p) => p.id), ['plot_local1'], '本机数据保留');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '新果农');
    assert.strictEqual(storageMod.get('settings', {}).fontScale, 'large', '设备偏好保留');
    assert.strictEqual(server.registerCalls, 1);
  });

  await check('注册失败：重复用户名 → 展示「用户名已存在」，保留表单不跳动', async () => {
    await freshAll();
    server.addPasswordUser('takenname', 'secret88', { nickname: '已存在' });
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    page.onTabTap({ currentTarget: { dataset: { tab: 'register' } } });
    input(page, 'registerForm.username', 'takenname');
    input(page, 'registerForm.password', 'secret88');
    input(page, 'registerForm.confirmPassword', 'secret88');
    page.onSubmit();
    await wait(120);
    assert.strictEqual(page.data.errorMsg, '用户名已存在');
    assert.strictEqual(page.data.errorIsNetwork, false);
    assert.ok(log.toast.indexOf('用户名已存在') > -1, log.toast.join('|'));
    assert.strictEqual(page.data.loading, false);
    assert.strictEqual(page.data.tab, 'register', '失败应保留在注册表单');
    assert.strictEqual(page.data.registerForm.username, 'takenname', '失败应保留输入');
    assert.strictEqual(log.reLaunch.length, 0);
    assert.ok(!storageMod.get('auth', null));
  });

  await check('微信一键登录成功（dev）：toast + reLaunch 首页；失败展示真实原因（非网络不提示设置入口）', async () => {
    await freshAll();
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    input(page, 'loginForm.username', 'x');
    page.onWechatLogin();
    await wait(220);
    assert.ok(log.toast.indexOf('登录成功') > -1, log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    assert.strictEqual(account.getStatus().loggedIn, true);
    assert.strictEqual(account.getStatus().mode, 'dev');
    // 失败：服务端返回真实 reason
    await freshAll();
    server.down = true;
    server.healthDown = true; // 后端完全不可达（auth + health 均失败）
    const page2 = instantiate('login');
    page2.onShow();
    await wait(80);
    page2.onWechatLogin();
    await wait(180);
    const msg = page2.data.errorMsg;
    assert.ok(msg.indexOf('无法连接服务器') > -1, '网络失败文案：' + msg);
    assert.ok(msg.indexOf(BASE) > -1, '网络失败应含服务器地址：' + msg);
    assert.ok(msg.indexOf('服务器地址') > -1, '网络失败应提示服务器地址设置入口：' + msg);
    assert.strictEqual(page2.data.errorIsNetwork, true, '网络失败应显示设置入口');
    assert.ok(log.toast.indexOf(msg) > -1, 'toast 应显示真实原因');
    await wait(80);
    assert.strictEqual(page2.data.server.state, 'offline', '失败后应同步刷新服务器状态');
    assert.strictEqual(page2.data.server.stateText, '无法连接服务器');
    assert.strictEqual(page2.data.wechatLoading, false);
    assert.strictEqual(page2.data.loading, false);
    // 重试（健康检查）恢复
    server.healthDown = false;
    server.down = false;
    log.toast.length = 0;
    page2.onCheckServer();
    await wait(120);
    assert.strictEqual(page2.data.server.state, 'online');
    assert.ok(tailToast().indexOf('服务器已连接') > -1, log.toast.join('|'));
    // 服务端业务失败（非网络）：errorIsNetwork=false
    await freshAll();
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    const page3 = instantiate('login');
    page3.onShow();
    await wait(80);
    input(page3, 'loginForm.username', 'laozhang');
    input(page3, 'loginForm.password', 'badpass');
    page3.onSubmit();
    await wait(120);
    assert.strictEqual(page3.data.errorMsg, '用户名或密码错误');
    assert.strictEqual(page3.data.errorIsNetwork, false, '业务失败不应显示网络设置入口');
  });

  await check('游客体验：continueAsGuest + toast「仅本机」+ reLaunch 首页；不写 token、不联网登录', async () => {
    await freshAll();
    const page = instantiate('login');
    page.onShow();
    await wait(80);
    page.onGuest();
    await wait(80);
    assert.strictEqual(account.isGuest(), true);
    const st = account.getStatus();
    assert.strictEqual(st.guest, true);
    assert.strictEqual(st.loggedIn, false);
    assert.strictEqual(st.mode, 'guest');
    assert.ok(!storageMod.get('auth', null), '游客不写 auth/token');
    assert.strictEqual(server.loginCalls, 0);
    assert.strictEqual(server.pwdLoginCalls, 0);
    assert.ok(log.toast.join('|').indexOf('仅本机保存，不同步') > -1, '应提示仅本机不同步：' + log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    assert.strictEqual(page.data.guestLoading, false);
    // 游客仍可从登录页再登录
    page.onShow();
    await wait(100);
    assert.strictEqual(page.data.loggedIn, false);
    assert.strictEqual(page.data.guest, true, '游客进入登录页应显示游客态');
  });

  await check('已登录状态：显示当前账号（昵称/模式/未设置用户名）+ 绑定表单 + 切换账号入口', async () => {
    await freshAll();
    await account.login();
    const page = instantiate('login');
    page.onShow();
    await wait(120);
    assert.strictEqual(page.data.loggedIn, true);
    assert.strictEqual(page.data.mode, 'dev');
    assert.strictEqual(page.data.modeText, '开发者模式');
    assert.strictEqual(page.data.account.nickname, '果农');
    assert.strictEqual(page.data.hasUsername, false);
    assert.strictEqual(page.data.usernameText, '未设置用户名');
    assert.strictEqual(page.data.bindForm.username, '');
    assert.strictEqual(page.data.server.state, 'online', '已登录也显示服务器连接');
  });

  await check('为当前账号设置用户名与密码：校验 → 成功 toast「用户名与密码已设置」→ 回首页；用户名已存在/网络失败兜底', async () => {
    await freshAll();
    server.addPasswordUser('occupied', 'secret88', { nickname: '占用者' });
    await account.login();
    const uid = account.getStatus().user.id;
    const page = instantiate('login');
    page.onShow();
    await wait(120);
    // 校验
    input(page, 'bindForm.username', 'ab');
    input(page, 'bindForm.password', 'secret88');
    page.onBindSubmit();
    await wait(40);
    assert.ok(page.data.errorMsg.indexOf('用户名') > -1, page.data.errorMsg);
    assert.strictEqual(server.credentialsCalls, 0, '校验失败不发请求');
    // 用户名已存在
    input(page, 'bindForm.username', 'occupied');
    page.onBindSubmit();
    await wait(120);
    assert.strictEqual(page.data.errorMsg, '用户名已存在');
    assert.strictEqual(page.data.errorIsNetwork, false);
    assert.strictEqual(page.data.hasUsername, false, '失败不显示已绑定');
    // 网络失败
    server.down = true;
    server.healthDown = true;
    input(page, 'bindForm.username', 'bounduser');
    page.onBindSubmit();
    await wait(180);
    assert.ok(page.data.errorMsg.indexOf('无法连接服务器') > -1, page.data.errorMsg);
    assert.ok(page.data.errorMsg.indexOf(BASE) > -1, page.data.errorMsg);
    assert.strictEqual(page.data.errorIsNetwork, true, '网络失败应给设置入口');
    await wait(80);
    assert.strictEqual(page.data.server.state, 'offline');
    server.down = false;
    server.healthDown = false;
    // 成功
    log.toast.length = 0;
    log.reLaunch.length = 0;
    page.onBindSubmit();
    await wait(200);
    assert.ok(log.toast.indexOf('用户名与密码已设置') > -1, log.toast.join('|'));
    assert.strictEqual(page.data.hasUsername, true);
    assert.strictEqual(page.data.usernameText, 'bounduser');
    assert.strictEqual(page.data.bindForm.password, '', '成功后清空密码输入');
    assert.strictEqual(page.data.errorMsg, '');
    const st = account.getStatus();
    assert.strictEqual(st.user.username, 'bounduser');
    assert.strictEqual(st.user.id, uid, '绑定不得改变 uid');
    assert.strictEqual(server.userByUsername('bounduser').id, uid);
    assert.strictEqual(log.reLaunch.length, 0, '绑定成功先显示成功，不立即跳转');
    await wait(900);
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index'], '绑定成功后回首页');
  });

  await check('切换账号：确认 → logout 后停留登录/注册表单且不自动重登；可用绑定用户名密码登录同一账号', async () => {
    await freshAll();
    await account.login();
    const uid = account.getStatus().user.id;
    const bind = await account.bindCredentials({ username: 'switchuser', password: 'secret88' });
    assert.strictEqual(bind.ok, true);
    // 给该账号造一点云端数据，验证切换后密码登录仍能恢复
    storageMod.set('plots', [{ id: 'plot_switch', name: '切换前果园' }]);
    await account.pushData();
    const page = instantiate('login');
    page.onShow();
    await wait(120);
    assert.strictEqual(page.data.loggedIn, true);
    assert.strictEqual(page.data.usernameText, 'switchuser');
    log.reLaunch.length = 0;
    page.onSwitchAccount();
    await wait(220);
    assert.strictEqual(account.getStatus().loggedIn, false, '切换账号应退出登录');
    assert.ok(!storageMod.get('auth', null), '应清除 auth');
    assert.strictEqual(page.data.loggedIn, false);
    assert.strictEqual(page.data.tab, 'login');
    assert.strictEqual(page.data.errorMsg, '');
    assert.strictEqual(page.data.loginForm.username, '', '表单应清空');
    assert.strictEqual(page.data.bindForm.username, '', '绑定表单应清空');
    assert.ok(log.toast.indexOf('已退出当前账号') > -1, log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, [], '切换账号应停留在登录页，不自动跳转');
    // 用刚绑定的用户名密码登录：同一 uid 与数据恢复
    input(page, 'loginForm.username', 'switchuser');
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    await wait(220);
    assert.strictEqual(page.data.errorMsg, '');
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    const st = account.getStatus();
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.mode, 'password');
    assert.strictEqual(st.user.id, uid, '密码登录应回到同一账号');
    assert.strictEqual(st.user.username, 'switchuser');
    assert.deepStrictEqual(storageMod.get('plots', []).map((p) => p.id), ['plot_switch'], '数据恢复');
  });

  await check('设置服务器地址（登录页）：校验 / 去尾斜杠 / 写 settings.apiBaseOverride / 重新检测 / 恢复默认；请求走新地址', async () => {
    await freshAll();
    storageMod.set('settings', { nickname: '果农', fontScale: 'large', regionKey: 'yantai' });
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    const page = instantiate('login');
    page.onShow();
    await wait(100);
    assert.strictEqual(page.data.server.baseUrl, BASE);
    assert.strictEqual(page.data.server.canReset, false);
    // 非法协议
    log.modalEditable.length = 0;
    log.toast.length = 0;
    log.modalInput = 'ftp://192.168.1.66:8787';
    page.onSetServer();
    await wait(80);
    assert.deepStrictEqual(log.modalEditable, [true], '应使用可编辑弹窗');
    assert.ok(tailToast().indexOf('http:// 或 https://') > -1, log.toast.join('|'));
    assert.strictEqual(overrideOf(), '', '非法地址不应保存');
    // 空 / 仅协议
    log.toast.length = 0;
    log.modalInput = '';
    page.onSetServer();
    await wait(80);
    assert.ok(tailToast().indexOf('请输入服务器地址') > -1, log.toast.join('|'));
    log.toast.length = 0;
    log.modalInput = 'http://';
    page.onSetServer();
    await wait(80);
    assert.ok(tailToast().indexOf('地址格式不正确') > -1, log.toast.join('|'));
    assert.strictEqual(overrideOf(), '');
    // 合法地址（带尾斜杠 → 去掉）
    log.toast.length = 0;
    log.modalInput = 'http://192.168.1.66:8787/';
    page.onSetServer();
    await wait(150);
    assert.strictEqual(overrideOf(), 'http://192.168.1.66:8787', '应保存并去尾斜杠');
    assert.strictEqual(storageMod.get('settings', {}).fontScale, 'large', '其它 settings 字段保留');
    assert.strictEqual(storageMod.get('settings', {}).nickname, '果农');
    assert.strictEqual(apiSvc.baseUrl(), 'http://192.168.1.66:8787');
    assert.strictEqual(page.data.server.baseUrl, 'http://192.168.1.66:8787', '应刷新显示');
    assert.strictEqual(page.data.server.canReset, true);
    assert.strictEqual(page.data.server.state, 'online', '保存后应重新检测');
    assert.ok(log.toast.join('|').indexOf('已保存并重新检测') > -1, log.toast.join('|'));
    // 之后的登录请求应走新地址
    log.reqUrls.length = 0;
    input(page, 'loginForm.username', 'laozhang');
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    await wait(180);
    assert.ok(
      log.reqUrls.some((u) => u.indexOf('http://192.168.1.66:8787/api/auth/login') === 0),
      '登录请求应走覆盖地址：' + log.reqUrls.join(' | ')
    );
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    // 恢复默认
    await freshAll();
    const page2 = instantiate('login');
    page2.onShow();
    await wait(80);
    log.toast.length = 0;
    log.modalInput = 'http://192.168.1.66:8787';
    page2.onSetServer();
    await wait(150);
    assert.strictEqual(overrideOf(), 'http://192.168.1.66:8787');
    log.toast.length = 0;
    page2.onResetServer();
    await wait(150);
    assert.strictEqual(overrideOf(), '', '恢复默认应清覆盖');
    assert.strictEqual(apiSvc.baseUrl(), BASE);
    assert.strictEqual(page2.data.server.baseUrl, BASE);
    assert.strictEqual(page2.data.server.canReset, false);
    assert.ok(log.toast.join('|').indexOf('已恢复默认地址并重新检测') > -1, log.toast.join('|'));
    log.modalInput = '';
  });

  await check('真实问题链路：登录失败（服务器不可达）→ 显示真实原因+地址+设置入口 → 改地址 → 重试成功', async () => {
    await freshAll();
    server.addPasswordUser('laozhang', 'secret88', { nickname: '张师傅' });
    const page = instantiate('login');
    page.onShow();
    await wait(100);
    server.down = true;
    server.healthDown = true;
    input(page, 'loginForm.username', 'laozhang');
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    await wait(180);
    const msg = page.data.errorMsg;
    assert.ok(msg.indexOf('无法连接服务器') > -1, '应显示无法连接：' + msg);
    assert.ok(msg.indexOf(BASE) > -1, '应显示当前服务器地址：' + msg);
    assert.ok(msg.indexOf('服务器地址') > -1, '应提示去设置服务器地址：' + msg);
    assert.strictEqual(page.data.errorIsNetwork, true, '应显示设置入口');
    assert.ok(log.toast.indexOf(msg) > -1, 'toast 应展示真实原因');
    await wait(80);
    assert.strictEqual(page.data.server.state, 'offline');
    assert.strictEqual(page.data.server.stateText, '无法连接服务器');
    assert.strictEqual(page.data.tips ? page.data.tips.length : page.data.server.tips.length, 4);
    assert.ok(page.data.server.tips.join('').indexOf('start.cmd') > -1);
    // 通过错误区/服务器区的「设置服务器地址」修改地址
    log.toast.length = 0;
    log.modalInput = 'http://192.168.1.66:8787/';
    page.onSetServer();
    await wait(160);
    log.modalInput = '';
    assert.strictEqual(overrideOf(), 'http://192.168.1.66:8787');
    assert.strictEqual(page.data.errorMsg, '', '改地址后应清除旧错误');
    assert.strictEqual(page.data.errorIsNetwork, false);
    // 服务器恢复 + 重试登录
    server.down = false;
    server.healthDown = false;
    log.toast.length = 0;
    log.reLaunch.length = 0;
    log.reqUrls.length = 0;
    input(page, 'loginForm.password', 'secret88');
    page.onSubmit();
    await wait(240);
    assert.strictEqual(page.data.errorMsg, '');
    assert.ok(log.toast.indexOf('登录成功') > -1, log.toast.join('|'));
    assert.deepStrictEqual(log.reLaunch, ['/pages/home/index']);
    assert.strictEqual(account.getStatus().loggedIn, true);
    assert.strictEqual(account.getStatus().user.username, 'laozhang');
    assert.ok(
      log.reqUrls.some((u) => u.indexOf('http://192.168.1.66:8787/api/auth/login') === 0),
      '重试应走新地址：' + log.reqUrls.join(' | ')
    );
  });

  console.log('\n' + '='.repeat(60));
  console.log('login 页面运行时测试：PASS ' + passed + ' / FAIL ' + failed + '（共 ' + (passed + failed) + ' 项）');
  console.log('='.repeat(60));
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('login 运行时测试异常中止：', e);
  process.exit(1);
});
