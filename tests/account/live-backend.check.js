// tests/account/live-backend.check.js — 与真实后端联调（可选，不依赖真实网络自动化；后端未运行则跳过）
// 用法：先启动后端（server/start.ps1 或 uvicorn app:app --host 0.0.0.0 --port 8787），再运行：
//   node tests/account/live-backend.check.js
// 覆盖：restore 不自动登录 + 游客 + 一键登录（dev/微信）、资料（昵称+头像上传）、推快照、服务端核对、清本机后 refreshData 恢复、
//       401 自动重登重试、logout、离线降级；第六/七轮：注册 / 密码登录 / 绑定凭据 / 密码账号 401 / 网络失败原因。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const req = (rel) => require(path.join(MP, rel));
const config = req('config/index');
const BASE = String(config.API.baseUrl || '').replace(/\/+$/, '');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  if (typeof fetch !== 'function') {
    console.log('SKIP：当前 Node 无 fetch（需 Node 18+），跳过真实后端联调');
    return 0;
  }
  let healthOk = false;
  try {
    const r = await fetch(BASE + '/api/health');
    const d = await r.json();
    healthOk = !!(d && d.ok);
  } catch (e) {
    healthOk = false;
  }
  if (!healthOk) {
    console.log('SKIP：后端未运行（' + BASE + '/api/health 不可达），跳过真实后端联调；先启动 server 再运行本脚本');
    return 0;
  }
  console.log('后端在线：' + BASE);

  /* ---- 真实 fetch 版 wx mock ---- */
  const store = Object.create(null);
  let loginCode = 'live_code_' + Date.now();
  function authHeaderOf(header) {
    const h = header || {};
    const raw = h.Authorization || h.authorization || '';
    const m = /^Bearer\s+(.+)$/.exec(String(raw));
    return m ? 'Bearer ' + m[1] : '';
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
    login: (o) => setTimeout(() => o.success && o.success({ code: loginCode }), 0),
    request: (o) => {
      const method = String(o.method || 'GET').toUpperCase();
      const headers = Object.assign({ 'Content-Type': 'application/json' }, o.header || {});
      const opt = { method: method, headers: headers };
      if (method !== 'GET' && o.data !== undefined) opt.body = JSON.stringify(o.data);
      fetch(o.url, opt)
        .then(async (res) => {
          let data = null;
          try {
            data = await res.json();
          } catch (e) {
            data = null;
          }
          if (o.success) o.success({ statusCode: res.status, data: data });
        })
        .catch(() => {
          if (o.fail) o.fail({ errMsg: 'request:fail' });
        });
    },
    uploadFile: (o) => {
      try {
        const buf = fs.readFileSync(o.filePath);
        const fd = new FormData();
        fd.append(o.name || 'image', new Blob([buf], { type: 'image/png' }), path.basename(o.filePath));
        const headers = {};
        if (o.header && o.header.Authorization) headers.Authorization = o.header.Authorization;
        fetch(o.url, { method: 'POST', headers: headers, body: fd })
          .then(async (res) => {
            const text = await res.text();
            if (o.success) o.success({ statusCode: res.status, data: text });
          })
          .catch(() => {
            if (o.fail) o.fail({ errMsg: 'uploadFile:fail' });
          });
      } catch (e) {
        if (o.fail) o.fail({ errMsg: 'uploadFile:fail', errMsg2: e.message });
      }
    },
  };

  const storage = req('utils/storage');
  const account = req('services/account');

  let passed = 0;
  async function step(name, fn) {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  }

  // 独立 clientId（dev 模式下后端按 clientId 建账号）；微信模式下同 code 共用 openid
  storage.set('authClientId', 'livechk_' + Date.now());

  let status = null;
  await step('restore 无 token：不自动登录/不注册；游客可只读体验且不写 token；清游客后一键登录建库', async () => {
    const st0 = await account.restore();
    assert.strictEqual(st0.loggedIn, false, '无 token 不应自动登录');
    assert.ok(!storage.get('auth', null), '不应写入 auth');
    // 游客：不联网、不写 auth
    const g = account.continueAsGuest();
    assert.strictEqual(g.guest, true, '游客态应生效');
    assert.strictEqual(g.mode, 'guest');
    assert.ok(!storage.get('auth', null), '游客不写 auth');
    assert.strictEqual(account.isGuest(), true);
    account.clearGuest();
    assert.strictEqual(account.isGuest(), false);
    // 一键登录（微信/开发者）
    const res = await account.login();
    assert.strictEqual(res.ok, true, '一键登录应成功：' + res.reason);
    status = account.getStatus();
    assert.strictEqual(status.loggedIn, true, '应登录');
    assert.ok(status.mode === 'dev' || status.mode === 'wechat', 'mode=' + status.mode);
    assert.ok(status.lastSyncAt > 0, '应有 lastSyncAt');
    assert.ok(storage.get('auth', {}).token, '应保存 token');
    assert.strictEqual(account.isGuest(), false);
    console.log('       mode=' + status.mode + ' uid=' + (status.user && status.user.id) + ' nickname=' + (status.user && status.user.nickname));
  });

  async function writeLocal(data) {
    const orig = account.onLocalDataChanged;
    account.onLocalDataChanged = function () {};
    try {
      Object.keys(data || {}).forEach((k) => storage.set(k, data[k]));
      await sleep(20);
    } finally {
      account.onLocalDataChanged = orig;
    }
  }

  await step('更新资料：昵称 trim + 头像 chooseAvatar 临时文件上传到 /api/auth/avatar', async () => {
    const localAvatar = path.join(MP, 'images', 'logo.png');
    const res = await account.updateProfile({ nickname: '  联调果农  ', avatarTempPath: localAvatar });
    assert.strictEqual(res.ok, true, '资料更新应成功：' + JSON.stringify(res.reason || ''));
    const u = account.getStatus().user;
    assert.strictEqual(u.nickname, '联调果农', '昵称应 trim 并落库');
    assert.ok(/^\/api\/avatar\/\d+\?v=/.test(u.avatar), '头像应为服务端路径：' + u.avatar);
    const img = await fetch(BASE + u.avatar);
    assert.strictEqual(img.status, 200, '头像地址应可访问');
    assert.ok((await img.arrayBuffer()).byteLength > 0, '头像应有字节');
  });

  await step('推快照：本机用户数据（非示例）PUT /api/auth/data', async () => {
    await writeLocal({
      plots: [{ id: 'plot_live_1', name: '联调果园', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai' }],
      records: [{ id: 'rec_live_1', plotId: 'plot_live_1', total: 8, createdAtTs: 1766000000000 }],
      activities: [{ id: 'act_live_1', plotId: 'plot_live_1', title: '联调农事' }],
      settings: Object.assign({}, storage.get('settings', {}), { nickname: '联调果农', regionKey: 'yantai', activePlotId: 'plot_live_1' }),
    });
    const res = await account.pushData();
    assert.strictEqual(res.ok, true, '推送应成功');
  });

  await step('服务端核对：GET /api/auth/me 与推送内容一致', async () => {
    const token = storage.get('auth', {}).token;
    const r = await fetch(BASE + '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
    const me = await r.json();
    assert.strictEqual(r.status, 200);
    assert.strictEqual(me.ok, true);
    assert.strictEqual(me.user.nickname, '联调果农');
    assert.ok(me.user.avatar && me.user.avatar.indexOf('/api/avatar/') === 0, '服务端应有头像');
    assert.deepStrictEqual(me.data.plots.map((p) => p.id), ['plot_live_1']);
    assert.deepStrictEqual(me.data.records.map((x) => x.id), ['rec_live_1']);
    assert.deepStrictEqual(me.data.activities.map((x) => x.id), ['act_live_1']);
  });

  await step('换设备模拟：清空本机 → refreshData 从云端恢复地块/记录/资料', async () => {
    await writeLocal({ plots: [], records: [], activities: [], settings: { nickname: '果农', regionKey: 'yantai' } });
    const res = await account.refreshData();
    assert.strictEqual(res.ok, true, '拉取应成功');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_live_1'], '应恢复地块');
    assert.deepStrictEqual(storage.get('records', []).map((x) => x.id), ['rec_live_1'], '应恢复记录');
    assert.strictEqual(storage.get('settings', {}).nickname, '联调果农', '应恢复资料昵称');
  });

  await step('401 自动重登：破坏 token 后 refreshData 仍成功并换新 token', async () => {
    const before = storage.get('auth', {}).token;
    const a = storage.get('auth', {});
    a.token = 'invalid_token_live_check';
    storage.set('auth', a);
    const res = await account.refreshData();
    assert.strictEqual(res.ok, true, '401 后应自动重登并重试成功');
    const after = storage.get('auth', {}).token;
    assert.ok(after && after !== before && after !== 'invalid_token_live_check', '应换新 token');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_live_1']);
  });

  await step('离线降级：baseUrl 不可达时 restore 不阻塞、保留本机与登录态、状态 offline；网络失败原因含服务器地址', async () => {
    const goodBase = config.API.baseUrl;
    const goodTimeout = config.API.timeout;
    config.API.baseUrl = 'http://127.0.0.1:1';
    config.API.timeout = 1200;
    try {
      const st = await account.restore();
      assert.strictEqual(st.offline, true, '应进入离线态');
      assert.strictEqual(st.loggedIn, true, '离线应保留登录态');
      assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_live_1'], '离线应保留本机数据');
      const sync = await account.syncNow();
      assert.strictEqual(sync.ok, false, '离线 syncNow 应返回 ok:false');
      // 离线时密码登录失败：原因含「无法连接服务器」与设置入口提示
      const fail = await account.loginWithPassword('nobody_live', 'secret88');
      assert.strictEqual(fail.ok, false);
      assert.ok(fail.reason.indexOf('无法连接服务器') > -1, '应提示无法连接：' + fail.reason);
    } finally {
      config.API.baseUrl = goodBase;
      config.API.timeout = goodTimeout;
    }
  });

  await step('恢复后重登 + 退出登录（清本机用户数据，云端个人库保留）', async () => {
    const res = await account.login();
    assert.strictEqual(res.ok, true, '恢复后应可重新登录');
    assert.strictEqual(account.getStatus().offline, false);
    const out = await account.logout();
    assert.strictEqual(out.ok, true);
    assert.ok(!storage.get('auth', null), '应清 auth');
    assert.deepStrictEqual(storage.get('plots', []), [], '应清本机用户数据');
    // 微信模式同一 code 再登录可恢复；dev 模式退出重置 clientId（按契约成为新账号）
    const again = await account.login();
    assert.strictEqual(again.ok, true, '退出后应可再次登录');
    if (again.mode === 'wechat') {
      assert.strictEqual(again.isNew, false, '微信模式同 openid 应为老用户');
      assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_live_1'], '微信模式应恢复云端地块');
    } else {
      assert.strictEqual(again.isNew, true, 'dev 模式退出重置 clientId 后为新账号');
      assert.deepStrictEqual(storage.get('plots', []), [], '新账号空数据');
    }
  });

  await step('用户名密码：注册（推送本机数据）→ 密码登录 → 绑定/修改凭据 → 同 uid 保留；密码账号 401 不自动重登', async () => {
    const uname = 'live_' + Date.now().toString(36).slice(-6);
    await writeLocal({
      plots: [{ id: 'plot_live_pw', name: '密码联调果园', varietyKey: 'fuji', regionKey: 'yantai' }],
      records: [],
      activities: [],
      settings: { nickname: '密码联调果农', regionKey: 'yantai', activePlotId: 'plot_live_pw' },
    });
    const reg = await account.registerWithPassword({ username: uname, password: 'secret88', nickname: '密码联调果农' });
    assert.strictEqual(reg.ok, true, '注册应成功：' + reg.reason);
    assert.strictEqual(reg.mode, 'password');
    assert.strictEqual(reg.isNew, true);
    const st1 = account.getStatus();
    assert.strictEqual(st1.loggedIn, true);
    assert.strictEqual(st1.mode, 'password');
    assert.strictEqual(st1.user.username, uname);
    const uid = st1.user.id;
    // 注册应把本机非示例数据推上去
    const me1 = await (await fetch(BASE + '/api/auth/me', { headers: { Authorization: 'Bearer ' + storage.get('auth', {}).token } })).json();
    assert.deepStrictEqual(me1.data.plots.map((p) => p.id), ['plot_live_pw'], '注册应推送本机数据');
    // 退出后密码登录（老用户拉取）
    await account.logout();
    const login = await account.loginWithPassword(uname, 'secret88');
    assert.strictEqual(login.ok, true, '密码登录应成功：' + login.reason);
    assert.strictEqual(login.isNew, false);
    assert.strictEqual(account.getStatus().user.id, uid, '同一 uid');
    assert.deepStrictEqual(storage.get('plots', []).map((p) => p.id), ['plot_live_pw'], '应恢复云端数据');
    // 修改用户名密码（绑定凭据）→ 旧用户名失效、新用户名可登录且仍是同一 uid
    const uname2 = uname + 'b';
    const bind = await account.bindCredentials({ username: uname2, password: 'secret99' });
    assert.strictEqual(bind.ok, true, '绑定/修改凭据应成功：' + bind.reason);
    assert.strictEqual(account.getStatus().user.username, uname2);
    await account.logout();
    const oldLogin = await account.loginWithPassword(uname, 'secret88');
    assert.strictEqual(oldLogin.ok, false, '旧凭据应失效');
    const newLogin = await account.loginWithPassword(uname2, 'secret99');
    assert.strictEqual(newLogin.ok, true, '新凭据应可登录：' + newLogin.reason);
    assert.strictEqual(account.getStatus().user.id, uid, '新凭据仍是同一账号');
    // 密码账号 401：清 auth、不自动重登、提示重新登录
    const a = storage.get('auth', {});
    a.token = 'invalid_token_pw_live_check';
    storage.set('auth', a);
    const before = account.getStatus().loggedIn;
    const res = await account.refreshData();
    assert.strictEqual(before, true);
    assert.strictEqual(res.ok, false, '密码账号 token 失效应失败');
    assert.ok(res.reason.indexOf('登录已失效') > -1, '应提示重新登录：' + res.reason);
    assert.ok(!storage.get('auth', null), '应清 auth');
    assert.strictEqual(account.getStatus().loggedIn, false, '不应自动重登');
    // 重新密码登录恢复
    const relogin = await account.loginWithPassword(uname2, 'secret99');
    assert.strictEqual(relogin.ok, true, '重新密码登录应成功');
  });

  console.log('\n真实后端联调：通过 ' + passed + ' 项 ✓');
  return 0;
}

main()
  .then((code) => process.exit(code || 0))
  .catch((e) => {
    console.error('真实后端联调失败：', e && (e.stack || e.message));
    process.exit(1);
  });
