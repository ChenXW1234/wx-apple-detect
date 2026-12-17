// pages/login/index.js — 登录 / 注册（用户名密码 / 微信一键登录 / 游客体验 / 已登录绑定凭据）
// 不使用自定义 tabBar；登录/注册成功统一 wx.reLaunch('/pages/home/index')；
// 已登录状态可查看当前账号、设置用户名与密码（account.bindCredentials）、切换账号（logout 后停留本页）。
// 第七轮：页面显示当前服务器地址与健康检查（api.getHealth(true)），失败给排查与「设置服务器地址」；
// 登录/注册/微信一键登录失败展示真实 reason（网络失败含服务器地址与设置入口）。
const config = require('../../config/index');
const storage = require('../../utils/storage');
const ui = require('../../utils/ui');
const api = require('../../services/api');
const account = require('../../services/account');
const fontScale = require('../../utils/font-scale');

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const PASSWORD_MIN = 6;
const PASSWORD_MAX = 32;
const NICK_MAX = 12;
const HOME_URL = '/pages/home/index';
const SERVER_TIPS = [
  '电脑已启动后端：在 server 目录运行 start.cmd（或 start.ps1），并保持窗口开启',
  '手机与电脑连接同一个 WiFi；微信开发者工具中勾选「不校验合法域名」',
  'Windows 防火墙允许 8788 端口（或放行 Node / Python）',
  '地址格式：http://电脑局域网IP:8788；换网络后 IP 会变化，可点「设置服务器地址」修改',
];
const MODE_LABEL = {
  wechat: '微信登录',
  dev: '开发者模式',
  password: '用户名登录',
  guest: '游客模式',
  offline: '离线',
  none: '未登录',
};

function cleanUsername(v) {
  return String(v == null ? '' : v).trim();
}
function cleanNickname(v) {
  return Array.from(String(v == null ? '' : v).trim())
    .slice(0, NICK_MAX)
    .join('');
}
function emptyForms() {
  return {
    loginForm: { username: '', password: '' },
    registerForm: { username: '', password: '', confirmPassword: '', nickname: '' },
    bindForm: { username: '', password: '' },
    nicknameCount: 0,
  };
}

Page({
  data: {
    pageMetaStyle: '--fs:1',
    version: config.APP.version,
    loaded: false,
    loggedIn: false,
    guest: false,
    mode: 'none',
    modeText: '未登录',
    account: { nickname: '', username: '', avatar: '/images/logo.png' },
    hasUsername: false,
    usernameText: '未设置用户名',
    tab: 'login',
    loginForm: { username: '', password: '' },
    registerForm: { username: '', password: '', confirmPassword: '', nickname: '' },
    bindForm: { username: '', password: '' },
    nicknameCount: 0,
    errorMsg: '',
    errorIsNetwork: false,
    loading: false,
    loadingText: '',
    wechatLoading: false,
    guestLoading: false,
    switching: false,
    server: {
      state: 'unknown',
      stateText: '未检测',
      detail: '',
      baseUrl: '',
      tips: SERVER_TIPS,
      checking: false,
      canReset: false,
    },
  },

  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this._submitting = false;
    this._switching = false;
    this._afterBindTimer = null;
    this.refreshStatus();
  },

  onShow() {
    this.setData({ pageMetaStyle: fontScale.style() });
    this.refreshStatus();
    // 进入页面强制做一次服务器健康检查（force）
    this.checkServer(true);
  },

  onUnload() {
    if (this._afterBindTimer) {
      clearTimeout(this._afterBindTimer);
      this._afterBindTimer = null;
    }
  },

  /* ---------------- 状态 ---------------- */

  refreshStatus() {
    const st = account.getStatus();
    const user = st.user || null;
    const loggedIn = !!st.loggedIn;
    const guest = !!st.guest;
    const username = user && user.username ? String(user.username) : '';
    const patch = {
      loaded: true,
      loggedIn: loggedIn,
      guest: guest,
      mode: st.mode,
      modeText: MODE_LABEL[st.mode] || '未登录',
      account: {
        nickname: (user && user.nickname) || '果农',
        username: username,
        avatar: account.resolveAvatar(user && user.avatar ? user.avatar : ''),
      },
      hasUsername: !!username,
      usernameText: username ? username : '未设置用户名',
    };
    if (loggedIn) {
      const prefill = this.data.bindForm.username || username || '';
      if (prefill !== this.data.bindForm.username) patch['bindForm.username'] = prefill;
    }
    this.setData(patch);
  },

  /* ---------------- 输入 ---------------- */

  onFieldInput(e) {
    const field = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.field : '';
    if (!field) return;
    let value = e && e.detail ? e.detail.value : '';
    value = value == null ? '' : String(value);
    const patch = { errorMsg: '', errorIsNetwork: false };
    if (field === 'registerForm.nickname') {
      value = Array.from(value).slice(0, NICK_MAX).join('');
      patch.nicknameCount = Array.from(value).length;
    }
    patch[field] = value;
    this.setData(patch);
  },

  /* ---------------- tab ---------------- */

  onTabTap(e) {
    const tab = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.tab : '';
    if (tab !== 'login' && tab !== 'register') return;
    if (this.data.loading) return;
    this.setData({ tab: tab, errorMsg: '', errorIsNetwork: false });
  },

  /* ---------------- 反馈 / 工具 ---------------- */

  setError(msg) {
    this.setData({ errorMsg: String(msg || '操作失败，请稍后重试'), errorIsNetwork: false });
  },

  /** 提交失败：展示后端真实 reason（网络失败额外提示服务器地址/设置入口，并刷新连接状态） */
  failWith(reason, isNetwork) {
    const msg = String(reason || '操作失败，请稍后重试');
    const net = !!isNetwork || msg.indexOf('无法连接服务器') > -1;
    this.setData({ errorMsg: msg, errorIsNetwork: net });
    ui.toast(msg);
    if (net) this.checkServer(true);
  },

  beginLoading(text) {
    this._submitting = true;
    this.setData({ loading: true, loadingText: text || '处理中…', errorMsg: '', errorIsNetwork: false });
  },

  endLoading() {
    this._submitting = false;
    this.setData({ loading: false, loadingText: '' });
  },

  goHome() {
    if (typeof wx !== 'undefined' && wx.reLaunch) {
      wx.reLaunch({ url: HOME_URL });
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
          const reason = String(data.reason || data.error || '健康检查返回异常');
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
        this.saveServerAddress(content);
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
    this.setData({ errorMsg: '', errorIsNetwork: false });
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

  /* ---------------- 登录 / 注册 ---------------- */

  validateUsername(username) {
    if (!username) return '请输入用户名';
    if (!USERNAME_RE.test(username)) return '用户名需为 3~20 位字母、数字或下划线';
    return '';
  },

  validatePassword(password) {
    if (!password) return '请输入密码';
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return '密码长度需为 6~32 位';
    return '';
  },

  onSubmit() {
    if (this._submitting || this.data.loading) return;
    if (this.data.tab === 'register') this.doRegister();
    else this.doLogin();
  },

  doLogin() {
    const f = this.data.loginForm || {};
    const username = cleanUsername(f.username);
    const password = String(f.password == null ? '' : f.password);
    const err = this.validateUsername(username) || this.validatePassword(password);
    if (err) {
      this.setError(err);
      return;
    }
    this.beginLoading('登录中…');
    account.loginWithPassword(username, password).then(
      (res) => {
        this.endLoading();
        if (res && res.ok) {
          ui.toast('登录成功');
          this.goHome();
        } else {
          this.failWith((res && res.reason) || '登录失败，请稍后重试', res && res.mode === 'offline');
        }
      },
      () => {
        this.endLoading();
        this.failWith('登录失败，请稍后重试', false);
      }
    );
  },

  doRegister() {
    const f = this.data.registerForm || {};
    const username = cleanUsername(f.username);
    const password = String(f.password == null ? '' : f.password);
    const confirmPassword = String(f.confirmPassword == null ? '' : f.confirmPassword);
    const err = this.validateUsername(username) || this.validatePassword(password);
    if (err) {
      this.setError(err);
      return;
    }
    if (password !== confirmPassword) {
      this.setError('两次输入的密码不一致');
      return;
    }
    const rawNick = String(f.nickname == null ? '' : f.nickname);
    if (Array.from(rawNick.trim()).length > NICK_MAX) {
      this.setError('昵称最多 12 个字');
      return;
    }
    const nickname = cleanNickname(rawNick) || '果农';
    this.beginLoading('注册中…');
    account.registerWithPassword({ username: username, password: password, nickname: nickname }).then(
      (res) => {
        this.endLoading();
        if (res && res.ok) {
          ui.toast('注册成功');
          this.goHome();
        } else {
          this.failWith((res && res.reason) || '注册失败，请稍后重试', res && res.mode === 'offline');
        }
      },
      () => {
        this.endLoading();
        this.failWith('注册失败，请稍后重试', false);
      }
    );
  },

  /* ---------------- 其他入口 ---------------- */

  onWechatLogin() {
    if (this._submitting || this.data.wechatLoading || this.data.loading) return;
    this.setData({ wechatLoading: true, errorMsg: '', errorIsNetwork: false });
    this._submitting = true;
    account.login({}).then(
      (res) => {
        this._submitting = false;
        this.setData({ wechatLoading: false });
        if (res && res.ok) {
          ui.toast('登录成功');
          this.goHome();
        } else {
          this.failWith((res && res.reason) || '微信登录失败，请稍后重试', res && res.mode === 'offline');
        }
      },
      () => {
        this._submitting = false;
        this.setData({ wechatLoading: false });
        this.failWith('微信登录失败，请稍后重试', false);
      }
    );
  },

  onGuest() {
    if (this._submitting || this.data.guestLoading || this.data.loading) return;
    this.setData({ guestLoading: true, errorMsg: '' });
    account.continueAsGuest();
    this.setData({ guestLoading: false });
    ui.toast('已进入游客体验（仅本机保存，不同步）');
    this.goHome();
  },

  /* ---------------- 已登录：绑定凭据 / 切换账号 ---------------- */

  onBindSubmit() {
    if (this._submitting || this.data.loading) return;
    const f = this.data.bindForm || {};
    const username = cleanUsername(f.username);
    const password = String(f.password == null ? '' : f.password);
    const err = this.validateUsername(username) || this.validatePassword(password);
    if (err) {
      this.setError(err);
      return;
    }
    this.beginLoading('保存中…');
    account.bindCredentials({ username: username, password: password }).then(
      (res) => {
        this.endLoading();
        if (res && res.ok) {
          ui.toast('用户名与密码已设置');
          this.setData({ 'bindForm.password': '', errorMsg: '', errorIsNetwork: false });
          this.refreshStatus();
          if (this._afterBindTimer) clearTimeout(this._afterBindTimer);
          this._afterBindTimer = setTimeout(() => {
            this._afterBindTimer = null;
            this.goHome();
          }, 800);
        } else {
          this.failWith((res && res.reason) || '设置失败，请稍后重试', res && res.mode === 'offline');
        }
      },
      () => {
        this.endLoading();
        this.failWith('设置失败，请稍后重试', false);
      }
    );
  },

  onSwitchAccount() {
    if (this._switching || this._submitting) return;
    ui.confirm({
      title: '切换账号',
      content: '将退出当前账号并清空本机数据（云端个人库保留，下次登录可恢复）。确定切换？',
      confirmText: '退出并切换',
    }).then((ok) => {
      if (!ok) return;
      if (this._afterBindTimer) {
        clearTimeout(this._afterBindTimer);
        this._afterBindTimer = null;
      }
      this._switching = true;
      this.setData({ switching: true, errorMsg: '', errorIsNetwork: false });
      ui.loading('正在退出');
      account.logout().then(
        () => {
          ui.hideLoading();
          this._switching = false;
          const patch = Object.assign({ switching: false, tab: 'login', errorMsg: '', errorIsNetwork: false }, emptyForms());
          this.setData(patch);
          this.refreshStatus();
          this.checkServer(true);
          ui.toast('已退出当前账号');
        },
        () => {
          ui.hideLoading();
          this._switching = false;
          this.setData({ switching: false });
          ui.toast('退出失败，请重试');
        }
      );
    });
  },

  onGoHome() {
    this.goHome();
  },

  onShareAppMessage() {
    return {
      title: '果识 · 一拍识熟 · 知天卖果',
      path: '/pages/login/index',
    };
  },
});
