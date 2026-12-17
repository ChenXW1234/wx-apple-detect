// 内部记录/示例数据仍可能使用 mature（适熟），后端新标签是 ripe；
// 两者都要有颜色/中文名，否则盒子会渲染成白色且文字为 undefined。
const COLORS = { unripe: '#7FA35C', ripe: '#C94F45', mature: '#C94F45', overripe: '#8C6239' };
const LABELS = { unripe: '未熟', ripe: '适熟', mature: '适熟', overripe: '过熟' };

function clamp(v) {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

Component({
  properties: {
    image: { type: String, value: '' },
    imageWidth: { type: Number, value: 720 },
    imageHeight: { type: Number, value: 405 },
    detections: { type: Array, value: [] },
    active: { type: Boolean, value: true },
  },
  data: {
    ratioPct: 56.3,
    boxes: [],
  },
  observers: {
    'imageWidth, imageHeight, detections, active': function (width, height, detections, active) {
      const w = Number(width) || 720;
      const h = Number(height) || 405;
      const ratio = Math.max(12, Math.min(320, (h / w) * 100));
      const list = active === false ? [] : Array.isArray(detections) ? detections : [];
      const boxes = list.map((d, i) => {
        const rawLabel = d && d.label ? String(d.label) : '';
        const label = COLORS[rawLabel] ? rawLabel : 'ripe';
        const x = clamp(d && d.x);
        const y = clamp(d && d.y);
        const bw = Math.max(0.01, Math.min(1 - x, clamp(d && d.w)));
        const bh = Math.max(0.01, Math.min(1 - y, clamp(d && d.h)));
        const showTag = bw >= 0.055 || bh >= 0.07;
        return {
          key: d && d.id !== undefined ? d.id : i,
          showTag: showTag,
          left: (x * 100).toFixed(2),
          top: (y * 100).toFixed(2),
          width: (bw * 100).toFixed(2),
          height: (bh * 100).toFixed(2),
          color: COLORS[label],
          text: LABELS[label] + ' ' + Math.round((Number(d && d.conf) || 0) * 100) + '%',
        };
      });
      this.setData({ ratioPct: ratio.toFixed(2), boxes: boxes });
    },
  },
  methods: {
    onPreview() {
      this.triggerEvent('preview');
    },
  },
});
