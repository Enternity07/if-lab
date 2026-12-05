import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  WORLDS,
  WORLD_TRANSFER_QUIZZES,
  MAX_CLAIM_LENGTH,
  normalizeWorldParams,
  runWorld,
  evaluateVerdict,
  scanPhaseBoundary,
  compareCounterfactual,
  searchMinimalIntervention,
  evaluateTransferQuiz,
  buildZhihuReplyDraft,
  computeGini,
  computeIf3Checksum,
  encodeWorldState,
  encodeCompactCode,
  decodeWorldState,
} from '../dist/worlds.mjs';
import {
  validateClaimPlan,
  validatePatchPlan,
  validateCompiledPlan,
  analyzeClaimSemantics,
  compileClaimLocally,
  compilePatchLocally,
  compileWithAdapter,
  enforceSemanticGate,
  enforcePatchSemanticGate,
  buildDeepSeekMessages,
} from '../dist/compiler.mjs';
import { exportSketchCardPNG } from '../dist/sketch.mjs';
import { normalizeConfig, encodeExperiment } from '../dist/engine.mjs';

test('confirmed proxy requests carry the exact signed delta contract and still reject upstream threshold drift', async () => {
  for (const [text, op, threshold] of [
    ['算法推荐越精准，我们这个社区的网友越容易陷入信息茧房。', '>=', 0.05],
    ['算法推荐越精准，大家越不容易陷入信息茧房。', '<=', -0.05],
  ]) {
    let receivedPlan;
    const request = async drift => compileWithAdapter({
      mode: 'claim', text, worldId: 'echo', currentParams: WORLDS[1].defaults,
      customApiKey: 'mock-key', allowConfirmedProxy: true, strictRemote: true,
      fetchImpl: async (_url, init) => {
        const messages = JSON.parse(init.body).messages;
        receivedPlan = JSON.parse(messages.at(-1).content.split('\n').at(-1));
        assert.equal(receivedPlan.predicate.kind, 'comparative');
        assert.equal(receivedPlan.predicate.controlKey, 'homophily');
        assert.equal(receivedPlan.predicate.op, op);
        assert.equal(receivedPlan.predicate.threshold, threshold);
        assert.equal(receivedPlan.predicate.lowValue, 25);
        assert.equal(receivedPlan.predicate.highValue, 85);
        assert.equal(receivedPlan.params.bridgeRate, 0);
        assert.equal(receivedPlan.premises.locked.bridgeRate, 0);
        const responsePlan = structuredClone(receivedPlan);
        if (drift) responsePlan.predicate.threshold = threshold > 0 ? 0.44 : -0.44;
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(responsePlan) } }] }) };
      },
    });
    const valid = await request(false);
    assert.equal(valid.ok, true);
    assert.equal(valid.claimSpec.predicate.threshold, threshold);
    const wrong = await request(true);
    assert.equal(wrong.ok, false);
    assert.equal(wrong.semanticContractRejected, true);
    const unconfirmed = buildDeepSeekMessages({ mode: 'claim', text, confirmedProxy: false });
    assert.ok(!unconfirmed.at(-1).content.includes('模式=已确认代理'));
  }
});

test('normalizeConfig ignores null and empty string instead of clamping to minimum', () => {
  const cfg = normalizeConfig({ servers: null, seed: '', longRatio: undefined });
  assert.equal(cfg.servers, 2);
  assert.equal(cfg.seed, 42);
  assert.equal(cfg.longRatio, 30);
});

test('P0-1: opposite claims yield mutually exclusive verdicts, and unsupported claims are rejected', () => {
  const pos = compileClaimLocally('算法同质过滤越高，大家越容易陷入信息茧房');
  const neg = compileClaimLocally('算法同质过滤越高，大家越不容易陷入信息茧房');
  const off = compileClaimLocally('太阳从东方升起');

  assert.equal(pos.ok, true);
  assert.equal(pos.supported, true);
  assert.equal(neg.ok, true);
  assert.equal(neg.supported, true);
  assert.equal(off.ok, true);
  assert.equal(off.supported, false);

  const rPos = runWorld(pos.worldId, pos.params, pos.claimSpec);
  const rNeg = runWorld(neg.worldId, neg.params, neg.claimSpec);
  assert.equal(rPos.verdict.status, 'supported_in_sample');
  assert.equal(rNeg.verdict.status, 'counterexample_found');
  assert.notEqual(rPos.verdict.predicatePassed, rNeg.verdict.predicatePassed);
});

test('P0-1: modifying locked premise marks premiseModified instead of claiming to falsify original premise', () => {
  const biased = runWorld('wealth', { ...WORLDS[2].defaults, bias: 6 });
  assert.equal(biased.verdict.premiseModified, true);
  assert.ok(biased.verdict.scopeLabel.includes('前提已变更'));
  assert.equal(biased.factualSummary.includes('50/50'), false);

  const lowStake = runWorld('wealth', { stakeRate: 5, taxRate: 0, floor: 0, bias: 0, seed: 19 });
  assert.equal(lowStake.verdict.premiseModified, false);
  assert.equal(lowStake.verdict.status, 'supported_in_sample');
  assert.equal(lowStake.factualSummary.includes('二次分配'), false);
  assert.ok(lowStake.factualSummary.includes('未启用税收与兜底'));
});

test('P1-1: involution never marks grinder growth (4 -> 9) as satisfied', () => {
  for (let s = 1; s <= 15; s++) {
    for (const ob of [2, 4, 6]) {
      for (const bc of [3, 6, 8]) {
        const r = runWorld('involution', { seed: s, overtimeBonus: ob, burnoutCost: bc, initialGrinders: 4, onTimeSubsidy: 0 });
        if (r.frames.at(-1).grinders >= 4) {
          assert.equal(r.verdict.predicatePassed, false);
        }
      }
    }
  }
});

test('P1-1: echo starts with strictly 0 extremes, conserves edges on pure rewiring, and avoids false consensus text', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = runWorld('echo', { seed, homophily: 80, bridgeRate: 0 });
    assert.equal(r.frames[0].extremeCount, 0, `Seed ${seed} had initial extremes`);
    assert.equal(r.frames.at(-1).edges.length, r.frames[0].edges.length, `Seed ${seed} lost edges`);
  }
  const check = runWorld('echo', { seed: 1, homophily: 100, bridgeRate: 35 });
  if (!check.frames.at(-1).converged) {
    assert.equal(check.factualSummary.includes('走向温和共识'), false);
  }
});

test('P1-1: wealth strictly conserves 360 coins and respects symmetric floor across regimes', () => {
  let maxErr = 0;
  for (let seed = 1; seed <= 20; seed++) {
    for (const taxRate of [0, 8, 20]) {
      for (const floor of [0, 2, 5]) {
        const r = runWorld('wealth', { seed, stakeRate: 45, taxRate, floor, bias: 0 });
        for (const f of r.frames) {
          const sum = f.coins.reduce((a, b) => a + b, 0);
          maxErr = Math.max(maxErr, Math.abs(sum - 360));
          assert.ok(f.coins.every(c => c >= floor - 1e-6 || taxRate > 0), `Floor breached at seed=${seed}`);
        }
      }
    }
  }
  assert.ok(maxErr < 1e-9);
  assert.equal(computeGini([10, 10, 10, 10]), 0);
});

test('P1-2: multi-seed 5x5 scanner detects genuine adjacent label transitions', () => {
  for (const id of ['involution', 'echo', 'wealth']) {
    const ph = scanPhaseBoundary(id);
    assert.equal(ph.total, 25);
    assert.equal(ph.seedTotal, 5);
    assert.ok(ph.transitions.length > 0, `Expected real adjacent transitions for ${id}`);
    assert.ok(ph.cells.some(c => c.isBoundary));
  }
});

test('P0-2: negation clauses and built-in patches never execute in reverse', () => {
  const eNeg = compilePatchLocally('echo', WORLDS[1].defaults, '不做任何异见注入');
  assert.equal(eNeg.params.bridgeRate, 0);
  assert.equal(eNeg.changed, false);

  const eBuiltIn3 = compilePatchLocally('echo', WORLDS[1].defaults, WORLDS[1].patches[2].text);
  assert.equal(eBuiltIn3.params.bridgeRate, 0);
  assert.equal(eBuiltIn3.params.homophily, 95);
  assert.equal(eBuiltIn3.params.outrage, 85);

  const wNeg = compilePatchLocally('wealth', WORLDS[2].defaults, '取消富人信息优势');
  assert.equal(wNeg.params.bias, 0);
  assert.equal(wNeg.changed, false);

  const iNeg = compilePatchLocally('involution', WORLDS[0].defaults, '不要增加加班惩罚');
  assert.equal(iNeg.params.burnoutCost, WORLDS[0].defaults.burnoutCost);
  assert.equal(iNeg.changed, false);
});

test('P0-2: strict schema validators reject invalid inputs and partial patches preserve untouched state', () => {
  for (const bad of [[], {}, null, 'str', { worldId: 'unknown', supported: true }, { supported: true, worldId: 'involution', claim: 'x', predicate: { metric: 'grinderDelta', op: '<', threshold: 0 }, params: { overtimeBonus: true } }, { supported: true, worldId: 'wealth', claim: 'x', predicate: { metric: 'gini', op: '<', threshold: 0.4 }, params: { totalWealth: 999 } }]) {
    const out = validateClaimPlan(bad);
    assert.equal(out.ok, false, `Should reject ${JSON.stringify(bad)}`);
    assert.equal(out.guardPassed, false);
  }
  assert.equal(validateCompiledPlan([]).guardPassed, false);

  const before = { ...WORLDS[2].defaults, seed: 88, stakeRate: 40, floor: 3 };
  const patch = validatePatchPlan({ worldId: 'wealth', paramPatch: { taxRate: 8 } }, 'wealth', before);
  assert.equal(patch.ok, true);
  assert.equal(patch.params.taxRate, 8);
  assert.equal(patch.params.seed, 88);
  assert.equal(patch.params.stakeRate, 40);
  assert.equal(patch.params.floor, 3);

  const hijacked = validatePatchPlan({ worldId: 'echo', paramPatch: { taxRate: 8 } }, 'wealth', before);
  assert.equal(hijacked.ok, false);
});

test('P1-3: URL encoding round-trips v3 predicate and decodes REAL v1/v2 legacy engine links', () => {
  const v3 = encodeWorldState({
    worldId: 'echo',
    params: { homophily: 65, outrage: 40, bridgeRate: 25, unfollowProb: 30, seed: 88 },
    claimSpec: compileClaimLocally('算法同质过滤越高，大家越容易陷入信息茧房').claimSpec,
  });
  const dec3 = decodeWorldState(v3);
  assert.equal(dec3.worldId, 'echo');
  assert.equal(dec3.claimSpec.predicate.op, '>=');

  // Real engine.mjs encodeExperiment link ({ version: 2, config, title })
  const legacyEng = encodeExperiment({ scenario: 'efficiency', servers: 3, seed: 88, policy: 'aging', threshold: 60 }, '旧实验');
  const decEng = decodeWorldState(legacyEng);
  assert.equal(decEng.worldId, 'queue');
  assert.equal(decEng.params.servers, 3);
  assert.equal(decEng.params.seed, 88);
  assert.equal(decEng.params.threshold, 60);
  assert.equal(decEng.claimSpec.claimText, '旧实验');

  // Raw v0.2 format ({ version: 1, config })
  const legacyV1 = Buffer.from(JSON.stringify({ version: 1, config: { servers: 1, seed: 77, policy: 'sjf' }, title: 'v0.2分享' })).toString('base64url');
  const decV1 = decodeWorldState(legacyV1);
  assert.equal(decV1.worldId, 'queue');
  assert.equal(decV1.params.servers, 1);
  assert.equal(decV1.params.seed, 77);
});

test('Self-audit regression: involution/queue polarity, macro rejection, URL locked premises, double-negation & unified DeepSeek prompt', () => {
  // 1. Comparative & polarity & macro out-of-scope rejection
  const invSpread = compileClaimLocally('加班越多，团队越容易被迫内卷');
  assert.equal(invSpread.supported, true);
  assert.equal(invSpread.worldId, 'involution');
  assert.equal(invSpread.claimSpec.predicate.kind, 'comparative');
  assert.equal(invSpread.claimSpec.predicate.controlKey, 'overtimeBonus');
  assert.equal(invSpread.claimSpec.predicate.op, '>=');
  assert.equal(runWorld(invSpread.worldId, invSpread.params, invSpread.claimSpec).verdict.status, 'supported_in_sample');

  const invNoBurn = compileClaimLocally('如果取消加班惩罚，团队内卷会加剧');
  assert.equal(invNoBurn.supported, true);
  assert.equal(invNoBurn.worldId, 'involution');
  assert.equal(invNoBurn.claimSpec.predicate.op, '>');
  assert.equal(invNoBurn.params.burnoutCost, 0);
  assert.equal(runWorld(invNoBurn.worldId, invNoBurn.params, invNoBurn.claimSpec).verdict.status, 'supported_in_sample');

  const qStarve = compileClaimLocally('排队设置等待补偿就能避免有人被插队饿死');
  assert.equal(qStarve.supported, true);
  assert.equal(qStarve.worldId, 'queue');
  assert.equal(qStarve.claimSpec.predicate.metric, 'maxDelta');
  assert.equal(qStarve.claimSpec.predicate.op, '<=');

  const macroOff = compileClaimLocally('取消 996 公司就一定会倒闭吗？');
  assert.equal(macroOff.supported, false);

  // 2. URL round-trip preserves premises.locked (no false premiseModified!)
  const customSub = compileClaimLocally('只要给准点下班发 4 分保护补贴、把加班惩罚提到 7 分，内卷就能逐渐消退。');
  const before = runWorld(customSub.worldId, customSub.params, customSub.claimSpec);
  assert.equal(before.verdict.premiseModified, false);
  const enc = encodeWorldState({ worldId: customSub.worldId, params: customSub.params, claimSpec: customSub.claimSpec });
  const dec = decodeWorldState(enc);
  assert.deepEqual(dec.claimSpec.premises.locked, customSub.claimSpec.premises.locked);
  const after = runWorld(dec.worldId, dec.params, dec.claimSpec);
  assert.equal(after.verdict.premiseModified, false);

  // 3. Double-negative patches preserve existing parameters
  const keepFloor = compilePatchLocally('wealth', { ...WORLDS[2].defaults, floor: 3 }, '不要取消兜底');
  assert.equal(keepFloor.changed, false);
  assert.equal(keepFloor.params.floor, 3);

  const keepBurn = compilePatchLocally('involution', { ...WORLDS[0].defaults, burnoutCost: 7 }, '不要降低加班惩罚');
  assert.equal(keepBurn.changed, false);
  assert.equal(keepBurn.params.burnoutCost, 7);

  const keepBridge = compilePatchLocally('echo', { ...WORLDS[1].defaults, bridgeRate: 35 }, '不要关闭异见注入');
  assert.equal(keepBridge.changed, false);
  assert.equal(keepBridge.params.bridgeRate, 35);

  // 4. Unified DeepSeek prompt includes explicit metric bounds & accepts long Zhihu paragraphs
  const longText = '知乎高赞观点：' + '算法推荐越精准，大家越容易陷入信息茧房，因为同温层互相强化。'.repeat(30);
  const msgs = buildDeepSeekMessages({ mode: 'claim', text: longText });
  assert.equal(msgs.length, 2);
  assert.ok(msgs[0].content.includes('polarization[0..1]'));
  assert.ok(msgs[0].content.includes('grinderDelta[-64..64]'));
  assert.ok(msgs[1].content.length > 800);
});

test('v2.0 P0/P1/P2: unmodeled vars clarify instead of fake-failing, comparative uses control-var, unified premise wording, A/B diff, bounded min-intervention, transfer quiz & lossless IF3 codec', () => {
  // P0-1: Unmodeled key variables ("增加工资", "实名制", "足够努力") MUST require clarification, NEVER mark default params as counterexample!
  for (const txt of [
    '只要增加工资，大家就不会内卷。',
    '只要实行实名制，大家就不会陷入信息茧房。',
    '只要足够努力，财富就不会分化。',
  ]) {
    const out = compileClaimLocally(txt);
    assert.equal(out.ok, true);
    assert.equal(out.supported, false, `Expected unmodeled rejection for: ${txt}`);
    assert.equal(out.needsClarification, true);
    assert.ok(out.analysis.omittedConditions.some(o => o.critical));
    assert.ok(out.clarificationProxies.length >= 1);
    const ev = runWorld('involution', WORLDS[0].defaults, out.claimSpec);
    assert.equal(ev.verdict.status, 'unsupported');
  }
  const semWage = analyzeClaimSemantics('只要增加工资，大家就不会内卷。');
  assert.equal(semWage.needsClarification, true);

  // P0-2: Comparative proxy confirmation ("算法推荐越精准") pauses for confirmation first, and preserves assumption after confirming
  const unconfirmed = compileClaimLocally('算法推荐越精准，大家越容易陷入信息茧房。');
  assert.equal(unconfirmed.supported, false);
  assert.equal(unconfirmed.needsClarification, true);
  assert.equal(unconfirmed.requiresProxyConfirmation, true);

  const compPos = compileClaimLocally('算法推荐越精准，大家越容易陷入信息茧房。', null, { allowConfirmedProxy: true });
  const compNeg = compileClaimLocally('算法推荐越精准，大家越不容易陷入信息茧房。', null, { allowConfirmedProxy: true });
  assert.equal(compPos.claimSpec.isProxy, true);
  assert.ok(compPos.claimSpec.proxyAssumption.includes('同质'));
  assert.equal(compPos.claimSpec.predicate.kind, 'comparative');
  assert.equal(compPos.claimSpec.predicate.controlKey, 'homophily');
  const rPos = runWorld(compPos.worldId, compPos.params, compPos.claimSpec);
  const rNeg = runWorld(compNeg.worldId, compNeg.params, compNeg.claimSpec);
  assert.ok(rPos.comparative && rPos.comparative.delta >= 0.05);
  assert.equal(rPos.verdict.predicatePassed, true);
  assert.equal(rNeg.verdict.predicatePassed, false);
  assert.equal(rPos.verdict.headline.includes('实测'), false);
  const draftWithProxy = buildZhihuReplyDraft({ worldId: compPos.worldId, claimSpec: compPos.claimSpec, result: rPos });
  assert.ok(draftWithProxy.includes('代理假设') && draftWithProxy.includes('同质'));
  assert.ok(draftWithProxy.length >= 80 && draftWithProxy.length <= 260);
  assert.equal(draftWithProxy.includes('IF3|'), false);
  const draftWithCode = buildZhihuReplyDraft({ worldId: compPos.worldId, claimSpec: compPos.claimSpec, result: rPos, includeCode: true });
  assert.ok(draftWithCode.includes('IF3|') && draftWithCode.includes('|ck='));

  // P0-3: Unify premise labels & fix confusing wording ("开局 4 人（100%）", "实测", "稳定反例" under modified premise)
  const invMod = runWorld('involution', { ...WORLDS[0].defaults, onTimeSubsidy: 4 });
  const invJson = JSON.stringify(invMod);
  assert.equal(invJson.includes('实测'), false);
  assert.equal(invJson.includes('开局 4 人（100%）'), false);
  assert.ok(invMod.metrics[0].detail.includes('终局占'));

  const gridMod = scanPhaseBoundary('involution', { ...WORLDS[0].defaults, onTimeSubsidy: 4 }, WORLDS[0].defaultClaimSpec, 5);
  assert.equal(gridMod.allPremiseModified, true);
  assert.ok(gridMod.tallyLabel.includes('新规则网格'));
  assert.equal(gridMod.summary.includes('稳定反例'), false);
  assert.ok(gridMod.cells.every(c => c.subLabel.endsWith('*')));

  // P1-1: Same-seed counterfactual A/B finds first divergent individual & diffusion story across all 4 worlds
  const abInv = compareCounterfactual('involution', WORLDS[0].defaults, { ...WORLDS[0].defaults, onTimeSubsidy: 4 }, WORLDS[0].defaultClaimSpec);
  assert.equal(abInv.seed, WORLDS[0].defaults.seed);
  assert.equal(abInv.isSingleVariable, true);
  assert.ok(abInv.firstDivergence && abInv.firstDivergence.time >= 1);
  assert.ok(abInv.worldB.metricValues.finalGrinders < abInv.worldA.metricValues.finalGrinders);

  // P1-2: Bounded minimal intervention finds discrete candidate under open budget and honestly fails when tight
  const minInv = searchMinimalIntervention('involution', WORLDS[0].defaults);
  assert.equal(minInv.feasible, true);
  assert.ok(minInv.bestCost > 0);
  const minInvTight = searchMinimalIntervention('involution', WORLDS[0].defaults, WORLDS[0].defaults, 0.5);
  assert.equal(minInvTight.feasible, false);
  assert.ok(minInvTight.scopeDesc.length > 10 && minInvTight.costFormula.length > 10);

  // P1-3: Transfer understanding quizzes verify deterministically for all 4 worlds
  for (const w of WORLDS) {
    const q = WORLD_TRANSFER_QUIZZES[w.id];
    const okRes = evaluateTransferQuiz(w.id, q.correctPredId, q.correctPremiseId);
    assert.equal(okRes.allCorrect, true);
    const badRes = evaluateTransferQuiz(w.id, 'wrong', q.correctPremiseId);
    assert.equal(badRes.predCorrect, false);
  }

  // P2: Lossless compact IF3|... code round-trips defaults, custom claims, comparative predicates & locked premises with ZERO '...'
  for (const w of WORLDS) {
    const code = encodeCompactCode({ worldId: w.id, params: { ...w.defaults, seed: 73 }, claimSpec: w.defaultClaimSpec });
    assert.equal(code.includes('…'), false);
    const dec = decodeWorldState(code);
    assert.equal(dec.worldId, w.id);
    assert.equal(dec.params.seed, 73);
    assert.deepEqual(dec.claimSpec.premises.locked, w.defaultClaimSpec.premises.locked);
  }
  const compCode = encodeCompactCode({ worldId: compPos.worldId, params: compPos.params, claimSpec: compPos.claimSpec });
  assert.equal(compCode.includes('…'), false);
  const decComp = decodeWorldState(compCode);
  assert.equal(decComp.claimSpec.predicate.kind, 'comparative');
  assert.equal(decComp.claimSpec.predicate.controlKey, 'homophily');
  assert.equal(decComp.claimSpec.isProxy, true);
});

test('v2.1 P0/P1/P2 audit fixes: dual-path semantic gate, 170-char PNG lossless IF3 + A/B round-trip, dynamic batch divergence & queue cost=1.5', async () => {
  // 1. Offline + Mocked Direct DeepSeek Semantic Gate on all 3 judge queries
  const musicClaim = '食堂排队时播放音乐会让顾客觉得饭更好吃。';
  const wageClaim = '只要增加工资，大家就不会内卷。';
  const algoClaim = '算法推荐越精准，大家越容易陷入信息茧房。';

  const offMusic = compileClaimLocally(musicClaim);
  assert.equal(offMusic.supported, false);
  assert.equal(offMusic.needsClarification, true);
  assert.ok(offMusic.unsupportedReason.includes('口味') || offMusic.unsupportedReason.includes('音乐'));

  // Mock a bad DeepSeek response that tries to map music/taste onto queue waiting time!
  const fakeDeepSeekMusicFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'queue',
            claim: musicClaim,
            predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '36 人等待变慢人数=0' },
            params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
          }),
        },
      }],
    }),
  });
  const dsMusic = await compileWithAdapter({
    mode: 'claim',
    text: musicClaim,
    worldId: 'queue',
    currentParams: WORLDS[3].defaults,
    customApiKey: 'mock-key',
    fetchImpl: fakeDeepSeekMusicFetch,
  });
  assert.equal(dsMusic.supported, false);
  assert.equal(dsMusic.needsClarification, true);
  assert.equal(dsMusic.semanticGateBlocked, true);

  const fakeDeepSeekWageFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'involution',
            claim: wageClaim,
            predicate: { metric: 'grinderDelta', op: '<', threshold: 0, label: '加班人数减少' },
            params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 },
          }),
        },
      }],
    }),
  });
  const dsWage = await compileWithAdapter({
    mode: 'claim',
    text: wageClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    fetchImpl: fakeDeepSeekWageFetch,
  });
  assert.equal(dsWage.supported, false);
  assert.equal(dsWage.needsClarification, true);
  assert.equal(dsWage.semanticGateBlocked, true);

  // Proxy claim via mocked DeepSeek blocked until confirmed, then allowed with proxyAssumption retained!
  const fakeDeepSeekAlgoFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'echo',
            claim: algoClaim,
            predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: '极化差异>=0.05' },
            params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
          }),
        },
      }],
    }),
  });
  const dsAlgoBlocked = await compileWithAdapter({
    mode: 'claim',
    text: algoClaim,
    worldId: 'echo',
    currentParams: WORLDS[1].defaults,
    customApiKey: 'mock-key',
    fetchImpl: fakeDeepSeekAlgoFetch,
  });
  assert.equal(dsAlgoBlocked.supported, false);
  assert.equal(dsAlgoBlocked.requiresProxyConfirmation, true);

  const dsAlgoConfirmed = await compileWithAdapter({
    mode: 'claim',
    text: algoClaim,
    worldId: 'echo',
    currentParams: WORLDS[1].defaults,
    customApiKey: 'mock-key',
    allowConfirmedProxy: true,
    fetchImpl: fakeDeepSeekAlgoFetch,
  });
  assert.equal(dsAlgoConfirmed.supported, true);
  assert.equal(dsAlgoConfirmed.claimSpec.isProxy, true);
  assert.ok(dsAlgoConfirmed.claimSpec.proxyAssumption.includes('同质'));

  // 2. Provenance isolation & verified Zhihu links (NO mismatched 324986054 ID!)
  assert.equal(JSON.stringify(WORLDS).includes('324986054'), false);
  const customQueue = compileClaimLocally('如果在繁忙窗口取消等待补偿并实行小订单优先排队制度，真的没有任何顾客等待更慢吗？');
  assert.equal(customQueue.supported, true);
  assert.equal(customQueue.claimSpec.provenance.questionUrl, '');
  assert.equal(customQueue.claimSpec.provenance.isExample, false);

  // 3. >=170-char valid Queue proposition -> Compile -> A/B -> Actual PNG Canvas Line-by-Line Export -> Decode -> Lossless Check!
  const long170Claim = '在工作日午高峰时段共有三十六位顾客陆续前往两个同速服务窗口依次排队取餐，其中大订单生成比例设定为百分之三十且顾客平均到达间隔保持五秒钟；如果我们完全不启用任何等待补偿阈值并严格执行小订单优先排序取餐规则，虽然全体顾客的平均等待时间从账面上看貌似缩短了一大截，但真的能够保证这三十六个人里没有任何一位先到的大单顾客比按先来后到规则等得更久吗？';
  assert.ok(long170Claim.length >= 170 && long170Claim.length <= MAX_CLAIM_LENGTH);

  const compiled170 = compileClaimLocally(long170Claim);
  assert.equal(compiled170.supported, true);
  assert.equal(compiled170.claimSpec.claimText, long170Claim, 'Compile must not truncate >=170 char claims');

  const abQ = compareCounterfactual('queue', { ...compiled170.params, threshold: 0 }, { ...compiled170.params, threshold: 45 }, compiled170.claimSpec);
  const phQ = scanPhaseBoundary('queue', abQ.worldB.params, compiled170.claimSpec, 5);

  const cardTexts = [];
  const createMockCanvas = (w, h) => {
    const isCard = w === 1080 && h >= 1440;
    const baseCtx = {
      font: '13px Consolas',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      textAlign: 'left',
      measureText: t => ({ width: String(t).length * 8.2 }),
      fillText: (t) => { if (isCard) cardTexts.push(String(t)); },
      createRadialGradient: () => ({ addColorStop: () => {} }),
    };
    const ctx = new Proxy(baseCtx, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return () => {};
      },
    });
    return { width: w, height: h, getContext: () => ctx, toDataURL: () => 'data:image/png;base64,AAAA' };
  };

  exportSketchCardPNG({
    meta: WORLDS[3],
    claimSpec: compiled170.claimSpec,
    result: abQ.worldB,
    phase: phQ,
    wagerChoice: 'doubt',
    shareUrl: 'http://127.0.0.1:4175/',
    abComparison: abQ,
    baselineParams: abQ.worldA.params,
    triggerDownload: false,
    canvasFactory: createMockCanvas,
  });

  // Reconstruct the IF3 code strictly from actual canvas fillText lines painted onto PNG footer!
  const headerIdx = cardTexts.findIndex(t => t.startsWith('完整 IF3 复现码'));
  assert.ok(headerIdx >= 0, 'Must draw lossless IF3 header onto PNG');
  const drawnCodeLines = [];
  for (let i = headerIdx + 1; i < cardTexts.length; i++) {
    const ln = cardTexts[i];
    if (ln.startsWith('预测：') || ln.startsWith('模式：') || ln.startsWith('边界声明：')) break;
    drawnCodeLines.push(ln);
  }
  assert.ok(drawnCodeLines.length >= 3, 'Long >=170 char A/B code spans multiple full lines without slice(0,2)');
  const reconstructedFromCanvas = drawnCodeLines.join('');
  assert.equal(reconstructedFromCanvas.includes('…'), false);

  const imported = decodeWorldState(reconstructedFromCanvas);
  assert.equal(imported.claimSpec.claimText, long170Claim);
  assert.equal(imported.worldId, 'queue');
  assert.deepEqual(imported.params, abQ.worldB.params);
  assert.deepEqual(imported.baselineParams, abQ.worldA.params);
  assert.equal(imported.abMode, true);
  assert.equal(imported.params.seed, abQ.worldB.params.seed);
  assert.deepEqual(imported.claimSpec.premises.locked, compiled170.claimSpec.premises.locked);
  assert.equal(imported.claimSpec.predicate.metric, compiled170.claimSpec.predicate.metric);

  // Truncated 232-char slice MUST throw instead of decoding garbled mojibake!
  assert.throws(() => decodeWorldState(reconstructedFromCanvas.slice(0, 232)));

  // 4. Dynamic first-batch divergence across interventions + identical-trajectory fallback
  const abSub4 = compareCounterfactual('involution', WORLDS[0].defaults, { ...WORLDS[0].defaults, onTimeSubsidy: 4 });
  assert.equal(abSub4.firstDivergence.time, 1);
  assert.equal(abSub4.firstDivergence.batchCount, 8);
  assert.ok(abSub4.contrastSummary.includes('64') && abSub4.contrastSummary.includes('7'));

  const abEcho = compareCounterfactual('echo', WORLDS[1].defaults, { ...WORLDS[1].defaults, bridgeRate: 35 });
  assert.ok(abEcho.firstDivergence && abEcho.firstDivergence.batchCount >= 1);

  const abSame = compareCounterfactual('involution', WORLDS[0].defaults, WORLDS[0].defaults);
  assert.equal(abSame.firstDivergence, null);
  assert.ok(abSame.contrastSummary.includes('本次对照未出现分叉'));

  // 5. Queue minimal-intervention 45s compensation cost === 1.5 (exact match to formula!)
  const minQ45 = searchMinimalIntervention('queue', WORLDS[3].defaults, { ...WORLDS[3].defaults, threshold: 45 });
  assert.equal(minQ45.userCost, 1.5);
});

test('v2.2 acceptance fixes: whitelist outcome gate, full proxy contract, queue t=0s divergence, exhaustive IF3 CRC32 & concise draft', async () => {
  // 1. Whitelist-first outcome gate (offline & mocked DeepSeek direct)
  const carbonClaim = '小单优先排队会让食堂的碳排放下降。';
  const anCarbon = analyzeClaimSemantics(carbonClaim);
  assert.equal(anCarbon.supported, false);
  assert.equal(anCarbon.needsClarification, true);
  assert.equal(compileClaimLocally(carbonClaim).supported, false);

  const fakeCarbonFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'queue',
            claim: carbonClaim,
            predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '36人无人变慢' },
            params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
          }),
        },
      }],
    }),
  });
  const dsCarbon = await compileWithAdapter({
    mode: 'claim',
    text: carbonClaim,
    worldId: 'queue',
    currentParams: WORLDS[3].defaults,
    customApiKey: 'mock-key',
    fetchImpl: fakeCarbonFetch,
  });
  assert.equal(dsCarbon.supported, false);
  assert.equal(dsCarbon.needsClarification, true);
  assert.equal(dsCarbon.semanticGateBlocked, true);

  // Mixed unmodeled conjunction, multi-outcome & unclear clauses MUST all pause for clarification
  for (const badTxt of [
    '如果给准点下班发 4 分补贴，加班就会减少且创造力上升。',
    '实行小单优先排队能让所有人更快拿到饭且减少碳排放。',
    '如果给准点下班发 4 分补贴，加班就会减少且团队福利上升。',
    '在食堂排队时，大单和小单互相影响。',
  ]) {
    const out = compileClaimLocally(badTxt);
    assert.equal(out.supported, false, `Expected whitelist rejection for: ${badTxt}`);
    assert.equal(out.needsClarification, true, `Expected clarification for: ${badTxt}`);
  }

  // Queue negative-lookbehind guard: "所有人" inside 193-char claim MUST NOT trigger "有人" polarity reversal!
  const q193AllNoSlower = '在工作日午高峰时段共有三十六位顾客陆续前往两个同速服务窗口依次排队取餐，其中大订单生成比例设定为百分之三十且顾客平均到达间隔保持五秒钟；如果我们完全不启用等待补偿阈值并严格执行小订单优先排序，虽然全体顾客的平均等待时间看起来明显缩短了一大截，但是真的能够保证所有人都没有变慢吗？再加上大单顾客通常需要两倍以上制作时间，若没有等待补偿，到底能不能保证所有人都没有变慢吗？';
  const trimmed193 = q193AllNoSlower.slice(0, 193);
  assert.ok(trimmed193.length <= MAX_CLAIM_LENGTH);
  const compAllSafe = compileClaimLocally('在工作日午高峰时段共有三十六位顾客陆续前往两个同速服务窗口依次排队取餐，其中大订单生成比例设定为百分之三十且顾客平均到达间隔保持五秒钟；如果我们完全不启用等待补偿并严格执行小订单优先排序，虽然全体顾客的平均等待时间从账面上看貌似缩短了一大截，但真的能够保证三十六个人里所有人都没有变慢吗？');
  assert.equal(compAllSafe.supported, true);
  assert.equal(compAllSafe.worldId, 'queue');
  assert.equal(compAllSafe.claimSpec.predicate.metric, 'worseCount');
  assert.equal(compAllSafe.claimSpec.predicate.op, '==');
  assert.equal(compAllSafe.claimSpec.predicate.threshold, 0);

  // 2. Full 8-dimension proxy contract rejection across direct DeepSeek plans (when confirmedProxy=true)
  const algoClaim = '算法推荐越精准，大家越容易陷入信息茧房。';
  const badProxyPlans = [
    { name: 'threshold-downgrade', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'threshold', metric: 'polarization', op: '<', threshold: 0.44, label: '单次极化 < 0.44' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'wrong-controlKey', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'outrage', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: 'x' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'wrong-metric', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'extremeCount', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 2, label: 'x' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'wrong-range', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 20, highValue: 80, op: '>=', threshold: 0.05, label: 'x' }, params: { homophily: 80, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'wrong-direction', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '<=', threshold: -0.05, label: 'x' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'altered-outrage', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: 'x' }, params: { homophily: 85, outrage: 90, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'altered-bridgeRate', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: 'x' }, params: { homophily: 85, outrage: 65, bridgeRate: 20, unfollowProb: 45, seed: 37 }, premises: { locked: { bridgeRate: 0 }, summary: 'test' } } },
    { name: 'altered-locked', plan: { supported: true, worldId: 'echo', claim: algoClaim, predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: 'x' }, params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 }, premises: { locked: { outrage: 65 }, summary: 'test' } } },
  ];

  for (const item of badProxyPlans) {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(item.plan) } }] }),
    });
    const strictRes = await compileWithAdapter({
      mode: 'claim',
      text: algoClaim,
      worldId: 'echo',
      currentParams: WORLDS[1].defaults,
      customApiKey: 'mock-key',
      allowConfirmedProxy: true,
      strictRemote: true,
      fetchImpl: mockFetch,
    });
    assert.equal(strictRes.ok, false, `strictRemote should reject ${item.name}`);
    assert.equal(strictRes.semanticContractRejected, true, `semanticContractRejected missing for ${item.name}`);

    const safeFallback = await compileWithAdapter({
      mode: 'claim',
      text: algoClaim,
      worldId: 'echo',
      currentParams: WORLDS[1].defaults,
      customApiKey: 'mock-key',
      allowConfirmedProxy: true,
      strictRemote: false,
      fetchImpl: mockFetch,
    });
    assert.equal(safeFallback.upstreamContractRejected, true, `fallback should flag rejection for ${item.name}`);
    assert.equal(safeFallback.supported, true);
    assert.equal(safeFallback.claimSpec.isProxy, true);
    assert.equal(safeFallback.claimSpec.predicate.kind, 'comparative');
    assert.equal(safeFallback.claimSpec.predicate.controlKey, 'homophily');
  }

  const validAlgoRes = await compileWithAdapter({
    mode: 'claim',
    text: algoClaim,
    worldId: 'echo',
    currentParams: WORLDS[1].defaults,
    customApiKey: 'mock-key',
    allowConfirmedProxy: true,
    strictRemote: true,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              supported: true,
              worldId: 'echo',
              claim: algoClaim,
              predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.05, label: '同质过滤 25%→85% 极化升高>=0.05' },
              params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
              premises: { locked: { bridgeRate: 0 }, summary: '42位温和网友、无破壁' },
            }),
          },
        }],
      }),
    }),
  });
  assert.equal(validAlgoRes.ok, true);
  assert.equal(validAlgoRes.engineSource, 'deepseek-flash');
  assert.equal(validAlgoRes.claimSpec.isProxy, true);

  // 3. Queue time-indexed divergedByStep (t=0s must have 0 diverged) + no nested A/B lane collision
  const abQ0 = compareCounterfactual('queue', WORLDS[3].defaults, { ...WORLDS[3].defaults, threshold: 45 }, compAllSafe.claimSpec);
  assert.ok(abQ0.firstDivergence && abQ0.firstDivergence.time > 0);
  assert.equal(abQ0.divergedByStep[0].diffCount, 0);
  assert.equal(abQ0.divergedByStep[0].diffIds.length, 0);
  for (let t = 0; t < abQ0.firstDivergence.time; t++) {
    assert.equal(abQ0.divergedByStep[t].diffCount, 0);
  }
  assert.equal(abQ0.divergedByStep[abQ0.firstDivergence.time].diffCount, abQ0.firstDivergence.batchCount);
  assert.ok(abQ0.worldA.seriesLabels.a.includes('FIFO'));
  assert.equal(abQ0.contrastSummary.includes('世界 A'), false);

  // 4. Mandatory CRC32 checksum: reject checksumless legacy IF3, EVERY truncation length, and tampered ab=/px=/extra
  const abWithProxySpec = {
    ...compAllSafe.claimSpec,
    isProxy: true,
    proxyAssumption: '已显式确认代理假设：排队大单与小单均在同批到达分布下对照。',
  };
  const codeFull = encodeCompactCode({
    worldId: 'queue',
    params: abQ0.worldB.params,
    claimSpec: abWithProxySpec,
    baselineParams: abQ0.worldA.params,
  });
  assert.ok(/\|ck=[0-9a-f]{8}$/.test(codeFull));
  const legacyNoCk = codeFull.replace(/\|ck=[0-9a-f]{8}$/i, '');
  assert.throws(() => decodeWorldState(legacyNoCk), /校验|不兼容/);

  for (let len = 1; len < codeFull.length; len++) {
    assert.throws(() => decodeWorldState(codeFull.slice(0, len)), `Expected failure at truncated length ${len}/${codeFull.length}`);
  }

  assert.throws(() => decodeWorldState(codeFull.replace(/ab=[^;|]+;?/, '')));
  assert.throws(() => decodeWorldState(codeFull.replace(/ab=\d+,/, 'ab=99,')));
  assert.throws(() => decodeWorldState(codeFull.replace(/px=([A-Za-z0-9_-]{4})/, 'px=AAAA')));
  const tamperedCk = codeFull.slice(0, -1) + (codeFull.endsWith('0') ? '1' : '0');
  assert.throws(() => decodeWorldState(tamperedCk), /校验失败/);

  const bodyOnly = codeFull.slice(0, codeFull.lastIndexOf('|ck='));
  const extraSegBody = `${bodyOnly}|extra`;
  assert.throws(() => decodeWorldState(`${extraSegBody}|ck=${computeIf3Checksum(extraSegBody)}`), /分段/);

  // 5. Concise Zhihu draft omits long IF3 code by default, preserves proxy, and includes IF3 when opted in
  const conciseQueueDraft = buildZhihuReplyDraft({
    worldId: 'queue',
    claimSpec: abWithProxySpec,
    result: abQ0.worldB,
    abComparison: abQ0,
    compactCode: codeFull,
  });
  assert.ok(conciseQueueDraft.length >= 60 && conciseQueueDraft.length <= 240);
  assert.equal(conciseQueueDraft.includes('IF3|'), false);
  const fullQueueDraft = buildZhihuReplyDraft({
    worldId: 'queue',
    claimSpec: abWithProxySpec,
    result: abQ0.worldB,
    abComparison: abQ0,
    compactCode: codeFull,
    includeCode: true,
  });
  assert.ok(fullQueueDraft.includes(codeFull));
});

test('v2.3 self-audit fixes: oral involution narrative, 300+ char Zhihu distillation, flat non-causal block, customModel & clean wording', async () => {
  // 1. Oral narrative regression: negative "刹不住" + "拖下水被迫一起熬夜" must compile cleanly as grinderDelta > 0!
  const oralClaim = '我们部门老板总说不鼓励996，但绩效只看谁下班最晚，最后原本不想加班的老实人全都被拖下水被迫一起熬夜，这根本刹不住。';
  const localOral = compileClaimLocally(oralClaim);
  assert.equal(localOral.supported, true);
  assert.equal(localOral.worldId, 'involution');
  assert.equal(localOral.claimSpec.predicate.metric, 'grinderDelta');
  assert.equal(localOral.claimSpec.predicate.op, '>');
  assert.equal(localOral.claimSpec.predicate.threshold, 0);

  const mockOralFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'involution',
            claim: '如果绩效鼓励加班且无准点保护，大家就会被迫内卷加班。',
            predicate: { metric: 'grinderDelta', op: '>', threshold: 0, label: '20 周后加班人数比开局增加' },
            params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 },
            premises: { locked: { onTimeSubsidy: 0 }, summary: '无准点保护补贴' },
          }),
        },
      }],
    }),
  });
  const dsOral = await compileWithAdapter({
    mode: 'claim',
    text: oralClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    fetchImpl: mockOralFetch,
  });
  assert.equal(dsOral.ok, true);
  assert.equal(dsOral.supported, true);
  assert.equal(dsOral.engineSource, 'deepseek-flash');
  assert.equal(dsOral.claimSpec.predicate.metric, 'grinderDelta');
  assert.equal(dsOral.claimSpec.predicate.op, '>');

  // 2. 300+ char Zhihu paragraph distilled by DeepSeek -> passes & preserves distilled claimText + excerpt
  const longZhihuPost = '在很多互联网部门里，其实绝大多数员工一开始都不想天天熬夜加班，大家更希望能按时完成本职任务准点下班休息。然而真实考核的时候，主管很难客观比较隐性工作成果，往往只能把谁留到最晚当成显性的敬业度证明。久而久之，哪怕团队里最初只有少数几名卷王靠拖延下班博取绩效加分，周围原本不想内耗的人也会担心吃亏而不得不跟着延后离开工位。这样一轮轮相互模仿扩散下去，只要不给准点下班设置保护补贴并降低熬夜绩效权重，整个办公室很快就会滑向全员加班的内卷状态，每个人都比以前更累却很难单方面停下来。'.repeat(2);
  assert.ok(longZhihuPost.length > 320);

  let capturedRequestBody = null;
  const mockDistillFetch = async (_url, init) => {
    capturedRequestBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              supported: true,
              worldId: 'involution',
              claim: '只要绩效按加班工时加分且没有准点保护，大家就会被迫内卷加班。',
              predicate: { metric: 'grinderDelta', op: '>', threshold: 0, label: '20 周后加班人数比开局增加' },
              params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 },
              premises: { locked: { onTimeSubsidy: 0 }, summary: '无准点保护补贴' },
            }),
          },
        }],
      }),
    };
  };
  const distillPending = await compileWithAdapter({
    mode: 'claim',
    text: longZhihuPost,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    customModel: 'deepseek-chat',
    fetchImpl: mockDistillFetch,
  });
  assert.equal(capturedRequestBody.model, 'deepseek-chat');
  assert.equal(distillPending.ok, true);
  assert.equal(distillPending.supported, false);
  assert.equal(distillPending.requiresDistillConfirmation, true);
  assert.equal(distillPending.distilledClaim, '只要绩效按加班工时加分且没有准点保护，大家就会被迫内卷加班。');

  const distilledRes = await compileWithAdapter({
    mode: 'claim',
    text: longZhihuPost,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    customModel: 'deepseek-chat',
    allowConfirmedDistill: true,
    fetchImpl: mockDistillFetch,
  });
  assert.equal(distilledRes.ok, true);
  assert.equal(distilledRes.supported, true);
  assert.equal(distilledRes.engineSource, 'deepseek-chat');
  assert.equal(distilledRes.claimSpec.claimText, '只要绩效按加班工时加分且没有准点保护，大家就会被迫内卷加班。');
  assert.equal(distilledRes.claimSpec.provenance.excerpt, longZhihuPost.slice(0, 600));

  // 3. Flat 18-char non-causal sentence MUST STILL BE BLOCKED even if mocked DeepSeek hallucinates a claim!
  const flatShort = '在食堂排队时，大单和小单互相影响。';
  assert.equal(flatShort.length < 25, true);
  const dsFlat = await compileWithAdapter({
    mode: 'claim',
    text: flatShort,
    worldId: 'queue',
    currentParams: WORLDS[3].defaults,
    customApiKey: 'mock-key',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              supported: true,
              worldId: 'queue',
              claim: '实行小单优先排队后没有人变慢。',
              predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '无人变慢' },
              params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
            }),
          },
        }],
      }),
    }),
  });
  assert.equal(dsFlat.supported, false);
  assert.equal(dsFlat.semanticGateBlocked, true);
  assert.equal(dsFlat.needsClarification, true);

  // 4. Placeholder IF3 code with CRC32 checksum decodes cleanly & compareCounterfactual uses clean 方案1/方案2 wording
  const placeholderDecoded = decodeWorldState('IF3|I|6,3,4,0,42|gd<0|sub:0|ck=0e837a8b');
  assert.equal(placeholderDecoded.worldId, 'involution');
  assert.equal(placeholderDecoded.params.seed, 42);

  for (const [idx, patch] of [
    ['involution', { onTimeSubsidy: 4 }],
    ['echo', { bridgeRate: 35 }],
    ['wealth', { taxRate: 10 }],
    ['queue', { threshold: 45 }],
  ].entries()) {
    const ab = compareCounterfactual(patch[0], WORLDS[idx].defaults, { ...WORLDS[idx].defaults, ...patch[1] });
    assert.equal(ab.diffusionStory.includes('原世界'), false, `Found stale 原世界 in ${patch[0]}`);
    assert.equal(ab.changeTag.includes('原世界'), false);
  }
});

test('v2.4 oral recall, bidirectional queue maxDelta polarity & unclear rewrite guidance', () => {
  // 1. Bidirectional queue maxDelta polarity
  const qWorseMax = compileClaimLocally('外卖先派短单，大单顾客岂不是一直干等？');
  assert.equal(qWorseMax.supported, true);
  assert.equal(qWorseMax.worldId, 'queue');
  assert.equal(qWorseMax.claimSpec.predicate.metric, 'maxDelta');
  assert.equal(qWorseMax.claimSpec.predicate.op, '>');

  const qPreventStarve = compileClaimLocally('给久等的人等待补偿，可以避免有人一直被插队饿死。');
  assert.equal(qPreventStarve.supported, true);
  assert.equal(qPreventStarve.worldId, 'queue');
  assert.equal(qPreventStarve.claimSpec.predicate.metric, 'maxDelta');
  assert.equal(qPreventStarve.claimSpec.predicate.op, '<=');

  // 2. Colloquial phrasing across wealth, echo & involution compiles offline accurately
  const wealthOral = compileClaimLocally('明明大家开局拿的钱一样多，玩久了还是少数人把钱全赚走了。');
  assert.equal(wealthOral.supported, true);
  assert.equal(wealthOral.worldId, 'wealth');
  assert.equal(wealthOral.claimSpec.predicate.metric, 'gini');
  assert.equal(wealthOral.claimSpec.predicate.op, '>=');

  const echoOral = compileClaimLocally('算法只推爱看的内容，网友是不是越聊越极端？');
  assert.equal(echoOral.supported, true);
  assert.equal(echoOral.worldId, 'echo');
  assert.equal(echoOral.claimSpec.predicate.metric, 'polarization');
  assert.equal(echoOral.claimSpec.predicate.op, '>=');

  const invOral = compileClaimLocally('老板不惩罚乱加班，本来想准点走的同事最后也只能跟着耗着。');
  assert.equal(invOral.supported, true);
  assert.equal(invOral.worldId, 'involution');
  assert.equal(invOral.claimSpec.predicate.metric, 'grinderDelta');
  assert.equal(invOral.claimSpec.predicate.op, '>');

  // 3. Unclear non-causal claim still rejects, while surfacing >= 2 clickable rewrite templates!
  const unclearFlat = compileClaimLocally('在食堂排队时，大单和小单互相影响。');
  assert.equal(unclearFlat.supported, false);
  assert.equal(unclearFlat.needsClarification, true);
  assert.ok(Array.isArray(unclearFlat.clarificationProxies) && unclearFlat.clarificationProxies.length >= 2);
  for (const px of unclearFlat.clarificationProxies) {
    const rewritten = compileClaimLocally(px.text);
    assert.equal(rewritten.supported, true, `Rewrite chip should compile cleanly: ${px.text}`);
  }
});

test('v2.5 adversarial fixes: cross-world swap lock, proxy threshold +0.95 lock, rejected proxy block, return-customer long guard, Chinese numerals 5s vs rush hour, zero-token pregate, Retry-After & 47s PNG snapshot', async () => {
  // 1. Clear involution claim MUST reject mocked DeepSeek returning queue/worseCount cross-world plan!
  const clearInvClaim = '给准点下班发 4 分补贴，内卷会消退';
  const swapMockFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'queue',
            claim: '实行小单优先排队后没有人变慢。',
            predicate: { metric: 'worseCount', op: '==', threshold: 0, label: '36人无人变慢' },
            params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
          }),
        },
      }],
    }),
  });
  const strictSwap = await compileWithAdapter({
    mode: 'claim',
    text: clearInvClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    strictRemote: true,
    fetchImpl: swapMockFetch,
  });
  assert.equal(strictSwap.ok, false);
  assert.equal(strictSwap.semanticContractRejected, true);

  const safeSwap = await compileWithAdapter({
    mode: 'claim',
    text: clearInvClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    strictRemote: false,
    fetchImpl: swapMockFetch,
  });
  assert.equal(safeSwap.upstreamContractRejected, true);
  assert.equal(safeSwap.worldId, 'involution');
  assert.equal(safeSwap.claimSpec.predicate.metric, 'grinderDelta');
  assert.equal(safeSwap.params.onTimeSubsidy, 4);

  // 2. Multi-sentence involution paragraph swapped to queue OR queue long paragraph asking about 回头客 ("会不会再来") MUST be rejected!
  const invLong = '公司加班越来越严重，本来大家准点下班效率也不错，可总有人半夜发周报刷存在感，结果所有人都被拖进加班循环里出不来了。';
  const longSwapRes = await compileWithAdapter({
    mode: 'claim',
    text: invLong,
    worldId: 'involution',
    customApiKey: 'mock-key',
    strictRemote: true,
    fetchImpl: swapMockFetch,
  });
  assert.equal(longSwapRes.supported, false);
  assert.equal(longSwapRes.semanticGateBlocked, true);

  const returnCustomerLong = '食堂午高峰期间点小单的人很多，点大菜的人一直等很久。大家都只看眼前的等待时间统计，却忘了如果大单顾客总是被晾着，以后顾客还会不会再来这家食堂吃饭呢？';
  let longUpstreamHits = 0;
  const returnCustRes = await compileWithAdapter({
    mode: 'claim',
    text: returnCustomerLong,
    worldId: 'queue',
    customApiKey: 'mock-key',
    strictRemote: true,
    fetchImpl: async () => {
      longUpstreamHits++;
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                supported: true,
                worldId: 'queue',
                claim: '大单占 30% 且小单优先时会有顾客等待变慢。',
                predicate: { metric: 'worseCount', op: '>', threshold: 0, label: '有人变慢' },
                params: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
              }),
            },
          }],
        }),
      };
    },
  });
  assert.equal(longUpstreamHits, 0, 'Pre-gate must block unmodeled 回头客 intent BEFORE upstream fetch');
  assert.equal(returnCustRes.supported, false);
  assert.equal(returnCustRes.semanticGateBlocked, true);
  assert.equal(returnCustRes.upstreamSkipped, true);

  // 3. Explicit proxy rejection MUST block both offline AND online without sneaking in 25%/85%!
  const rejectProxyClaim = '我说的推荐精准并不等于同质过滤，算法推荐越精准，大家越容易陷入信息茧房。';
  const offRejectedProxy = compileClaimLocally(rejectProxyClaim);
  assert.equal(offRejectedProxy.supported, false);
  assert.equal(offRejectedProxy.rejectedProxy, true);

  let rejectProxyHits = 0;
  const onRejectedProxy = await compileWithAdapter({
    mode: 'claim',
    text: rejectProxyClaim,
    worldId: 'echo',
    customApiKey: 'mock-key',
    fetchImpl: async () => {
      rejectProxyHits++;
      return { ok: true, json: async () => ({ choices: [] }) };
    },
  });
  assert.equal(rejectProxyHits, 0);
  assert.equal(onRejectedProxy.supported, false);
  assert.equal(onRejectedProxy.rejectedProxy, true);
  assert.equal(onRejectedProxy.upstreamSkipped, true);

  // 4. Confirmed proxy threshold tampered from +0.05 to +0.95 MUST be rejected!
  const algoClaim = '算法推荐越精准，大家越容易陷入信息茧房。';
  const tamperedThreshRes = await compileWithAdapter({
    mode: 'claim',
    text: algoClaim,
    worldId: 'echo',
    currentParams: WORLDS[1].defaults,
    customApiKey: 'mock-key',
    allowConfirmedProxy: true,
    strictRemote: true,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              supported: true,
              worldId: 'echo',
              claim: algoClaim,
              predicate: { kind: 'comparative', metric: 'polarization', controlKey: 'homophily', lowValue: 25, highValue: 85, op: '>=', threshold: 0.95, label: '极化差>=0.95' },
              params: { homophily: 85, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
              premises: { locked: { bridgeRate: 0 }, summary: 'test' },
            }),
          },
        }],
      }),
    }),
  });
  assert.equal(tamperedThreshRes.ok, false);
  assert.equal(tamperedThreshRes.semanticContractRejected, true);

  // 5. 205-char Queue claim with "午高峰...百分之三十且顾客平均到达间隔保持五秒钟" MUST extract interval=5 & longRatio=30!
  const q205 = '在工作日午高峰时段共有三十六位顾客陆续前往两个同速服务窗口依次排队取餐，其中大订单生成比例设定为百分之三十且顾客平均到达间隔保持五秒钟；如果我们完全不启用任何等待补偿阈值并自始至终严格执行小订单优先排序取餐规则，虽然全体顾客的平均等待时间从账面上看貌似缩短了一大截，但真的能够保证这三十六个人里没有任何一位先到的大单顾客比按先来后到规则等得更久吗？';
  assert.ok(q205.length >= 170);
  const comp205 = compileClaimLocally(q205);
  assert.equal(comp205.supported, true);
  assert.equal(comp205.params.interval, 5, 'Explicit 五秒钟 MUST NOT be overwritten by 午高峰 -> 2');
  assert.equal(comp205.params.longRatio, 30);
  assert.equal(comp205.params.servers, 2);
  assert.equal(comp205.params.threshold, 0);

  // 6. Deterministic pre-gate skips upstream fetch for carbon/wage (0 wasted upstream tokens)
  let wastedHits = 0;
  for (const skipTxt of ['小单优先排队会让食堂的碳排放下降。', '只要增加工资，大家就不会内卷。']) {
    const rSkip = await compileWithAdapter({
      mode: 'claim',
      text: skipTxt,
      customApiKey: 'mock-key',
      fetchImpl: async () => { wastedHits++; return { ok: true, json: async () => ({}) }; },
    });
    assert.equal(rSkip.supported, false);
    assert.equal(rSkip.upstreamSkipped, true);
    assert.equal(rSkip.engineSource, 'semantic-pregate');
  }
  assert.equal(wastedHits, 0);

  // 7. Server 429 Retry-After header surfaces wait seconds cleanly
  const rateLimitRes = await compileWithAdapter({
    mode: 'claim',
    text: '大家都讨厌加班，内卷就会消退吗？',
    compileEndpoint: 'http://mock.local/api/compile',
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '17' }),
    }),
  });
  assert.equal(rateLimitRes.ok, false);
  assert.equal(rateLimitRes.rateLimited, true);
  assert.equal(rateLimitRes.retryAfterSec, 17);
  assert.ok(rateLimitRes.errors[0].includes('17 秒'));

  // 8. PNG export preserves user-chosen snapshotTime (e.g., 47s first divergence instead of hardcoded 63s)
  const ab47 = compareCounterfactual('queue', { ...comp205.params, threshold: 0 }, { ...comp205.params, threshold: 45 }, comp205.claimSpec);
  const cardTexts47 = [];
  const mockCanvas47 = (w, h) => {
    const isCard = w === 1080 && h >= 1440;
    const baseCtx = {
      font: '13px Consolas',
      measureText: t => ({ width: String(t).length * 8.2 }),
      fillText: t => { if (isCard) cardTexts47.push(String(t)); },
      createRadialGradient: () => ({ addColorStop: () => {} }),
    };
    return { width: w, height: h, getContext: () => new Proxy(baseCtx, { get(t, p) { return p in t ? t[p] : () => {}; } }), toDataURL: () => 'data:image/png;base64,AAAA' };
  };
  exportSketchCardPNG({
    meta: WORLDS[3],
    claimSpec: comp205.claimSpec,
    result: ab47.worldB,
    phase: scanPhaseBoundary('queue', ab47.worldB.params, comp205.claimSpec, 5),
    wagerChoice: 'doubt',
    abComparison: ab47,
    baselineParams: ab47.worldA.params,
    snapshotTime: 47,
    triggerDownload: false,
    canvasFactory: mockCanvas47,
  });
  assert.ok(cardTexts47.some(t => t.startsWith('快照时刻：47 /')), 'PNG must snapshot user-selected moment 47s');
  assert.ok(cardTexts47.includes(ab47.worldB.verdict.cardInsight), 'PNG mid-headline must show factual cardInsight');
  assert.ok(!cardTexts47.some(t => /^新规则模拟结果/.test(t) || /^模拟结果/.test(t)), 'PNG should highlight contrast insight instead of repeating stamp wording');
});

test('v2.6 fixes: non-increase <= 0 vs < 0 vs == 0 operators, predicate-conflict confirmation, 回头再来 pregate, patch semantic gate, relative points & PNG insight', async () => {
  // 1. "不会再加剧" -> onTimeSubsidy=6, op <= 0, -4 result => supported ("当前条件支持"), NEVER false counterexample!
  const nonIncClaim = '只要给准点下班发六分补贴，内卷就不会再加剧。';
  const compNonInc = compileClaimLocally(nonIncClaim);
  assert.equal(compNonInc.supported, true);
  assert.equal(compNonInc.worldId, 'involution');
  assert.equal(compNonInc.params.onTimeSubsidy, 6);
  assert.equal(compNonInc.claimSpec.predicate.metric, 'grinderDelta');
  assert.equal(compNonInc.claimSpec.predicate.op, '<=');
  assert.equal(compNonInc.claimSpec.predicate.threshold, 0);

  const simNonInc = runWorld('involution', compNonInc.params, compNonInc.claimSpec);
  assert.equal(simNonInc.metricValues.grinderDelta, -4);
  assert.equal(simNonInc.verdict.predicatePassed, true);
  assert.equal(simNonInc.verdict.stampText, '当前条件支持');

  // 2. Strictly distinguish < 0 (消退), <= 0 (不会再加剧), == 0 (保持不变)
  const compDec = compileClaimLocally('只要给准点下班发四分补贴，内卷就会逐渐消退。');
  assert.equal(compDec.params.onTimeSubsidy, 4);
  assert.equal(compDec.claimSpec.predicate.op, '<');

  const compEq = compileClaimLocally('只要把加班惩罚设为六分，加班人数就会保持不变。');
  assert.equal(compEq.params.burnoutCost, 6);
  assert.equal(compEq.claimSpec.predicate.op, '==');
  assert.equal(compEq.claimSpec.predicate.threshold, 0);

  // 3. No silent < vs <= equivalence + browser confirmation prompt instead of silent reversal
  const mockStrictLessUpstream = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            supported: true,
            worldId: 'involution',
            claim: nonIncClaim,
            predicate: { kind: 'threshold', metric: 'grinderDelta', op: '<', threshold: 0, label: '20 周后加班人数严格少于开局' },
            params: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 6 },
          }),
        },
      }],
    }),
  });

  const strictMismatch = await compileWithAdapter({
    mode: 'claim',
    text: nonIncClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    strictRemote: true,
    fetchImpl: mockStrictLessUpstream,
  });
  assert.equal(strictMismatch.ok, false);
  assert.equal(strictMismatch.semanticContractRejected, true);
  assert.equal(strictMismatch.conflictKind, 'predicate-conflict');

  const uiConfirmConflict = await compileWithAdapter({
    mode: 'claim',
    text: nonIncClaim,
    worldId: 'involution',
    currentParams: WORLDS[0].defaults,
    customApiKey: 'mock-key',
    strictRemote: false,
    fetchImpl: mockStrictLessUpstream,
  });
  assert.equal(uiConfirmConflict.supported, false);
  assert.equal(uiConfirmConflict.requiresPredicateConfirmation, true);
  assert.equal(uiConfirmConflict.clarificationProxies.length, 2);
  assert.equal(uiConfirmConflict.clarificationProxies[0].confirmedPredicate.op, '<=');
  assert.equal(uiConfirmConflict.clarificationProxies[1].confirmedPredicate.op, '<');

  // Clicking chosen predicate button enters sandbox cleanly without calling upstream
  const confirmedChoice = await compileWithAdapter({
    mode: 'claim',
    text: nonIncClaim,
    worldId: 'involution',
    confirmedPredicate: uiConfirmConflict.clarificationProxies[0].confirmedPredicate,
    fetchImpl: async () => { throw new Error('Should not hit network when user confirms predicate'); },
  });
  assert.equal(confirmedChoice.supported, true);
  assert.equal(confirmedChoice.upstreamSkipped, true);
  assert.equal(confirmedChoice.claimSpec.predicate.op, '<=');
  assert.equal(confirmedChoice.params.onTimeSubsidy, 6);

  // 4. "有没有回头再来" variant MUST short-circuit at pre-gate with ZERO rewrite templates / ZERO upstream hits
  let revisitHits = 0;
  const revisitText = '食堂中午实行小订单优先排队后，点大菜的人一直等很久，大家有没有想过他们以后有没有回头再来吃饭呢？';
  const revisitRes = await compileWithAdapter({
    mode: 'claim',
    text: revisitText,
    worldId: 'queue',
    customApiKey: 'mock-key',
    fetchImpl: async () => { revisitHits++; return { ok: true, json: async () => ({ choices: [] }) }; },
  });
  assert.equal(revisitHits, 0);
  assert.equal(revisitRes.supported, false);
  assert.equal(revisitRes.upstreamSkipped, true);
  assert.equal(revisitRes.engineSource, 'semantic-pregate');
  assert.equal(revisitRes.requiresDistillConfirmation, false);
  assert.equal(revisitRes.clarificationProxies.length, 0);

  // 5. Patch semantic gate: relative points, Chinese numerals, locked unchanged, and blocking homophily/outrage misbinding
  const baseEchoLowHomo = { ...WORLDS[1].defaults, homophily: 35 };
  const patchReq = '把对立排斥拉到 85%，取关率提到 70%';
  const misboundPatch = await compileWithAdapter({
    mode: 'patch',
    text: patchReq,
    worldId: 'echo',
    currentParams: baseEchoLowHomo,
    customApiKey: 'mock-key',
    strictRemote: true,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ worldId: 'echo', paramPatch: { homophily: 85, unfollowProb: 70 }, patchSummary: '同质85' }) } }],
      }),
    }),
  });
  assert.equal(misboundPatch.ok, false);
  assert.equal(misboundPatch.semanticContractRejected, true);

  const fallbackPatch = await compileWithAdapter({
    mode: 'patch',
    text: patchReq,
    worldId: 'echo',
    currentParams: baseEchoLowHomo,
    customApiKey: 'mock-key',
    strictRemote: false,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ worldId: 'echo', paramPatch: { homophily: 85, unfollowProb: 70 }, patchSummary: '错绑' }) } }],
      }),
    }),
  });
  assert.equal(fallbackPatch.ok, true);
  assert.equal(fallbackPatch.upstreamContractRejected, true);
  assert.equal(fallbackPatch.params.outrage, 85);
  assert.equal(fallbackPatch.params.unfollowProb, 70);
  assert.equal(fallbackPatch.params.homophily, 35);
  assert.ok(fallbackPatch.patchSummary.includes('算法同质过滤'));
  assert.ok(fallbackPatch.patchSummary.includes('不变'));

  const relPatch = compilePatchLocally('echo', WORLDS[1].defaults, '排斥少十个百分点、取关率多五个百分点');
  assert.equal(relPatch.ok, true);
  assert.equal(relPatch.params.outrage, 55);
  assert.equal(relPatch.params.unfollowProb, 50);

  const qPatch = compilePatchLocally('queue', WORLDS[3].defaults, '把平均到达间隔改为六秒，启用四十五秒补偿');
  assert.equal(qPatch.ok, true);
  assert.equal(qPatch.params.interval, 6);
  assert.equal(qPatch.params.threshold, 45);
});

test('v2.7 fixes: 刹不住/停不下来 resolve to grinderDelta > 0, double negation stays decreasing, PNG headline is ellipsized', () => {
  // 1) "刹不住 / 停不下来" must map to growth (> 0), not fall through to unmodeled rejection
  const growth = ['内卷刹不住', '内卷就刹不住', '加班刹不住', '内卷越来越刹不住', '内卷根本刹不住', '内卷停不下来', '内卷根本停不下来', '内卷越来越停不下来', '不加班就刹不住'];
  for (const clause of growth) {
    const plan = compileClaimLocally(`只要给准点下班发六分补贴，${clause}。`);
    assert.equal(plan.supported, true, `应可检验: ${clause}`);
    assert.equal(plan.claimSpec.predicate.metric, 'grinderDelta', clause);
    assert.equal(plan.claimSpec.predicate.op, '>', clause);
    assert.equal(plan.claimSpec.predicate.threshold, 0, clause);
  }

  // 2) The five-way operator split (<, <=, ==, >=, >) must NOT be polluted and must treat ties distinctly
  const polarity = [
    ['内卷就会逐渐消退', '<'],
    ['内卷严格减少', '<'],
    ['内卷就少于开局', '<'],
    ['内卷就不会再加剧', '<='],
    ['内卷就不会增加', '<='],
    ['内卷就不高于开局', '<='],
    ['内卷就保持不变', '=='],
    ['内卷就与开局持平', '=='],
    ['加班人数不会减少', '>='],
    ['加班人数不会下降', '>='],
    ['加班人数不低于开局', '>='],
    ['内卷不会消退', '>='],
    ['内卷就无法减少', '>='],
    ['内卷就会蔓延', '>'],
    ['内卷就会扩散', '>'],
  ];
  for (const [clause, op] of polarity) {
    const plan = compileClaimLocally(`只要给准点下班发六分补贴，${clause}。`);
    assert.equal(plan.supported, true, `应可检验: ${clause}`);
    assert.equal(plan.claimSpec.predicate.op, op, clause);
  }

  // Tie boundary (grinderDelta === 0): "不会减少" (>= 0) passes while strict increase (> 0) fails; gate blocks swapping >= and >
  const nonDecPlan = compileClaimLocally('只要给准点下班发六分补贴，加班人数不会减少。');
  const tieSim = { worldId: 'involution', end: 20, unitLabel: '周', factualSummary: '持平', params: nonDecPlan.params, metricValues: { grinderDelta: 0 } };
  const nonDecVerdict = evaluateVerdict(tieSim, nonDecPlan.claimSpec, nonDecPlan.params);
  assert.equal(nonDecVerdict.predicatePassed, true);
  assert.equal(nonDecVerdict.stampText, '当前条件支持');

  const strictIncPlan = compileClaimLocally('只要给准点下班发六分补贴，内卷就会蔓延。');
  const strictIncVerdict = evaluateVerdict(tieSim, strictIncPlan.claimSpec, strictIncPlan.params);
  assert.equal(strictIncVerdict.predicatePassed, false);
  assert.equal(strictIncVerdict.stampText, '发现反例 !');

  const swappedOpGate = enforceSemanticGate('只要给准点下班发六分补贴，加班人数不会减少。', {
    ...nonDecPlan,
    engineSource: 'mock',
    claimSpec: {
      ...nonDecPlan.claimSpec,
      predicate: { ...nonDecPlan.claimSpec.predicate, op: '>' },
    },
  });
  assert.equal(swappedOpGate.ok, false);
  assert.equal(swappedOpGate.semanticContractRejected, true);
  assert.equal(swappedOpGate.conflictKind, 'predicate-conflict');

  // 3) Double negation "不会停不下来" must NOT be read as growth
  const dbl = compileClaimLocally('只要给准点下班发六分补贴，内卷就不会停不下来。');
  assert.equal(dbl.supported, true);
  assert.equal(dbl.claimSpec.predicate.op, '<');

  // 4) PNG card headline must be ellipsized rather than overflowing the card edge.
  //    Rendering a real PNG needs a DOM canvas, so guard the source contract instead.
  const sketchSrc = readFileSync(new URL('../dist/sketch.mjs', import.meta.url), 'utf8');
  assert.match(
    sketchSrc,
    /c\.fillText\(truncateText\(c, cardHeadline, W - 116\), 58, my\)/,
    'PNG 主标题必须经 truncateText 兜底，防止缩到 16px 后仍溢出卡片',
  );
});
