// data/weather-fixtures.js — 确定性天气示例数据生成（真实数据由后端代理和风天气，失败时用它兜底）
// 说明：同一地区 + 同一天生成结果稳定，便于演示与测试；仅供产品演示，不作为真实气象预报。
// 字段与 docs/WEATHER_GEO.md §2.1 的 Weather v2 契约一致：daily / hourly / minutely / astronomy / alerts。
const config = require('../config/index');
const fmt = require('../utils/format');

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 天气类型库：rainProb 为概率区间中心，mm 为降水量区间
const TYPES = {
  sunny: { key: 'sunny', text: '晴', glyph: '晴', bg: '#FDF3D0', color: '#B8860B', rainProb: 2, mm: [0, 0] },
  cloudy: { key: 'cloudy', text: '多云', glyph: '云', bg: '#EDF2F6', color: '#56708A', rainProb: 10, mm: [0, 0] },
  overcast: { key: 'overcast', text: '阴', glyph: '阴', bg: '#E9ECEF', color: '#64707A', rainProb: 22, mm: [0, 0] },
  'light-rain': { key: 'light-rain', text: '小雨', glyph: '雨', bg: '#E4F0F7', color: '#3C7A99', rainProb: 68, mm: [1, 6] },
  rain: { key: 'rain', text: '中雨', glyph: '雨', bg: '#DCEBF4', color: '#2F6B8A', rainProb: 86, mm: [8, 20] },
  'heavy-rain': { key: 'heavy-rain', text: '大雨', glyph: '雨', bg: '#D3E4EF', color: '#255A76', rainProb: 94, mm: [18, 35] },
  thunder: { key: 'thunder', text: '雷阵雨', glyph: '雷', bg: '#E8E7F2', color: '#5B5686', rainProb: 78, mm: [6, 18] },
  snow: { key: 'snow', text: '小雪', glyph: '雪', bg: '#EDF3F8', color: '#5B7FA0', rainProb: 58, mm: [1, 5] },
  sleet: { key: 'sleet', text: '雨夹雪', glyph: '雪', bg: '#E9F0F5', color: '#5B7FA0', rainProb: 66, mm: [2, 8] },
  windy: { key: 'windy', text: '大风', glyph: '风', bg: '#F4EFE2', color: '#8A6D3B', rainProb: 8, mm: [0, 0] },
  fog: { key: 'fog', text: '雾', glyph: '雾', bg: '#EFF0EC', color: '#6B7266', rainProb: 12, mm: [0, 0] },
};

const SEASON_POOLS = {
  winter: ['sunny', 'sunny', 'cloudy', 'cloudy', 'overcast', 'snow', 'sleet', 'windy', 'fog'],
  spring: ['sunny', 'sunny', 'cloudy', 'cloudy', 'overcast', 'light-rain', 'windy', 'fog'],
  summer: ['sunny', 'sunny', 'cloudy', 'overcast', 'thunder', 'rain', 'heavy-rain'],
  autumn: ['sunny', 'sunny', 'sunny', 'cloudy', 'cloudy', 'overcast', 'light-rain', 'fog'],
};

// 月度紫外线基数（按天气类型修正）
const UV_BASE = {
  sunny: 6,
  cloudy: 4,
  overcast: 3,
  'light-rain': 2,
  rain: 1,
  'heavy-rain': 1,
  thunder: 1,
  snow: 2,
  sleet: 1,
  windy: 5,
  fog: 2,
};

// 风力等级 -> 风速（km/h）近似值，用于实时卡展示
const WIND_KMH = [0, 1, 5, 12, 20, 29, 39, 50, 62, 75, 88, 103, 117];

const MOON_PHASES = ['新月', '娥眉月', '上弦月', '盈凸月', '满月', '亏凸月', '下弦月', '残月'];

function seasonOf(month) {
  if (month === 12 || month <= 2) return 'winter';
  if (month <= 5) return 'spring';
  if (month <= 8) return 'summer';
  return 'autumn';
}

function iconMeta(key) {
  return TYPES[key] || TYPES.cloudy;
}

function roundInt(v) {
  return Math.round(v);
}

function round1(v) {
  return Math.round(Number(v) * 10) / 10;
}

function dayStart(input) {
  const d = input ? new Date(input) : new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dayOfYear(date) {
  const start = new Date(date.getFullYear(), 0, 1);
  return Math.floor((date.getTime() - start.getTime()) / 86400000) + 1;
}

// 小时数（0~24，可带小数）-> 'HH:mm'
function clockText(hours) {
  let h = hours % 24;
  if (h < 0) h += 24;
  let hh = Math.floor(h);
  let mm = Math.round((h - hh) * 60);
  if (mm === 60) {
    mm = 0;
    hh = (hh + 1) % 24;
  }
  return fmt.pad2(hh) + ':' + fmt.pad2(mm);
}

/**
 * 由纬度与日期估算日出 / 日落（地方时太阳正午按 12:00 近似）
 * @param {number} lat
 * @param {Date} date
 * @returns {{sunrise:string, sunset:string, daylight:number}} daylight 为日照小时数
 */
function sunTimes(lat, date) {
  const d = date ? new Date(date) : new Date();
  const doy = dayOfYear(d);
  const declRad = ((23.44 * Math.sin((2 * Math.PI * (doy - 81)) / 365)) * Math.PI) / 180;
  const latRad = (Number(lat || 35) * Math.PI) / 180;
  let cosH = -Math.tan(latRad) * Math.tan(declRad);
  cosH = Math.max(-1, Math.min(1, cosH));
  const daylight = (2 * Math.acos(cosH)) / (Math.PI / 12);
  return {
    sunrise: clockText(12 - daylight / 2),
    sunset: clockText(12 + daylight / 2),
    daylight: round1(daylight),
  };
}

// 月相：按朔望月周期（29.5306 天）从 2000-01-06 新月推算
function moonPhase(date) {
  const SYNODIC = 29.530588853;
  const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
  const d = date ? new Date(date) : new Date();
  const days = (d.getTime() - KNOWN_NEW_MOON) / 86400000;
  const frac = (((days % SYNODIC) + SYNODIC) % SYNODIC) / SYNODIC;
  return MOON_PHASES[Math.round(frac * 8) % 8];
}

function windSpeedOf(level) {
  const l = Math.max(0, Math.min(12, Math.round(Number(level) || 0)));
  return WIND_KMH[l];
}

function uvIndexOf(iconKey, month, rng) {
  const season = seasonOf(month);
  const factor = season === 'summer' ? 1.15 : season === 'winter' ? 0.55 : season === 'spring' ? 0.9 : 0.75;
  const base = UV_BASE[iconKey] || 3;
  return Math.max(0, Math.min(11, Math.round(base * factor + (rng() - 0.5) * 1.4)));
}

// 24 小时逐小时预报：从当前整点开始，按当日最高/最低温做日变化曲线
function buildHourly(region, daily, anchor) {
  const rng = mulberry32(hashStr(region.key + ':hourly:' + fmt.ymd(anchor) + ':' + anchor.getHours()));
  const startHour = anchor.getHours();
  const base = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate()).getTime();
  const list = [];
  for (let i = 0; i < 24; i++) {
    const t = new Date(anchor.getTime());
    t.setMinutes(0, 0, 0);
    t.setHours(startHour + i);
    const dayIndex = Math.min(
      daily.length - 1,
      Math.max(0, Math.floor((new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime() - base) / 86400000))
    );
    const day = daily[dayIndex] || daily[0];
    const h = t.getHours();
    const curve = (Math.cos(((h - 14) / 24) * Math.PI * 2) + 1) / 2;
    const temp = roundInt(day.tempMin + (day.tempMax - day.tempMin) * curve);
    const rainProb = Math.max(0, Math.min(98, roundInt(day.rainProb + (rng() - 0.5) * 10)));
    const rainy = day.rainProb >= 45;
    const precip = rainy ? round1((day.rainMm / 8) * (0.2 + rng() * 0.8)) : 0;
    list.push({
      time: fmt.pad2(h) + ':00',
      dateLabel: fmt.relativeDay(t, anchor),
      temp: temp,
      text: day.text,
      icon: day.icon,
      rainProb: rainProb,
      precip: precip,
      windDir: day.windDir,
      windLevel: day.windLevel,
    });
  }
  return list;
}

// 分钟级降水：12 个 5 分钟点（合计 60 分钟），根据当日降水概率/雨量生成
function buildMinutely(anchor, rng, day0) {
  const precip = [];
  const rainy = day0 && (day0.rainProb >= 55 || day0.rainMm >= 1);
  for (let i = 0; i < 12; i++) {
    let v = 0;
    if (rainy) {
      const shape = 0.25 + 0.75 * Math.sin((i / 11) * Math.PI);
      v = round1((day0.rainMm / 6) * shape * (0.8 + rng() * 0.4));
    } else if (day0 && day0.rainProb >= 30 && i >= 8) {
      v = 0.1;
    }
    precip.push(v);
  }
  const hasRain = precip.some((v) => v >= 0.1);
  return {
    summary: hasRain ? '未来 1 小时可能有降水，建议暂缓喷药、雨前抢收成熟果' : '未来 1 小时无降水，可正常安排农事',
    updateTime: fmt.mdhm(anchor),
    precip: precip,
    hasRain: hasRain,
  };
}

function buildMinutelyFor(day0, anchor) {
  const rng = mulberry32(hashStr('minutely:' + fmt.ymd(anchor) + ':' + day0.rainProb + ':' + day0.rainMm));
  return buildMinutely(anchor, rng, day0);
}

/**
 * 生成地区 7 天天气与预警（Weather v2 完整结构）
 * @param {string} regionKey
 * @param {Date|string} [baseDate] 生成基准日（默认今天；同基准日结果稳定）
 * @returns {Object} Weather
 */
function buildWeather(regionKey, baseDate) {
  const region = config.getRegion(regionKey);
  const anchor = baseDate ? new Date(baseDate) : new Date();
  const today = dayStart(anchor);
  const rng = mulberry32(hashStr(region.key + ':' + fmt.ymd(today)));
  const month = today.getMonth() + 1;
  const mean = region.monthlyMean[month - 1];
  const pool = SEASON_POOLS[seasonOf(month)];
  const daily = [];
  let trendOffset = 0;

  for (let i = 0; i < 7; i++) {
    const date = new Date(today.getTime() + i * 86400000);
    const typeKey = pool[Math.floor(rng() * pool.length)];
    const type = TYPES[typeKey];
    trendOffset += (rng() - 0.5) * 2.2;
    const dayMean = mean + trendOffset + (rng() - 0.5) * 3;
    const diurnal = region.diurnal + (rng() - 0.5) * 3;
    let tempMax = roundInt(dayMean + diurnal / 2);
    let tempMin = roundInt(dayMean - diurnal / 2);
    if (tempMax <= tempMin) tempMax = tempMin + 2;
    // 降水概率
    const rainProb = Math.max(0, Math.min(98, Math.round(type.rainProb + (rng() - 0.5) * 16)));
    const mmSpan = type.mm[1] - type.mm[0];
    const rainMm = type.mm[1] > 0 ? Math.round((type.mm[0] + rng() * mmSpan) * 10) / 10 : 0;
    let windLevel = 2 + Math.floor(rng() * 3); // 2~4 级
    if (typeKey === 'windy') windLevel = 6 + Math.floor(rng() * 2);
    else if (rng() > 0.86) windLevel += 2;
    const windDirs = ['北风', '西北风', '东北风', '东风', '南风', '西南风'];
    const windDir = windDirs[Math.floor(rng() * windDirs.length)];
    const frostRisk = tempMin <= 0;

    daily.push({
      date: fmt.ymd(date),
      weekday: fmt.weekdayCN(date),
      dateLabel: fmt.relativeDay(date, today),
      text: type.text,
      icon: type.key,
      tempMin: tempMin,
      tempMax: tempMax,
      rainProb: rainProb,
      rainMm: rainMm,
      windLevel: windLevel,
      windDir: windDir,
      frostRisk: frostRisk,
    });
  }

  // 逐日日出日落 / 紫外线（确定性：与天气类型、月份、日期相关）
  const rngUv = mulberry32(hashStr(region.key + ':uv:' + fmt.ymd(today)));
  daily.forEach((d, i) => {
    const date = new Date(today.getTime() + i * 86400000);
    const sun = sunTimes(region.lat, date);
    d.sunrise = sun.sunrise;
    d.sunset = sun.sunset;
    d.uvIndex = uvIndexOf(d.icon, date.getMonth() + 1, rngUv);
  });

  const day0 = daily[0];
  const hour = anchor.getHours();
  // 当日气温按小时做日变化（最低约 2 点、最高约 14 点）
  const curve = Math.cos(((hour - 14) / 24) * Math.PI * 2);
  const temp = Math.round(day0.tempMin + ((day0.tempMax - day0.tempMin) * (curve + 1)) / 2);
  const humidity = Math.max(28, Math.min(95, Math.round(region.humid + (rng() - 0.5) * 24)));
  const rngNow = mulberry32(hashStr(region.key + ':now:' + fmt.ymd(today)));
  const minutely = buildMinutelyFor(day0, anchor);
  const windSpeed = windSpeedOf(day0.windLevel);
  const now = {
    temp: temp,
    feelsLike: temp - (day0.windLevel >= 4 ? 2 : 0) + (humidity > 80 ? 1 : 0),
    text: day0.text,
    icon: day0.icon,
    humidity: humidity,
    precip: minutely.precip[0] || 0,
    pressure: roundInt(1013 + (month >= 5 && month <= 9 ? -5 : 4) + (rngNow() - 0.5) * 8),
    vis: Math.round((day0.icon === 'fog' ? 2 : day0.rainProb >= 60 ? 8 : 16) + rngNow() * 4),
    windDir: day0.windDir,
    windLevel: day0.windLevel,
    windSpeed: Math.round(windSpeed + rngNow() * 2),
    pm25: Math.max(12, Math.round(18 + rng() * 70)),
    obsTime: fmt.mdhm(new Date(anchor.getTime() - 10 * 60000)),
  };

  // 预警：未来 7 天内的霜冻 / 降雨 / 大风
  const alerts = [];
  const rainDays = daily.filter((d) => d.rainProb >= 60 || d.rainMm >= 8);
  if (rainDays.length) {
    const first = rainDays[0];
    const heavy = rainDays.some((d) => d.rainMm >= 15);
    alerts.push({
      type: 'rain',
      level: heavy ? '预警' : '注意',
      title: heavy ? '强降雨预警' : '降雨提醒',
      date: fmt.md(first.date),
      window: '未来 7 天',
      detail:
        (heavy ? '预计有中到大雨，' : '预计有降雨，') +
        '累计降水约 ' +
        rainDays.reduce((s, d) => s + d.rainMm, 0).toFixed(1) +
        ' mm，建议雨前抢收成熟果、清沟排水。',
      color: 'rain',
    });
  }
  const frostDays = daily.filter((d) => d.tempMin <= 0);
  if (frostDays.length) {
    const first = frostDays[0];
    alerts.unshift({
      type: 'frost',
      level: first.tempMin <= -4 ? '预警' : '注意',
      title: first.tempMin <= -4 ? '霜冻预警' : '低温霜冻提醒',
      date: fmt.md(first.date),
      window: '未来 7 天',
      detail:
        '最低气温 ' +
        first.tempMin +
        '℃，共 ' +
        frostDays.length +
        ' 天最低温低于 0℃，注意晚熟果防冻、幼树包裹与熏烟防霜。',
      color: 'frost',
    });
  }
  const windy = daily.filter((d) => d.windLevel >= 6);
  if (windy.length) {
    const first = windy[0];
    alerts.push({
      type: 'wind',
      level: '注意',
      title: '大风提醒',
      date: fmt.md(first.date),
      window: '未来 7 天',
      detail: '最大风力 ' + first.windLevel + ' 级，暂停喷药、疏果与高处作业，注意落果。',
      color: 'wind',
    });
  }
  // 示例数据也带发布时间与来源，字段与后端契约一致
  const pubBase = new Date(today.getTime() + 8 * 3600000 + 10 * 60000);
  alerts.forEach((a, i) => {
    a.source = '示例数据';
    a.pubTime = fmt.mdhm(new Date(pubBase.getTime() + i * 40 * 60000));
    if (!a.color) a.color = a.type || 'other';
  });

  const astronomy = {
    sunrise: daily[0].sunrise,
    sunset: daily[0].sunset,
    moonPhase: moonPhase(today),
    daylightHours: sunTimes(region.lat, today).daylight,
  };

  return {
    regionKey: region.key,
    regionName: region.name,
    updatedAt: fmt.mdhm(new Date()),
    source: 'fixture',
    sourceLabel: '示例数据',
    location: {
      name: region.district || region.short || region.name,
      lat: region.lat,
      lon: region.lon,
      city: region.city || '',
      adcode: region.adcode || '',
    },
    now: now,
    daily: daily,
    hourly: buildHourly(region, daily, anchor),
    minutely: minutely,
    astronomy: astronomy,
    alerts: alerts.slice(0, 3),
    integration: { backend: false, weather: 'unavailable', reason: '' },
  };
}

module.exports = {
  buildWeather,
  iconMeta,
  sunriseSunset: sunTimes,
  moonPhase,
  windSpeedOf,
  TYPES,
};
