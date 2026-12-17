Component({
  properties: {
    counts: { type: Object, value: { unripe: 0, mature: 0, overripe: 0 } },
    total: { type: Number, value: 0 },
    showLegend: { type: Boolean, value: true },
  },
  data: { unripePct: '0%', maturePct: '0%', overripePct: '0%' },
  observers: {
    'counts, total': function (counts, total) {
      const t = total || (counts.unripe + counts.mature + counts.overripe) || 0;
      const pct = (v) => (t ? (Math.max(0, v) / t) * 100 : 0).toFixed(2) + '%';
      this.setData({
        unripePct: pct(counts.unripe || 0),
        maturePct: pct(counts.mature || 0),
        overripePct: pct(counts.overripe || 0),
      });
    },
  },
});
