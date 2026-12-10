'use strict';

const fs = require('fs');
const path = require('path');

const CONFIG_FILENAME = 'ai-coach-config.json';

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  mode: 'fast',
  autoAnalyze: false,
  baseUrl: 'https://api.deepseek.com',
  customModel: '',
  apiKey: ''
});

function normalizeMode(mode) {
  return mode === 'reasoning' ? 'reasoning' : 'fast';
}

function normalizeBaseUrl(baseUrl) {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  const cleaned = raw.replace(/\/+$/, '');
  return cleaned || DEFAULT_CONFIG.baseUrl;
}

function resolveModel(config = {}) {
  const custom = typeof config.customModel === 'string' ? config.customModel.trim() : '';
  if (custom) return custom;
  return normalizeMode(config.mode) === 'reasoning' ? 'deepseek-reasoner' : 'deepseek-chat';
}

function isReasonerModel(model) {
  const name = String(model || '').trim().toLowerCase();
  return name === 'deepseek-reasoner' || name.includes('reasoner');
}

function maskApiKey(apiKey) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) return '';
  if (key.length <= 4) return '****';
  if (key.length <= 8) {
    return `${key.slice(0, 2)}****${key.slice(-2)}`;
  }
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

function sanitizeSecret(text, secret) {
  const msg = String(text || '');
  if (!secret) return msg;
  return msg.split(secret).join('***');
}

function formatValue(val) {
  if (val === undefined || val === null || val === '') return '无';
  if (Array.isArray(val)) {
    if (val.length === 0) return '无';
    return val.map((item) => (typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ');
  }
  if (typeof val === 'object') {
    return JSON.stringify(val);
  }
  return String(val);
}

function formatStrategySection(title, data) {
  if (!data) return `${title}：\n- 暂无`;
  if (typeof data === 'string') return `${title}：\n- ${data}`;
  if (typeof data !== 'object') return `${title}：\n- ${String(data)}`;

  const lines = [`${title}：`];
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined || val === null || val === '') continue;
    lines.push(`- ${key}: ${formatValue(val)}`);
  }
  return lines.length > 1 ? lines.join('\n') : `${title}：\n- 暂无`;
}

function buildPrompts(spotPayload = {}) {
  const systemPrompt = [
    '你是 HoldLab 德州扑克综合 AI 教练，精通现代 GTO 理论与《读懂本土牌桌》实战策略。',
    '请结合牌桌实时局面、GTO 基准建议以及《读懂本土牌桌》本土实战建议，给出简洁、可落地的中文决策指导。',
    '你必须严格输出一个 JSON 对象，不要包含多余的寒暄，字段如下：',
    '{',
    '  "recommendedAction": "明确的一句话推荐动作（例如：加注到 80（再投入 60））",',
    '  "consensus": "GTO 与本土策略的一致性或分歧总结",',
    '  "gtoVsLocal": "对比 GTO 基准与《读懂本土牌桌》规则的具体差异与融合理由",',
    '  "rationale": "结合筹码深度、SPR、赔率、听牌及对手倾向的简洁实战解析"',
    '}'
  ].join('\n');

  const spot = spotPayload.spot && typeof spotPayload.spot === 'object' ? spotPayload.spot : spotPayload;
  const gto = spotPayload.gto || spotPayload.gtoAdvice || spotPayload.gtoStrategy || spotPayload.strategy || null;
  const local = spotPayload.local || spotPayload.localStrategy || spotPayload.localAdvice || spotPayload.practicalStrategy || null;

  const spotFields = [
    ['轮次/阶段', spot.street || spot.phase],
    ['位置', spot.position || spot.seatLabel],
    ['当前底池', spot.pot],
    ['有效筹码', spot.effectiveStack ?? spot.stack],
    ['SPR', spot.spr],
    ['公共牌', spot.board],
    ['手牌', spot.holeCards || spot.holes],
    ['合法动作', spot.legalActions],
    ['底池赔率', spot.potOdds],
    ['成牌概率/目标', spot.targets || spot.madeHands || spot.handStrength],
    ['听牌', spot.draws],
    ['对手画像与统计', spot.opponents || spot.opponentStats || spot.villain]
  ];

  const spotLines = ['【牌桌实时局面】'];
  for (const [label, value] of spotFields) {
    spotLines.push(`- ${label}: ${formatValue(value)}`);
  }

  const sections = [
    spotLines.join('\n'),
    formatStrategySection('【GTO 基准建议】', gto),
    formatStrategySection('【本土实战策略】', local)
  ];

  if (spotPayload.notes) {
    sections.push(`【补充说明】\n- ${formatValue(spotPayload.notes)}`);
  }

  return {
    systemPrompt,
    userPrompt: sections.join('\n\n')
  };
}

function tryParseJson(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {
    // continue to fenced / substring extraction
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      const fenced = JSON.parse(fenceMatch[1].trim());
      if (fenced && typeof fenced === 'object' && !Array.isArray(fenced)) return fenced;
    } catch {
      // continue to brace extraction
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced;
    } catch {
      // fallback to plain text
    }
  }

  return null;
}

function parseAnalysisResponse(content) {
  const rawText = typeof content === 'string' ? content.trim() : '';
  const parsed = tryParseJson(rawText);

  if (parsed) {
    const recommendedAction = String(parsed.recommendedAction || parsed.action || '').trim() || '请参考综合建议';
    const consensus = String(parsed.consensus || '').trim() || '已综合 GTO 与本土策略';
    const gtoVsLocal = String(parsed.gtoVsLocal || '').trim() || '请结合当前桌面动态权衡 GTO 与本土打法。';
    const rationale = String(parsed.rationale || parsed.reason || '').trim() || rawText;
    return {
      recommendedAction,
      consensus,
      gtoVsLocal,
      rationale
    };
  }

  const firstLine = rawText.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '请参考详细分析';
  return {
    recommendedAction: firstLine.length > 60 ? `${firstLine.slice(0, 60)}...` : firstLine,
    consensus: '模型返回非标准 JSON，已自动降级为文本解析',
    gtoVsLocal: '请查看下方综合推理说明。',
    rationale: rawText || '模型未返回有效文本内容。'
  };
}

class DeepSeekService {
  constructor(options = {}) {
    if (!options.userDataDir || typeof options.userDataDir !== 'string') {
      throw new Error('DeepSeekService requires a valid userDataDir');
    }
    this.userDataDir = options.userDataDir;
    this.configPath = path.join(this.userDataDir, CONFIG_FILENAME);
    this.safeStorage = options.safeStorage || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this._config = this._loadFromDisk();
  }

  _canEncrypt() {
    try {
      return Boolean(
        this.safeStorage &&
        typeof this.safeStorage.isEncryptionAvailable === 'function' &&
        this.safeStorage.isEncryptionAvailable() &&
        typeof this.safeStorage.encryptString === 'function' &&
        typeof this.safeStorage.decryptString === 'function'
      );
    } catch {
      return false;
    }
  }

  _loadFromDisk() {
    const base = { ...DEFAULT_CONFIG };
    try {
      if (!fs.existsSync(this.configPath)) return base;
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (!raw || typeof raw !== 'object') return base;

      base.enabled = Boolean(raw.enabled);
      base.mode = normalizeMode(raw.mode);
      base.autoAnalyze = Boolean(raw.autoAnalyze);
      base.baseUrl = normalizeBaseUrl(raw.baseUrl);
      base.customModel = typeof raw.customModel === 'string' ? raw.customModel.trim() : '';

      if (typeof raw.apiKeyEncrypted === 'string' && raw.apiKeyEncrypted && this._canEncrypt()) {
        try {
          base.apiKey = this.safeStorage.decryptString(Buffer.from(raw.apiKeyEncrypted, 'base64'));
        } catch {
          base.apiKey = '';
        }
      } else if (typeof raw.apiKeyPlain === 'string' && raw.apiKeyPlain) {
        base.apiKey = raw.apiKeyPlain;
      }
    } catch {
      return { ...DEFAULT_CONFIG };
    }
    return base;
  }

  _persistToDisk(config) {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const payload = {
      enabled: Boolean(config.enabled),
      mode: normalizeMode(config.mode),
      autoAnalyze: Boolean(config.autoAnalyze),
      baseUrl: normalizeBaseUrl(config.baseUrl),
      customModel: typeof config.customModel === 'string' ? config.customModel.trim() : ''
    };

    const key = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    if (key) {
      if (this._canEncrypt()) {
        payload.apiKeyEncrypted = this.safeStorage.encryptString(key).toString('base64');
      } else {
        payload.apiKeyPlain = key;
      }
    }

    fs.writeFileSync(this.configPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  getPublicConfig() {
    const cfg = this._config;
    const key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
    return {
      enabled: Boolean(cfg.enabled),
      mode: normalizeMode(cfg.mode),
      autoAnalyze: Boolean(cfg.autoAnalyze),
      baseUrl: normalizeBaseUrl(cfg.baseUrl),
      customModel: typeof cfg.customModel === 'string' ? cfg.customModel : '',
      hasApiKey: Boolean(key),
      apiKeyMasked: maskApiKey(key),
      resolvedModel: resolveModel(cfg)
    };
  }

  saveConfig(patch = {}) {
    const next = { ...this._config };

    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.mode !== undefined) next.mode = normalizeMode(patch.mode);
    if (patch.autoAnalyze !== undefined) next.autoAnalyze = Boolean(patch.autoAnalyze);
    if (patch.baseUrl !== undefined) next.baseUrl = normalizeBaseUrl(patch.baseUrl);
    if (patch.customModel !== undefined) {
      next.customModel = typeof patch.customModel === 'string' ? patch.customModel.trim() : '';
    }

    if (patch.clearApiKey === true) {
      next.apiKey = '';
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
      next.apiKey = patch.apiKey.trim();
    }

    this._config = next;
    this._persistToDisk(next);
    return this.getPublicConfig();
  }

  async analyzeSpot(spotPayload = {}, overrides = {}) {
    const effective = {
      ...this._config,
      ...(overrides && typeof overrides === 'object' ? overrides : {})
    };
    effective.mode = normalizeMode(effective.mode);
    effective.baseUrl = normalizeBaseUrl(effective.baseUrl);
    const apiKey = typeof effective.apiKey === 'string' ? effective.apiKey.trim() : '';

    if (!effective.enabled || !apiKey) {
      return {
        ok: false,
        code: 'NOT_CONFIGURED',
        error: '请先在 AI 设置中开启开关并填入 DeepSeek API Key。'
      };
    }

    if (typeof this.fetchImpl !== 'function') {
      return {
        ok: false,
        code: 'FETCH_UNAVAILABLE',
        error: '当前运行环境不支持网络请求（缺少 fetch 实现）。'
      };
    }

    const model = resolveModel(effective);
    const { systemPrompt, userPrompt } = buildPrompts(spotPayload);
    const timeoutMs = Number.isFinite(Number(overrides?.timeoutMs)) && Number(overrides.timeoutMs) > 0
      ? Number(overrides.timeoutMs)
      : (effective.mode === 'reasoning' ? 60000 : 25000);

    const requestBody = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
    if (!isReasonerModel(model)) {
      requestBody.temperature = 0.2;
    }

    const url = `${effective.baseUrl}/chat/completions`;

    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      const name = err && err.name ? String(err.name) : '';
      const message = sanitizeSecret(err && err.message ? err.message : '', apiKey);
      if (name === 'TimeoutError' || name === 'AbortError' || /timeout|aborted/i.test(message)) {
        return {
          ok: false,
          code: 'TIMEOUT',
          error: 'DeepSeek 分析请求超时，请稍后重试或切换到极速模式。'
        };
      }
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        error: '无法连接 DeepSeek 服务，请检查网络或 Base URL 设置。'
      };
    }

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) {
        return {
          ok: false,
          code: 'AUTH_ERROR',
          status,
          error: 'DeepSeek API Key 无效或无权限（认证失败），请检查设置。'
        };
      }
      if (status === 429) {
        return {
          ok: false,
          code: 'RATE_LIMIT',
          status,
          error: 'DeepSeek 请求过于频繁或额度不足（HTTP 429），请稍后再试。'
        };
      }
      if (status >= 500) {
        return {
          ok: false,
          code: 'SERVER_ERROR',
          status,
          error: `DeepSeek 服务暂时不可用（HTTP ${status}），请稍后重试。`
        };
      }
      return {
        ok: false,
        code: 'HTTP_ERROR',
        status,
        error: `DeepSeek 请求失败（HTTP ${status}）。`
      };
    }

    let data;
    try {
      data = await response.json();
    } catch {
      return {
        ok: false,
        code: 'INVALID_RESPONSE',
        error: 'DeepSeek 返回了无法解析的响应格式。'
      };
    }

    const message = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message
      : {};
    const content = typeof message.content === 'string' ? message.content : '';
    const reasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
    const analysis = parseAnalysisResponse(content);

    return {
      ok: true,
      model,
      mode: effective.mode,
      result: {
        ...analysis,
        reasoningContent: reasoningContent || undefined
      },
      analysis,
      reasoningContent: reasoningContent || undefined,
      usage: data && data.usage ? data.usage : undefined,
      rawText: content
    };
  }

  async testConnection(overrides = {}) {
    const o = overrides && typeof overrides === 'object' ? overrides : {};
    const effective = {
      ...this._config,
      ...o
    };
    if (o.clearApiKey === true && !(typeof o.apiKey === 'string' && o.apiKey.trim())) {
      effective.apiKey = '';
    } else if (typeof o.apiKey !== 'string' || !o.apiKey.trim()) {
      effective.apiKey = this._config.apiKey || '';
    }
    effective.mode = normalizeMode(effective.mode);
    effective.baseUrl = normalizeBaseUrl(effective.baseUrl);
    const apiKey = typeof effective.apiKey === 'string' ? effective.apiKey.trim() : '';

    if (!apiKey) {
      return {
        ok: false,
        code: 'NO_API_KEY',
        error: '请先填入 DeepSeek API Key 再测试连接。'
      };
    }

    if (typeof this.fetchImpl !== 'function') {
      return {
        ok: false,
        code: 'FETCH_UNAVAILABLE',
        error: '当前运行环境不支持网络请求。'
      };
    }

    const model = resolveModel(effective);
    const url = `${effective.baseUrl}/chat/completions`;
    const body = {
      model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 8
    };
    if (!isReasonerModel(model)) body.temperature = 0;

    const started = Date.now();
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
      });
    } catch (err) {
      const name = err && err.name ? String(err.name) : '';
      const message = sanitizeSecret(err && err.message ? err.message : '', apiKey);
      if (name === 'TimeoutError' || name === 'AbortError' || /timeout|aborted/i.test(message)) {
        return {
          ok: false,
          code: 'TIMEOUT',
          error: '连接超时，请检查网络或 Base URL 设置。'
        };
      }
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        error: '无法连接 DeepSeek 服务，请检查网络或 Base URL。'
      };
    }

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) {
        return { ok: false, code: 'AUTH_ERROR', status, error: 'API Key 无效或无权限（认证失败）。' };
      }
      if (status === 429) {
        return { ok: false, code: 'RATE_LIMIT', status, error: '请求过于频繁或额度不足（HTTP 429）。' };
      }
      if (status >= 500) {
        return { ok: false, code: 'SERVER_ERROR', status, error: `DeepSeek 服务暂不可用（HTTP ${status}）。` };
      }
      return { ok: false, code: 'HTTP_ERROR', status, error: `连接失败（HTTP ${status}）。` };
    }

    const latencyMs = Date.now() - started;
    return {
      ok: true,
      model,
      latencyMs,
      message: `连接成功（${model} · ${latencyMs}ms）`
    };
  }
}

module.exports = {
  DeepSeekService,
  DEFAULT_CONFIG,
  resolveModel,
  maskApiKey,
  buildPrompts,
  parseAnalysisResponse
};
