Component({
  properties: {
    history: { type: Array, value: [] },
    forecast: { type: Array, value: [] },
    labels: { type: Array, value: [] },
    height: { type: Number, value: 180 },
    color: { type: String, value: '#2F7A45' },
    forecastColor: { type: String, value: '#C79A3B' },
    digits: { type: Number, value: 2 },
    unit: { type: String, value: '' },
    showArea: { type: Boolean, value: true },
  },
  data: {
    bars: [],
    maxText: '',
    midText: '',
    minText: '',
    xLabels: [],
    plotH: 140,
  },
  observers: {
    'history, forecast, labels, digits, unit, height': function (history, forecast, labels, digits, unit, height) {
      const h = (history || []).map(Number).filter((v) => isFinite(v));
      const f = (forecast || []).map(Number).filter((v) => isFinite(v));
      const all = h.concat(f);
      if (!all.length) {
        this.setData({ bars: [], maxText: '', midText: '', minText: '', xLabels: [], plotH: Math.max(60, height - 34) });
        return;
      }
      let min = Math.min.apply(null, all);
      let max = Math.max.apply(null, all);
      if (max - min < 1e-6) {
        min -= 1;
        max += 1;
      }
      const pad = (max - min) * 0.16;
      min -= pad;
      max += pad;
      const fmt = (v) => Number(v).toFixed(digits) + (unit || '');
      const bars = h
        .map((v, i) => ({
          key: 'h' + i,
          h: Math.max(4, ((v - min) / (max - min)) * 100),
          type: 'history',
          color: this.data.color,
        }))
        .concat(
          f.map((v, i) => ({
            key: 'f' + i,
            h: Math.max(4, ((v - min) / (max - min)) * 100),
            type: 'forecast',
            color: this.data.forecastColor,
          }))
        );
      const labelArr = Array.isArray(labels) ? labels : [];
      const xLabels = [];
      if (labelArr.length) {
        const idxs =
          labelArr.length <= 4
            ? labelArr.map((_, i) => i)
            : [0, Math.floor((labelArr.length - 1) / 2), labelArr.length - 1];
        idxs.forEach((idx, k) => {
          if (labelArr[idx]) {
            xLabels.push({
              text: labelArr[idx],
              pos: k === 0 ? 'left' : k === idxs.length - 1 ? 'right' : 'center',
            });
          }
        });
      }
      const sparse = bars.length <= 6;
      const valued = sparse
        ? bars.map((b) => Object.assign({}, b, { valueText: fmt(all[b.key[0] === 'h' ? Number(b.key.slice(1)) : h.length + Number(b.key.slice(1))]) }))
        : bars;
      this.setData({
        sparse: sparse,
        bars: valued,
        maxText: fmt(max),
        midText: fmt((max + min) / 2),
        minText: fmt(min),
        xLabels: xLabels,
        plotH: Math.max(60, height - 34),
      });
    },
  },
  methods: {
    onTap() {
      this.triggerEvent('tap');
    },
  },
});
