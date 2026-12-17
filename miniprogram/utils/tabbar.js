// utils/tabbar.js — 自定义 tabBar 高亮同步
// 每个 tab 页 onShow 中调用：require('../../utils/tabbar').syncTabBar(this, 0)
function syncTabBar(page, index) {
  if (!page || typeof page.getTabBar !== 'function') return;
  const tabBar = page.getTabBar();
  if (!tabBar) return;
  if (tabBar.data && tabBar.data.selected === index) return;
  tabBar.setData({ selected: index });
}

module.exports = { syncTabBar };
