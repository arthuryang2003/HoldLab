'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { DeepSeekService, resolveModel } = require('../src/main/deepseekService');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'holdlab-deepseek-test-'));
}

function createMockSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (str) => Buffer.from(`enc:${str}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('invalid ciphertext');
      return text.slice(4);
    }
  };
}

function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = null;
      try {
        jsonBody = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        jsonBody = null;
      }
      await handler(req, res, jsonBody);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('配置保存、safeStorage 加密、脱敏返回、保留旧 Key 与清除 Key', () => {
  const dir = makeTempDir();
  try {
    const safeStorage = createMockSafeStorage(true);
    const service = new DeepSeekService({ userDataDir: dir, safeStorage });

    const initial = service.getPublicConfig();
    assert.equal(initial.enabled, false);
    assert.equal(initial.mode, 'fast');
    assert.equal(initial.autoAnalyze, false);
    assert.equal(initial.hasApiKey, false);
    assert.equal(initial.apiKeyMasked, '');
    assert.equal(initial.resolvedModel, 'deepseek-chat');
    assert.equal('apiKey' in initial, false);

    const secretKey = 'sk-test-abcdef1234';
    const saved = service.saveConfig({
      enabled: true,
      mode: 'reasoning',
      autoAnalyze: true,
      apiKey: secretKey
    });

    assert.equal(saved.enabled, true);
    assert.equal(saved.mode, 'reasoning');
    assert.equal(saved.autoAnalyze, true);
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.apiKeyMasked, 'sk-****1234');
    assert.equal(saved.resolvedModel, 'deepseek-reasoner');
    assert.equal('apiKey' in saved, false);
    assert.equal(JSON.stringify(saved).includes(secretKey), false);

    // 落盘文件应包含 apiKeyEncrypted 且不含明文 Key
    const configPath = path.join(dir, 'ai-coach-config.json');
    const diskText = fs.readFileSync(configPath, 'utf8');
    const diskJson = JSON.parse(diskText);
    assert.ok(diskJson.apiKeyEncrypted);
    assert.equal(diskJson.apiKeyPlain, undefined);
    assert.equal(diskText.includes(secretKey), false);

    // 重新实例化仍可解密并保持脱敏输出
    const reloaded = new DeepSeekService({ userDataDir: dir, safeStorage });
    const reloadedPub = reloaded.getPublicConfig();
    assert.equal(reloadedPub.hasApiKey, true);
    assert.equal(reloadedPub.apiKeyMasked, 'sk-****1234');

    // 未传 apiKey 或传空字符串时保留原 Key
    const updatedWithoutKey = reloaded.saveConfig({ mode: 'fast', apiKey: '' });
    assert.equal(updatedWithoutKey.mode, 'fast');
    assert.equal(updatedWithoutKey.hasApiKey, true);
    assert.equal(updatedWithoutKey.apiKeyMasked, 'sk-****1234');

    // clearApiKey: true 清除 Key
    const cleared = reloaded.saveConfig({ clearApiKey: true });
    assert.equal(cleared.hasApiKey, false);
    assert.equal(cleared.apiKeyMasked, '');
    const diskAfterClear = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(diskAfterClear.apiKeyEncrypted, undefined);
    assert.equal(diskAfterClear.apiKeyPlain, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('无系统加密支持时降级为 apiKeyPlain 但对外仍脱敏', () => {
  const dir = makeTempDir();
  try {
    const safeStorage = createMockSafeStorage(false);
    const service = new DeepSeekService({ userDataDir: dir, safeStorage });
    const pub = service.saveConfig({ enabled: true, apiKey: 'sk-plain-987654' });

    assert.equal(pub.hasApiKey, true);
    assert.equal(pub.apiKeyMasked, 'sk-****7654');
    assert.equal('apiKey' in pub, false);

    const diskJson = JSON.parse(fs.readFileSync(path.join(dir, 'ai-coach-config.json'), 'utf8'));
    assert.equal(diskJson.apiKeyPlain, 'sk-plain-987654');
    assert.equal(diskJson.apiKeyEncrypted, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('模型解析：fast / reasoning / customModel 覆盖', () => {
  assert.equal(resolveModel({ mode: 'fast', customModel: '' }), 'deepseek-chat');
  assert.equal(resolveModel({ mode: 'reasoning', customModel: '   ' }), 'deepseek-reasoner');
  assert.equal(resolveModel({ mode: 'fast', customModel: '  my-custom-deepseek  ' }), 'my-custom-deepseek');
  assert.equal(resolveModel({ mode: 'reasoning', customModel: 'deepseek-chat-v3' }), 'deepseek-chat-v3');
});

test('analyzeSpot：未启用或缺少 Key 时返回 NOT_CONFIGURED', async () => {
  const dir = makeTempDir();
  try {
    const service = new DeepSeekService({ userDataDir: dir });
    const res1 = await service.analyzeSpot({ street: 'flop' });
    assert.equal(res1.ok, false);
    assert.equal(res1.code, 'NOT_CONFIGURED');

    service.saveConfig({ enabled: true, apiKey: '' });
    const res2 = await service.analyzeSpot({ street: 'flop' });
    assert.equal(res2.ok, false);
    assert.equal(res2.code, 'NOT_CONFIGURED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('完整调用流程：Prompt 包含 GTO 与本土策略，支持标准 JSON 与 Markdown 代码块解析', async () => {
  const dir = makeTempDir();
  const capturedRequests = [];
  let modeReply = 'json';

  const mock = await startMockServer((req, res, body) => {
    capturedRequests.push({ url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (modeReply === 'json') {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              recommendedAction: '加注到 80（再投入 60）',
              consensus: 'GTO 与本土策略一致偏进攻',
              gtoVsLocal: 'GTO 建议混合频率加注，本土实战规则 PF-04 同样建议隔离施压。',
              rationale: '结合当前后手深度与对手偏松跟注倾向，主动做大底池更具价值。'
            })
          }
        }]
      }));
      return;
    }

    res.end(JSON.stringify({
      choices: [{
        message: {
          reasoning_content: '先评估 SPR 与对手弃牌率...',
          content: [
            '以下为综合分析：',
            '```json',
            JSON.stringify({
              recommendedAction: '持续下注 60（半池）',
              consensus: 'GTO 与本土规则 FL-02 一致支持持续施压',
              gtoVsLocal: 'GTO 在干燥面高频小注，本土牌桌同样建议对被动跟注站直接价值下注。',
              rationale: '顶对强踢脚配合后门花听牌，半池下注能向中对子与高张收取价值。'
            }),
            '```'
          ].join('\n')
        }
      }]
    }));
  });

  try {
    const service = new DeepSeekService({
      userDataDir: dir,
      safeStorage: createMockSafeStorage(true)
    });
    service.saveConfig({
      enabled: true,
      mode: 'fast',
      baseUrl: mock.baseUrl,
      apiKey: 'sk-live-secret-1234'
    });

    const spotPayload = {
      street: 'preflop',
      position: 'BTN',
      pot: 50,
      effectiveStack: 1980,
      spr: 39.6,
      board: [],
      holeCards: ['As', 'Kd'],
      legalActions: { canFold: true, canCall: true, canRaise: true, minTargetStreetBet: 40, maxTargetStreetBet: 2000 },
      potOdds: '28.6%',
      targets: [{ label: '顶对及以上', flopPct: 32.4 }],
      draws: [],
      opponents: [{ name: '玩家2', vpip: 48, pfr: 12, style: '松被动' }],
      gto: { action: '加注到 80', frequency: '75%', reason: 'BTN 位置优势明显' },
      local: { ruleId: 'PF-04', advice: '《读懂本土牌桌》建议面对松被动溜入者加注隔离到 4BB' }
    };

    const resFast = await service.analyzeSpot(spotPayload);
    assert.equal(resFast.ok, true);
    assert.equal(resFast.model, 'deepseek-chat');
    assert.equal(resFast.analysis.recommendedAction, '加注到 80（再投入 60）');
    assert.match(resFast.analysis.gtoVsLocal, /PF-04/);

    const req1 = capturedRequests[0];
    assert.equal(req1.url, '/chat/completions');
    assert.equal(req1.headers.authorization, 'Bearer sk-live-secret-1234');
    assert.equal(req1.body.model, 'deepseek-chat');
    assert.equal(req1.body.temperature, 0.2);

    const userPrompt = req1.body.messages[1].content;
    assert.match(userPrompt, /GTO 基准建议/);
    assert.match(userPrompt, /本土实战策略/);
    assert.match(userPrompt, /PF-04/);
    assert.match(userPrompt, /BTN/);

    // 切换 reasoning 模式并测试 Markdown 包裹 JSON + reasoning_content + 不传 temperature
    modeReply = 'fenced';
    service.saveConfig({ mode: 'reasoning' });
    const resReasoner = await service.analyzeSpot(spotPayload);
    assert.equal(resReasoner.ok, true);
    assert.equal(resReasoner.model, 'deepseek-reasoner');
    assert.equal(resReasoner.analysis.recommendedAction, '持续下注 60（半池）');
    assert.equal(resReasoner.result.recommendedAction, '持续下注 60（半池）');
    assert.equal(resReasoner.result.reasoningContent, '先评估 SPR 与对手弃牌率...');
    assert.equal(resReasoner.reasoningContent, '先评估 SPR 与对手弃牌率...');

    const req2 = capturedRequests[1];
    assert.equal(req2.body.model, 'deepseek-reasoner');
    assert.equal('temperature' in req2.body, false);
  } finally {
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('401 认证错误与超时均返回中文报错且不泄露明文 Key', async () => {
  const dir = makeTempDir();
  const secretKey = 'sk-never-leak-this-9999';
  let scenario = '401';

  const mock = await startMockServer((_req, res) => {
    if (scenario === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Invalid key: ${secretKey}` } }));
      return;
    }
    // timeout scenario: delay response longer than timeoutMs
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    }, 300);
  });

  try {
    const service = new DeepSeekService({ userDataDir: dir });
    service.saveConfig({
      enabled: true,
      mode: 'fast',
      baseUrl: mock.baseUrl,
      apiKey: secretKey
    });

    const authRes = await service.analyzeSpot({ street: 'flop' });
    assert.equal(authRes.ok, false);
    assert.equal(authRes.code, 'AUTH_ERROR');
    assert.match(authRes.error, /API Key|认证/);
    assert.equal(JSON.stringify(authRes).includes(secretKey), false);

    scenario = 'timeout';
    const timeoutRes = await service.analyzeSpot({ street: 'turn' }, { timeoutMs: 40 });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.code, 'TIMEOUT');
    assert.match(timeoutRes.error, /超时/);
    assert.equal(JSON.stringify(timeoutRes).includes(secretKey), false);
  } finally {
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('testConnection 支持未保存的临时 Key 测试与 401 错误提示', async () => {
  const dir = makeTempDir();
  let mode = 'ok';
  const mock = await startMockServer((_req, res) => {
    if (mode === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });

  try {
    const service = new DeepSeekService({ userDataDir: dir });
    const missing = await service.testConnection({ baseUrl: mock.baseUrl });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'NO_API_KEY');

    const okRes = await service.testConnection({
      apiKey: 'sk-temp-unsaved-1234',
      mode: 'fast',
      baseUrl: mock.baseUrl
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.model, 'deepseek-chat');
    assert.match(okRes.message, /连接成功/);

    mode = '401';
    const failRes = await service.testConnection({
      apiKey: 'sk-bad-1234',
      baseUrl: mock.baseUrl
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'AUTH_ERROR');
  } finally {
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
