// app.js — 果识
const config = require('./config/index');
const seed = require('./data/seed');

function loadAccount() {
  try {
    return require('./services/account');
  } catch (e) {
    return null;
  }
}

App({
  globalData: {
    config: config,
    ready: false,
    // 结果页传递 key（识别结果对象较大，经本地存储传递，避免 URL 超长）
    pendingResultKey: 'gs:pendingResult',
    accountReady: null,
  },

  onLaunch() {
    try {
      // 新用户不写入演示地块/记录；示例内容由 seed.buildDemo() 只读展示。
      seed.ensureApp();
    } catch (e) {
      console.error('[果识] 初始化本机数据失败', e);
    }
    // 恢复登录态（仅当本机有 token 时拉取个人库）；不再静默自动注册。
    try {
      const account = loadAccount();
      if (account) {
        const restore = typeof account.restore === 'function' ? account.restore : account.bootstrap;
        this.globalData.accountReady = Promise.resolve(restore.call(account))
          .catch(() => null)
          .then(() => {
            this.routeAfterAuth();
            return null;
          });
      }
    } catch (e) {
      /* ignore */
    }
    this.globalData.ready = true;
  },

  /** 无登录态且非游客 → 进入登录/注册页；已登录/游客保持首页。 */
  routeAfterAuth() {
    try {
      const account = loadAccount();
      if (!account || typeof account.getStatus !== 'function') return;
      const status = account.getStatus() || {};
      if (status.loggedIn || status.guest) return;
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const current = pages.length ? pages[pages.length - 1] : null;
      if (current && current.route === 'pages/login/index') return;
      if (this._routingLogin) return;
      this._routingLogin = true;
      wx.reLaunch({
        url: '/pages/login/index',
        complete: () => {
          setTimeout(() => {
            this._routingLogin = false;
          }, 600);
        },
      });
    } catch (e) {
      /* ignore */
    }
  },

  /** 供登录页/我的页在登录、退出、切换账号后调用。 */
  gotoLogin() {
    try {
      wx.reLaunch({ url: '/pages/login/index' });
    } catch (e) {
      /* ignore */
    }
  },

  gotoHome() {
    try {
      wx.reLaunch({ url: '/pages/home/index' });
    } catch (e) {
      /* ignore */
    }
  },

  onShow() {
    // 从后台回来且离开较久时，如已登录则补一次同步；不阻塞页面。
    if (this._hiddenAt && Date.now() - this._hiddenAt > 30000) {
      const account = loadAccount();
      if (account && typeof account.syncNow === 'function') {
        account.syncNow().catch(() => null);
      }
    }
    this._hiddenAt = 0;
  },

  onHide() {
    this._hiddenAt = Date.now();
    // 退后台前把本机变更推到个人数据库；失败留待下次。
    try {
      const account = loadAccount();
      if (account && typeof account.syncNow === 'function') {
        account.syncNow().catch(() => null);
      }
    } catch (e) {
      /* ignore */
    }
  },

  setPendingResult(result) {
    try {
      wx.setStorageSync('gs:pendingResult', result);
      return true;
    } catch (e) {
      console.error('[果识] 暂存识别结果失败', e);
      return false;
    }
  },

  takePendingResult() {
    try {
      const result = wx.getStorageSync('gs:pendingResult');
      if (result) wx.removeStorageSync('gs:pendingResult');
      return result || null;
    } catch (e) {
      return null;
    }
  },
});
