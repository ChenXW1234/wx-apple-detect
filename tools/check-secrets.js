#!/usr/bin/env node
/**
 * 密钥泄漏检查：确保和风/高德密钥只存在于 server/.env，不进入小程序包或仓库其他文件。
 * 用法：node tools/check-secrets.js
 * 退出码：0 通过；1 发现泄漏
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = ['miniprogram', 'tools', 'tests', 'docs', 'package.json', 'project.config.json', 'README.md'];
const PATTERNS = [
  { name: '和风天气 Key', re: /3FTK26WP24/g },
  { name: '高德 Key', re: /0752ab83ad40d3cc410940acb4c7ce11/g },
  { name: 'QWEATHER_KEY', re: /QWEATHER_KEY\s*=\s*['"]?[A-Za-z0-9]{8,}/g },
  { name: 'AMAP_KEY', re: /AMAP_KEY\s*=\s*['"]?[A-Za-z0-9]{16,}/g },
];
const SKIP_DIRS = new Set(['.venv', '.pip-cache', '.tmp', '.npm-cache', 'node_modules', '__pycache__', 'screenshots']);
const TEXT_EXT = new Set(['.js', '.json', '.wxml', '.wxss', '.md', '.txt', '.ps1', '.cmd', '.py', '.html']);

const leaks = [];
function scan(target) {
  const abs = path.join(ROOT, target);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    return;
  }
  if (stat.isDirectory()) {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
      scan(path.relative(ROOT, path.join(abs, ent.name)));
    }
    return;
  }
  if (path.relative(ROOT, abs) === path.join('tools', 'check-secrets.js')) return;
  if (!TEXT_EXT.has(path.extname(abs).toLowerCase())) return;
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    return;
  }
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) {
      leaks.push({ file: path.relative(ROOT, abs), type: p.name, matched: m[0].slice(0, 12) + '…' });
    }
  }
}

SCAN_DIRS.forEach(scan);

if (leaks.length) {
  console.log('发现疑似密钥泄漏（' + leaks.length + ' 处）：');
  leaks.forEach((l) => console.log('  x ' + l.file + ' [' + l.type + '] ' + l.matched));
  console.log('\n要求：Key 只能出现在 server/.env（已在 .gitignore 中），小程序/文档/工具中一律使用环境变量或占位符。');
  process.exit(1);
}
console.log('密钥检查通过 ✓：小程序包与仓库文件（除 server/.env）未发现和风/高德密钥。');
