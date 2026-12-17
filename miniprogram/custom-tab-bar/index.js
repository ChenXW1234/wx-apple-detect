// custom-tab-bar/index.js — 自定义底部导航（中间识别按钮抬升）
Component({
  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/home/index', text: '首页', icon: '/images/tabbar/home.png', activeIcon: '/images/tabbar/home-active.png' },
      { pagePath: '/pages/market/index', text: '行情', icon: '/images/tabbar/market.png', activeIcon: '/images/tabbar/market-active.png' },
      { pagePath: '/pages/detect/index', text: '识别', icon: '/images/tabbar/detect.png', activeIcon: '/images/tabbar/detect-active.png', center: true },
      { pagePath: '/pages/records/index', text: '记录', icon: '/images/tabbar/records.png', activeIcon: '/images/tabbar/records-active.png' },
      { pagePath: '/pages/mine/index', text: '我的', icon: '/images/tabbar/mine.png', activeIcon: '/images/tabbar/mine-active.png' },
    ],
  },
  methods: {
    onTap(e) {
      const index = Number(e.currentTarget.dataset.index);
      const item = this.data.list[index];
      if (!item) return;
      if (index === this.data.selected) return;
      wx.switchTab({
        url: item.pagePath,
        success: () => this.setData({ selected: index }),
      });
    },
  },
});
