import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { compileWithAdapter } from '../dist/compiler.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('P0-3: server enforces DeepSeek thinking=disabled, strict schema, timeout, abort propagation, HTTP codes & Retry-After', async () => {
  let mode = 'invalid-plan';
  const requests = [];
  let upstreamAborted = false;

  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    if (mode === 'hang') {
      req.on('close', () => { upstreamAborted = true; });
      res.on('close', () => { upstreamAborted = true; });
      return;
    }
    if (mode === 'error') {
      res.writeHead(503);
      res.end('mock failure');
      return;
    }
    if (mode === 'valid-patch') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        choices: [{ message: { content: '```json\n' + JSON.stringify({ worldId: 'wealth', paramPatch: { taxRate: 10 }, patchSummary: '税率改10%' }) + '\n```' } }],
      }));
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ worldId: 'not-a-world', supported: true, params: { taxRate: 'invalid', totalWealth: 900 } }) } }],
    }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DEEPSEEK_API_KEY: 'test-fake-key',
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
      UPSTREAM_TIMEOUT_MS: '1200',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const base = `http://127.0.0.1:${port}`;
  const call = body => fetch(`${base}/api/compile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  try {
    await once(proc.stdout, 'data');

    // 1. Invalid upstream plan MUST return 502, NOT 200!
    const longZhihu = '知乎长段落测试：' + '只要大家都不加班内卷就会自动消失，但绩效考核倾斜仍会迫使个体抢跑。'.repeat(28);
    let r = await call({ mode: 'claim', text: longZhihu, worldId: 'wealth' });
    assert.equal(r.status, 502);
    const badJson = await r.json();
    assert.equal(badJson.source, 'upstream-schema-rejected');

    // Verify DeepSeek request explicitly disables thinking, caps max_tokens, uses unified prompt with metric bounds, and preserves >900-char Zhihu input!
    assert.deepEqual(requests[0].thinking, { type: 'disabled' });
    assert.equal(requests[0].max_tokens, 600);
    assert.ok(requests[0].messages[0].content.includes('polarization[0..1]'));
    assert.ok(requests[0].messages[1].content.length > 900);

    // 2. Valid upstream patch returns 200 and preserves untouched seed!
    mode = 'valid-patch';
    r = await call({ mode: 'patch', text: '征税10%', worldId: 'wealth', currentParams: { stakeRate: 40, taxRate: 0, floor: 3, bias: 0, seed: 88 } });
    assert.equal(r.status, 200);
    const okPatch = await r.json();
    assert.equal(okPatch.validated.params.taxRate, 10);
    assert.equal(okPatch.validated.params.seed, 88);
    assert.equal(okPatch.validated.params.stakeRate, 40);

    // 3. Oversize > 16KB -> 413
    r = await call('x'.repeat(16385));
    assert.equal(r.status, 413);

    // 4. Malformed JSON -> 400 (NOT 200!)
    r = await call('not json');
    assert.equal(r.status, 400);

    // 5. Upstream 503 -> 502 (NOT 200!)
    mode = 'error';
    r = await call({ mode: 'claim', text: '测试上游故障' });
    assert.equal(r.status, 502);

    // 6. Upstream hang -> server enforces 1200ms timeout (504)
    mode = 'hang';
    const t0 = Date.now();
    r = await call({ mode: 'claim', text: '测试服务端超时' });
    assert.equal(r.status, 504);
    assert.ok(Date.now() - t0 < 3500);

    // 7. Client abort propagates immediately to upstream!
    upstreamAborted = false;
    const clientAc = new AbortController();
    const pending = fetch(`${base}/api/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'claim', text: '测试断连取消' }),
      signal: clientAc.signal,
    }).catch(() => null);
    await sleep(150);
    clientAc.abort();
    await pending;
    await sleep(250);
    assert.equal(upstreamAborted, true, 'Upstream request must abort when client disconnects');

    // 8. Rate limit -> 21st request returns 429 WITH Retry-After header
    mode = 'valid-patch';
    let got429 = false, retryAfter = null;
    for (let i = 0; i < 20; i++) {
      const rr = await call({ mode: 'patch', text: '限流测试', worldId: 'wealth', currentParams: {} });
      if (rr.status === 429) {
        got429 = true;
        retryAfter = rr.headers.get('retry-after');
        break;
      }
      await rr.text();
    }
    assert.equal(got429, true);
    assert.ok(Number(retryAfter) >= 1);

    // 9. Path traversal rejected
    for (const p of ['/server.mjs', '/%2e%2e%5cserver.mjs', '/..%5cserver.mjs']) {
      const rr = await fetch(`${base}${p}`);
      assert.ok(rr.status === 403 || rr.status === 404);
    }
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test('P1-3: delayed async compileWithAdapter aborts cleanly on superseding world switch and never leaks stale state', async () => {
  let upstreamAborted = false;
  const slowServer = http.createServer((req, res) => {
    req.on('close', () => { upstreamAborted = true; });
    res.on('close', () => { upstreamAborted = true; });
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          source: 'deepseek',
          model: 'mock-slow',
          plan: { worldId: 'wealth', paramPatch: { taxRate: 18 }, patchSummary: '延迟补丁' },
        }));
      }
    }, 450);
  });
  slowServer.listen(0, '127.0.0.1');
  await once(slowServer, 'listening');
  const endpoint = `http://127.0.0.1:${slowServer.address().port}/api/compile`;

  try {
    const ac = new AbortController();
    const pending = compileWithAdapter({
      mode: 'patch',
      text: '征税 18%',
      worldId: 'wealth',
      currentParams: { stakeRate: 25, taxRate: 0, floor: 0, bias: 0, seed: 19 },
      compileEndpoint: endpoint,
      signal: ac.signal,
    });
    await sleep(60);
    ac.abort(new Error('world-switched'));
    await assert.rejects(pending, err => err?.name === 'AbortError' || String(err?.message).includes('world-switched'));
    await sleep(120);
    assert.equal(upstreamAborted, true);
  } finally {
    slowServer.closeAllConnections();
    slowServer.close();
  }
});

test('v2.1 server /api/compile enforces dual-path semantic gate & proxy confirmation on DeepSeek upstream', async () => {
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const msg = JSON.stringify(JSON.parse(body).messages);
    let plan;
    if (msg.includes('音乐')) {
      plan = { supported: true, worldId: 'queue', claim: '食堂排队时播放音乐会让顾客觉得饭更好吃。', predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '36人无人变慢' }, params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 } };
    } else if (msg.includes('工资')) {
      plan = { supported: true, worldId: 'involution', claim: '只要增加工资，大家就不会内卷。', predicate: { metric: 'grinderDelta', op: '<', threshold: 0, label: '加班减少' }, params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 } };
    } else {
      plan = { supported: true, worldId: 'echo', claim: '算法推荐越精准，大家越容易陷入信息茧房。', predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: '极化差>=0.05' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 } };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DEEPSEEK_API_KEY: 'test-fake-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = `http://127.0.0.1:${port}/api/compile`;

  try {
    await once(proc.stdout, 'data');

    const musicRes = await compileWithAdapter({ mode: 'claim', text: '食堂排队时播放音乐会让顾客觉得饭更好吃。', compileEndpoint: endpoint });
    assert.equal(musicRes.supported, false);
    assert.equal(musicRes.needsClarification, true);
    assert.equal(musicRes.semanticGateBlocked, true);

    const wageRes = await compileWithAdapter({ mode: 'claim', text: '只要增加工资，大家就不会内卷。', compileEndpoint: endpoint });
    assert.equal(wageRes.supported, false);
    assert.equal(wageRes.needsClarification, true);
    assert.equal(wageRes.semanticGateBlocked, true);

    const algoUnconfirmed = await compileWithAdapter({ mode: 'claim', text: '算法推荐越精准，大家越容易陷入信息茧房。', compileEndpoint: endpoint });
    assert.equal(algoUnconfirmed.supported, false);
    assert.equal(algoUnconfirmed.requiresProxyConfirmation, true);

    const algoConfirmed = await compileWithAdapter({ mode: 'claim', text: '算法推荐越精准，大家越容易陷入信息茧房。', compileEndpoint: endpoint, allowConfirmedProxy: true });
    assert.equal(algoConfirmed.supported, true);
    assert.equal(algoConfirmed.claimSpec.isProxy, true);
    assert.ok(algoConfirmed.claimSpec.proxyAssumption.includes('同质'));
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test('v2.2 server /api/compile rejects carbon-emission outcome & returns HTTP 502 on any proxy contract breach', async () => {
  let proxyMode = 'threshold';
  const algoClaim = '算法推荐越精准，大家越容易陷入信息茧房。';

  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const msg = JSON.stringify(JSON.parse(body).messages);
    let plan;
    if (msg.includes('碳排放')) {
      plan = {
        supported: true,
        worldId: 'queue',
        claim: '小单优先排队会让食堂的碳排放下降。',
        predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '36人无人变慢' },
        params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
      };
    } else if (proxyMode === 'threshold') {
      plan = {
        supported: true,
        worldId: 'echo',
        claim: algoClaim,
        predicate: { kind: 'threshold', metric: 'polarization', op: '<', threshold: 0.44, label: '单次极化<0.44' },
        params: { homophily: 80, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
        premises: { locked: { bridgeRate: 0 }, summary: 'test' },
      };
    } else if (proxyMode === 'wrong-range') {
      plan = {
        supported: true,
        worldId: 'echo',
        claim: algoClaim,
        predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 20, highValue: 80, op: '>=', threshold: 0.05, label: 'x' },
        params: { homophily: 80, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
        premises: { locked: { bridgeRate: 0 }, summary: 'test' },
      };
    } else if (proxyMode === 'wrong-fixed') {
      plan = {
        supported: true,
        worldId: 'echo',
        claim: algoClaim,
        predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: 'x' },
        params: { homophily: 85, outrage: 65, bridgeRate: 20, unfollowProb: 45, seed: 37 },
        premises: { locked: { bridgeRate: 0 }, summary: 'test' },
      };
    } else {
      plan = {
        supported: true,
        worldId: 'echo',
        claim: algoClaim,
        predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: '同质过滤25%vs85%极化差>=0.05' },
        params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
        premises: { locked: { bridgeRate: 0 }, summary: 'test' },
      };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DEEPSEEK_API_KEY: 'test-fake-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = `http://127.0.0.1:${port}/api/compile`;

  try {
    await once(proc.stdout, 'data');

    const carbonRes = await compileWithAdapter({
      mode: 'claim',
      text: '小单优先排队会让食堂的碳排放下降。',
      worldId: 'queue',
      compileEndpoint: endpoint,
    });
    assert.equal(carbonRes.supported, false);
    assert.equal(carbonRes.needsClarification, true);
    assert.equal(carbonRes.semanticGateBlocked, true);

    for (const badMode of ['threshold', 'wrong-range', 'wrong-fixed']) {
      proxyMode = badMode;
      const rawResp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'claim',
          text: algoClaim,
          worldId: 'echo',
          currentParams: { homophily: 80, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
          confirmedProxy: true,
        }),
      });
      assert.equal(rawResp.status, 502, `Expected HTTP 502 on server for ${badMode}`);
      const rawErr = await rawResp.json();
      assert.equal(rawErr.source, 'upstream-semantic-rejected');

      const strictRes = await compileWithAdapter({
        mode: 'claim',
        text: algoClaim,
        worldId: 'echo',
        compileEndpoint: endpoint,
        allowConfirmedProxy: true,
        strictRemote: true,
      });
      assert.equal(strictRes.ok, false);
      assert.equal(strictRes.semanticContractRejected, true);
      assert.equal(strictRes.engineSource, 'upstream-semantic-rejected');

      const safeRes = await compileWithAdapter({
        mode: 'claim',
        text: algoClaim,
        worldId: 'echo',
        compileEndpoint: endpoint,
        allowConfirmedProxy: true,
        strictRemote: false,
      });
      assert.equal(safeRes.upstreamContractRejected, true);
      assert.equal(safeRes.supported, true);
      assert.equal(safeRes.claimSpec.predicate.kind, 'comparative');
      assert.equal(safeRes.claimSpec.predicate.controlKey, 'homophily');
    }

    proxyMode = 'valid';
    const okRes = await compileWithAdapter({
      mode: 'claim',
      text: algoClaim,
      worldId: 'echo',
      compileEndpoint: endpoint,
      allowConfirmedProxy: true,
      strictRemote: true,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.engineSource, 'deepseek-flash');
    assert.equal(okRes.claimSpec.isProxy, true);
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test('v2.3 server /api/compile distills 300+ char Zhihu discussion while still blocking non-causal short text', async () => {
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const msg = JSON.stringify(JSON.parse(body).messages);
    const plan = msg.includes('互相影响')
      ? {
          supported: true,
          worldId: 'queue',
          claim: '实行小单优先排队后没有人变慢。',
          predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '无人变慢' },
          params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
        }
      : {
          supported: true,
          worldId: 'involution',
          claim: '只要绩效按加班工时加分且没有准点保护，大家就会被迫内卷加班。',
          predicate: { metric: 'grinderDelta', op: '>', threshold: 0, label: '20 周后加班人数比开局增加' },
          params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 },
          premises: { locked: { onTimeSubsidy: 0 }, summary: '无准点保护补贴' },
        };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DEEPSEEK_API_KEY: 'test-fake-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = `http://127.0.0.1:${port}/api/compile`;

  try {
    await once(proc.stdout, 'data');

    const longPost = '在很多互联网部门里，其实绝大多数员工一开始都不想天天熬夜加班，大家更希望能按时完成本职任务准点下班休息。然而真实考核的时候，主管很难客观比较隐性工作成果，往往只能把谁留到最晚当成显性的敬业度证明。久而久之，哪怕团队里最初只有少数几名卷王靠拖延下班博取绩效加分，周围原本不想内耗的人也会担心吃亏而不得不跟着延后离开工位。这样一轮轮相互模仿扩散下去，只要不给准点下班设置保护补贴并降低熬夜绩效权重，整个办公室很快就会滑向全员加班的内卷状态。'.repeat(2);

    const pendingDistill = await compileWithAdapter({
      mode: 'claim',
      text: longPost,
      worldId: 'involution',
      compileEndpoint: endpoint,
    });
    assert.equal(pendingDistill.ok, true);
    assert.equal(pendingDistill.supported, false);
    assert.equal(pendingDistill.requiresDistillConfirmation, true);

    const okDistill = await compileWithAdapter({
      mode: 'claim',
      text: longPost,
      worldId: 'involution',
      compileEndpoint: endpoint,
      allowConfirmedDistill: true,
    });
    assert.equal(okDistill.ok, true);
    assert.equal(okDistill.supported, true);
    assert.equal(okDistill.claimSpec.claimText, '只要绩效按加班工时加分且没有准点保护，大家就会被迫内卷加班。');
    assert.equal(okDistill.claimSpec.provenance.excerpt, longPost.slice(0, 600));

    const blockedFlat = await compileWithAdapter({
      mode: 'claim',
      text: '在食堂排队时，大单和小单互相影响。',
      worldId: 'queue',
      compileEndpoint: endpoint,
    });
    assert.equal(blockedFlat.supported, false);
    assert.equal(blockedFlat.semanticGateBlocked, true);
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test('v2.5 server /api/compile blocks cross-world swap & tampered threshold with HTTP 502 while skipping upstream on pre-gate', async () => {
  let upstreamHits = 0;
  let serverTestMode = 'cross-world';
  const algoClaim = '算法推荐越精准，大家越容易陷入信息茧房。';

  const upstream = http.createServer(async (req, res) => {
    upstreamHits++;
    let body = '';
    for await (const c of req) body += c;
    let plan;
    if (serverTestMode === 'cross-world') {
      plan = {
        supported: true,
        worldId: 'queue',
        claim: '实行小单优先排队后没有人变慢。',
        predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '无人变慢' },
        params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
      };
    } else {
      plan = {
        supported: true,
        worldId: 'echo',
        claim: algoClaim,
        predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.95, label: '极化差>=0.95' },
        params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
        premises: { locked: { bridgeRate: 0 }, summary: 'test' },
      };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DEEPSEEK_API_KEY: 'test-fake-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = `http://127.0.0.1:${port}/api/compile`;

  try {
    await once(proc.stdout, 'data');

    // 1. Server pre-gate short-circuits deterministic rejects WITHOUT spending upstream calls!
    const directServerPreGate = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'claim', text: '小单优先排队会让食堂的碳排放下降。', worldId: 'queue' }),
    });
    assert.equal(directServerPreGate.status, 200);
    const preBody = await directServerPreGate.json();
    assert.equal(preBody.source, 'semantic-pregate');
    assert.equal(preBody.upstreamSkipped, true);
    assert.equal(upstreamHits, 0);

    // 2. Clear involution claim -> upstream swaps to queue -> server MUST reject with HTTP 502!
    serverTestMode = 'cross-world';
    const swapResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'claim', text: '给准点下班发 4 分补贴，内卷会消退', worldId: 'involution' }),
    });
    assert.equal(swapResp.status, 502);
    const swapJson = await swapResp.json();
    assert.equal(swapJson.source, 'upstream-semantic-rejected');

    // 3. Confirmed proxy -> upstream tampers threshold to +0.95 -> server MUST reject with HTTP 502!
    serverTestMode = 'bad-threshold';
    const threshResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'claim', text: algoClaim, worldId: 'echo', confirmedProxy: true }),
    });
    assert.equal(threshResp.status, 502);
    const threshJson = await threshResp.json();
    assert.equal(threshJson.source, 'upstream-semantic-rejected');
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test('v2.6 server /api/compile blocks misbound patch with HTTP 502, blocks 回头再来 at pre-gate, and surfaces predicate-conflict confirmation', async () => {
  let upstreamHits = 0;
  let srvMode = 'misbound-patch';

  const upstream = http.createServer(async (req, res) => {
    upstreamHits++;
    let body = '';
    for await (const c of req) body += c;
    let plan;
    if (srvMode === 'misbound-patch') {
      plan = { worldId: 'echo', paramPatch: { homophily: 85, unfollowProb: 70 }, patchSummary: '错绑同质过滤' };
    } else if (srvMode === 'less-op') {
      plan = {
        supported: true,
        worldId: 'involution',
        claim: '只要给准点下班发六分补贴，内卷就不会再加剧。',
        predicate: { kind: 'threshold', metric: 'grinderDelta', op: '<', threshold: 0, label: '20 周后严格少于开局' },
        params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 6 },
      };
    } else {
      plan = {
        supported: true,
        worldId: 'queue',
        claim: '小单优先会有顾客等更久。',
        predicate: { kind: 'threshold', metric: 'worseCount', op: '>', threshold: 0, label: '有人变慢' },
        params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
      };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));

  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DEEPSEEK_API_KEY: 'test-fake-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${upstream.address().port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endpoint = `http://127.0.0.1:${port}/api/compile`;

  try {
    await once(proc.stdout, 'data');

    // 1. Revisit ("有没有回头再来") MUST short-circuit on server pre-gate (0 upstream hits)
    srvMode = 'revisit';
    const revResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'claim',
        text: '午高峰先做小订单，虽然后面的小单更快，但大单顾客被晾着以后有没有回头再来吃呢？',
        worldId: 'queue',
      }),
    });
    assert.equal(revResp.status, 200);
    const revJson = await revResp.json();
    assert.equal(revJson.source, 'semantic-pregate');
    assert.equal(revJson.upstreamSkipped, true);
    assert.equal(upstreamHits, 0);

    // 2. Misbound patch (outrage 85% -> homophily 85%) MUST return HTTP 502 from server!
    srvMode = 'misbound-patch';
    const patchResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'patch',
        text: '把对立排斥拉到 85%，取关率提到 70%',
        worldId: 'echo',
        currentParams: { homophily: 35, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
      }),
    });
    assert.equal(patchResp.status, 502);
    const patchJson = await patchResp.json();
    assert.equal(patchJson.source, 'upstream-semantic-rejected');

    // 3. Op mismatch ("不会再加剧" <= 0 vs upstream < 0) MUST return HTTP 502 AND prompt user confirmation in browser adapter!
    srvMode = 'less-op';
    const nonIncClaim = '只要给准点下班发六分补贴，内卷就不会再加剧。';
    const opResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'claim', text: nonIncClaim, worldId: 'involution' }),
    });
    assert.equal(opResp.status, 502);
    const opJson = await opResp.json();
    assert.equal(opJson.source, 'upstream-semantic-rejected');
    assert.equal(opJson.conflictKind, 'predicate-conflict');
    assert.equal(opJson.localPredicate.op, '<=');
    assert.equal(opJson.upstreamPredicate.op, '<');

    const adapterConflict = await compileWithAdapter({
      mode: 'claim',
      text: nonIncClaim,
      worldId: 'involution',
      compileEndpoint: endpoint,
      strictRemote: false,
    });
    assert.equal(adapterConflict.supported, false);
    assert.equal(adapterConflict.requiresPredicateConfirmation, true);
    assert.equal(adapterConflict.clarificationProxies.length, 2);
  } finally {
    proc.kill();
    upstream.closeAllConnections();
    upstream.close();
  }
});
