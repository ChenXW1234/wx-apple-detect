Component({
  properties: {
    segments: { type: Array, value: [] },
    centerText: { type: String, value: '' },
    subText: { type: String, value: '' },
    size: { type: Number, value: 180 },
    thickness: { type: Number, value: 0 },
    trackColor: { type: String, value: '#F0EEE5' },
    centerColor: { type: String, value: '#1F2A20' },
    holeColor: { type: String, value: '#FFFFFF' },
  },
  data: {
    gradient: '',
    holeSize: 0,
    centerFont: 24,
    subFont: 11,
  },
  observers: {
    'segments, size, thickness': function (segments, size, thickness) {
      const list = Array.isArray(segments) ? segments : [];
      const total = list.reduce((s, x) => s + Math.max(0, Number(x && x.value) || 0), 0);
      const denom = total > 1.001 ? total : 1;
      const stops = [];
      let acc = 0;
      list.forEach((seg) => {
        const v = Math.max(0, Number(seg && seg.value) || 0);
        if (!v) return;
        const start = (acc / denom) * 360;
        acc += v;
        const end = Math.min(360, (acc / denom) * 360);
        const color = (seg && seg.color) || '#2F7A45';
        stops.push(color + ' ' + start.toFixed(2) + 'deg ' + end.toFixed(2) + 'deg');
      });
      const t = thickness > 0 ? thickness : Math.max(10, size * 0.13);
      const hole = Math.max(0, size - 2 * t);
      this.setData({
        gradient: stops.length ? 'conic-gradient(from 0deg, ' + stops.join(', ') + ')' : '',
        holeSize: hole,
        centerFont: Math.max(12, Math.round(size * 0.17)),
        subFont: Math.max(9, Math.round(size * 0.07)),
      });
    },
  },
});
