// services/account.js — 账号与个人数据同步（果识 / Appily）
// 契约见 docs/ACCOUNT_SYNC.md §2.1 与 §8.2（第六轮增量）：
//  - token / user 存 gs:auth，稳定设备标识 clientId 存 gs:authClientId，游客标记存 gs:authGuest
//  - 支持：微信/开发者一键登录（login）、用户名密码登录（loginWithPassword）、注册（registerWithPassword）、
//    为当前账号绑定/修改用户名密码（bindCredentials）、游客体验（continueAsGuest）
//  - restore() 只在本机有 token 时 GET me；无 token 不再自动注册/登录（登录页由 app.js 路由）
//  - 401：微信/开发者会话自动重登一次并重试；密码账号不保存密码，401 清 auth 并提示重新登录
//  - 网络失败 → offline 并保留本机数据，绝不阻塞页面；示例数据（seed.DEMO_IDS）绝不进入快照
//  - applyServerData 期间不触发本地变更推送（防循环）；本地变更 1.5s 防抖推送
//  - 不打印 token/密码；所有失败都 resolve 为 {ok:false, reason}
const config = require('../config/index');
const storage = require('../utils/storage');
const api = require('./api');
const idUtil = require('../utils/id');
const seed = require('../data/seed');

const AUTH_KEY = 'auth';
const CLIENT_KEY = 'authClientId';
const GUEST_KEY = 'authGuest';
const DEBOUNCE_MS = 1500;
const NICK_MAX = 12;
const USERNAME_MIN = 3;
const USERNAME_MAX = 20;
const PASSWORD_MIN = 6;
const PASSWORD_MAX = 32;
const USERNAME_RE = /^[A-Za-z0-9_]+$/;
const DEFAULT_NICKNAME = seed.DEFAULT_NICKNAME || '果农';

const AUTH_PATHS = {
  login: '/api/auth/login',
  register: '/api/auth/register',
  credentials: '/api/auth/credentials',
  me: '/api/auth/me',
  profile: '/api/auth/profile',
  data: '/api/auth/data',
  avatar: '/api/auth/avatar',
  logout: '/api/auth/logout',
};

// 错误文案（客户端校验与兜底；服务端返回的 reason 优先透传）
const MSG = {
  badUsername: '用户名需为 3~20 位字母、数字或下划线',
  badPassword: '密码长度需为 6~32 位',
  badNickname: '昵称最多 12 个字',
  mismatch: '两次输入的密码不一致',
  noUser: '请输入用户名',
  noPass: '请输入密码',
  pwdFailed: '用户名或密码错误',
  userExists: '用户名已存在',
  network: '无法连接服务器，请检查网络或服务器地址设置',
  authExpired: '登录已失效，请重新登录',
};

// 退出登录时保留的设备偏好（写在 settings 里）；voiceConfig / 天气内存缓存 / seed 标记天然保留
const DEVICE_SETTING_KEYS = ['fontScale', 'subscription', 'subscribedAt', 'apiBaseOverride'];

// seed.DEMO_IDS 未就绪时的兜底（与契约 §5 一致）
const FALLBACK_DEMO = {
  plots: ['plot_1', 'plot_2', 'plot_3'],
  records: ['rec_demo_1', 'rec_demo_2', 'rec_demo_3', 'rec_demo_4'],
  activities: ['act_1', 'act_2', 'act_3', 'act_4', 'act_5', 'act_6', 'act_7', 'act_8'],
  recordPrefix: 'rec_demo_',
};

function createState() {
  return {
    ready: false,
    offline: false,
    lastError: '',
    syncing: false,
    loggedIn: false,
    guest: false,
    mode: 'none',
    user: null,
    lastSyncAt: 0,
  };
}

let state = createState();
let applyingRemote = false;
let applyDepth = 0;
const pendingReleases = new Set();
let releaseSeq = 0;
let pushTimer = null;
let pushing = false;
let pendingPush = false;
let pushPromise = null;
let restorePromise = null;
let bootstrapPromise = null;
let loginPromise = null;
let passwordPromise = null;
let reauthing = false;
let reauthPromise = null;
let syncDepth = 0;

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

function plainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function toArray(v) {
  return Array.isArray(v) ? v : [];
}

function deepCopy(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch (e) {
    return v;
  }
}

function normalizeNickname(value) {
  return Array.from(String(value == null ? '' : value).trim())
    .slice(0, NICK_MAX)
    .join('');
}

function normalizeUser(user) {
  const u = plainObject(user);
  return {
    id: u.id !== undefined && u.id !== null ? u.id : '',
    nickname: normalizeNickname(u.nickname) || DEFAULT_NICKNAME,
    username: typeof u.username === 'string' ? u.username : '',
    avatar: typeof u.avatar === 'string' ? u.avatar : '',
    regionKey: typeof u.regionKey === 'string' ? u.regionKey : '',
    mode: u.mode || '',
    createdAt: u.createdAt || '',
    lastLoginAt: u.lastLoginAt || '',
  };
}

function mergeUser(user, incoming) {
  const inc = plainObject(incoming);
  const next = Object.assign({}, normalizeUser(user));
  if (inc.id !== undefined && inc.id !== null) next.id = inc.id;
  if (inc.nickname) next.nickname = normalizeNickname(inc.nickname) || next.nickname || DEFAULT_NICKNAME;
  if (inc.username !== undefined) next.username = typeof inc.username === 'string' ? inc.username : next.username || '';
  if (inc.avatar !== undefined) next.avatar = typeof inc.avatar === 'string' ? inc.avatar : next.avatar || '';
  if (inc.regionKey !== undefined) next.regionKey = inc.regionKey || next.regionKey || '';
  if (inc.mode) next.mode = inc.mode;
  if (inc.createdAt) next.createdAt = inc.createdAt;
  if (inc.lastLoginAt) next.lastLoginAt = inc.lastLoginAt;
  return next;
}

/**
 * 头像地址 → 可显示地址：服务端相对路径拼 API.baseUrl；本地临时路径 / 包内图 / 完整 URL 原样返回。
 * @param {string} avatar
 * @returns {string}
 */
function resolveAvatar(avatar) {
  const a = String(avatar == null ? '' : avatar).trim();
  if (!a) return '/images/logo.png';
  if (/^(https?:)?\/\//i.test(a) || /^wxfile:\/\//i.test(a) || /^data:/i.test(a)) return a;
  if (a.indexOf('/images/') === 0 || a.indexOf('/assets/') === 0) return a;
  if (a.charAt(0) === '/') return api.baseUrl() + a;
  return a;
}

function isNetworkError(err) {
  return !!err && (err.code === 'NETWORK' || err.code === 'NO_WX' || err.code === 'TIMEOUT' || err.code === 'DISABLED');
}

function isUnauthorized(err) {
  if (!err) return false;
  if (err.code === 401) return true;
  const d = err.data;
  return !!(d && (d.status === 401 || d.statusCode === 401 || d.code === 401));
}

/**
 * 网络失败的统一中文原因：优先沿用 api.js 已带的「当前服务器 + 排查提示」，
 * 否则补齐当前服务器地址与设置入口，方便在登录页/我的页直接排查。
 */
function networkReason(err) {
  const base = '无法连接服务器';
  const server = typeof api.baseUrl === 'function' ? api.baseUrl() : '';
  const raw = err && typeof err.message === 'string' ? err.message.trim() : '';
  if (raw) {
    if (raw.indexOf('当前服务器') > -1 || raw.indexOf('请确认') > -1) {
      return base + '。' + raw.replace(/^无法连接(后端|识别)?服务[。:：]?\s*/, '');
    }
  }
  return (
    base +
    '（当前服务器：' +
    (server || '未配置') +
    '）。请确认电脑已启动后端（server\\start.cmd）、手机与电脑在同一 WiFi、开发者工具关闭域名校验、防火墙放行 8788；可在登录页/我的页「设置服务器地址」。'
  );
}

function errReason(err) {
  if (!err) return '操作失败，请稍后重试';
  if (isNetworkError(err)) return networkReason(err);
  if (err.data && err.data.reason) return String(err.data.reason);
  if (err.message) return String(err.message);
  return '操作失败，请稍后重试';
}

function withApplyingRemote(fn) {
  applyingRemote = true;
  applyDepth += 1;
  try {
    return fn();
  } finally {
    applyDepth = Math.max(0, applyDepth - 1);
    if (applyDepth === 0) {
      // utils/storage.js 的用户 key 变更通知是 setTimeout(0) 异步派发的：
      // 延后一拍再放开 applyingRemote，确保 applyServerData 引发的通知全部被跳过（防回推循环）。
      // 用令牌集合而不是“上一次的 prev 值”，避免多次/嵌套调用时把状态卡在 true。
      const token = ++releaseSeq;
      pendingReleases.add(token);
      setTimeout(() => {
        pendingReleases.delete(token);
        if (applyDepth === 0 && pendingReleases.size === 0) applyingRemote = false;
      }, 0);
    }
  }
}

function beginSync() {
  syncDepth += 1;
  state.syncing = true;
}

function endSync() {
  syncDepth = Math.max(0, syncDepth - 1);
  state.syncing = syncDepth > 0;
}

function cancelScheduledPush() {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

/* ------------------------------------------------------------------ *
 * 示例数据过滤
 * ------------------------------------------------------------------ */

function demoIds() {
  let raw = null;
  try {
    raw = seed.DEMO_IDS || null;
  } catch (e) {
    raw = null;
  }
  const pick = (v, fallback) => (Array.isArray(v) ? v.map(String) : fallback.slice());
  const prefix =
    raw && typeof raw.recordPrefix === 'string' && raw.recordPrefix ? raw.recordPrefix : FALLBACK_DEMO.recordPrefix;
  return {
    plots: pick(raw && raw.plots, FALLBACK_DEMO.plots),
    records: pick(raw && raw.records, FALLBACK_DEMO.records),
    activities: pick(raw && raw.activities, FALLBACK_DEMO.activities),
    recordPrefix: prefix,
  };
}

function filterUserData(raw, demo) {
  const d = demo || demoIds();
  const demoPlots = {};
  d.plots.forEach((id) => {
    demoPlots[id] = true;
  });
  const demoRecords = {};
  d.records.forEach((id) => {
    demoRecords[id] = true;
  });
  const demoActs = {};
  d.activities.forEach((id) => {
    demoActs[id] = true;
  });
  const isDemoRecordId = (id) => {
    const s = String(id == null ? '' : id);
    return !!demoRecords[s] || (!!d.recordPrefix && s.indexOf(d.recordPrefix) === 0);
  };
  const plots = toArray(raw && raw.plots).filter((p) => p && !demoPlots[String(p.id)]);
  const records = toArray(raw && raw.records).filter(
    (r) => r && !isDemoRecordId(r && r.id) && !(r.plotId && demoPlots[String(r.plotId)])
  );
  const activities = toArray(raw && raw.activities).filter(
    (a) => a && !demoActs[String(a && a.id)] && !(a.plotId && demoPlots[String(a.plotId)])
  );
  return { plots: plots, records: records, activities: activities };
}

/* ------------------------------------------------------------------ *
 * 本地存储读写
 * ------------------------------------------------------------------ */

function readAuth() {
  const a = storage.get(AUTH_KEY, null);
  return a && typeof a === 'object' && !Array.isArray(a) ? a : null;
}

function syncStateFromAuth(auth) {
  state.loggedIn = !!(auth && auth.token);
  state.user = auth && auth.user ? normalizeUser(auth.user) : null;
  state.mode = auth && auth.token ? normalizeMode(auth.mode) : isGuestFlag() ? 'guest' : state.offline ? 'offline' : 'none';
  state.lastSyncAt = Number(auth && auth.lastSyncAt) || 0;
}

function clearAuth() {
  storage.remove(AUTH_KEY);
  state.loggedIn = false;
  state.user = null;
  state.lastSyncAt = 0;
  state.mode = isGuestFlag() ? 'guest' : state.offline ? 'offline' : 'none';
}

/* ---------------- 游客 / 凭据校验 ---------------- */

function normalizeMode(mode) {
  return mode === 'wechat' ? 'wechat' : mode === 'password' ? 'password' : 'dev';
}

function isGuestFlag() {
  return !!storage.get(GUEST_KEY, false);
}

function syncGuestState() {
  state.guest = isGuestFlag() && !(readAuth() && readAuth().token);
}

/** 是否处于游客体验（未登录 + 本机游客标记） */
function isGuest() {
  const auth = readAuth();
  if (auth && auth.token) return false;
  return isGuestFlag();
}

/** 清除游客标记（登录/注册/退出时调用） */
function clearGuest() {
  storage.remove(GUEST_KEY);
  state.guest = false;
  return { ok: true };
}

/** 游客体验：不创建账号/不联网，数据只留本机；已登录时保持不变 */
function continueAsGuest() {
  const auth = readAuth();
  if (auth && auth.token) {
    syncStateFromAuth(auth);
    return getStatus();
  }
  storage.set(GUEST_KEY, true);
  state.guest = true;
  state.ready = true;
  syncStateFromAuth(null);
  return getStatus();
}

/** 校验用户名：3~20 位字母、数字或下划线（自动 trim，不转小写） */
function validateUsername(username) {
  const u = String(username == null ? '' : username).trim();
  if (!u) return { ok: false, reason: MSG.noUser };
  if (u.length < USERNAME_MIN || u.length > USERNAME_MAX || !USERNAME_RE.test(u)) {
    return { ok: false, reason: MSG.badUsername };
  }
  return { ok: true, value: u };
}

/** 校验密码：6~32 位（不 trim，空格也算字符） */
function validatePassword(password) {
  const p = String(password == null ? '' : password);
  if (!p) return { ok: false, reason: MSG.noPass };
  if (p.length < PASSWORD_MIN || p.length > PASSWORD_MAX) return { ok: false, reason: MSG.badPassword };
  return { ok: true, value: p };
}

function markDirty() {
  const a = readAuth();
  if (!a || !a.token || a.dirty) return;
  a.dirty = true;
  storage.set(AUTH_KEY, a);
}

function clearDirty() {
  const a = readAuth();
  if (!a || !a.dirty) return;
  delete a.dirty;
  storage.set(AUTH_KEY, a);
}

function markSynced() {
  const a = readAuth();
  state.offline = false;
  state.lastError = '';
  if (a && a.token) {
    a.lastSyncAt = Date.now();
    delete a.dirty;
    storage.set(AUTH_KEY, a);
    state.lastSyncAt = a.lastSyncAt;
  }
}

function persistUser(user) {
  const a = readAuth();
  if (!a) return;
  a.user = normalizeUser(user);
  storage.set(AUTH_KEY, a);
  state.user = a.user;
}

function currentUser() {
  const a = readAuth();
  return a && a.user ? normalizeUser(a.user) : state.user || null;
}

/** 收集本机可同步数据（示例数据已剔除） */
function collectLocalData() {
  const demo = demoIds();
  const local = {
    plots: toArray(storage.get('plots', [])),
    records: toArray(storage.get('records', [])),
    activities: toArray(storage.get('activities', [])),
    settings: deepCopy(plainObject(storage.get('settings', {}))),
    voiceConfig: deepCopy(plainObject(storage.get('voiceConfig', {}))),
  };
  // 服务器地址是本机设备设置，不随快照上传/恢复（避免把一台设备的地址带到另一台/被服务端旧值覆盖）
  delete local.settings.apiBaseOverride;
  const f = filterUserData(local, demo);
  return {
    plots: f.plots,
    records: f.records,
    activities: f.activities,
    settings: local.settings,
    voiceConfig: local.voiceConfig,
  };
}

/**
 * 用服务端 data 覆盖本机 plots/records/activities/settings/voiceConfig。
 * 期间置 applyingRemote，storage 变更通知触发的 onLocalDataChanged 会直接跳过，避免回推循环。
 * 设备偏好（fontScale/subscription 等）服务端缺失时保留本机；语音开关服务端为空时保留本机。
 * @param {Object} data
 * @returns {{ok:boolean, counts:{plots:number, records:number, activities:number}}}
 */
function applyServerData(data) {
  const d = plainObject(data);
  const demo = demoIds();
  const localSettings = plainObject(storage.get('settings', {}));
  const serverSettings = deepCopy(plainObject(d.settings));
  const filtered = filterUserData({ plots: d.plots, records: d.records, activities: d.activities }, demo);
  const voice = plainObject(d.voiceConfig);
  withApplyingRemote(() => {
    storage.set('plots', filtered.plots);
    storage.set('records', filtered.records);
    storage.set('activities', filtered.activities);
    const merged = Object.assign({}, localSettings, serverSettings);
    DEVICE_SETTING_KEYS.forEach((key) => {
      if (serverSettings[key] === undefined && localSettings[key] !== undefined) merged[key] = localSettings[key];
    });
    // apiBaseOverride 永远以本机为准：服务端快照即使带了旧地址也不覆盖/不写入
    if (localSettings.apiBaseOverride) merged.apiBaseOverride = localSettings.apiBaseOverride;
    else delete merged.apiBaseOverride;
    const user = currentUser();
    if (user) {
      merged.nickname = user.nickname || merged.nickname || DEFAULT_NICKNAME;
      merged.avatar = user.avatar || '';
      if (user.regionKey) merged.regionKey = user.regionKey;
    } else {
      if (!merged.nickname) merged.nickname = DEFAULT_NICKNAME;
      if (merged.avatar === undefined) merged.avatar = '';
    }
    if (merged.activePlotId && !filtered.plots.some((p) => p && String(p.id) === String(merged.activePlotId))) {
      merged.activePlotId = filtered.plots[0] ? filtered.plots[0].id : '';
    }
    storage.set('settings', merged);
    if (Object.keys(voice).length) storage.set('voiceConfig', voice);
  });
  clearDirty();
  return {
    ok: true,
    counts: {
      plots: filtered.plots.length,
      records: filtered.records.length,
      activities: filtered.activities.length,
    },
  };
}

/* ------------------------------------------------------------------ *
 * wx 能力
 * ------------------------------------------------------------------ */

function getWxCode() {
  return new Promise((resolve) => {
    if (!hasWx() || typeof wx.login !== 'function') return resolve('');
    try {
      wx.login({
        timeout: 6000,
        success(res) {
          resolve((res && res.code) || '');
        },
        fail() {
          resolve('');
        },
      });
    } catch (e) {
      resolve('');
    }
  });
}

function getOrCreateClientId() {
  let id = storage.get(CLIENT_KEY, '');
  if (typeof id !== 'string' || id.length < 8 || id.length > 64) {
    id = idUtil.uid('cli');
    if (id.length < 8) id = id + '_' + Date.now().toString(36);
    if (id.length > 64) id = id.slice(0, 64);
    storage.set(CLIENT_KEY, id);
  }
  return id;
}

function authHeader(token) {
  return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
}

/* ------------------------------------------------------------------ *
 * 带鉴权的请求：401 → 清 auth 并自动重登一次 → 重试一次
 * ------------------------------------------------------------------ */

function authedRequest(method, path, data, options) {
  const opt = options || {};
  const auth = readAuth();
  if (!auth || !auth.token) return Promise.resolve({ ok: false, reason: '未登录', _noAuth: true });
  return api
    .request({
      path: path,
      method: method,
      data: data,
      timeout: opt.timeout || 8000,
      header: authHeader(auth.token),
    })
    .then((res) => res)
    .catch((err) => {
      if (isUnauthorized(err) && !opt.retried && !reauthing) {
        return reloginOnce().then((ok) => {
          if (!ok) return { ok: false, reason: '登录已失效，请重新登录', _authFailed: true };
          return authedRequest(method, path, data, { retried: true, timeout: opt.timeout });
        });
      }
      if (isUnauthorized(err)) return { ok: false, reason: '登录已失效，请重新登录', _authFailed: true };
      throw err;
    });
}

function reloginOnce() {
  const prev = readAuth();
  // 密码账号不保存密码，401 后不能静默重登：清 auth，由调用方提示「登录已失效，请重新登录」
  if (prev && prev.mode === 'password') {
    clearAuth();
    state.lastError = MSG.authExpired;
    return Promise.resolve(false);
  }
  if (reauthPromise) return reauthPromise;
  reauthing = true;
  const wasDirty = !!(prev && prev.dirty);
  clearAuth();
  reauthPromise = performLogin({ auto: true, dirty: wasDirty, skipSync: true })
    .then((res) => !!(res && res.ok))
    .catch(() => false)
    .then((ok) => {
      reauthing = false;
      reauthPromise = null;
      return ok;
    });
  return reauthPromise;
}

/* ------------------------------------------------------------------ *
 * 登录
 * ------------------------------------------------------------------ */

function afterLogin(res, meta, dirty) {
  const isNew = !!res.isNew;
  const auth0 = readAuth();
  let user = auth0 && auth0.user ? normalizeUser(auth0.user) : normalizeUser(res.user);
  let chain = Promise.resolve();

  const pushThenPull = () => {
    let pushOk = true;
    chain = chain.then(() => {
      if (state.offline) {
        // 推不上去时标记本机有未同步改动，下次启动先推后拉，避免被服务端空数据覆盖
        pushOk = false;
        markDirty();
        return null;
      }
      return pushData().then((r) => {
        pushOk = !!(r && r.ok);
        return r;
      });
    });
    chain = chain.then(() => {
      if (state.offline || !pushOk) return null;
      return refreshData();
    });
  };

  if (isNew) {
    // 新用户：先推 profile（本机自定义昵称 / 地区 / 未登录时选择的本地头像），
    // 再推本机非示例数据，最后以服务端为准
    const target = meta && meta.targetNick ? normalizeNickname(meta.targetNick) || DEFAULT_NICKNAME : '';
    const localSettings = meta && meta.localSettings ? meta.localSettings : {};
    const localAvatar = String(localSettings.avatar || '');
    const needAvatarUpload = /^(wxfile:|https?:\/\/tmp)/i.test(localAvatar);
    chain = chain.then(() => {
      if (state.offline) return null;
      const body = {};
      if (target && target !== user.nickname) body.nickname = target;
      const localRegion = String(localSettings.regionKey || '');
      if (localRegion && localRegion !== String(user.regionKey || '')) body.regionKey = localRegion;
      const uploadStep = needAvatarUpload
        ? uploadAvatarWithAuth(localAvatar)
            .then((res) => {
              if (res && res.avatar) body.avatar = String(res.avatar);
            })
            .catch((err) => {
              state.lastError = (err && err.message) || '头像上传失败';
            })
        : Promise.resolve();
      return uploadStep.then(() => {
        if (!Object.keys(body).length) return null;
        return authedRequest('PUT', AUTH_PATHS.profile, body, { timeout: 8000 })
          .then((r) => {
            if (r && r.ok && r.user) {
              user = mergeUser(user, r.user);
              persistUser(user);
            } else if (r && !r.ok && !r._authFailed) {
              state.lastError = r.reason || '资料同步失败';
            }
            return r;
          })
          .catch((err) => {
            if (isNetworkError(err)) {
              state.offline = true;
              state.lastError = networkReason(err);
            } else {
              state.lastError = errReason(err);
            }
            return null;
          });
      });
    });
    pushThenPull();
  } else if (dirty) {
    // 老用户且本机有未同步改动（如 token 过期后重登）：先推本机，再拉取服务端
    pushThenPull();
  } else {
    // 老用户：本机若有备份/未同步/游客记录先合并再推送，否则拉取服务端
    chain = chain.then(() => syncExistingLogin());
  }

  return chain.then(() => {
    state.ready = true;
    const authNow = readAuth();
    if (!authNow || !authNow.token) {
      return { ok: false, mode: 'none', isNew: isNew, status: getStatus(), reason: state.lastError || '登录已失效，请重新登录' };
    }
    let warning = '';
    if (state.offline) warning = '已登录，但暂时连不上服务器，数据已保留在本机，稍后会自动同步';
    else if (state.lastError && !state.lastSyncAt) warning = '已登录，同步未完成：' + state.lastError;
    return {
      ok: true,
      mode: authNow.mode === 'wechat' ? 'wechat' : 'dev',
      isNew: isNew,
      status: getStatus(),
      reason: warning,
    };
  });
}

function performLogin(options) {
  const opt = options || {};
  state.ready = true;
  if (!api.isBackendEnabled() || !hasWx()) {
    state.offline = true;
    state.lastError = '未连接服务器，已保留本机数据';
    return Promise.resolve({ ok: false, mode: 'offline', isNew: false, status: getStatus(), reason: state.lastError });
  }
  return getWxCode()
    .then((code) => {
      const clientId = getOrCreateClientId();
      const authBefore = readAuth();
      const preservedDirty = opt.dirty !== undefined ? !!opt.dirty : !!(authBefore && authBefore.dirty);
      const localSettings = plainObject(storage.get('settings', {}));
      const localNick = normalizeNickname(localSettings.nickname);
      const customLocal = localNick && localNick !== DEFAULT_NICKNAME ? localNick : '';
      const passNick = normalizeNickname(opt.nickname);
      const targetNick = customLocal || passNick || DEFAULT_NICKNAME;
      // 新用户昵称统一走 PUT /api/auth/profile（契约：先推 profile），登录接口只带身份信息
      const payload = { clientId: clientId };
      if (code) payload.code = code;
      return api
        .request({ path: AUTH_PATHS.login, method: 'POST', data: payload, timeout: 8000 })
        .then((res) => {
          if (!res || !res.ok || !res.token) {
            const reason = (res && res.reason) || '登录失败，请稍后重试';
            state.lastError = reason;
            state.offline = false;
            return { ok: false, mode: 'none', isNew: false, status: getStatus(), reason: reason };
          }
          const authData = {
            token: String(res.token),
            mode: res.mode === 'wechat' ? 'wechat' : 'dev',
            user: normalizeUser(res.user),
            lastSyncAt: 0,
            dirty: preservedDirty,
          };
          storage.set(AUTH_KEY, authData);
          syncStateFromAuth(authData);
          clearGuest();
          state.offline = false;
          state.lastError = '';
          if (opt.skipSync) {
            // 401 后自动重登：只换新 token，由调用方重试原请求，避免拉取覆盖本机未同步改动
            state.ready = true;
            return {
              ok: true,
              mode: authData.mode,
              isNew: !!res.isNew,
              status: getStatus(),
              reason: '',
            };
          }
          return afterLogin(res, { targetNick: targetNick, localSettings: localSettings }, preservedDirty);
        });
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      return {
        ok: false,
        mode: state.offline ? 'offline' : 'none',
        isNew: false,
        status: getStatus(),
        reason: state.lastError,
      };
    });
}

/* ------------------------------------------------------------------ *
 * 对外：状态 / 启动 / 登录 / 退出
 * ------------------------------------------------------------------ */

function getStatus() {
  const auth = readAuth();
  const loggedIn = !!(auth && auth.token);
  const guest = !loggedIn && isGuestFlag();
  let mode = 'none';
  if (loggedIn) mode = normalizeMode(auth.mode);
  else if (guest) mode = 'guest';
  else if (state.offline) mode = 'offline';
  return {
    ready: !!state.ready,
    loggedIn: loggedIn,
    mode: mode,
    user: loggedIn && auth && auth.user ? normalizeUser(auth.user) : null,
    syncing: !!state.syncing,
    lastSyncAt: loggedIn && auth ? Number(auth.lastSyncAt) || 0 : 0,
    lastError: state.lastError || '',
    offline: !!state.offline,
    guest: guest,
  };
}

function runRestore() {
  syncGuestState();
  state.ready = true;
  const auth = readAuth();
  if (!auth || !auth.token) {
    // 第六轮：无 token 不再自动注册/登录，也不主动联网；未登录/游客状态原样返回（由 app.js 路由到登录页）
    syncStateFromAuth(null);
    return Promise.resolve(getStatus());
  }
  if (!api.isBackendEnabled() || !hasWx()) {
    state.offline = true;
    state.lastError = '未连接服务器，已保留本机数据';
    syncStateFromAuth(auth);
    return Promise.resolve(getStatus());
  }
  syncStateFromAuth(auth);
  // 本机有未同步改动：先推本机，推送失败则保留本机不拉取；否则拉取服务端覆盖本机。
  // 但如果本机用户数据是空的（例如清过缓存/重装/换了账号但 dirty 还残留），
  // 绝不能先推空快照覆盖服务端已有地块/记录——先拉取。
  if (auth.dirty) {
    const localSnapshot = collectLocalData();
    if (!_hasUserSnapshot(localSnapshot)) {
      return refreshData().then(() => getStatus());
    }
    return pushData().then((r) => {
      if (!r || !r.ok) return getStatus();
      return refreshData().then(() => getStatus());
    });
  }
  return refreshData().then(() => getStatus());
}

/**
 * app.onLaunch 调用：仅当本机有 token 时 GET me 恢复登录态与个人数据；
 * 无 token 不自动注册/登录（不再自动登录）。永不 reject，返回状态。
 * @returns {Promise<Object>} getStatus()
 */
function restore() {
  if (restorePromise) return restorePromise;
  restorePromise = runRestore()
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      state.ready = true;
      return getStatus();
    })
    .then((status) => {
      restorePromise = null;
      state.ready = true;
      syncStateFromAuth(readAuth());
      return status || getStatus();
    });
  return restorePromise;
}

/**
 * 登录 / 注册（微信一键登录 / 开发者模式）：wx.login code + 本机 clientId；新用户自动注册。
 * 注意：第六轮起不再自动调用（由登录页「微信一键登录」触发）。
 * @param {{nickname?:string}} [options]
 * @returns {Promise<{ok:boolean, mode:string, isNew:boolean, status:Object, reason:string}>}
 */
function login(options) {
  if (loginPromise) return loginPromise;
  loginPromise = performLogin(options || {})
    .catch((err) => ({
      ok: false,
      mode: state.offline ? 'offline' : 'none',
      isNew: false,
      status: getStatus(),
      reason: errReason(err),
    }))
    .then((res) => {
      loginPromise = null;
      state.ready = true;
      return res;
    });
  return loginPromise;
}

/* ------------------------------------------------------------------ *
 * 用户名 / 密码：登录、注册、绑定凭据（第六轮 §8.2）
 * ------------------------------------------------------------------ */

function credentialFailure(reason, extra) {
  return Object.assign(
    {
      ok: false,
      mode: getStatus().mode,
      isNew: false,
      status: getStatus(),
      reason: reason || '操作失败，请稍后重试',
    },
    extra || {}
  );
}

/**
 * 密码登录成功后落库并按策略合并：
 *  - 密码登录（老用户）：拉取服务端覆盖本机；
 *  - 新注册：本机有非示例用户数据则先推到新账号（否则空库），再以服务端为准；清游客标记。
 */
/* ------------------------------------------------------------------ *
 * 第八轮：登录/退出保留用户记录
 *  - 退出前先把本机数据刷到服务器；推送失败时按 uid 备份本机快照，下次同账号登录合并恢复；
 *  - 登录老账号时把本机未同步/游客数据与服务端快照按 id 合并（不拿空服务端覆盖本机）；
 *  - 备份按 uid 隔离，不跨账号读取。
 * ------------------------------------------------------------------ */

const USER_BACKUPS_KEY = 'userBackups';

function _mergeArrayById(serverList, localList) {
  const out = [];
  const index = Object.create(null);
  const pushItem = (item, fromLocal) => {
    if (!item || typeof item !== 'object') return;
    const id = item.id !== undefined && item.id !== null ? String(item.id) : '';
    if (!id) {
      out.push(item);
      return;
    }
    if (index[id] !== undefined) {
      // 同一 id：本机数据较新/未同步时优先保留本机内容（避免退出/重登丢最新记录）
      if (fromLocal) out[index[id]] = item;
      return;
    }
    index[id] = out.length;
    out.push(item);
  };
  (Array.isArray(serverList) ? serverList : []).forEach((it) => pushItem(it, false));
  (Array.isArray(localList) ? localList : []).forEach((it) => pushItem(it, true));
  return out;
}

function _mergeSnapshots(serverData, localData) {
  const s = plainObject(serverData);
  const l = plainObject(localData);
  const sSettings = plainObject(s.settings);
  const lSettings = plainObject(l.settings);
  const settings = Object.assign({}, sSettings, lSettings);
  delete settings.apiBaseOverride;
  return {
    plots: _mergeArrayById(s.plots, l.plots),
    records: _mergeArrayById(s.records, l.records),
    activities: _mergeArrayById(s.activities, l.activities),
    settings: settings,
    voiceConfig: Object.assign({}, plainObject(s.voiceConfig), plainObject(l.voiceConfig)),
  };
}

function _hasUserSnapshot(snapshot) {
  const d = plainObject(snapshot);
  return !!(
    (Array.isArray(d.plots) && d.plots.length) ||
    (Array.isArray(d.records) && d.records.length) ||
    (Array.isArray(d.activities) && d.activities.length)
  );
}

function _readBackups() {
  return plainObject(storage.get(USER_BACKUPS_KEY, {}));
}

function _readBackup(uid) {
  if (!uid) return null;
  const all = _readBackups();
  const hit = all[String(uid)];
  return hit && hit.data ? hit.data : null;
}

function _saveBackup(uid, data) {
  if (!uid || !data) return;
  const all = _readBackups();
  all[String(uid)] = { savedAt: Date.now(), data: data };
  storage.set(USER_BACKUPS_KEY, all);
}

function _dropBackup(uid) {
  if (!uid) return;
  const all = _readBackups();
  if (!all[String(uid)]) return;
  delete all[String(uid)];
  storage.set(USER_BACKUPS_KEY, all);
}

function _authUid() {
  const a = readAuth();
  return a && a.user && a.user.id !== undefined && a.user.id !== null ? String(a.user.id) : '';
}

/**
 * 老用户登录成功后的同步：若本机有备份/未同步/游客数据，则与服务端快照按 id 合并后再推送；
 * 否则保持原有行为（拉取服务端覆盖本机）。
 */
function syncExistingLogin() {
  const uid = _authUid();
  let local = collectLocalData();
  const backup = uid ? _readBackup(uid) : null;
  if (backup) local = _mergeSnapshots(backup, local);
  if (!_hasUserSnapshot(local)) return refreshData();

  return authedRequest('GET', AUTH_PATHS.me, undefined, { timeout: 8000 })
    .then((res) => {
      if (!res || !res.ok) {
        const reason = (res && res.reason) || '同步失败，请稍后重试';
        state.lastError = reason;
        return refreshData();
      }
      if (res.user) {
        const next = mergeUser(currentUser() || normalizeUser(res.user), res.user);
        persistUser(next);
      }
      const merged = _mergeSnapshots(res.data || {}, local);
      applyServerData(merged);
      // applyServerData 会在下一拍才放开 applyingRemote，等一拍后再把合并快照推回服务器
      return new Promise((resolve) => setTimeout(resolve, 0))
        .then(() => pushData())
        .then((r) => {
          if (r && r.ok) {
            if (uid) _dropBackup(uid);
            return { ok: true };
          }
          if (uid) _saveBackup(uid, merged);
          markDirty();
          return { ok: false };
        });
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      // 网络失败时保留本机数据（不覆盖）
      return { ok: false };
    });
}

function afterPasswordAuth(res, isNew) {
  const authData = {
    token: String(res.token),
    mode: 'password',
    user: normalizeUser(res.user),
    lastSyncAt: 0,
    dirty: false,
  };
  storage.set(AUTH_KEY, authData);
  syncStateFromAuth(authData);
  clearGuest();
  state.offline = false;
  state.lastError = '';
  state.ready = true;

  if (isNew) {
    let chain = Promise.resolve();
    let pushOk = true;
    const localData = collectLocalData();
    const hasLocal = !!(localData.plots.length || localData.records.length || localData.activities.length);
    if (hasLocal) {
      chain = chain.then(() =>
        pushData().then((r) => {
          pushOk = !!(r && r.ok);
          return r;
        })
      );
    }
    chain = chain.then(() => {
      if (state.offline || !pushOk) return null;
      return refreshData();
    });
    return chain.then(() => {
      const st = getStatus();
      let warning = '';
      if (state.offline) warning = '已注册并登录，但暂时连不上服务器，本机数据会在恢复后同步';
      else if (state.lastError && !st.lastSyncAt) warning = '已注册并登录，同步未完成：' + state.lastError;
      return { ok: true, mode: 'password', isNew: true, status: st, reason: warning };
    });
  }

  // 密码老用户：本机若有备份/未同步/游客记录则与服务端合并，否则拉取服务端覆盖本机
  return syncExistingLogin().then(() => {
    const st = getStatus();
    let warning = '';
    if (state.offline) warning = '已登录，但暂时连不上服务器，本机数据已保留，稍后会自动同步';
    else if (state.lastError && !st.lastSyncAt) warning = '已登录，同步未完成：' + state.lastError;
    return { ok: true, mode: 'password', isNew: false, status: st, reason: warning };
  });
}

/**
 * 用户名 + 密码登录（老用户；不自动注册）
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{ok:boolean, mode:string, isNew:boolean, status:Object, reason:string}>}
 */
function loginWithPassword(username, password) {
  const vu = validateUsername(username);
  if (!vu.ok) return Promise.resolve(credentialFailure(vu.reason));
  const vp = validatePassword(password);
  if (!vp.ok) return Promise.resolve(credentialFailure(vp.reason));
  state.ready = true;
  if (!api.isBackendEnabled() || !hasWx()) {
    state.offline = true;
    state.lastError = MSG.network;
    return Promise.resolve(credentialFailure(MSG.network));
  }
  if (passwordPromise) return passwordPromise;
  passwordPromise = api
    .request({
      path: AUTH_PATHS.login,
      method: 'POST',
      data: { username: vu.value, password: vp.value },
      timeout: 8000,
    })
    .then((res) => {
      if (!res || !res.ok || !res.token) {
        const reason = (res && res.reason) || MSG.pwdFailed;
        state.lastError = reason;
        state.offline = false;
        return credentialFailure(reason);
      }
      return afterPasswordAuth(Object.assign({}, res, { mode: 'password' }), false);
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      return credentialFailure(state.lastError);
    })
    .then((result) => {
      passwordPromise = null;
      return result;
    });
  return passwordPromise;
}

/**
 * 用户名 + 密码注册并登录（新用户）：本机非示例数据推上去，否则空库；清游客标记
 * @param {{username:string, password:string, nickname?:string}} params
 * @returns {Promise<{ok:boolean, mode:string, isNew:boolean, status:Object, reason:string}>}
 */
function registerWithPassword(params) {
  const p = params || {};
  const vu = validateUsername(p.username);
  if (!vu.ok) return Promise.resolve(credentialFailure(vu.reason));
  const vp = validatePassword(p.password);
  if (!vp.ok) return Promise.resolve(credentialFailure(vp.reason));
  const nickname = normalizeNickname(p.nickname) || DEFAULT_NICKNAME;
  state.ready = true;
  if (!api.isBackendEnabled() || !hasWx()) {
    state.offline = true;
    state.lastError = MSG.network;
    return Promise.resolve(credentialFailure(MSG.network));
  }
  return api
    .request({
      path: AUTH_PATHS.register,
      method: 'POST',
      data: { username: vu.value, password: vp.value, nickname: nickname },
      timeout: 8000,
    })
    .then((res) => {
      if (!res || !res.ok || !res.token) {
        const reason = (res && res.reason) || '注册失败，请稍后重试';
        state.lastError = reason;
        state.offline = false;
        return credentialFailure(reason);
      }
      return afterPasswordAuth(Object.assign({}, res, { mode: 'password', isNew: true }), true);
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      return credentialFailure(state.lastError);
    });
}

/**
 * 为当前账号绑定/修改用户名与密码（保留 uid 与个人库）；成功后可再用用户名密码登录
 * @param {{username:string, password:string}} params
 * @returns {Promise<{ok:boolean, mode:string, status:Object, reason:string, user:Object|null}>}
 */
function bindCredentials(params) {
  const p = params || {};
  const auth = readAuth();
  if (!auth || !auth.token) {
    return Promise.resolve(
      Object.assign(credentialFailure('请先登录'), { user: null })
    );
  }
  const vu = validateUsername(p.username);
  if (!vu.ok) return Promise.resolve(Object.assign(credentialFailure(vu.reason), { user: currentUser() }));
  const vp = validatePassword(p.password);
  if (!vp.ok) return Promise.resolve(Object.assign(credentialFailure(vp.reason), { user: currentUser() }));
  state.ready = true;
  if (!api.isBackendEnabled() || !hasWx()) {
    state.offline = true;
    state.lastError = MSG.network;
    return Promise.resolve(Object.assign(credentialFailure(MSG.network), { user: currentUser() }));
  }
  return authedRequest(
    'POST',
    AUTH_PATHS.credentials,
    { username: vu.value, password: vp.value },
    { timeout: 8000 }
  )
    .then((res) => {
      if (!res || !res.ok) {
        const reason = (res && res.reason) || '设置用户名与密码失败，请稍后重试';
        if (!res || !res._authFailed) state.lastError = reason;
        return Object.assign(
          { ok: false, mode: getStatus().mode, status: getStatus(), reason: reason, user: currentUser() },
          res && res._authFailed ? {} : {}
        );
      }
      const a = readAuth();
      if (a) {
        if (res.token) a.token = String(res.token);
        if (res.user) a.user = mergeUser(a.user || {}, res.user);
        storage.set(AUTH_KEY, a);
        state.user = a.user ? normalizeUser(a.user) : state.user;
      }
      state.offline = false;
      state.lastError = '';
      return { ok: true, mode: getStatus().mode, status: getStatus(), reason: '', user: currentUser() };
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      return { ok: false, mode: getStatus().mode, status: getStatus(), reason: state.lastError, user: currentUser() };
    });
}

/** 清空用户数据（保留示例内容与设备偏好） */
function clearUserData() {
  withApplyingRemote(() => {
    storage.set('plots', []);
    storage.set('records', []);
    storage.set('activities', []);
    storage.set('agentHistory', []);
    storage.remove('pendingResult');
    try {
      if (typeof seed.ensureApp === 'function') seed.ensureApp();
    } catch (e) {
      /* seed 未就绪时按下方默认设置兜底 */
    }
    const s = plainObject(storage.get('settings', {}));
    s.nickname = DEFAULT_NICKNAME;
    s.avatar = '';
    s.activePlotId = '';
    s.regionKey = config.DEFAULT_REGION;
    s.varietyKey = config.DEFAULT_VARIETY;
    storage.set('settings', s);
    // voiceConfig / fontScale / subscription / 天气缓存 / seed 标记等设备偏好保持不动
  });
}

/**
 * 退出登录/切换账号：清 token + 清空本机用户数据（保留示例/设备偏好）+ 清游客标记；
 * **保留 clientId**（dev/微信/密码账号都一样），否则 dev 账号退出后再登录会变成新账号、原个人库地块/记录全部“消失”。
 * 后端 logout 失败也完成本地退出（无状态 token）；不会自动重登录。
 * @returns {Promise<{ok:boolean}>}
 */
function logout() {
  cancelScheduledPush();
  pendingPush = false;
  const auth = readAuth();
  const token = auth && auth.token;
  const uid = auth && auth.user ? String(auth.user.id || '') : '';
  const finish = (backupSaved) => {
    withApplyingRemote(() => {
      clearGuest();
      clearAuth();
      clearUserData();
    });
    // 关键：不要重置 authClientId。dev 匿名账号依靠它恢复同一个人数据库；
    // 重置会导致“之前加的地块/记录再登录就没了”。
    state.offline = false;
    state.lastError = '';
    state.syncing = false;
    syncDepth = 0;
    state.ready = true;
    state.loggedIn = false;
    state.guest = false;
    state.user = null;
    state.mode = 'none';
    state.lastSyncAt = 0;
    const out = { ok: true };
    if (backupSaved) out.backupSaved = true;
    return out;
  };
  if (!token || !api.isBackendEnabled()) return Promise.resolve(finish(false));

  // 退出前先刷盘：把本机记录推到个人库，成功后再清本机；失败则保存按 uid 的备份，下次同账号登录恢复。
  // 本机没有用户数据时不要推空快照（否则会抹掉服务端已有的地块/记录），直接退出并清理。
  let localSnapshot = null;
  try {
    localSnapshot = collectLocalData();
  } catch (e) {
    localSnapshot = null;
  }
  const hasLocal = _hasUserSnapshot(localSnapshot);
  const flush = hasLocal ? pushData().catch(() => ({ ok: false })) : Promise.resolve({ ok: true, skipped: true });
  return flush
    .then((r) => {
      let backupSaved = false;
      if (hasLocal && (!r || !r.ok)) {
        try {
          if (uid && _hasUserSnapshot(localSnapshot)) {
            _saveBackup(uid, localSnapshot);
            backupSaved = true;
          }
        } catch (e) {
          /* ignore */
        }
      }
      return api
        .request({ path: AUTH_PATHS.logout, method: 'POST', data: {}, header: authHeader(token), timeout: 4000 })
        .catch(() => null)
        .then(() => finish(backupSaved));
    });
}

/* ------------------------------------------------------------------ *
 * 资料（昵称 / 头像）
 * ------------------------------------------------------------------ */

function uploadAvatar(token, filePath) {
  return new Promise((resolve, reject) => {
    if (!filePath) return reject({ code: 'NO_FILE', message: '未选择头像' });
    if (!hasWx() || typeof wx.uploadFile !== 'function') {
      return reject({ code: 'NO_WX', message: '当前环境不支持上传头像' });
    }
    wx.uploadFile({
      url: api.baseUrl() + AUTH_PATHS.avatar,
      filePath: filePath,
      name: 'image',
      header: { Authorization: 'Bearer ' + token },
      timeout: 20000,
      success(res) {
        let data = res.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            return reject({ code: 'BAD_JSON', message: '头像服务返回格式异常' });
          }
        }
        if (res.statusCode === 401) {
          return reject({ code: 401, message: (data && data.reason) || '登录已失效', data: data });
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && data && data.ok) return resolve(data);
        reject({
          code: res.statusCode,
          message: (data && (data.reason || data.error)) || '头像上传失败',
          data: data,
        });
      },
      fail() {
        reject({ code: 'NETWORK', message: '无法连接服务器，头像未上传' });
      },
    });
  });
}

function uploadAvatarWithAuth(filePath) {
  const auth = readAuth();
  if (!auth || !auth.token) return Promise.reject({ code: 401, message: '未登录' });
  return uploadAvatar(auth.token, filePath).catch((err) => {
    if (isUnauthorized(err) && !reauthing) {
      return reloginOnce().then((ok) => {
        if (!ok) throw { code: 401, message: '登录已失效，请重新登录' };
        const next = readAuth();
        if (!next || !next.token) throw { code: 401, message: '登录已失效，请重新登录' };
        return uploadAvatar(next.token, filePath);
      });
    }
    throw err;
  });
}

/**
 * 更新资料：先更新本机 settings.nickname / avatar；已登录时上传头像（若有）并 PUT /api/auth/profile。
 * 昵称 trim、空回退「果农」、按字符截断 12；离线/失败保留本机并给出原因；不阻塞页面。
 * @param {{nickname?:string, avatarTempPath?:string}} params
 * @returns {Promise<{ok:boolean, synced:boolean, localOnly:boolean, avatarFailed?:boolean, user:Object|null, reason:string, status?:Object}>}
 */
function updateProfile(params) {
  const p = params || {};
  const auth = readAuth();
  const currentSettings = plainObject(storage.get('settings', {}));
  const currentUser = auth && auth.user ? normalizeUser(auth.user) : null;

  let nicknameChanged = false;
  let nickname = normalizeNickname(currentSettings.nickname) || (currentUser && currentUser.nickname) || DEFAULT_NICKNAME;
  if (p.nickname !== undefined) {
    nicknameChanged = true;
    nickname = normalizeNickname(p.nickname) || DEFAULT_NICKNAME;
  }
  const avatarTempPath = typeof p.avatarTempPath === 'string' ? p.avatarTempPath.trim() : '';
  let avatarLocal = currentSettings.avatar || (currentUser && currentUser.avatar) || '';
  if (avatarTempPath) avatarLocal = avatarTempPath;

  // 先落地本机（即时生效，不阻塞）
  withApplyingRemote(() => {
    const s = Object.assign({}, currentSettings, { nickname: nickname });
    s.avatar = avatarLocal;
    storage.set('settings', s);
    const a = readAuth();
    if (a) {
      a.user = mergeUser(a.user || {}, {
        nickname: nickname,
        avatar: avatarTempPath ? avatarTempPath : avatarLocal,
        regionKey: (a.user && a.user.regionKey) || s.regionKey || '',
      });
      storage.set(AUTH_KEY, a);
      state.user = a.user;
    }
  });

  const localUser = () => {
    const a = readAuth();
    return a && a.user ? normalizeUser(a.user) : { id: '', nickname: nickname, avatar: avatarLocal, regionKey: '' };
  };
  const localResult = (extra) =>
    Object.assign(
      { ok: true, synced: false, localOnly: true, user: localUser(), reason: '' },
      extra || {}
    );

  if (!api.isBackendEnabled() || !auth || !auth.token) return Promise.resolve(localResult());

  let avatarServer = '';
  let avatarError = '';
  const uploadStep = avatarTempPath
    ? uploadAvatarWithAuth(avatarTempPath)
        .then((res) => {
          avatarServer = res && res.avatar ? String(res.avatar) : '';
          if (!avatarServer) throw { code: 'BAD_AVATAR', message: '头像服务返回异常' };
        })
        .catch((err) => {
          if (isNetworkError(err)) {
            avatarError = '头像上传失败：网络不可用';
            state.offline = true;
            state.lastError = networkReason(err);
          } else {
            avatarError = '头像上传失败：' + ((err && err.message) || '请稍后重试');
            state.lastError = avatarError;
          }
        })
    : Promise.resolve();

  return uploadStep.then(() => {
    const body = { nickname: nickname };
    if (avatarServer) body.avatar = avatarServer;
    return authedRequest('PUT', AUTH_PATHS.profile, body, { timeout: 10000 })
      .then((res) => {
        if (!res || !res.ok) {
          const reason = (res && res.reason) || avatarError || '资料同步失败';
          if (!res || !res._authFailed) state.lastError = reason;
          return localResult({
            ok: false,
            avatarFailed: !!avatarError,
            reason: '已保存在本机，暂未同步：' + reason,
            user: localUser(),
          });
        }
        const a0 = readAuth();
        const merged = mergeUser(
          Object.assign({}, a0 && a0.user ? a0.user : localUser(), {
            nickname: nickname,
            avatar: avatarServer || avatarLocal,
          }),
          res.user || {}
        );
        if (avatarServer) merged.avatar = avatarServer;
        // 头像上传失败时保留本机临时头像（避免被服务端旧头像/空头像覆盖），下次联网重试上传
        if (avatarTempPath && avatarError) merged.avatar = avatarTempPath;
        withApplyingRemote(() => {
          const a = readAuth();
          if (a) {
            a.user = merged;
            storage.set(AUTH_KEY, a);
          }
          state.user = merged;
          const s2 = Object.assign({}, plainObject(storage.get('settings', {})), {
            nickname: merged.nickname || nickname,
            avatar: merged.avatar || '',
          });
          if (merged.regionKey) s2.regionKey = merged.regionKey;
          storage.set('settings', s2);
        });
        state.offline = false;
        if (!avatarError) state.lastError = '';
        if (avatarError) {
          state.lastError = avatarError;
          return {
            ok: false,
            synced: true,
            localOnly: false,
            avatarFailed: true,
            user: merged,
            reason: avatarError + '（昵称已保存）',
            status: getStatus(),
          };
        }
        return { ok: true, synced: true, localOnly: false, user: merged, reason: '', status: getStatus() };
      })
      .catch((err) => {
        if (isNetworkError(err)) {
          state.offline = true;
          state.lastError = networkReason(err);
        } else {
          state.lastError = errReason(err);
        }
        return localResult({
          ok: false,
          avatarFailed: !!avatarError,
          reason: (avatarError ? avatarError + '；' : '') + '已保存在本机，联网后自动同步',
          user: localUser(),
        });
      });
  });
}

/* ------------------------------------------------------------------ *
 * 数据拉取 / 推送
 * ------------------------------------------------------------------ */

/** GET /api/auth/me 并用服务端 data 覆盖本机 */
function refreshData() {
  const auth = readAuth();
  if (!auth || !auth.token) return Promise.resolve({ ok: false, reason: '未登录' });
  if (!api.isBackendEnabled()) return Promise.resolve({ ok: false, reason: '未连接服务器' });
  beginSync();
  return authedRequest('GET', AUTH_PATHS.me, undefined, { timeout: 8000 })
    .then((res) => {
      if (!res || !res.ok) {
        const reason = (res && res.reason) || '同步失败，请稍后重试';
        state.lastError = reason;
        return { ok: false, reason: reason };
      }
      if (res.user) {
        const next = mergeUser(currentUser() || normalizeUser(auth.user), res.user);
        persistUser(next);
      }
      applyServerData(res.data || {});
      markSynced();
      return { ok: true, status: getStatus() };
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      return { ok: false, reason: state.lastError || errReason(err) };
    })
    .then((result) => {
      endSync();
      return result;
    });
}

/** PUT /api/auth/data 全量快照（示例数据已过滤） */
function pushData() {
  const auth = readAuth();
  if (!auth || !auth.token) return Promise.resolve({ ok: false, reason: '未登录' });
  if (applyingRemote) return Promise.resolve({ ok: true, reason: '正在应用服务端数据，跳过推送' });
  if (!api.isBackendEnabled()) return Promise.resolve({ ok: false, reason: '未连接服务器' });
  cancelScheduledPush();
  if (pushing) {
    pendingPush = true;
    return pushPromise || Promise.resolve({ ok: false, reason: '正在同步' });
  }
  pushing = true;
  beginSync();
  let payload = null;
  try {
    payload = collectLocalData();
  } catch (e) {
    payload = { plots: [], records: [], activities: [], settings: {}, voiceConfig: {} };
  }
  pushPromise = authedRequest('PUT', AUTH_PATHS.data, payload, { timeout: 12000 })
    .then((res) => {
      if (!res || !res.ok) {
        const reason = (res && res.reason) || '同步失败，请稍后重试';
        if (!res || !res._authFailed) {
          state.lastError = reason;
          markDirty();
        } else {
          state.lastError = '登录已失效，请重新登录';
        }
        return { ok: false, reason: reason };
      }
      markSynced();
      return { ok: true };
    })
    .catch((err) => {
      if (isNetworkError(err)) {
        state.offline = true;
        state.lastError = networkReason(err);
      } else {
        state.lastError = errReason(err);
      }
      markDirty();
      return { ok: false, reason: state.lastError || errReason(err) };
    })
    .then((result) => {
      pushing = false;
      endSync();
      pushPromise = null;
      if (pendingPush) {
        pendingPush = false;
        return pushData();
      }
      return result;
    });
  return pushPromise;
}

/**
 * 手动/切后台同步：未登录或离线直接返回 ok:false；否则推送本机快照并更新 lastSyncAt。
 * @returns {Promise<{ok:boolean, reason:string}>}
 */
function syncNow() {
  const auth = readAuth();
  if (!auth || !auth.token) return Promise.resolve({ ok: false, reason: '未登录' });
  if (!api.isBackendEnabled()) return Promise.resolve({ ok: false, reason: '未连接服务器' });
  if (state.offline) return Promise.resolve({ ok: false, reason: '当前离线，数据已保留在本机' });
  return pushData().then((res) => ({ ok: !!(res && res.ok), reason: (res && res.reason) || '' }));
}

/**
 * 本机用户数据变更通知（Lead 在 utils/storage.js 用户 key 变更时调用）：
 * 已登录才处理；applyServerData 期间直接跳过；1.5s 防抖后 pushData。
 */
function onLocalDataChanged() {
  if (applyingRemote) return;
  if (!api.isBackendEnabled()) return;
  const auth = readAuth();
  if (!auth || !auth.token) return;
  markDirty();
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushData().catch(() => {});
  }, DEBOUNCE_MS);
}

/* ------------------------------------------------------------------ *
 * 测试辅助
 * ------------------------------------------------------------------ */

function isApplyingRemote() {
  return !!applyingRemote;
}

/** 仅测试用：清掉内存态与定时器（不触碰 storage） */
function __resetState() {
  cancelScheduledPush();
  restorePromise = null;
  bootstrapPromise = null;
  loginPromise = null;
  passwordPromise = null;
  reauthPromise = null;
  pushPromise = null;
  applyingRemote = false;
  applyDepth = 0;
  pendingReleases.clear();
  reauthing = false;
  pushing = false;
  pendingPush = false;
  syncDepth = 0;
  state = createState();
}

module.exports = {
  // 契约方法（第六轮）
  getStatus: getStatus,
  restore: restore,
  bootstrap: restore, // 旧名兼容：与 restore 等价，不再自动注册/登录
  login: login,
  loginWithPassword: loginWithPassword,
  registerWithPassword: registerWithPassword,
  bindCredentials: bindCredentials,
  continueAsGuest: continueAsGuest,
  isGuest: isGuest,
  clearGuest: clearGuest,
  logout: logout,
  updateProfile: updateProfile,
  refreshData: refreshData,
  pushData: pushData,
  syncNow: syncNow,
  onLocalDataChanged: onLocalDataChanged,
  applyServerData: applyServerData,
  collectLocalData: collectLocalData,
  // 辅助
  DEBOUNCE_MS: DEBOUNCE_MS,
  DEFAULT_NICKNAME: DEFAULT_NICKNAME,
  resolveAvatar: resolveAvatar,
  isApplyingRemote: isApplyingRemote,
  __resetState: __resetState,
  _internal: {
    demoIds: demoIds,
    filterUserData: filterUserData,
    normalizeNickname: normalizeNickname,
    normalizeUser: normalizeUser,
    isNetworkError: isNetworkError,
    isUnauthorized: isUnauthorized,
    getOrCreateClientId: getOrCreateClientId,
  },
};
