import http from 'node:http';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeClaimSemantics, buildDeepSeekMessages, enforcePatchSemanticGate, enforceSemanticGate, validateClaimPlan, validatePatchPlan } from './dist/compiler.mjs';
import { MAX_CLAIM_LENGTH } from './dist/worlds.mjs';

const baseDir = path.dirname(fileURLToPath(import.meta.url));
try {
  const envRaw = readFileSync(path.join(baseDir, '.env.local'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[k] === undefined) process.env[k] = v;
  }
} catch { /* .env.local is optional */ }

const root = path.join(baseDir, 'dist');
const port = Number(process.env.PORT || 4173);
const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
const deepseekBase = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const deepseekModel = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const upstreamTimeoutMs = Number(process.env.UPSTREAM_TIMEOUT_MS || 8000);
const maxConcurrent = Number(process.env.MAX_CONCURRENT || 5);
const dailyCompileLimit = Number(process.env.DAILY_COMPILE_LIMIT || 500);
const trustProxy = process.env.TRUST_PROXY === '1';

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const ipHits = new Map();
let activeUpstream = 0;
let quotaDay = new Date().toISOString().slice(0, 10);
let dailyHits = 0;

function clientIp(req) {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || 'local';
}

function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  const limit = 20;
  const list = (ipHits.get(ip) || []).filter(t => now - t < windowMs);
  if (list.length >= limit) {
    const retryAfter = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
    ipHits.set(ip, list);
    return { allowed: false, retryAfter };
  }
  list.push(now);
  ipHits.set(ip, list);
  return { allowed: true, retryAfter: 0 };
}

function checkDailyQuota() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== quotaDay) { quotaDay = today; dailyHits = 0; }
  if (dailyHits >= dailyCompileLimit) return false;
  dailyHits++;
  return true;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(obj));
}

export async function handleCompileRequest(req, res) {
  const ip = clientIp(req);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    sendJson(res, 429, { error: '请求过于频繁，请稍后再试' }, { 'Retry-After': String(rl.retryAfter) });
    return;
  }

  // Read and strictly validate request JSON first (even if AI key is absent -> 400 on malformed body!)
  let bodyText = '';
  try {
    const chunks = [];
    let size = 0;
    for await (const ch of req) {
      size += ch.length;
      if (size > 16_384) {
        res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Payload too large');
        return;
      }
      chunks.push(ch);
    }
    bodyText = Buffer.concat(chunks).toString('utf8');
  } catch {
    sendJson(res, 400, { error: '读取请求体失败' });
    return;
  }

  let parsedBody;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    sendJson(res, 400, { error: '请求体不是合法 JSON' });
    return;
  }

  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
    return;
  }

  const mode = parsedBody.mode === 'patch' ? 'patch' : 'claim';
  const text = typeof parsedBody.text === 'string' ? parsedBody.text.trim().slice(0, 1500) : '';
  const worldId = typeof parsedBody.worldId === 'string' ? parsedBody.worldId : 'involution';
  const currentParams = parsedBody.currentParams && typeof parsedBody.currentParams === 'object' ? parsedBody.currentParams : {};
  const confirmedProxy = Boolean(parsedBody.confirmedProxy);
  const confirmedDistill = Boolean(parsedBody.confirmedDistill);

  if (!text) {
    sendJson(res, 400, { error: '缺少非空文本字段 text' });
    return;
  }

  // Deterministic pre-gate BEFORE calling upstream API (saves tokens & daily quota on unmodeled/rejected inputs!)
  if (mode === 'claim') {
    const pre = analyzeClaimSemantics(text, null, { allowConfirmedProxy: confirmedProxy });
    const shouldPreGate = !pre.supported && (
      pre.hasUnmodeledCause
      || pre.requiresProxyConfirmation
      || pre.rejectedProxy
      || pre.isHardMacroOutOfDomain
      || pre.outcomeEvalKind === 'unknown_outcome'
      || pre.outcomeEvalKind === 'multi_outcome'
    );
    if (shouldPreGate) {
      const blocked = validateClaimPlan({
        supported: false,
        needsClarification: pre.needsClarification,
        requiresProxyConfirmation: pre.requiresProxyConfirmation,
        rejectedProxy: Boolean(pre.rejectedProxy),
        claim: text.slice(0, MAX_CLAIM_LENGTH),
        unsupportedReason: pre.unsupportedReason,
        analysis: pre,
        clarificationProxies: pre.clarificationProxies,
      });
      sendJson(res, 200, {
        source: 'semantic-pregate',
        semanticGateBlocked: true,
        upstreamSkipped: true,
        validated: {
          ...blocked,
          rejectedProxy: Boolean(pre.rejectedProxy),
          semanticGateBlocked: true,
          upstreamSkipped: true,
          engineSource: 'semantic-pregate',
        },
      });
      return;
    }
  }

  if (!deepseekKey) {
    sendJson(res, 200, { source: 'local', configured: false });
    return;
  }

  if (activeUpstream >= maxConcurrent) {
    sendJson(res, 503, { error: '编译队列繁忙，请稍后重试' }, { 'Retry-After': '2' });
    return;
  }

  if (!checkDailyQuota()) {
    sendJson(res, 503, { error: '今日公共编译配额已用尽，请改用离线编译器或自有密钥' });
    return;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('UPSTREAM_TIMEOUT')), upstreamTimeoutMs);
  const onClientClose = () => {
    if (!res.writableEnded) ac.abort(new Error('CLIENT_ABORTED'));
  };
  req.on('close', onClientClose);
  res.on('close', onClientClose);

  activeUpstream++;
  try {
    const messages = buildDeepSeekMessages({ mode, text, worldId, currentParams, confirmedProxy });

    const apiResp = await fetch(`${deepseekBase}/chat/completions`, {
      method: 'POST',
      signal: ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deepseekKey}` },
      body: JSON.stringify({
        model: deepseekModel,
        thinking: { type: 'disabled' },
        max_tokens: 600,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages,
      }),
    });

    if (!apiResp.ok) {
      sendJson(res, 502, { error: `上游模型服务异常 (${apiResp.status})`, source: 'upstream-error' });
      return;
    }

    const data = await apiResp.json();
    let rawPlan;
    try {
      const content = String(data.choices?.[0]?.message?.content || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      rawPlan = JSON.parse(content);
    } catch {
      sendJson(res, 502, { error: '上游返回内容不是合法 JSON', source: 'upstream-invalid-json' });
      return;
    }

    // Strict server-side Schema validation + Semantic Gate: NEVER forward unvalidated or unmodeled upstream plans!
    const validated = mode === 'patch'
      ? validatePatchPlan(rawPlan, worldId, currentParams)
      : validateClaimPlan(rawPlan);

    if (!validated.ok) {
      sendJson(res, 502, {
        error: '上游模型输出未通过安全 Schema 校验',
        validationErrors: validated.errors,
        source: 'upstream-schema-rejected',
      });
      return;
    }

    const gated = mode === 'claim'
      ? enforceSemanticGate(text, { ...validated, engineSource: deepseekModel }, { allowConfirmedProxy: confirmedProxy, allowConfirmedDistill: confirmedDistill })
      : enforcePatchSemanticGate(text, { ...validated, engineSource: deepseekModel }, worldId, currentParams);

    if (!gated.ok) {
      const errPayload = {
        error: '上游模型计划未通过已确认代理合约或语义一致性校验',
        validationErrors: gated.errors,
        source: 'upstream-semantic-rejected',
      };
      if (gated.conflictKind) {
        errPayload.conflictKind = gated.conflictKind;
        errPayload.worldId = gated.worldId;
        errPayload.upstreamPredicate = gated.upstreamPredicate;
        errPayload.localPredicate = gated.localPredicate;
      }
      sendJson(res, 502, errPayload);
      return;
    }

    sendJson(res, 200, {
      source: 'deepseek',
      model: deepseekModel,
      plan: gated.semanticGateBlocked ? { ...gated.claimSpec, claim: gated.claimSpec.claimText } : rawPlan,
      validated: gated,
      semanticGateBlocked: Boolean(gated.semanticGateBlocked),
      requiresDistillConfirmation: Boolean(gated.requiresDistillConfirmation),
    });
  } catch (err) {
    if (ac.signal.reason?.message === 'CLIENT_ABORTED') return;
    if (ac.signal.reason?.message === 'UPSTREAM_TIMEOUT' || err?.name === 'AbortError') {
      sendJson(res, 504, { error: `上游模型响应超时（>${upstreamTimeoutMs}ms）`, source: 'upstream-timeout' });
      return;
    }
    sendJson(res, 502, { error: '上游模型请求失败', source: 'upstream-network-error' });
  } finally {
    activeUpstream = Math.max(0, activeUpstream - 1);
    clearTimeout(timer);
    req.off('close', onClientClose);
    res.off('close', onClientClose);
  }
}

export function createServerHandler() {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          aiConfigured: Boolean(deepseekKey),
          model: deepseekKey ? deepseekModel : 'local-compiler',
          timeoutMs: upstreamTimeoutMs,
          maxConcurrent,
          dailyLimit: dailyCompileLimit,
        });
        return;
      }
      if (url.pathname === '/api/compile' && req.method === 'POST') {
        await handleCompileRequest(req, res);
        return;
      }
      const pathname = decodeURIComponent(url.pathname);
      const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
      const relative = path.relative(root, file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      const body = await fs.readFile(file);
      res.writeHead(200, {
        'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('页面不存在');
    }
  };
}

// Start standalone HTTP server when executed directly
const listenHost = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http.createServer(createServerHandler()).listen(port, listenHost, () => {
    console.log(`如果实验室 Local: http://${listenHost === '0.0.0.0' ? '127.0.0.1' : listenHost}:${port}  [Host: ${listenHost}] [AI: ${deepseekKey ? deepseekModel : '离线规则编译器（配置 DEEPSEEK_API_KEY 可升级）'}]`);
  });
}
