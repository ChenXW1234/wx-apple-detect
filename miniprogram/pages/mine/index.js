// pages/mine/index.js — 我的（账号 / 资料 / 同步 / 订阅 / 语音 / 字号 / 服务 / 关于）
const config = require('../../config/index');
const storage = require('../../utils/storage');
const fmt = require('../../utils/format');
const ui = require('../../utils/ui');
const seed = require('../../data/seed');
const api = require('../../services/api');
const subscription = require('../../services/subscription');
const account = require('../../services/account');
const voiceService = require('../../services/voice');
let locationSvc = null;
try {
  locationSvc = require('../../services/location');
} catch (e) {
  locationSvc = null;
}
const { syncTabBar } = require('../../utils/tabbar');

const fontScale = require('../../utils/font-scale');
const DEFAULT_NICKNAME = account.DEFAULT_NICKNAME || seed.DEFAULT_NICKNAME || '果农';
const NICKNAME_MAX = 12;
const LOGO_PATH = '/images/logo.png';
const SERVER_TIPS = [
  '电脑已启动后端：在 server 目录运行 start.cmd（或 start.ps1），并保持窗口开启',
  '手机与电脑连接同一个 WiFi；微信开发者工具中勾选「不校验合法域名」',
  'Windows 防火墙允许 8788 端口（或放行 Node / Python）',
  '地址格式：http://电脑局域网IP:8788；换网络后 IP 会变化，可点「设置服务器地址」修改',
];
const VOICE_DESC = {
  detect: '识别完成后自动朗读成熟度与采摘建议',
  weather: '有霜冻、降雨、大风预警时自动播报',
  price: '朗读当前批发价与涨跌趋势',
};

function listOf(key) {
  const list = storage.get(key, []);
  return Array.isArray(list) ? list : [];
}

/** 按「字符」截断昵称（中英文/表情均按 1 个字符计），保存时再 trim */
function clampNickname(value, trim) {
  let raw = String(value == null ? '' : value);
  if (trim) raw = raw.trim();
  return Array.from(raw).slice(0, NICKNAME_MAX).join('');
}

// 后端头像限制 500KB（server/auth/service.py MAX_AVATAR_BYTES）；选择后压缩再上传。
const AVATAR_MAX_BYTES = 500 * 1024;

function compressAvatar(src, quality) {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || !wx || typeof wx.compressImage !== 'function') {
      return resolve(src);
    }
    try {
      wx.compressImage({
        src: src,
        quality: quality,
        success: (res) => resolve((res && res.tempFilePath) || src),
        fail: () => resolve(src),
      });
    } catch (e) {
      resolve(src);
    }
  });
}

function avatarFileSize(filePath) {
  return new Promise((resolve) => {
    const done = (size) => resolve(Number(size) || 0);
    try {
      if (typeof wx !== 'undefined' && wx && wx.getFileSystemManager) {
        const fs = wx.getFileSystemManager();
        if (fs && typeof fs.getFileInfo === 'function') {
          fs.getFileInfo({ filePath: filePath, success: (res) => done(res && res.size), fail: () => done(0) });
          return;
        }
      }
      if (typeof wx !== 'undefined' && wx && typeof wx.getFileInfo === 'function') {
        wx.getFileInfo({ filePath: filePath, success: (res) => done(res && res.size), fail: () => done(0) });
        return;
      }
    } catch (e) {
      /* ignore */
    }
    done(0);
  });
}

/** 压缩头像（必要时二次压缩）并检查大小；size=0 表示无法读取大小，交由后端校验 */
function prepareAvatar(filePath) {
  const path = String(filePath || '');
  if (!path) return Promise.resolve({ path: '', size: 0, tooLarge: false });
  return compressAvatar(path, 78)
    .then((p1) => avatarFileSize(p1).then((s1) => ({ p1: p1, s1: s1 })))
    .then((r) => {
      if (!r.s1 || r.s1 <= AVATAR_MAX_BYTES) {
        return { path: r.p1, size: r.s1, tooLarge: false };
      }
      return compressAvatar(r.p1, 50)
        .then((p2) => avatarFileSize(p2).then((s2) => ({ path: p2, size: s2, tooLarge: s2 > AVATAR_MAX_BYTES })));
    })
    .catch(() => ({ path: path, size: 0, tooLarge: false }));
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    user: { nickname: DEFAULT_NICKNAME, regionName: '山东 · 烟台栖霞', avatar: LOGO_PATH },
    locationText: '尚未设置位置 · 点击设置',
    locationSource: 'none',
    server: {
      state: 'unknown',
      stateText: '未检测',
      detail: '',
      baseUrl: '',
      tips: SERVER_TIPS,
      checking: false,
      canReset: false,
    },
    account: {
      loggedIn: false,
      guest: false,
      offline: false,
      syncing: false,
      mode: 'none',
      badgeText: '未登录',
      badgeClass: 'off',
      syncText: '未登录：数据仅保存在本机',
      syncState: 'idle',
      showRetry: false,
      hint: '登录 / 注册后会建立你的个人数据库，换手机也能恢复地块、记录与设置。',
      loginBtnText: '登录 / 注册',
      showLoginBtn: true,
      showSyncBtn: false,
      loginBusy: false,
      username: '',
      hasUsername: false,
      usernameText: '未设置用户名',
    },
    nicknameEditing: false,
    nicknameDraft: '',
    nicknameCount: 0,
    nicknameMax: NICKNAME_MAX,
    profileAvatarPath: '',
    profileAvatarPreview: LOGO_PATH,
    stats: [],
    subscribeItems: [],
    voiceItems: [],
    voiceStatus: { checked: false, tts: false, asr: false, text: '' },
    voicePlaying: false,
    health: {
      state: 'unknown',
      label: '未检测',
      latencyText: '',
      detail: '点击检测推理服务',
    },
    version: config.APP.version,
    fullName: config.APP.fullName,
    slogan: config.APP.slogan,
    apiBaseUrl: config.API.baseUrl,
    backendEnabled: config.API.enabled,
    // 文字大小（适老化）
    fontOptions: fontScale.options.map((opt) => ({ key: opt.key, label: opt.label })),
    fontScaleKey: fontScale.getKey(),
    fontScaleLabel: fontScale.getOption().label,
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.syncFontScale();
    this._pending = {};
    this._healthDone = false;
    this._profileSaving = false;
    this._accountBootstrapping = false;
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.syncFontScale();
    syncTabBar(this, 4);
    this.refresh();
    this.applyAccount();
    this.applyLocation();
    this.checkVoice();
    if (!this._healthDone) {
      this._healthDone = true;
      this.checkHealth(true);
    }
    // 进入页面强制做一次服务器健康检查（force），显示真实连接状态与排查入口
    this.checkServer(true);
    // 应用层尚未 restore 时补一次：只恢复已有 token 的登录态（无 token 不自动注册/登录）
    const st = account.getStatus();
    if (!st.ready && !this._accountBootstrapping) {
      this._accountBootstrapping = true;
      account.restore().then(
        () => {
          this._accountBootstrapping = false;
          this.refresh();
          this.applyAccount();
          this.applyLocation();
        },
        () => {
          this._accountBootstrapping = false;
          this.applyAccount();
        }
      );
    }
  },

  onHide() {
    // 切走页面时收起资料编辑层，避免回来时残留半开弹层（不改资料）
    if (this.data.nicknameEditing) {
      this.setData({
        nicknameEditing: false,
        nicknameDraft: '',
        nicknameCount: 0,
        profileAvatarPath: '',
      });
    }
  },

  refresh() {
    try {
      if (typeof seed.ensureApp === 'function') seed.ensureApp();
    } catch (e) {
      /* 存储兜底 */
    }
    const settings = storage.get('settings', {}) || {};
    const region = config.getRegion(settings.regionKey || config.DEFAULT_REGION);
    const status = account.getStatus();
    const serverUser = status.user || null;
    const nickname =
      clampNickname(settings.nickname, true) || (serverUser && serverUser.nickname) || DEFAULT_NICKNAME;
    const rawAvatar = settings.avatar || (serverUser && serverUser.avatar) || '';
    const user = {
      nickname: nickname,
      regionName: region.name,
      avatar: account.resolveAvatar(rawAvatar),
    };
    const stats = [
      { key: 'records', label: '识别次数', value: listOf('records').length, unit: '次' },
      { key: 'plots', label: '地块数', value: listOf('plots').length, unit: '块' },
      { key: 'activities', label: '农事记录', value: listOf('activities').length, unit: '条' },
    ];
    const subCfg = subscription.getConfig();
    const subscribeItems = (config.SUBSCRIBE.items || []).map((it) => ({
      key: it.key,
      name: it.name,
      desc: it.desc,
      value: !!subCfg[it.key],
    }));
    const voiceCfg = voiceService.getConfig();
    const voiceItems = voiceService.VOICE_TYPES.map((key) => ({
      key: key,
      name: voiceService.TYPE_LABELS[key] || key,
      desc: VOICE_DESC[key] || '',
      value: !!voiceCfg[key],
    }));
    this.setData({
      user: user,
      stats: stats,
      subscribeItems: subscribeItems,
      voiceItems: voiceItems,
      backendEnabled: config.API.enabled,
      apiBaseUrl: this.serverBase(),
    });
  },

  /* ---------------- 位置（统一地点；不把参考产区当用户定位） ---------------- */

  buildLocationView(loc) {
    const l = loc && typeof loc === 'object' ? loc : null;
    if (!l) return { text: '尚未设置位置 · 点击设置', source: 'none' };
    const source = String(l.source || '');
    const address = String(l.address || '').trim();
    const city = String(l.city || '').trim();
    const regionName = String(l.regionName || '').trim();
    if (source === 'gps') {
      const name = address || city || regionName;
      return { text: '我的位置：' + (name || '已定位'), source: 'gps' };
    }
    if (source === 'manual') {
      return { text: '自定义位置：' + (address || regionName || city || '已设置'), source: 'manual' };
    }
    if (source === 'plot') {
      return { text: '当前地块：' + (address || city || regionName || '已绑定地块位置'), source: 'plot' };
    }
    if (source === 'region' || source === 'reference') {
      return {
        text: '参考位置：' + (regionName || city || '参考产区'),
        source: source === 'region' ? 'region' : 'reference',
      };
    }
    // source:none 或未知来源 → 不伪造定位
    return { text: '尚未设置位置 · 点击设置', source: 'none' };
  },

  applyLocation() {
    let loc = null;
    try {
      if (locationSvc && typeof locationSvc.getCurrent === 'function') loc = locationSvc.getCurrent();
    } catch (e) {
      loc = null;
    }
    const view = this.buildLocationView(loc);
    this.setData({ locationText: view.text, locationSource: view.source });
  },

  onLocationTap() {
    if (typeof wx !== 'undefined' && wx.navigateTo) {
      wx.navigateTo({ url: '/pages/location/index' });
    }
  },

  /* ---------------- 服务器连接诊断与地址设置 ---------------- */

  getServerOverride() {
    const s = storage.get('settings', {}) || {};
    return String(s.apiBaseOverride || '').trim();
  },

  serverBase() {
    try {
      return api.baseUrl();
    } catch (e) {
      return config.API.baseUrl || '';
    }
  },

  formatServerError(err) {
    if (!err) return '请求失败';
    if (err.code === 'DISABLED') return '推理服务未启用（config.API.enabled=false）';
    if (err.code === 'NO_WX') return '当前环境不支持网络请求';
    if (err.code === 'NETWORK' || err.code === 'TIMEOUT') return '连接超时或被拒绝，请检查下方排查项';
    let msg = String(err.message || err.errMsg || '请求失败');
    msg = msg.split('。当前服务器')[0].split('。请确认')[0];
    return msg || '请求失败';
  },

  checkServer(silent) {
    const baseUrl = this.serverBase();
    const canReset = !!this.getServerOverride();
    if (!api.isBackendEnabled()) {
      this.setData({
        server: {
          state: 'disabled',
          stateText: '未启用',
          detail: '推理服务未启用（config.API.enabled=false）',
          baseUrl: baseUrl,
          tips: SERVER_TIPS,
          checking: false,
          canReset: canReset,
        },
      });
      return Promise.resolve(false);
    }
    this.setData({
      server: Object.assign({}, this.data.server, {
        state: 'checking',
        stateText: '检测中…',
        detail: '正在连接 ' + baseUrl + ' …',
        baseUrl: baseUrl,
        tips: SERVER_TIPS,
        checking: true,
        canReset: canReset,
      }),
    });
    const startedAt = Date.now();
    return api
      .getHealth(true)
      .then((data) => {
        if (data && data.ok === false) {
          const reason = String(data.load_error || data.reason || data.error || '健康检查返回异常');
          const isModelError = /models not loaded|ultralytics|ModuleNotFound|load_error/i.test(reason);
          this.setData({
            server: {
              state: 'offline',
              stateText: isModelError ? '服务器已连接 · 模型未加载' : '服务器已连接 · 后端异常',
              detail:
                (isModelError
                  ? '后端进程已连通，但模型加载失败：' + reason + '。请关闭旧后端，双击「重启果识后端.cmd」用项目 .venv 启动。'
                  : '服务器已连通，但健康检查异常：' + reason),
              baseUrl: this.serverBase(),
              tips: SERVER_TIPS,
              checking: false,
              canReset: !!this.getServerOverride(),
            },
          });
          if (!silent) ui.toast(isModelError ? '后端已连接，但模型未加载，请重启后端' : '服务器已连接，但后端异常');
          return false;
        }
        const ms = Date.now() - startedAt;
        const device = data && data.device ? String(data.device) : '';
        const engine = data && data.models && data.models.engine ? String(data.models.engine) : '';
        const detail = ['健康检查通过', device ? '设备 ' + device : '', engine, '延迟 ' + ms + ' ms']
          .filter(Boolean)
          .join(' · ');
        this.setData({
          server: {
            state: 'online',
            stateText: '服务器已连接',
            detail: detail,
            baseUrl: this.serverBase(),
            tips: SERVER_TIPS,
            checking: false,
            canReset: !!this.getServerOverride(),
          },
        });
        if (!silent) ui.toast('服务器已连接 · ' + ms + ' ms');
        return true;
      })
      .catch((err) => {
        const reason = this.formatServerError(err);
        this.setData({
          server: {
            state: 'offline',
            stateText: '无法连接服务器',
            detail: '无法连接服务器：' + reason,
            baseUrl: this.serverBase(),
            tips: SERVER_TIPS,
            checking: false,
            canReset: !!this.getServerOverride(),
          },
        });
        if (!silent) ui.toast('无法连接服务器：' + reason);
        return false;
      });
  },

  onCheckServer() {
    if (this.data.server && this.data.server.checking) return;
    this.checkServer(false);
  },

  onSetServer() {
    const current = this.serverBase();
    const handle = (content) => {
      const input = content === undefined || content === null ? current : content;
      this.saveServerAddress(input);
    };
    if (typeof wx === 'undefined' || !wx.showModal) {
      ui.toast('当前环境不支持修改服务器地址');
      return;
    }
    wx.showModal({
      title: '设置服务器地址',
      editable: true,
      placeholderText: '如 http://172.18.141.69:8788',
      content: current,
      confirmText: '保存',
      cancelText: '取消',
      success: (res) => {
        if (!res || !res.confirm) return;
        const content = res.content !== undefined && res.content !== null ? res.content : current;
        handle(content);
      },
      fail: () => ui.toast('打开设置失败，请重试'),
    });
  },

  validateServerInput(raw) {
    let val = String(raw == null ? '' : raw).trim();
    if (!val) return { ok: false, reason: '请输入服务器地址（如 http://172.18.141.69:8788）' };
    if (!/^https?:\/\//i.test(val)) return { ok: false, reason: '地址需以 http:// 或 https:// 开头' };
    if (/\s/.test(val)) return { ok: false, reason: '地址不能包含空格' };
    val = val.replace(/\/+$/, '');
    if (!/^https?:\/\/[^/]+/i.test(val)) {
      return { ok: false, reason: '地址格式不正确，示例：http://172.18.141.69:8788' };
    }
    return { ok: true, value: val };
  },

  saveServerAddress(raw) {
    const checked = this.validateServerInput(raw);
    if (!checked.ok) {
      ui.toast(checked.reason);
      this.setData({
        server: Object.assign({}, this.data.server, {
          baseUrl: this.serverBase(),
          canReset: !!this.getServerOverride(),
        }),
      });
      return false;
    }
    try {
      const settings = Object.assign({}, storage.get('settings', {}) || {});
      const def = String(config.API.baseUrl || '').replace(/\/+$/, '');
      if (checked.value === def) delete settings.apiBaseOverride;
      else settings.apiBaseOverride = checked.value;
      storage.set('settings', settings);
    } catch (e) {
      ui.toast('保存失败，请重试');
      return false;
    }
    try {
      api.resetHealthCache();
    } catch (e) {
      /* ignore */
    }
    ui.toast('已保存并重新检测');
    this.checkServer(true);
    return true;
  },

  onResetServer() {
    if (!this.getServerOverride()) {
      ui.toast('当前已是默认服务器地址');
      return;
    }
    try {
      const settings = Object.assign({}, storage.get('settings', {}) || {});
      delete settings.apiBaseOverride;
      storage.set('settings', settings);
    } catch (e) {
      ui.toast('恢复失败，请重试');
      return;
    }
    try {
      api.resetHealthCache();
    } catch (e) {
      /* ignore */
    }
    ui.toast('已恢复默认地址并重新检测');
    this.checkServer(true);
  },

  /* ---------------- 账号状态 / 登录 / 同步 / 退出 ---------------- */

  buildAccountView(status) {
    const st = status || account.getStatus();
    const loggedIn = !!st.loggedIn;
    const guest = !loggedIn && !!st.guest;
    const offline = !!st.offline;
    const syncing = !!st.syncing;
    const mode = st.mode || 'none';
    const lastSyncAt = Number(st.lastSyncAt) || 0;
    const lastError = st.lastError || '';
    const user = st.user || null;
    const username = user && user.username ? String(user.username) : '';

    let badgeText = '未登录';
    let badgeClass = 'off';
    if (loggedIn) {
      const who = mode === 'wechat' ? '微信登录' : mode === 'password' ? '用户名登录' : '开发者模式';
      if (offline) {
        badgeText = '离线模式 · 仅本机';
        badgeClass = 'offline';
      } else if (lastSyncAt && !lastError) {
        badgeText = who + ' · 已同步';
        badgeClass = 'on';
      } else if (lastError) {
        badgeText = who + ' · 待同步';
        badgeClass = 'warn';
      } else {
        badgeText = who + ' · 已登录';
        badgeClass = 'on';
      }
    } else if (guest) {
      badgeText = '游客模式 · 仅本机';
      badgeClass = 'offline';
    } else if (offline) {
      badgeText = '离线模式 · 仅本机';
      badgeClass = 'offline';
    }

    let syncText = '';
    let syncState = 'idle';
    let showRetry = false;
    if (syncing) {
      syncText = '正在同步数据…';
      syncState = 'syncing';
    } else if (guest) {
      syncText = '游客模式：数据仅保存在本机，不会同步';
      syncState = 'idle';
    } else if (offline) {
      syncText = '无法连接服务器，数据已保存在本机';
      syncState = 'offline';
      showRetry = true;
    } else if (loggedIn && lastError) {
      syncText = '同步失败：' + lastError;
      syncState = 'error';
      showRetry = true;
    } else if (loggedIn && lastSyncAt) {
      syncText = '已同步 ' + fmt.mdhm(lastSyncAt);
      syncState = 'ok';
    } else if (loggedIn) {
      syncText = '已登录，等待同步';
      syncState = 'idle';
    } else {
      syncText = '未登录：数据仅保存到本机';
      syncState = 'idle';
    }

    const hint = guest
      ? '游客可先体验识别、地块与智能体，数据只保存在本机；登录后会建立个人数据库并同步。'
      : offline
        ? '连不上服务器时照常使用，恢复网络后点「重试」即可继续同步。'
        : loggedIn
          ? '资料与数据保存在你的个人数据库，仅本人可见；可随时退出登录或清空本机数据。'
          : '登录 / 注册后会建立你的个人数据库，换手机也能恢复地块、记录与设置。';

    return {
      loggedIn: loggedIn,
      guest: guest,
      offline: offline,
      syncing: syncing,
      mode: mode,
      badgeText: badgeText,
      badgeClass: badgeClass,
      syncText: syncText,
      syncState: syncState,
      showRetry: showRetry,
      hint: hint,
      username: username,
      hasUsername: !!username,
      usernameText: username || '未设置用户名',
      loginBtnText: '登录 / 注册',
      showLoginBtn: !loggedIn,
      showSyncBtn: loggedIn && !offline,
      loginBusy: false,
    };
  },

  applyAccount() {
    const view = this.buildAccountView(account.getStatus());
    view.loginBusy = !!(this.data.account && this.data.account.loginBusy);
    this.setData({ account: view });
  },

  afterAccountChange() {
    this.refresh();
    this.applyAccount();
  },

  /** 未登录 / 游客 / 去绑定用户名：跳登录页（不在此处发起登录） */
  goLogin() {
    if (typeof wx !== 'undefined' && wx.navigateTo) {
      wx.navigateTo({ url: '/pages/login/index' });
    }
  },

  onLoginTap() {
    try {
      ui.haptic();
    } catch (e) {
      /* ignore */
    }
    this.goLogin();
  },

  onGoBind() {
    this.goLogin();
  },

  onSyncTap() {
    if (this.data.account.syncing) return;
    const status = account.getStatus();
    if (!status.loggedIn) {
      this.goLogin();
      return;
    }
    if (status.offline) {
      this.onRetrySync();
      return;
    }
    const p = account.syncNow();
    this.applyAccount();
    p.then(
      (res) => {
        if (res && res.ok) ui.toast('已同步');
        else ui.toast((res && res.reason) || '同步失败，请稍后重试');
        this.afterAccountChange();
      },
      (err) => {
        ui.toast((err && (err.message || err.reason)) || '同步失败，请稍后重试');
        this.afterAccountChange();
      }
    );
  },

  onRetrySync() {
    const status = account.getStatus();
    if (!status.loggedIn) {
      this.goLogin();
      return;
    }
    if (this.data.account.syncing) return;
    // 已登录（在线或离线）：直接尝试推送本机快照，离线恢复后可重连；失败保留本机并标记稍后同步
    const wasOffline = !!status.offline;
    const p = account.pushData();
    this.applyAccount();
    p.then(
      (res) => {
        if (res && res.ok) ui.toast(wasOffline ? '已重新连接并同步' : '已同步');
        else ui.toast((res && res.reason) || '同步失败，请稍后重试');
        this.afterAccountChange();
      },
      (err) => {
        ui.toast((err && (err.message || err.reason)) || '同步失败，请稍后重试');
        this.afterAccountChange();
      }
    );
  },

  onLogoutTap() {
    if (this.data.account.loginBusy) return;
    ui.confirm({
      title: '退出登录',
      content:
        '退出后将清空本机的地块、识别记录、农事记录与设置，并回到登录页；云端个人数据库会保留，下次登录可恢复。确定退出？',
      confirmText: '退出登录',
    }).then((ok) => {
      if (!ok) return;
      ui.loading('正在退出');
      account.logout().then(
        () => {
          ui.hideLoading();
          ui.toast('已退出登录');
          this.afterAccountChange();
          // 退出后不回自动重登：回到登录/注册页
          if (typeof wx !== 'undefined' && wx.reLaunch) {
            wx.reLaunch({ url: '/pages/login/index' });
          }
        },
        () => {
          ui.hideLoading();
          ui.toast('退出失败，请重试');
          this.afterAccountChange();
        }
      );
    });
  },

  /* ---------------- 资料编辑（头像 + 昵称） ---------------- */

  onEditNickname() {
    const current = String((this.data.user && this.data.user.nickname) || DEFAULT_NICKNAME);
    this.setData({
      nicknameEditing: true,
      nicknameDraft: current,
      nicknameCount: Array.from(current).length,
      profileAvatarPath: '',
      profileAvatarPreview: (this.data.user && this.data.user.avatar) || LOGO_PATH,
    });
    try {
      ui.haptic();
    } catch (e) {
      /* ignore */
    }
  },

  onChooseAvatar(e) {
    const url = e && e.detail && e.detail.avatarUrl ? String(e.detail.avatarUrl) : '';
    if (!url) {
      ui.toast('未获取到头像，请重试');
      return;
    }
    this.setData({ profileAvatarPath: url, profileAvatarPreview: url });
  },

  // 相册/拍照兜底：开发者工具或部分机型上 chooseAvatar 不触发时也能选择头像
  onPickAvatarAlbum() {
    const self = this;
    const onPicked = (path) => {
      if (path) self.onChooseAvatar({ detail: { avatarUrl: String(path) } });
      else ui.toast('未获取到头像，请重试');
    };
    try {
      if (wx && typeof wx.chooseMedia === 'function') {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          sizeType: ['compressed'],
          success: (res) => {
            const file = res && res.tempFiles && res.tempFiles[0];
            onPicked(file && (file.tempFilePath || file.path));
          },
          fail: (err) => {
            const msg = (err && err.errMsg) || '';
            if (msg.indexOf('cancel') < 0 && msg.indexOf('取消') < 0) {
              ui.toast('选择图片失败：' + (msg || '请重试'));
            }
          },
        });
        return;
      }
      if (wx && typeof wx.chooseImage === 'function') {
        wx.chooseImage({
          count: 1,
          sizeType: ['compressed'],
          sourceType: ['album', 'camera'],
          success: (res) => onPicked(res && res.tempFilePaths && res.tempFilePaths[0]),
          fail: (err) => {
            const msg = (err && err.errMsg) || '';
            if (msg.indexOf('cancel') < 0 && msg.indexOf('取消') < 0) {
              ui.toast('选择图片失败：' + (msg || '请重试'));
            }
          },
        });
        return;
      }
      ui.toast('当前环境不支持选择图片');
    } catch (e) {
      ui.toast('选择图片失败，请重试');
    }
  },

  onPickAvatarAlbumLegacyFallback() {
    // 保留占位，避免旧基础库静态事件校验缺方法
  },

  onNicknameInput(e) {
    const draft = clampNickname(e && e.detail ? e.detail.value : '', false);
    this.setData({ nicknameDraft: draft, nicknameCount: Array.from(draft).length });
  },

  onNicknameBlur(e) {
    // type="nickname" 选择微信昵称后部分基础库只触发 blur，这里同样回填草稿
    const value = e && e.detail ? e.detail.value : undefined;
    if (value === undefined || value === null) return;
    const draft = clampNickname(value, false);
    if (draft !== this.data.nicknameDraft) {
      this.setData({ nicknameDraft: draft, nicknameCount: Array.from(draft).length });
    }
  },

  onSaveNickname() {
    if (this._profileSaving) return;
    const cleaned = clampNickname(this.data.nicknameDraft, true);
    const nickname = cleaned || DEFAULT_NICKNAME;
    const avatarTempPath = this.data.profileAvatarPath || '';
    this._profileSaving = true;
    this.setData({
      nicknameEditing: false,
      nicknameDraft: '',
      nicknameCount: 0,
      profileAvatarPath: '',
    });
    // 先即时更新卡片，再由 account.updateProfile 落本机 + 同步服务端
    const nextUser = Object.assign({}, this.data.user, {
      nickname: nickname,
      avatar: avatarTempPath || (this.data.user && this.data.user.avatar) || LOGO_PATH,
    });
    this.setData({ user: nextUser });
    const self = this;
    const finish = (avatarForSave) => {
      const p = account.updateProfile({ nickname: nickname, avatarTempPath: avatarForSave });
      self.refresh();
      self.applyAccount();
      p.then(
        (res) => {
          self._profileSaving = false;
          self.refresh();
          self.applyAccount();
          if (res && res.ok) {
            if (res.localOnly) {
              ui.toast(res.avatarFailed && res.reason ? res.reason : '已保存在本机，登录后同步');
            } else {
              ui.toast('资料已更新');
            }
          } else {
            ui.toast((res && res.reason) || '已保存在本机，稍后自动同步');
          }
        },
        () => {
          self._profileSaving = false;
          self.refresh();
          self.applyAccount();
          ui.toast('已保存在本机，稍后自动同步');
        }
      );
    };
    if (!avatarTempPath) {
      finish('');
      return;
    }
    // 先压缩到 500KB 以内再上传（后端限制 500KB）；过大则明确提示，不静默失败
    prepareAvatar(avatarTempPath).then((prep) => {
      if (prep && prep.tooLarge) {
        ui.toast('头像图片过大（超过 500KB），请换一张小一点的图片');
        finish('');
        return;
      }
      const finalPath = (prep && prep.path) || avatarTempPath;
      if (finalPath !== avatarTempPath) self.setData({ profileAvatarPreview: finalPath });
      finish(finalPath);
    });
  },

  onCancelNickname() {
    if (!this.data.nicknameEditing) return;
    this.setData({
      nicknameEditing: false,
      nicknameDraft: '',
      nicknameCount: 0,
      profileAvatarPath: '',
      profileAvatarPreview: LOGO_PATH,
    });
  },

  // 弹层：阻止 touchmove 穿透到背后的页面滚动
  onNicknameMaskMove() {},

  // 弹层内容区：阻止点击冒泡到遮罩（点内容不关闭）
  noop() {},

  onAvatarError() {
    if (this.data.user && this.data.user.avatar !== LOGO_PATH) {
      this.setData({ user: Object.assign({}, this.data.user, { avatar: LOGO_PATH }) });
    }
  },

  /* ---------------- 订阅提醒 ---------------- */

  onToggleSubscribe(e) {
    const key = e.currentTarget.dataset.key;
    const item = (this.data.subscribeItems || []).filter((it) => it.key === key)[0];
    if (!item) return;
    const value = !!e.detail.value;
    if (!this._pending) this._pending = {};
    if (this._pending[key]) {
      // 上一次请求还在进行，恢复视觉状态
      this.applySubscribeValue(key, item.value);
      return;
    }

    if (!value) {
      this.saveSubscribe(key, false);
      ui.toast('已关闭' + item.name);
      return;
    }

    if (!config.SUBSCRIBE.enabled) {
      this.applySubscribeValue(key, false);
      ui.toast('订阅提醒功能已关闭');
      return;
    }

    // 开关先亮起，请求失败再回退，避免组件状态与数据不一致
    this.applySubscribeValue(key, true);
    this._pending[key] = true;
    subscription
      .request([key])
      .then((res) => {
        this._pending[key] = false;
        if (res && res.granted) {
          this.saveSubscribe(key, true);
          ui.toast(res.simulated ? '已开启「' + item.name + '」（演示模拟）' : '已开启「' + item.name + '」');
        } else {
          this.applySubscribeValue(key, false);
          ui.toast((res && res.tip) || '未获得订阅授权，可稍后重试');
        }
      })
      .catch(() => {
        this._pending[key] = false;
        this.applySubscribeValue(key, false);
        ui.toast('订阅请求失败，请稍后重试');
      });
  },

  applySubscribeValue(key, value) {
    const items = (this.data.subscribeItems || []).map((it) =>
      it.key === key ? { key: it.key, name: it.name, desc: it.desc, value: !!value } : it
    );
    this.setData({ subscribeItems: items });
  },

  saveSubscribe(key, value) {
    const cfg = subscription.getConfig();
    cfg[key] = !!value;
    subscription.saveConfig(cfg);
    this.applySubscribeValue(key, value);
  },

  /* ---------------- 语音播报（适老化） ---------------- */

  // 探测后端语音能力：不可用时提示「开关可保存、播报自动跳过」
  checkVoice(force) {
    const self = this;
    voiceService
      .isAvailable(force)
      .then((res) => {
        const tts = !!(res && res.tts);
        const asr = !!(res && res.asr);
        let text = '';
        if (tts && asr) text = '语音服务已就绪：开关开启的项目会自动播报。';
        else if (tts) text = '语音播报可用；语音识别后端暂未启用。';
        else if (!tts) {
          text = '当前后端未启用语音（需 Windows SAPI），开关仍可保存，播报会自动跳过。';
        }
        self.setData({
          voiceStatus: { checked: true, tts: tts, asr: asr, text: text },
        });
      })
      .catch(() => {
        self.setData({
          voiceStatus: {
            checked: true,
            tts: false,
            asr: false,
            text: '当前后端未启用语音（需 Windows SAPI），开关仍可保存，播报会自动跳过。',
          },
        });
      });
  },

  onToggleVoice(e) {
    const key = e.currentTarget.dataset.key;
    const value = !!e.detail.value;
    if (!key) return;
    const cfg = voiceService.setEnabled(key, value);
    const items = (this.data.voiceItems || []).map((it) =>
      it.key === key ? Object.assign({}, it, { value: !!cfg[key] }) : it
    );
    this.setData({ voiceItems: items });
    const label = voiceService.TYPE_LABELS[key] || '语音播报';
    if (!value) {
      ui.toast('已关闭' + label);
    } else if (this.data.voiceStatus && this.data.voiceStatus.tts === false) {
      ui.toast('已开启（后端未启用语音，播报会自动跳过）');
    } else {
      ui.toast('已开启' + label);
    }
  },

  onVoicePreview() {
    const self = this;
    if (this.data.voicePlaying) {
      voiceService.stop();
      this.setData({ voicePlaying: false });
      return;
    }
    const text = '语音播报测试。果识会在识别完成后，用普通话念出成熟比例和采摘建议。';
    this.setData({ voicePlaying: true });
    voiceService
      .speak(text, { force: true })
      .then((res) => {
        self.setData({ voicePlaying: false });
        if (!res || !res.played) {
          ui.toast((res && res.reason) || '语音服务暂不可用，已跳过播报');
        }
      })
      .catch(() => {
        self.setData({ voicePlaying: false });
        ui.toast('语音服务暂不可用，已跳过播报');
      });
  },

  /* ---------------- 文字大小（适老化） ---------------- */

  syncFontScale() {
    const option = fontScale.getOption();
    this.setData({ fontScaleKey: option.key, fontScaleLabel: option.label });
  },

  onPickFontScale(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const pageStyle = fontScale.setKey(key);
    const option = fontScale.getOption(key);
    this.setData({
      pageMetaStyle: pageStyle,
      fontScaleKey: option.key,
      fontScaleLabel: option.label,
    });
    ui.haptic();
    ui.toast('已切换为' + option.label + '字号');
  },

  /* ---------------- 推理服务状态 ---------------- */

  checkHealth(silent) {
    if (!config.API.enabled) {
      this.setData({
        health: { state: 'disabled', label: '未启用', latencyText: '', detail: 'config.API.enabled = false' },
      });
      if (!silent) ui.toast('推理服务未启用');
      return;
    }
    this.setData({ health: { state: 'checking', label: '检测中', latencyText: '', detail: '正在连接推理服务…' } });
    const startedAt = Date.now();
    api.getHealth(true)
      .then((data) => {
        const ms = Date.now() - startedAt;
        const engine = data && data.models && data.models.engine ? String(data.models.engine) : '';
        const device = data && data.device ? String(data.device) : '';
        const detail = [engine || 'YOLO11n 单阶段检测', device ? '设备 ' + device : ''].filter(Boolean).join(' · ');
        this.setData({
          health: { state: 'online', label: '在线', latencyText: ms + ' ms', detail: detail || '服务在线' },
        });
        if (!silent) ui.toast('推理服务在线 · ' + ms + ' ms');
      })
      .catch((err) => {
        const msg = (err && (err.message || err.errMsg)) || '无法连接推理服务';
        this.setData({
          health: { state: 'offline', label: '离线', latencyText: '', detail: msg },
        });
        if (!silent) ui.toast('推理服务离线，当前使用演示数据');
      });
  },

  /* ---------------- 功能列表 ---------------- */

  onAction(e) {
    const action = e.currentTarget.dataset.action;
    if (action === 'poster') {
      ui.navigate('/pages/poster/index');
    } else if (action === 'sources') {
      ui.navigate('/pages/sources/index');
    } else if (action === 'health') {
      this.checkHealth(false);
    } else if (action === 'clear') {
      this.clearLocalData();
    } else if (action === 'about') {
      this.showAbout();
    } else if (action === 'agent') {
      ui.navigate('/pages/agent/index');
    }
  },

  /**
   * 清空本机数据：seed.resetApp()（空数据、示例只读保留）。
   * resetApp 会连 auth / authClientId / 字号 / 语音等一起清空：先备份登录态与设备偏好，清空后恢复，
   * 不因清空数据把用户退出登录；已登录时再把空快照同步到个人数据库（失败提示，本地仍为空）。
   */
  clearLocalData() {
    const status = account.getStatus();
    const loggedIn = !!status.loggedIn;
    ui.confirm({
      title: '清空本机数据',
      content:
        '将清空本机的地块、识别记录、农事记录与对话，并重置地区等设置；账号昵称/头像保留，示例记录随时可看。' +
        (loggedIn ? '已登录：云端个人数据也会同步清空。' : '未登录：仅清空本机，无法恢复。') +
        '确定继续？',
      confirmText: '清空',
    }).then((ok) => {
      if (!ok) return;
      const settingsBefore = storage.get('settings', {}) || {};
      const keep = {
        auth: storage.get('auth', null),
        clientId: storage.get('authClientId', ''),
        guest: storage.get('authGuest', false),
        fontScale: settingsBefore.fontScale,
        subscription: settingsBefore.subscription,
        subscribedAt: settingsBefore.subscribedAt,
        apiBaseOverride: settingsBefore.apiBaseOverride,
        voiceConfig: storage.get('voiceConfig', null),
      };
      let cleared = true;
      try {
        if (typeof seed.resetApp === 'function') {
          seed.resetApp();
        } else if (typeof seed.reset === 'function') {
          seed.reset();
        } else {
          storage.set('plots', []);
          storage.set('records', []);
          storage.set('activities', []);
          storage.set('agentHistory', []);
        }
      } catch (e) {
        cleared = false;
      }
      if (!cleared) {
        ui.toast('清空失败，请重试');
        return;
      }
      // 恢复登录态与设备偏好（清空数据不等于退出登录；账号资料昵称/头像属于账号，保留）
      try {
        if (keep.auth) storage.set('auth', keep.auth);
        if (keep.clientId) storage.set('authClientId', keep.clientId);
        if (keep.guest) storage.set('authGuest', true);
        const s = Object.assign({}, storage.get('settings', {}) || {});
        if (keep.fontScale !== undefined) s.fontScale = keep.fontScale;
        if (keep.subscription !== undefined) s.subscription = keep.subscription;
        if (keep.subscribedAt !== undefined) s.subscribedAt = keep.subscribedAt;
        if (keep.apiBaseOverride !== undefined) s.apiBaseOverride = keep.apiBaseOverride;
        if (keep.auth && keep.auth.user) {
          const profile = keep.auth.user;
          if (profile.nickname) s.nickname = profile.nickname;
          s.avatar = profile.avatar || '';
        }
        storage.set('settings', s);
        if (keep.voiceConfig) storage.set('voiceConfig', keep.voiceConfig);
      } catch (e) {
        /* 恢复失败不阻塞：数据已清空 */
      }
      this.refresh();
      this.applyAccount();
      if (loggedIn) {
        // 已登录：把空快照推到个人数据库；401 会由 account 自动重登后重试
        account.pushData().then(
          (res) => {
            if (res && res.ok) ui.toast('已清空本机数据并同步');
            else ui.toast('本机已清空，云端同步待重试');
            this.afterAccountChange();
          },
          () => {
            ui.toast('本机已清空，云端同步待重试');
            this.afterAccountChange();
          }
        );
      } else {
        ui.toast('已清空本机数据');
      }
    });
  },

  showAbout() {
    if (typeof wx !== 'undefined' && wx && wx.showModal) {
      wx.showModal({
        title: '关于' + config.APP.name,
        content:
          config.APP.fullName +
          '\n版本 v' +
          config.APP.version +
          '\n' +
          config.APP.slogan +
          '\n\n' +
          config.APP.copyright,
        showCancel: false,
        confirmText: '知道了',
        confirmColor: '#2F7A45',
      });
    } else {
      ui.toast('果识 v' + config.APP.version);
    }
  },

  onShareAppMessage() {
    return {
      title: config.APP.name + ' · ' + config.APP.slogan,
      path: '/pages/home/index',
      imageUrl: '/images/logo.png',
    };
  },
});
