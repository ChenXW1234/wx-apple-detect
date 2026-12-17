// tests/font-scale/font-scale.test.js — 全局字号调节（适老化）服务与注入静态检查
// 运行：node tests/font-scale/font-scale.test.js
// 覆盖：默认值 / 持久化 / 三档 scale / style 与 apply / 损坏值回退；
//       所有页面 WXML 的 page-meta、页面 JS 的 pageMetaStyle 注入、tab 页 onShow 生效、
//       全项目 WXSS 无裸 font-size、我的页「文字大小」控件齐全。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const config = require(path.join(MP, 'config/index.js'));
const fontScale = require(path.join(MP, 'utils/font-scale.js'));

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message));
  }
}

function fresh() {
  storage.__resetMemory();
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function appPages() {
  const appJson = JSON.parse(read(path.join(MP, 'app.json')));
  return appJson.pages || [];
}

function walkFiles(dir, ext, out) {
  out = out || [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, ext, out);
    else if (ent.isFile() && p.endsWith(ext)) out.push(p);
  }
  return out;
}

console.log('\n[全局字号调节单测] ' + new Date().toISOString());

// ---------- 1. 配置与默认值 ----------
test('config.FONT_SCALE：三档 small 0.92 / normal 1 / large 1.18', () => {
  const cfg = config.FONT_SCALE;
  assert.ok(cfg, 'config.FONT_SCALE 缺失');
  assert.strictEqual(cfg.storageKey, 'fontScale');
  assert.strictEqual(cfg.default, 'normal');
  assert.deepStrictEqual(
    cfg.options.map((o) => [o.key, o.scale]),
    [
      ['small', 0.92],
      ['normal', 1],
      ['large', 1.18],
    ]
  );
  assert.deepStrictEqual(cfg.options.map((o) => o.label), ['小', '默认', '大']);
});

test('默认字号 normal：getKey/getOption/getScale/style', () => {
  fresh();
  assert.strictEqual(fontScale.getKey(), 'normal');
  assert.strictEqual(fontScale.getOption().key, 'normal');
  assert.strictEqual(fontScale.getOption().label, '默认');
  assert.strictEqual(fontScale.getScale(), 1);
  assert.strictEqual(fontScale.style(), '--fs:1');
});

test('三档 scale 正确：small 0.92 / normal 1 / large 1.18', () => {
  fresh();
  assert.strictEqual(fontScale.getScale('small'), 0.92);
  assert.strictEqual(fontScale.getScale('normal'), 1);
  assert.strictEqual(fontScale.getScale('large'), 1.18);
  assert.strictEqual(fontScale.style('small'), '--fs:0.92');
  assert.strictEqual(fontScale.style('normal'), '--fs:1');
  assert.strictEqual(fontScale.style('large'), '--fs:1.18');
});

// ---------- 2. 持久化与切换 ----------
test('setKey 持久化到 gs:settings.fontScale，并返回 page-style', () => {
  fresh();
  const pageStyle = fontScale.setKey('large');
  assert.strictEqual(pageStyle, '--fs:1.18');
  const settings = storage.get('settings', {});
  assert.strictEqual(settings.fontScale, 'large');
  assert.strictEqual(fontScale.getKey(), 'large');
  assert.strictEqual(fontScale.getScale(), 1.18);
  assert.strictEqual(fontScale.style(), '--fs:1.18');
});

test('setKey 连续切换 small → large → normal 均立即生效', () => {
  fresh();
  assert.strictEqual(fontScale.setKey('small'), '--fs:0.92');
  assert.strictEqual(fontScale.getKey(), 'small');
  assert.strictEqual(fontScale.setKey('large'), '--fs:1.18');
  assert.strictEqual(fontScale.getKey(), 'large');
  assert.strictEqual(fontScale.setKey('normal'), '--fs:1');
  assert.strictEqual(fontScale.getKey(), 'normal');
  assert.strictEqual(storage.get('settings', {}).fontScale, 'normal');
});

test('setKey 保留 settings 里的其他字段', () => {
  fresh();
  storage.set('settings', { regionKey: 'luochuan', nickname: '测试果农' });
  fontScale.setKey('large');
  const settings = storage.get('settings', {});
  assert.strictEqual(settings.fontScale, 'large');
  assert.strictEqual(settings.regionKey, 'luochuan');
  assert.strictEqual(settings.nickname, '测试果农');
});

// ---------- 3. apply ----------
test('apply(page)：setData pageMetaStyle 并返回 page-style；apply(null) 不抛错', () => {
  fresh();
  fontScale.setKey('large');
  const page = {
    data: {},
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  const pageStyle = fontScale.apply(page);
  assert.strictEqual(pageStyle, '--fs:1.18');
  assert.strictEqual(page.data.pageMetaStyle, '--fs:1.18');
  assert.strictEqual(fontScale.apply(null), '--fs:1.18');
  assert.strictEqual(fontScale.apply({}), '--fs:1.18');
});

test('apply 在页面 setData 抛错时静默降级（不崩溃）', () => {
  fresh();
  assert.doesNotThrow(() =>
    fontScale.apply({
      setData() {
        throw new Error('page destroyed');
      },
    })
  );
});

// ---------- 4. 容错 ----------
test('损坏/非法存储值回退 normal', () => {
  fresh();
  storage.set('settings', { fontScale: 'huge' });
  assert.strictEqual(fontScale.getKey(), 'normal');
  assert.strictEqual(fontScale.getScale(), 1);
  assert.strictEqual(fontScale.style(), '--fs:1');
});

test('非法 key 参数回退默认项；getOption 对未知名安全返回', () => {
  fresh();
  assert.strictEqual(fontScale.getOption('abc').key, 'normal');
  assert.strictEqual(fontScale.getOption('').key, 'normal');
  assert.strictEqual(fontScale.getOption(null).key, 'normal');
  assert.strictEqual(fontScale.setKey('bogus'), '--fs:1');
  assert.strictEqual(storage.get('settings', {}).fontScale, 'normal');
});

test('settings 非对象/缺失时不报错', () => {
  fresh();
  storage.set('settings', 'bad-value');
  assert.strictEqual(fontScale.getKey(), 'normal');
  storage.set('settings', null);
  assert.strictEqual(fontScale.getScale(), 1);
  storage.remove('settings');
  assert.strictEqual(fontScale.getKey(), 'normal');
});

test('模块导出：getKey/getOption/getScale/style/apply/setKey 均为函数', () => {
  ['getKey', 'getOption', 'getScale', 'style', 'apply', 'setKey'].forEach((name) => {
    assert.strictEqual(typeof fontScale[name], 'function', name + ' 未导出或不是函数');
  });
  assert.strictEqual(fontScale.options.length, 3);
  assert.strictEqual(fontScale.defaultKey, 'normal');
});

// ---------- 5. 静态注入检查：页面 WXML ----------
const pages = appPages();

test('app.json 登记 ' + pages.length + ' 个页面，全部 WXML 首节点为 page-meta', () => {
  assert.ok(pages.length >= 14, '页面数量异常：' + pages.length);
  pages.forEach((pagePath) => {
    const file = path.join(MP, pagePath + '.wxml');
    assert.ok(fs.existsSync(file), '缺少 WXML：' + pagePath);
    let src = read(file);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const trimmed = src.trim();
    assert.ok(trimmed.indexOf('<page-meta') === 0, pagePath + ' 的 WXML 首个节点不是 <page-meta>');
    assert.ok(
      trimmed.indexOf('page-style="{{pageMetaStyle}}"') >= 0,
      pagePath + ' 的 page-meta 未绑定 page-style="{{pageMetaStyle}}"'
    );
    const metaCount = (src.match(/<page-meta/g) || []).length;
    assert.strictEqual(metaCount, 1, pagePath + ' 的 page-meta 数量应为 1，实际 ' + metaCount);
  });
});

// ---------- 6. 静态注入检查：页面 JS ----------
test('所有页面 JS：require font-scale + data.pageMetaStyle + fontScale.style()', () => {
  pages.forEach((pagePath) => {
    const file = path.join(MP, pagePath + '.js');
    const src = read(file);
    assert.ok(src.indexOf("require('../../utils/font-scale')") >= 0, pagePath + ' 未 require font-scale');
    assert.ok(/pageMetaStyle\s*:/.test(src), pagePath + ' data 缺少 pageMetaStyle');
    assert.ok(/fontScale\.style\(\)/.test(src), pagePath + ' 未调用 fontScale.style()');
  });
});

test('tab 页（home/market/detect/records/mine）在 onShow 中应用字号', () => {
  ['pages/home/index', 'pages/market/index', 'pages/detect/index', 'pages/records/index', 'pages/mine/index'].forEach(
    (pagePath) => {
      const src = read(path.join(MP, pagePath + '.js'));
      const re = /onShow\([^)]*\)\s*\{\s*\n[^\n]*fontScale\.style\(\)/;
      assert.ok(re.test(src), pagePath + ' 的 onShow 未应用 pageMetaStyle（返回页面不会立即更新字号）');
    }
  );
});

// ---------- 7. 静态检查：WXSS 无裸 font-size ----------
test('全项目 WXSS：所有 font-size 已 calc 化（仅允许 calc(...) 与 inherit）', () => {
  const files = walkFiles(path.join(MP), '.wxss');
  const violations = [];
  let calcCount = 0;
  files.forEach((file) => {
    const src = read(file);
    const re = /font-size\s*:\s*([^;]+);/g;
    let m;
    while ((m = re.exec(src))) {
      const value = m[1].trim();
      if (value.indexOf('calc(') === 0) calcCount += 1;
      else if (value === 'inherit') continue;
      else violations.push(path.relative(ROOT, file) + ' => font-size: ' + value);
    }
  });
  assert.deepStrictEqual(violations, [], '存在未 calc 化的 font-size：\n' + violations.join('\n'));
  // 页面瘦身后（行情去天气、首页去价格卡）字号声明数会减少；裸 font-size 已由上面的 violations 严格拦截，这里只做数量下界防漏改
  assert.ok(calcCount >= 400, 'calc 化 font-size 数量异常（' + calcCount + '），检查是否漏改');
});

test('WXSS calc 统一使用 var(--fs, 1)（含 app.wxss 基础字号）', () => {
  const files = walkFiles(path.join(MP), '.wxss');
  files.forEach((file) => {
    const src = read(file);
    const re = /font-size\s*:\s*calc\([^)]*\);/g;
    let m;
    while ((m = re.exec(src))) {
      assert.ok(
        m[0].indexOf('var(--fs, 1)') >= 0,
        path.relative(ROOT, file) + ' 的 calc 字号未引用 var(--fs, 1)：' + m[0]
      );
    }
  });
  const appSrc = read(path.join(MP, 'app.wxss'));
  assert.ok(appSrc.indexOf('font-size: calc(28rpx * var(--fs, 1));') >= 0, 'app.wxss 基础字号未 calc 化');
});

test('组件内联 px 字号（环形图中心文字）不参与缩放，作为已知例外', () => {
  const wxml = read(path.join(MP, 'components/ring-chart/index.wxml'));
  assert.ok(wxml.indexOf('style="font-size:{{centerFont}}px') >= 0, '环形图中心字号改为内联 px 的约定不存在');
  const js = read(path.join(MP, 'components/ring-chart/index.js'));
  assert.ok(/centerFont/.test(js), '环形图 centerFont 应由 JS 计算');
});

// ---------- 8. 我的页「文字大小」控件 ----------
test('pages/mine：文字大小卡片 / 三档选项 / 切换与说明文案齐全', () => {
  const wxml = read(path.join(MP, 'pages/mine/index.wxml'));
  assert.ok(wxml.indexOf('文字大小') >= 0, '缺少「文字大小」卡片标题');
  assert.ok(wxml.indexOf('fontScaleKey === item.key') >= 0, '缺少选中态绑定');
  assert.ok(wxml.indexOf('bindtap="onPickFontScale"') >= 0, '缺少切换事件');
  assert.ok(wxml.indexOf('放大字号会让页面文字与关键数字整体变大') >= 0, '缺少适老化说明文案');
  assert.ok(wxml.indexOf('{{fontScaleLabel}}') >= 0, '缺少当前字号展示');
  const js = read(path.join(MP, 'pages/mine/index.js'));
  assert.ok(/onPickFontScale\s*\(/.test(js), '缺少 onPickFontScale 处理函数');
  assert.ok(/fontScale\.setKey\(/.test(js), '切换时未调用 fontScale.setKey');
  assert.ok(/已切换为.*字号/.test(js), '缺少切换成功 toast 文案');
  assert.ok(/syncFontScale\s*\(/.test(js), '缺少字号状态同步方法');
});

test('pages/mine：点击切换后 data 与持久化同步（模拟运行时）', () => {
  fresh();
  storage.set('settings', { nickname: '测试果农' });
  // 复用页面定义做一次纯逻辑验证（不依赖 wx 生命周期）
  const page = {
    data: { fontScaleKey: 'normal', fontScaleLabel: '默认', pageMetaStyle: '--fs:1' },
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  fontScale.setKey('small');
  const pageStyle = fontScale.apply(page);
  page.data.fontScaleKey = fontScale.getOption().key;
  page.data.fontScaleLabel = fontScale.getOption().label;
  assert.strictEqual(pageStyle, '--fs:0.92');
  assert.strictEqual(page.data.pageMetaStyle, '--fs:0.92');
  assert.strictEqual(page.data.fontScaleKey, 'small');
  assert.strictEqual(page.data.fontScaleLabel, '小');
  assert.strictEqual(storage.get('settings', {}).nickname, '测试果农', '切换字号不应破坏 settings 其他字段');
});

// ---------- 9. 页面运行时：字号注入真实生效（mock wx/Page） ----------
function instantiatePage(pagePath) {
  let def = null;
  const prev = global.Page;
  global.Page = (opts) => {
    def = opts;
  };
  const file = path.join(MP, pagePath + '.js');
  delete require.cache[require.resolve(file)];
  require(file);
  global.Page = prev;
  assert.ok(def, pagePath + ' 未调用 Page()');
  const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
  Object.keys(def).forEach((k) => {
    if (k !== 'data') page[k] = def[k];
  });
  page.setData = function (patch, cb) {
    Object.assign(this.data, patch || {});
    if (typeof cb === 'function') cb.call(this);
  };
  page.getTabBar = function () {
    return { data: { selected: -1 }, setData() {} };
  };
  return page;
}

test('页面运行时：持久化 large 后各页 onLoad 读取 --fs:1.18', () => {
  const store = Object.create(null);
  const toasts = [];
  global.wx = {
    getStorageSync: (k) => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => {
      store[k] = v;
    },
    removeStorageSync: (k) => {
      delete store[k];
    },
    getStorageInfoSync: () => ({ keys: Object.keys(store) }),
    showToast: (o) => toasts.push((o && o.title) || ''),
    showModal: () => {},
    showLoading: () => {},
    hideLoading: () => {},
    vibrateShort: () => {},
    setNavigationBarTitle: () => {},
    navigateTo: () => {},
    stopPullDownRefresh: () => {},
  };
  store['gs:settings'] = { fontScale: 'large' };
  ['pages/home/index', 'pages/mine/index', 'pages/records/index'].forEach((pagePath) => {
    const page = instantiatePage(pagePath);
    page.onLoad();
    assert.strictEqual(page.data.pageMetaStyle, '--fs:1.18', pagePath + ' 未按持久化字号注入 pageMetaStyle');
  });

  // 我的页切换：默认字号页面点击「小」后立即生效、持久化并 toast
  store['gs:settings'] = { fontScale: 'normal' };
  const mine = instantiatePage('pages/mine/index');
  mine.onLoad();
  assert.strictEqual(mine.data.pageMetaStyle, '--fs:1');
  assert.strictEqual(mine.data.fontScaleKey, 'normal');
  mine.onPickFontScale({ currentTarget: { dataset: { key: 'large' } } });
  assert.strictEqual(mine.data.pageMetaStyle, '--fs:1.18');
  assert.strictEqual(mine.data.fontScaleKey, 'large');
  assert.strictEqual(mine.data.fontScaleLabel, '大');
  assert.strictEqual(store['gs:settings'].fontScale, 'large', '切换后未写入 gs:settings.fontScale');
  assert.ok(toasts.some((t) => t.indexOf('已切换为大字号') >= 0), '缺少切换 toast');

  // 返回其他页 onShow 重新读取 → 立即变大
  const home = instantiatePage('pages/home/index');
  home.onShow();
  assert.strictEqual(home.data.pageMetaStyle, '--fs:1.18', '返回首页未应用新字号');
  delete global.wx;
});

// ---------- 汇总 ----------
console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
if (failures.length) {
  failures.forEach((f) => {
    console.log('\n[' + f.name + ']');
    console.log(f.error && f.error.stack);
  });
  process.exit(1);
}
