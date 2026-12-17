#!/usr/bin/env node
/**
 * 果识小程序静态验收脚本
 * 用法：node tools/check-mp.js [--strict]
 *
 * 检查项：
 *  1. app.json 合法、页面四件套齐全、tabBar 自定义组件齐全
 *  2. 每个页面/组件 JSON 可解析、usingComponents 路径存在、有 navigationBarTitleText（页面）
 *  3. 所有 JS 语法可编译（vm.Script），require 的相对路径存在
 *  4. WXML 标签闭合、自定义组件已注册、事件处理函数在 JS 中存在
 *  5. WXML/WXSS 引用的图片资源存在
 *  6. 主包体积估算（>2MB 报错）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const MP = path.join(ROOT, 'miniprogram');
const strict = process.argv.includes('--strict');

const errors = [];
const warnings = [];
const stats = { pages: 0, components: 0, js: 0, wxml: 0, wxss: 0, images: 0, bytes: 0 };

const BUILTIN_DASH_TAGS = new Set([
  'scroll-view', 'cover-view', 'cover-image', 'movable-view', 'movable-area', 'swiper-item',
  'picker-view', 'picker-view-column', 'checkbox-group', 'radio-group', 'rich-text', 'web-view',
  'functional-page-navigator', 'open-data', 'official-account', 'navigation-bar', 'page-meta',
  'match-media', 'page-container', 'root-portal', 'share-element', 'keyboard-accessory',
  'voip-room', 'ad-custom', 'live-player', 'live-pusher', 'block', 'template', 'import',
  'include', 'wxs', 'slot', 'editor', 'audio', 'video', 'camera', 'canvas', 'image', 'input',
  'icon', 'progress', 'switch', 'slider', 'textarea', 'map', 'label', 'form', 'button', 'picker',
  'navigator', 'checkbox', 'radio', 'swiper', 'scroll-view',
]);
// WXML 内置标签也要求闭合或自闭合（<image /> 或 <image></image>），因此这里只保留显式自闭合判断
const VOID_TAGS = new Set([]);

function fail(file, msg) {
  errors.push(file + ': ' + msg);
}
function warn(file, msg) {
  warnings.push(file + ': ' + msg);
}
function read(file) {
  return fs.readFileSync(file, 'utf8');
}
function exists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    return false;
  }
}
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}
function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}
function readJSON(file) {
  try {
    return JSON.parse(read(file));
  } catch (e) {
    fail(rel(file), 'JSON 解析失败：' + e.message);
    return null;
  }
}
function walk(dir, out) {
  out = out || [];
  let list = [];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return out;
  }
  list.forEach((ent) => {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile()) out.push(p);
  });
  return out;
}

// ---------- JS 语法 / require 检查 ----------
const allFiles = isDir(MP) ? walk(MP) : [];
const jsFiles = allFiles.filter((f) => f.endsWith('.js'));
const wxmlFiles = allFiles.filter((f) => f.endsWith('.wxml'));
const wxssFiles = allFiles.filter((f) => f.endsWith('.wxss'));
stats.js = jsFiles.length;
stats.wxml = wxmlFiles.length;
stats.wxss = wxssFiles.length;
allFiles.forEach((f) => {
  stats.bytes += fs.statSync(f).size;
  if (/\.(png|jpg|jpeg|gif|webp|svg)$/i.test(f)) stats.images += 1;
});

function checkRequires(file, rawCode) {
  // 去掉注释后再匹配，避免注释里的示例 require 误报
  const code = rawCode
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/([^:])\/\/.*$/gm, '$1');
  const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(code))) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue; // 仅检查相对路径
    const base = path.resolve(path.dirname(file), spec);
    const candidates = [base, base + '.js', path.join(base, 'index.js')];
    if (!candidates.some(exists)) {
      fail(rel(file), 'require 路径不存在：' + spec);
    }
  }
}

jsFiles.forEach((file) => {
  const code = read(file);
  try {
    // 以 CommonJS 包装后编译，仅检查语法
    new vm.Script('(function(require,module,exports,__dirname,__filename){' + code + '\n})', {
      filename: rel(file),
    });
  } catch (e) {
    fail(rel(file), 'JS 语法错误：' + e.message);
  }
  checkRequires(file, code);
});

// ---------- app.json ----------
const appJsonPath = path.join(MP, 'app.json');
if (!exists(appJsonPath)) {
  fail('miniprogram/app.json', '文件不存在');
}
const appJson = readJSON(appJsonPath) || {};
const pages = Array.isArray(appJson.pages) ? appJson.pages : [];
stats.pages = pages.length;
if (!pages.length) fail('miniprogram/app.json', 'pages 为空');

const registeredComponents = Object.create(null);
const pageTitles = Object.create(null);
pages.forEach((pagePath) => {
  // app.json 的页面路径形如 pages/home/index：pages/home 是目录，index 是文件名
  const abs = path.join(MP, pagePath);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const js = path.join(dir, base + '.js');
  const json = path.join(dir, base + '.json');
  const wxml = path.join(dir, base + '.wxml');
  const wxss = path.join(dir, base + '.wxss');
  [js, json, wxml, wxss].forEach((f) => {
    if (!exists(f)) fail('miniprogram/' + pagePath, '缺少 ' + path.basename(f));
  });
  if (exists(json)) {
    const data = readJSON(json) || {};
    if (!data.navigationBarTitleText) warn('miniprogram/' + pagePath + '/index.json', '建议设置 navigationBarTitleText');
    pageTitles[pagePath] = data.navigationBarTitleText || '';
    Object.keys(data.usingComponents || {}).forEach((k) => {
      registeredComponents[k] = true;
    });
    checkUsingComponents(dir, data.usingComponents || {});
  }
});

// 目录中未被 app.json 注册的页面
const pageDirs = isDir(path.join(MP, 'pages'))
  ? fs.readdirSync(path.join(MP, 'pages'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => 'pages/' + e.name + '/index')
  : [];
pageDirs.forEach((p) => {
  if (pages.indexOf(p) === -1 && exists(path.join(MP, p + '.json'))) {
    warn('miniprogram/' + p, '页面存在但未在 app.json.pages 注册');
  }
});

// ---------- tabBar ----------
const tabBar = appJson.tabBar || {};
if (tabBar.custom) {
  ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
    if (!exists(path.join(MP, 'custom-tab-bar', f))) fail('miniprogram/custom-tab-bar', '缺少 ' + f);
  });
  (tabBar.list || []).forEach((item) => {
    if (pages.indexOf(item.pagePath) === -1) fail('miniprogram/app.json', 'tabBar pagePath 未注册：' + item.pagePath);
  });
  if ((tabBar.list || []).length < 2) fail('miniprogram/app.json', 'tabBar.list 至少 2 项');
}

function checkUsingComponents(baseDir, using) {
  Object.keys(using).forEach((name) => {
    const p = using[name];
    if (!p) return;
    // usingComponents 的值指向组件目录（可带 /index 后缀或省略），如 ../../components/line-chart/index
    let compDir;
    if (p.startsWith('/')) compDir = path.join(MP, p.slice(1));
    else compDir = path.resolve(baseDir, p);
    // 兼容省略 /index 的写法
    if (exists(compDir + '.js')) compDir = path.dirname(compDir);
    ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
      if (!exists(path.join(compDir, f))) fail(rel(baseDir), '组件 ' + name + ' 缺少 ' + f + '（' + p + '）');
    });
  });
}

// ---------- 组件目录 ----------
const compRoot = path.join(MP, 'components');
const componentDirs = isDir(compRoot)
  ? fs.readdirSync(compRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  : [];
stats.components = componentDirs.length;
componentDirs.forEach((name) => {
  ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
    if (!exists(path.join(compRoot, name, f))) fail('miniprogram/components/' + name, '缺少 ' + f);
  });
});

// ---------- WXML ----------
const HANDLER_RE = /(?:bind|catch|mut-bind|capture-bind|capture-catch)[:a-zA-Z]*\s*=\s*"([^"{}]+)"/g;
const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g;

wxmlFiles.forEach((file) => {
  let code = read(file);
  code = code.replace(/<!--[\s\S]*?-->/g, '');
  // 标签闭合
  const stack = [];
  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(code))) {
    const closing = m[1] === '/';
    const tag = m[2];
    const selfClose = m[4] === '/';
    if (closing) {
      if (!stack.length) {
        fail(rel(file), '多余的闭合标签 </' + tag + '>');
      } else {
        const top = stack.pop();
        if (top !== tag) fail(rel(file), '标签不匹配：<' + top + '> 对应 </' + tag + '>');
      }
    } else if (!selfClose && !VOID_TAGS.has(tag)) {
      stack.push(tag);
    }
  }
  if (stack.length) fail(rel(file), '未闭合标签：<' + stack.join('>, <') + '>');

  // 自定义组件注册
  const dir = path.dirname(file);
  let using = {};
  const jsonPath = path.join(dir, 'index.json');
  if (exists(jsonPath)) {
    const data = readJSON(jsonPath) || {};
    using = data.usingComponents || {};
  }
  const tagSet = new Set();
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(code))) {
    const tag = m[2];
    if (tag.indexOf('-') > 0) tagSet.add(tag);
  }
  tagSet.forEach((tag) => {
    if (!BUILTIN_DASH_TAGS.has(tag) && !using[tag]) {
      fail(rel(file), '使用了未注册的自定义组件 <' + tag + '>');
    }
  });

  // 事件处理函数存在性
  const jsPath = path.join(dir, 'index.js');
  const jsCode = exists(jsPath) ? read(jsPath) : '';
  HANDLER_RE.lastIndex = 0;
  const seen = new Set();
  while ((m = HANDLER_RE.exec(code))) {
    const fn = m[1].trim();
    if (!fn || seen.has(fn)) continue;
    seen.add(fn);
    const re = new RegExp('(?:^|[^\\w$])' + fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[(:]');
    if (!re.test(jsCode)) warn(rel(file), '事件处理函数未在 index.js 中找到：' + fn);
  }

  // 图片引用
  const srcRe = /(?:src|poster|background-image)\s*=\s*"(\/[^"{}]+\.(?:png|jpg|jpeg|gif|webp|svg))"/g;
  let im;
  while ((im = srcRe.exec(code))) {
    const p = path.join(MP, im[1].slice(1));
    if (!exists(p)) fail(rel(file), '图片资源不存在：' + im[1]);
  }
});

// ---------- WXSS ----------
wxssFiles.forEach((file) => {
  const code = read(file);
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
    if (depth < 0) break;
  }
  if (depth !== 0) fail(rel(file), '大括号不平衡');
  const urlRe = /url\(\s*['"]?(\/[^'")]+)['"]?\s*\)/g;
  let m;
  while ((m = urlRe.exec(code))) {
    const p = path.join(MP, m[1].slice(1));
    if (!exists(p)) fail(rel(file), '样式引用资源不存在：' + m[1]);
  }
});

// ---------- 引用图片资源汇总 ----------
['/images/tabbar/home.png', '/images/tabbar/home-active.png', '/images/logo.png'].forEach((p) => {
  if (!exists(path.join(MP, p.slice(1)))) warn('miniprogram' + p, '基础图片资源缺失');
});

// ---------- 体积 ----------
const MB = 1024 * 1024;
if (stats.bytes > 2 * MB) fail('miniprogram', '主包体积 ' + (stats.bytes / MB).toFixed(2) + ' MB 超过 2MB 限制');
else if (stats.bytes > 1.7 * MB) warn('miniprogram', '主包体积 ' + (stats.bytes / MB).toFixed(2) + ' MB，接近 2MB 限制');

// ---------- 输出 ----------
console.log('===== 果识小程序静态检查 =====');
console.log(
  '页面 ' + stats.pages + ' | 组件 ' + stats.components + ' | JS ' + stats.js + ' | WXML ' + stats.wxml +
    ' | WXSS ' + stats.wxss + ' | 图片 ' + stats.images + ' | 主包约 ' + (stats.bytes / MB).toFixed(2) + ' MB'
);
if (warnings.length) {
  console.log('\n--- 警告 (' + warnings.length + ') ---');
  warnings.forEach((w) => console.log('  ! ' + w));
}
if (errors.length) {
  console.log('\n--- 错误 (' + errors.length + ') ---');
  errors.forEach((e) => console.log('  x ' + e));
  console.log('\n检查未通过');
  process.exit(1);
}
console.log('\n全部检查通过 ✓' + (warnings.length && strict ? '（strict 模式存在警告）' : ''));
if (strict && warnings.length) process.exit(2);
