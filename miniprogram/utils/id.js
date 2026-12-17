// utils/id.js — 轻量唯一 id
let counter = 0;

function uid(prefix) {
  counter += 1;
  const t = Date.now().toString(36);
  const c = counter.toString(36);
  const r = Math.floor(Math.random() * 1296).toString(36);
  return (prefix || 'id') + '_' + t + c + r;
}

module.exports = { uid };
