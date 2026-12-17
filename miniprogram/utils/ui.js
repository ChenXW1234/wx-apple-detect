// utils/ui.js — 交互封装（Node 环境下静默降级，便于单测）
function hasWx() {
  return typeof wx !== 'undefined' && !!wx;
}

function toast(title, icon) {
  if (!hasWx()) return;
  wx.showToast({ title: title || '', icon: icon || 'none', duration: 1800 });
}

function confirm(options) {
  const opt = options || {};
  return new Promise((resolve) => {
    if (!hasWx()) return resolve(false);
    wx.showModal({
      title: opt.title || '提示',
      content: opt.content || '',
      confirmText: opt.confirmText || '确定',
      cancelText: opt.cancelText || '取消',
      confirmColor: '#2F7A45',
      success(res) {
        resolve(!!res.confirm);
      },
      fail() {
        resolve(false);
      },
    });
  });
}

function loading(title) {
  if (!hasWx()) return;
  wx.showLoading({ title: title || '加载中', mask: true });
}

function hideLoading() {
  if (!hasWx()) return;
  wx.hideLoading();
}

function haptic() {
  if (!hasWx() || !wx.vibrateShort) return;
  try {
    wx.vibrateShort({ type: 'light' });
  } catch (e) {
    /* ignore */
  }
}

function navigate(url) {
  if (!hasWx()) return;
  wx.navigateTo({ url });
}

function switchTab(url) {
  if (!hasWx()) return;
  wx.switchTab({ url });
}

function back(delta) {
  if (!hasWx()) return;
  wx.navigateBack({ delta: delta || 1 });
}

function copy(text, tip) {
  if (!hasWx() || !wx.setClipboardData) return;
  wx.setClipboardData({
    data: String(text),
    success() {
      toast(tip || '已复制');
    },
  });
}

module.exports = {
  toast,
  confirm,
  loading,
  hideLoading,
  haptic,
  navigate,
  switchTab,
  back,
  copy,
};
