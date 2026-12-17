const assert = require('assert');
let def = null;
global.Component = (c) => { def = c; };
require('../miniprogram/components/detect-overlay/index.js');
assert.ok(def && def.observers);
const state = { data: {}, setData(p) { this.data = Object.assign(this.data || {}, p); } };
function run(label) {
  state.data = {};
  def.observers['imageWidth, imageHeight, detections, active'].call(state, 720, 405, [{ x:0.1,y:0.1,w:0.1,h:0.1,conf:0.9,label,id:1 }], true);
  assert.strictEqual(state.data.boxes.length, 1);
  const b = state.data.boxes[0];
  assert.ok(/^#/.test(b.color), '颜色必须存在，实际 ' + b.color);
  assert.ok(b.text.indexOf('undefined') < 0, '标签不能是 undefined: ' + b.text);
  assert.ok(b.text.indexOf('适熟') > -1, '适熟标签应显示：' + b.text);
}
run('mature');
run('ripe');
console.log('检测框标签测试通过 ✓（mature / ripe 都有颜色与适熟中文）');

