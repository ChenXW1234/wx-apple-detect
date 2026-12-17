// Node 服务层测试：agent / subscription / poster（mem storage，无 wx）
// 运行：node tests/mp-agent-tools/test-agent-tools.js
// 说明：仅在 Node 中执行，不进入小程序包。涉及 wx 的路径用 mock 覆盖。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MP = path.join(ROOT, 'miniprogram');
const req = (rel) => require(path.join(MP, rel));

const storage = req('utils/storage');
const seed = req('data/seed');
const config = req('config/index');
const weatherSvc = req('services/weather');
const marketSvc = req('services/market');
const decision = req('services/decision');
const agent = req('services/agent');
const subscription = req('services/subscription');
const poster = req('services/poster');

let passed = 0;
let failed = 0;

function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + (e && e.message));
  }
}

async function okAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + (e && e.message));
  }
}

/* ------------------------- 结构断言 ------------------------- */
function assertFourSections(answer, label) {
  assert.ok(answer, label + ': answer 存在');
  assert.ok(typeof answer.conclusion === 'string' && answer.conclusion.length >= 6, label + ': conclusion 非空');
  assert.ok(Array.isArray(answer.evidence) && answer.evidence.length >= 1, label + ': evidence 至少 1 条');
  assert.ok(Array.isArray(answer.risks), label + ': risks 是数组');
  assert.ok(Array.isArray(answer.actions) && answer.actions.length >= 1, label + ': actions 至少 1 条');
  answer.actions.forEach((a) => {
    assert.ok(a && typeof a.text === 'string' && a.text, label + ': action.text 非空');
    assert.ok(typeof a.deadline === 'string', label + ': action.deadline 是字符串');
  });
  assert.ok(Array.isArray(answer.references), label + ': references 是数组');
  const conf = Number(answer.confidence);
  assert.ok(conf >= 0.5 && conf <= 0.95, label + ': confidence 在 0.5~0.95（实际 ' + conf + '）');
  assert.ok(typeof answer.generatedAt === 'string' && answer.generatedAt.length >= 5, label + ': generatedAt 非空');
  assert.ok(['harvest', 'sell', 'weather', 'manage', 'summary', 'channel', 'recordSummary', 'stats', 'knowledge', 'brief'].indexOf(answer.intent) > -1, label + ': intent 合法');
}

function assertMessage(msg, label) {
  assert.ok(msg && typeof msg === 'object', label + ': 消息对象存在');
  assert.ok(typeof msg.id === 'string' && msg.id, label + ': id 非空');
  assert.strictEqual(msg.role, 'assistant', label + ': role=assistant');
  assert.ok(typeof msg.ts === 'number' && msg.ts > 0, label + ': ts 是时间戳');
}

/* ------------------------- 假 canvas ------------------------- */
function fakeCtx() {
  const calls = { fillText: 0, fillRect: 0, drawImage: 0, gradient: 0, stroke: 0, strokeRect: 0 };
  const texts = [];
  const target = {
    measureText: (s) => ({ width: String(s).length * 12 }),
    createLinearGradient: () => {
      calls.gradient += 1;
      return { addColorStop() {} };
    },
  };
  const proxy = new Proxy(target, {
    get(o, key) {
      if (key in o) return o[key];
      if (key === 'fillText') {
        return (str) => {
          calls.fillText += 1;
          texts.push(String(str));
        };
      }
      if (key === 'fillRect') return () => (calls.fillRect += 1);
      if (key === 'drawImage') return () => (calls.drawImage += 1);
      if (key === 'stroke') return () => (calls.stroke += 1);
      if (key === 'strokeRect') return () => (calls.strokeRect += 1);
      return () => {};
    },
    set(o, key, value) {
      o[key] = value;
      return true;
    },
  });
  return { ctx: proxy, calls, texts };
}

/* ------------------------- 页面静态检查 ------------------------- */
const PAGES = ['agent', 'mine', 'sources', 'poster'];

function checkPageFiles() {
  PAGES.forEach((name) => {
    ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((file) => {
      const p = path.join(MP, 'pages', name, file);
      ok('页面四件套存在 pages/' + name + '/' + file, () => {
        assert.ok(fs.existsSync(p), '缺少 ' + p);
        assert.ok(fs.statSync(p).size > 0, '文件为空 ' + p);
      });
    });
    ok('pages/' + name + '/index.json 可解析且含标题/组件', () => {
      const json = JSON.parse(fs.readFileSync(path.join(MP, 'pages', name, 'index.json'), 'utf8'));
      assert.ok(typeof json.navigationBarTitleText === 'string' && json.navigationBarTitleText, '缺少 navigationBarTitleText');
      assert.ok(json.usingComponents && typeof json.usingComponents === 'object', '缺少 usingComponents');
    });
  });
}

function checkWxmlBalance() {
  PAGES.forEach((name) => {
    ok('pages/' + name + '/index.wxml 标签闭合', () => {
      const raw = fs
        .readFileSync(path.join(MP, 'pages', name, 'index.wxml'), 'utf8')
        .replace(/<!--[\s\S]*?-->/g, '');
      const re = /<\/?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
      const stack = [];
      let m;
      while ((m = re.exec(raw))) {
        const tag = m[1];
        const closing = m[0].charAt(1) === '/';
        const selfClose = m[3] === '/';
        if (selfClose) continue;
        if (closing) {
          assert.strictEqual(stack.pop(), tag, '闭合标签不匹配：' + tag);
        } else {
          stack.push(tag);
        }
      }
      assert.deepStrictEqual(stack, [], '存在未闭合标签：' + stack.join(','));
    });
  });
}

/* ------------------------- 主流程 ------------------------- */
(async () => {
  console.log('\n== 0. 环境与静态文件 ==');
  ok('Node 版本 >= 18', () => assert.ok(Number(process.versions.node.split('.')[0]) >= 18));
  checkPageFiles();
  checkWxmlBalance();

  console.log('\n== 1. seed 演示数据 ==');
  storage.__resetMemory();
  const seeded = seed.ensure();
  ok('seed.ensure() 写入演示数据', () => assert.strictEqual(seeded, true));
  const plots = storage.get('plots', []);
  const records = storage.get('records', []);
  ok('演示地块 3 块 / 记录 4 条', () => {
    assert.strictEqual(plots.length, 3);
    assert.strictEqual(records.length, 4);
  });
  records.sort((a, b) => b.createdAtTs - a.createdAtTs);
  const record = records[0];
  const plot = plots.filter((p) => p.id === record.plotId)[0] || plots[0];
  const weather = await weatherSvc.getForecast(record.regionKey || config.DEFAULT_REGION);
  const market = await marketSvc.getPrice(record.regionKey, record.varietyKey);
  const context = { record: record, plot: plot, weather: weather, market: market };
  ok('天气 / 行情服务可用', () => {
    assert.ok(weather && weather.daily.length === 7);
    assert.ok(market && market.current > 0 && market.history.length === 14 && market.forecast.length === 7);
  });
  ok('昵称默认「果农」；旧默认值迁移不覆盖自定义、不升级 SEED_VERSION、不清数据', () => {
    const settings = storage.get('settings', {});
    assert.strictEqual(settings.nickname, '果农', 'seed 默认昵称应为「果农」');
    assert.strictEqual(seed.DEFAULT_NICKNAME, '果农');
    assert.strictEqual(seed.LEGACY_DEFAULT_NICKNAME, '栖霞果农');
    const versionBefore = storage.get('seedVersion', 0);
    const recordCount = storage.get('records', []).length;
    const plotCount = storage.get('plots', []).length;

    // 旧默认值「栖霞果农」→「果农」
    storage.set('settings', Object.assign({}, settings, { nickname: '栖霞果农' }));
    assert.strictEqual(seed.ensure(), false, '兼容迁移不应触发重播种');
    assert.strictEqual(storage.get('settings', {}).nickname, '果农', '旧默认昵称应迁移为「果农」');
    assert.strictEqual(storage.get('seedVersion', 0), versionBefore, 'SEED_VERSION 不应升级');
    assert.strictEqual(storage.get('records', []).length, recordCount, '迁移不应清空识别记录');
    assert.strictEqual(storage.get('plots', []).length, plotCount, '迁移不应清空地块');
    assert.ok(storage.get('activities', []).length > 0, '迁移不应清空农事记录');

    // 用户自定义昵称不得覆盖
    storage.set('settings', Object.assign({}, storage.get('settings', {}), { nickname: '老张果园' }));
    seed.ensure();
    assert.strictEqual(storage.get('settings', {}).nickname, '老张果园', '自定义昵称不得被覆盖');
    // 空昵称补齐默认值
    storage.set('settings', Object.assign({}, storage.get('settings', {}), { nickname: '' }));
    seed.ensure();
    assert.strictEqual(storage.get('settings', {}).nickname, '果农', '空昵称应回退「果农」');
    // 恢复默认，避免影响后续用例
    storage.set('settings', Object.assign({}, storage.get('settings', {}), { nickname: '果农' }));
  });

  console.log('\n== 2. agent.getGreeting ==');
  const greeting = agent.getGreeting(context);
  ok('欢迎语是合法 AgentMessage', () => {
    assertMessage(greeting, 'greeting');
    assertFourSections(greeting.answer, 'greeting');
    assert.ok(greeting.answer.conclusion.indexOf('我是 Appily') === 0, '欢迎语应以「我是 Appily」开头');
    assert.ok(greeting.answer.conclusion.indexOf('果识的农事智能助手') > -1, '欢迎语应说明「果识的农事智能助手」');
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(greeting.answer.conclusion), '欢迎语不应出现旧智能体名');
    assert.ok(greeting.answer.evidence.length >= 2, '欢迎语应列出上下文');
  });
  ok('config.AGENT：Appily 文案与标题，推荐问题保持不变', () => {
    assert.strictEqual(config.AGENT.name, 'Appily');
    assert.strictEqual(config.AGENT.title, 'Appily 农事助手');
    assert.strictEqual(
      config.AGENT.greeting,
      '我是 Appily，果识的农事智能助手。我会结合识别结果、地块、天气、行情和附近收购点回答你的问题，并给出结论、依据、风险和下一步。'
    );
    assert.deepStrictEqual(config.AGENT.suggestions, [
      '这周能不能摘？',
      '现在卖还是再等等？',
      '附近哪里收苹果？',
      '东坡 3 号园这一个月成熟情况怎么样？',
    ]);
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(config.AGENT.greeting + config.AGENT.title), 'AGENT 配置不应残留旧名');
  });
  ok('我负责的页面/服务/配置无旧智能体名，旧昵称仅保留在 seed 迁移常量', () => {
    const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8');
    const agentDir = ['pages/agent/index.js', 'pages/agent/index.json', 'pages/agent/index.wxml', 'pages/agent/index.wxss'];
    agentDir.forEach((f) => {
      const src = read(f);
      assert.ok(!/果识智能体|果识农事智能体|果识农事助手|农事智能体/.test(src), f + ' 残留旧智能体名');
      assert.ok(!/智能体/.test(src), f + ' 仍出现「智能体」旧称');
    });
    const agentWxml = read('pages/agent/index.wxml');
    assert.strictEqual((agentWxml.match(/class="ai-name">Appily</g) || []).length, 3, 'agent 页应有 3 处 ai-name=Appily');
    assert.strictEqual((agentWxml.match(/class="ai-avatar">A</g) || []).length, 3, 'agent 页应有 3 处 A 头像');
    assert.ok(!/class="ai-avatar">果</.test(agentWxml), '头像仍为「果」');
    const agentJson = JSON.parse(read('pages/agent/index.json'));
    assert.strictEqual(agentJson.navigationBarTitleText, 'Appily 农事助手');
    const agentJs = read('pages/agent/index.js');
    assert.ok(agentJs.indexOf('这次没连上 Appily') > -1, '失败文案应为「这次没连上 Appily」');
    assert.ok(agentJs.indexOf('Appily 农事助手 · 一拍识熟 · 知天卖果') > -1, '分享标题应统一为 Appily 农事助手');
    ['pages/mine/index.js', 'pages/mine/index.wxml', 'pages/mine/index.wxss'].forEach((f) => {
      const src = read(f);
      assert.ok(src.indexOf('栖霞果农') === -1, f + ' 仍残留旧默认昵称「栖霞果农」');
      assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(src), f + ' 残留旧智能体名');
    });
    const svc = read('services/agent.js');
    assert.ok(svc.indexOf('Appily') > -1, 'services/agent.js 用户可见文案应出现 Appily');
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(svc), 'services/agent.js 残留旧智能体名');
    const configSrc = read('config/index.js');
    assert.ok(!/果识智能体|果识农事智能体|果识农事助手/.test(configSrc), 'config/index.js 残留旧智能体名');
    const seedSrc = read('data/seed.js');
    assert.strictEqual((seedSrc.match(/栖霞果农/g) || []).length, 1, '旧默认昵称只应保留在 seed 迁移常量中');
    assert.ok(seedSrc.indexOf("DEFAULT_NICKNAME = '果农'") > -1, 'seed 默认昵称常量缺失');
  });

  console.log('\n== 3. agent.ask 四段结构 ==');
  let t0 = Date.now();
  const harvestMsg = await agent.ask('这周能不能摘？', context);
  const harvestMs = Date.now() - t0;
  await okAsync('ask(这周能不能摘) 返回合规四段回答', () => {
    assertMessage(harvestMsg, 'harvest');
    assertFourSections(harvestMsg.answer, 'harvest');
    assert.strictEqual(harvestMsg.answer.intent, 'harvest');
    assert.ok(harvestMsg.answer.references.length >= 2, '应引用识别/天气/行情');
    assert.ok(harvestMsg.question === '这周能不能摘？');
    assert.ok(harvestMs >= 250, '打字延迟应 >= 250ms，实际 ' + harvestMs);
    assert.ok(harvestMs < 2000, '打字延迟不应过长，实际 ' + harvestMs);
    assert.ok(/摘|采|适熟/.test(harvestMsg.answer.conclusion), '结论应回答采摘问题');
  });

  const sellMsg = await agent.ask('现在卖还是再等等？', context);
  ok('ask(卖/等) intent=sell 且含依据', () => {
    assertFourSections(sellMsg.answer, 'sell');
    assert.strictEqual(sellMsg.answer.intent, 'sell');
    assert.ok(sellMsg.answer.evidence.join('').indexOf('行情') > -1, '依据应包含行情');
  });

  const weatherMsg = await agent.ask('雨天前要注意什么？', context);
  ok('ask(雨天) intent=weather 且含风险', () => {
    assertFourSections(weatherMsg.answer, 'weather');
    assert.strictEqual(weatherMsg.answer.intent, 'weather');
    assert.ok(weatherMsg.answer.risks.length >= 1);
  });

  const manageMsg = await agent.ask('清园和秋施基肥怎么安排？', context);
  ok('ask(管理) intent=manage', () => {
    assertFourSections(manageMsg.answer, 'manage');
    assert.strictEqual(manageMsg.answer.intent, 'manage');
  });

  console.log('\n== 4. 无识别记录也不崩 ==');
  await okAsync('无识别记录：天气+行情上下文仍返回四段回答', async () => {
    const msg = await agent.ask('这周能不能摘？', { weather: weather, market: market, plot: null, record: null });
    assertMessage(msg, 'no-record');
    assertFourSections(msg.answer, 'no-record');
    assert.ok(msg.answer.conclusion.indexOf('识别') > -1, '应提示先识别');
    assert.ok(msg.answer.risks.join('').indexOf('识别') > -1, '风险应说明缺少识别结果');
    assert.ok(msg.answer.actions.length >= 1);
  });

  await okAsync('完全空上下文也不崩', async () => {
    const msg = await agent.ask('今天适合喷药吗？', {});
    assertMessage(msg, 'empty-ctx');
    assertFourSections(msg.answer, 'empty-ctx');
    assert.ok(msg.answer.conclusion.length > 0);
  });

  await okAsync('空问题也不崩', async () => {
    const msg = await agent.ask('', context);
    assertMessage(msg, 'empty-question');
    assertFourSections(msg.answer, 'empty-question');
  });

  console.log('\n== 4b. 回答兜底文案（Appily） ==');
  await okAsync('决策引擎异常时兜底回答仍四段且自称 Appily', async () => {
    const original = decision.buildAgentAnswer;
    decision.buildAgentAnswer = () => {
      throw new Error('mock boom');
    };
    try {
      const msg = await agent.ask('这周能不能摘？', context);
      assertMessage(msg, 'fallback');
      assert.ok(msg.answer.conclusion.indexOf('Appily') > -1, '兜底结论应出现 Appily：' + msg.answer.conclusion);
      assert.ok(!/果识智能体|果识农事智能体|果识农事助手|智能体/.test(msg.answer.conclusion), '兜底结论不应出现旧称');
      assert.ok(Array.isArray(msg.answer.evidence) && msg.answer.evidence.length >= 1);
      assert.ok(Array.isArray(msg.answer.risks) && msg.answer.risks.length >= 1);
      assert.ok(Array.isArray(msg.answer.actions) && msg.answer.actions.length >= 1);
      assert.strictEqual(msg.answer.intent, 'summary');
      assert.strictEqual(msg.answer.confidence, 0.5);
    } finally {
      decision.buildAgentAnswer = original;
    }
  });

  console.log('\n== 5. 历史持久化 ==');
  ok('history() 返回已保存消息且助手消息带 answer', () => {
    const list = agent.history();
    assert.ok(list.length >= 6, '应有至少 6 条（4 问 + 空问题 + 空上下文）实际 ' + list.length);
    const assistants = list.filter((m) => m.role === 'assistant');
    assert.ok(assistants.length >= 4);
    assistants.forEach((m) => assert.ok(m.answer && m.answer.conclusion, '助手消息应含 answer.conclusion'));
  });
  ok('append 去重 + 长度限制', () => {
    const list = agent.history();
    const one = list[0];
    const before = agent.history().length;
    agent.append(one);
    assert.strictEqual(agent.history().length, before, '重复 id 不重复写入');
  });
  ok('clear() 清空历史', () => {
    agent.clear();
    assert.deepStrictEqual(agent.history(), []);
  });

  console.log('\n== 6. suggestions ==');
  ok('有识别记录时推荐问题 3~5 条且不重复', () => {
    const list = agent.suggestions(context);
    assert.ok(list.length >= 3 && list.length <= 5, '实际 ' + list.length);
    assert.strictEqual(new Set(list).size, list.length);
    list.forEach((s) => assert.ok(typeof s === 'string' && s.length > 2));
  });
  ok('无识别记录时推荐问题含识别引导', () => {
    const list = agent.suggestions({ weather: weather, market: market });
    assert.ok(list.length >= 3 && list.length <= 5);
    assert.ok(list.join('').indexOf('识别') > -1, '应含识别相关建议');
  });
  ok('contextSummary 输出 4 个 chips', () => {
    const summary = decision.pickContextSummary(context);
    assert.ok(summary.hasDetection && summary.hasWeather && summary.hasMarket && summary.hasPlot);
    assert.strictEqual(summary.chips.length, 4);
  });

  console.log('\n== 7. subscription ==');
  ok('getConfig 默认值来自 config.SUBSCRIBE.items', () => {
    const cfg = subscription.getConfig();
    assert.strictEqual(cfg.harvest, true);
    assert.strictEqual(cfg.weather, true);
    assert.strictEqual(cfg.price, false);
    assert.strictEqual(cfg.enabled, true);
  });
  ok('saveConfig 持久化开关', () => {
    subscription.saveConfig({ price: true, harvest: false });
    const cfg = subscription.getConfig();
    assert.strictEqual(cfg.price, true);
    assert.strictEqual(cfg.harvest, false);
    subscription.saveConfig({ harvest: true, price: false });
  });
  await okAsync('未配置模板 ID：request 模拟成功并说明', async () => {
    const res = await subscription.request();
    assert.strictEqual(res.granted, true);
    assert.strictEqual(res.simulated, true);
    assert.ok(res.tip.indexOf('演示环境未配置模板 ID') > -1, '实际 tip=' + res.tip);
  });
  await okAsync('字符串 / 多模板参数均可模拟成功', async () => {
    const a = await subscription.request('weather');
    const b = await subscription.request(['harvest', 'weather', 'price']);
    assert.ok(a.granted && a.simulated);
    assert.ok(b.granted && b.simulated);
  });

  // 构造“已配置模板 ID + wx 环境”的真实路径
  const savedIds = Object.assign({}, config.SUBSCRIBE.templateIds);
  config.SUBSCRIBE.templateIds.harvest = 'tmpl_harvest_test';
  config.SUBSCRIBE.templateIds.weather = 'tmpl_weather_test';
  await okAsync('真实路径：用户允许 -> granted=true simulated=false', async () => {
    global.wx = {
      requestSubscribeMessage(opts) {
        opts.success({ tmpl_harvest_test: 'accept' });
      },
    };
    try {
      const res = await subscription.request(['harvest']);
      assert.strictEqual(res.granted, true);
      assert.strictEqual(res.simulated, false);
      assert.deepStrictEqual(res.accepted, ['tmpl_harvest_test']);
      assert.ok(res.tip.indexOf('订阅成功') > -1);
    } finally {
      delete global.wx;
    }
  });
  await okAsync('真实路径：用户拒绝 -> granted=false 且不抛异常', async () => {
    global.wx = {
      requestSubscribeMessage(opts) {
        opts.success({ tmpl_harvest_test: 'reject', tmpl_weather_test: 'accept' });
      },
    };
    try {
      const res = await subscription.request(['harvest', 'weather']);
      assert.strictEqual(res.granted, false);
      assert.ok(res.rejected.indexOf('tmpl_harvest_test') > -1);
      assert.ok(res.tip.indexOf('未全部允许') > -1);
    } finally {
      delete global.wx;
    }
  });
  await okAsync('真实路径：接口 fail -> 友好提示不抛异常', async () => {
    global.wx = {
      requestSubscribeMessage(opts) {
        opts.fail({ errCode: 20004, errMsg: 'requestSubscribeMessage:fail main switch is off' });
      },
    };
    try {
      const res = await subscription.request(['harvest']);
      assert.strictEqual(res.granted, false);
      assert.ok(res.tip.indexOf('主开关') > -1, '实际 tip=' + res.tip);
    } finally {
      delete global.wx;
    }
  });
  await okAsync('真实路径：异常 throw 也被兜住', async () => {
    global.wx = {
      requestSubscribeMessage() {
        throw new Error('boom');
      },
    };
    try {
      const res = await subscription.request(['harvest']);
      assert.strictEqual(res.granted, false);
      assert.ok(res.tip.length > 0);
    } finally {
      delete global.wx;
    }
  });
  config.SUBSCRIBE.templateIds.harvest = savedIds.harvest;
  config.SUBSCRIBE.templateIds.weather = savedIds.weather;

  console.log('\n== 8. poster 数据与布局 ==');
  const posterData = poster.buildData({ record: record, plot: plot, weather: weather, market: market });
  ok('buildData 字段完整', () => {
    assert.strictEqual(posterData.brand, '果识');
    assert.ok(posterData.slogan);
    assert.strictEqual(posterData.total, record.total);
    assert.ok(posterData.adviceTitle && posterData.adviceTitle.length > 3);
    assert.ok(posterData.adviceSummary && posterData.adviceSummary.length > 3);
    assert.ok(posterData.plotName && posterData.varietyName);
    assert.ok(posterData.weatherLine.indexOf('天气：') === 0);
    assert.ok(posterData.marketLine.indexOf('行情：') === 0);
    assert.ok(posterData.footnote.indexOf('微信搜索 果识') > -1);
    const sum = posterData.ratios.unripe + posterData.ratios.mature + posterData.ratios.overripe;
    assert.ok(Math.abs(sum - 1) < 0.001, '三档占比之和应为 1，实际 ' + sum);
    assert.ok(posterData.percent.mature.indexOf('%') > -1);
  });
  ok('buildData 空输入不崩且有待办文案', () => {
    const d = poster.buildData(null);
    assert.strictEqual(d.total, 0);
    assert.strictEqual(d.brand, '果识');
    assert.ok(d.adviceTitle.length > 0);
    assert.ok(d.weatherLine.indexOf('天气：') === 0);
  });
  ok('buildData 可从 detection（无 advice）反推建议', () => {
    const detection = {
      counts: { unripe: 20, mature: 20, overripe: 10 },
      total: 50,
      ratios: { unripe: 0.4, mature: 0.4, overripe: 0.2 },
      plotName: '测试园',
      varietyName: '红富士',
    };
    const d = poster.buildData({ detection: detection, weather: weather, market: market });
    assert.strictEqual(d.total, 50);
    assert.ok(d.adviceTitle.length > 0);
    assert.strictEqual(d.plotName, '测试园');
  });
  ok('drawPoster 用假 ctx 完整绘制（含四段内容）', () => {
    const f = fakeCtx();
    poster.drawPoster(f.ctx, posterData, { image: null, width: 0, height: 0, logo: null });
    assert.ok(f.calls.fillText >= 20, '应绘制 >=20 段文字，实际 ' + f.calls.fillText);
    assert.ok(f.calls.fillRect >= 5, '应绘制 >=5 个色块，实际 ' + f.calls.fillRect);
    assert.ok(f.calls.gradient >= 2, '应绘制渐变背景，实际 ' + f.calls.gradient);
    const all = f.texts.join('|');
    assert.ok(all.indexOf('果识') > -1, '应含品牌名');
    assert.ok(all.indexOf('未熟') > -1 && all.indexOf('适熟') > -1 && all.indexOf('过熟') > -1, '应含三档标签');
    assert.ok(all.indexOf('建议') > -1, '应含建议标签');
    assert.ok(all.indexOf('微信搜索 果识') > -1, '应含底部引导');
  });
  ok('drawPoster 带图片信息时不崩（drawImage + 检测色块）', () => {
    const f = fakeCtx();
    poster.drawPoster(f.ctx, posterData, { image: { fake: true }, width: 720, height: 405, logo: { fake: true } });
    assert.ok(f.calls.drawImage >= 2, '应绘制照片与 logo，实际 ' + f.calls.drawImage);
    assert.ok(f.calls.strokeRect >= 10, '照片上应绘制检测色块，实际 ' + f.calls.strokeRect);
  });
  ok('drawFallbackPoster 不崩', () => {
    const f = fakeCtx();
    poster.drawFallbackPoster(f.ctx, posterData);
    assert.ok(f.calls.fillText >= 4);
  });
  ok('truncate / wrapLines 处理超长文本', () => {
    const f = fakeCtx();
    const t = poster._internal.truncate(f.ctx, '这是一段非常非常长的地块名称用于测试截断逻辑', 60);
    assert.ok(t.length < 24, '应被截断，实际 ' + t);
    const lines = poster._internal.wrapLines(f.ctx, '一二三四五六七八九十一二三四五六七八九十', 60, 1);
    assert.strictEqual(lines.length, 1);
  });
  await okAsync('无 wx 环境 render() 明确 reject 而不是崩', async () => {
    let err = null;
    try {
      await poster.render({ record: record, plot: plot, weather: weather, market: market });
    } catch (e) {
      err = e;
    }
    assert.ok(err, '应 reject');
    assert.strictEqual(err.code, 'NO_OFFSCREEN');
  });
  await okAsync('buildCanvas(null) 明确 reject', async () => {
    let err = null;
    try {
      await poster.buildCanvas(null, {});
    } catch (e) {
      err = e;
    }
    assert.ok(err && err.code === 'NO_PAGE');
  });

  console.log('\n' + '='.repeat(56));
  console.log('测试完成：PASS ' + passed + ' / FAIL ' + failed);
  console.log('='.repeat(56));
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('测试脚本异常中止：', e);
  process.exit(1);
});
