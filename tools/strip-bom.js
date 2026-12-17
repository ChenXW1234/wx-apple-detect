#!/usr/bin/env node
/**
 * 去除文本文件 UTF-8 BOM（Windows PowerShell 写文件可能带入 BOM，微信 JSON 解析器不容忍）
 * 用法：node tools/strip-bom.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXTS = new Set(['.js', '.json', '.wxml', '.wxss', '.md', '.py', '.txt', '.ps1', '.wxs', '.html', '.css']);
const SKIP_DIRS = new Set(['.venv', 'node_modules', '.git', '.pip-cache', '.tmp', '_scratch', '__pycache__']);

let changed = 0;
function walk(dir) {
  let list = [];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  list.forEach((ent) => {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(p);
      return;
    }
    if (!EXTS.has(path.extname(ent.name).toLowerCase())) return;
    const buf = fs.readFileSync(p);
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      fs.writeFileSync(p, buf.slice(3));
      changed += 1;
      console.log('  BOM removed: ' + path.relative(ROOT, p));
    }
  });
}
walk(ROOT);
console.log('共处理 ' + changed + ' 个文件');
