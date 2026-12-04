import {
  WORLDS,
  WORLD_METRICS,
  SINGLE_VAR_PRESETS,
  WORLD_TRANSFER_QUIZZES,
  MAX_CLAIM_LENGTH,
  getWorldMeta,
  getDefaultClaimSpec,
  normalizeWorldParams,
  coerceWorldParams,
  runWorld,
  scanPhaseBoundary,
  compareCounterfactual,
  searchMinimalIntervention,
  evaluateTransferQuiz,
  describePredicate,
  buildZhihuReplyDraft,
  encodeWorldState,
  encodeCompactCode,
  decodeWorldState,
} from './worlds.mjs';
import { SAMPLE_ZHIHU_CLAIMS, analyzeClaimSemantics, compileWithAdapter } from './compiler.mjs';
import { SketchStage, exportSketchCardPNG, INK } from './sketch.mjs';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NOTES_KEY = 'if-lab:notes:v3';
const LEARNING_LOG_KEY = 'if-lab:learning-log:v1';

// Core State
let worldId = 'involution';
let params = normalizeWorldParams(worldId);
let baselineParams = normalizeWorldParams(worldId);
let claimSpec = getDefaultClaimSpec(worldId);
let result = null;
let phase = null;
let abComparison = null;
let abViewActive = false;
let minSearchResult = null;
let time = 0;
let playing = false;
let speed = 2;
let highlightId = null;

// 5-Beat Inquiry State Machine: 'awaiting_wager' | 'simulating' | 'revealed'
let stagePhase = 'awaiting_wager';
let wagerChoice = null; // null | 'believe' | 'doubt' | 'skip'
let hasExploredRule = false;
let quizState = { pred: null, premise: null };

// Async Guard
let compileSeq = 0;
let activeCompileAbort = null;

let animFrame = 0;
let lastTick = 0;
let toastTimer = 0;
let mountedSlidersWorld = null;

let sessionApiKey = '';
let sessionApiBase = 'https://api.deepseek.com';
let sessionApiModel = 'deepseek-flash';
let serverAiReady = false;
let savedNotes = [];
let learningLog = [];

try {
  savedNotes = JSON.parse(localStorage.getItem(NOTES_KEY) || '[]').filter(x => x && x.id && x.worldId).slice(0, 30);
} catch { savedNotes = []; }
try {
  learningLog = JSON.parse(localStorage.getItem(LEARNING_LOG_KEY) || '[]').filter(x => x && x.worldId).slice(0, 50);
} catch { learningLog = []; }

const stage = new SketchStage($('#sketch-canvas'), {
  onPick: item => {
    highlightId = item.id;
    $('#picked-text').textContent = `${item.label}：${item.detail}`;
    $('#picked-chip').hidden = false;
    renderFrame();
  },
});

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3400);
}

function cancelInFlightCompile() {
  compileSeq++;
  if (activeCompileAbort) {
    activeCompileAbort.abort(new Error('superseded'));
    activeCompileAbort = null;
  }
  $('#patch-submit').disabled = false;
  $('#patch-submit').textContent = '对照';
  $('#claim-submit-btn').disabled = false;
  $('#claim-submit-btn').textContent = '按此解析进入实验 →';
}

function openDialog(el) {
  pause();
  document.body.classList.add('modal-open');
  if (!el.open) el.showModal();
}

function closeDialog(el) {
  if (el.open) el.close();
  if (!$$('dialog[open]').length) document.body.classList.remove('modal-open');
}

function bindDialog(el) {
  el.querySelectorAll('[data-close-dialog]').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); closeDialog(el); });
  });
  el.addEventListener('click', e => {
    if (e.target === el) {
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDialog(el);
    }
  });
  el.addEventListener('close', () => {
    if (!$$('dialog[open]').length) document.body.classList.remove('modal-open');
  });
}

function updateAiIndicator() {
  const live = Boolean(sessionApiKey.trim()) || serverAiReady;
  const modelTag = sessionApiKey.trim() ? sessionApiModel : 'DeepSeek';
  const label = sessionApiKey.trim() ? `${modelTag} 临时` : serverAiReady ? 'DeepSeek' : '离线规则';
  let hostName = 'api.deepseek.com';
  try { hostName = new URL(sessionApiBase).host || sessionApiBase; } catch { hostName = sessionApiBase; }
  $('#ai-dot').classList.toggle('live', live);
  $('#ai-mode-label').textContent = label;
  $('#ai-status-banner').textContent = live
    ? `当前运行模式：在线语义编译（模型 ${sessionApiKey.trim() ? `${sessionApiModel} → 主机 ${hostName}` : '服务端托管'} · 严格 Schema 校验 · 本地确定性引擎计算）`
    : '当前运行模式：离线中文规则编译器（免费零外部依赖；同样具备未建模变量检测与严格校验）';
}

async function checkServerHealth() {
  try {
    const r = await fetch('/api/health');
    if (r.ok) {
      const data = await r.json();
      serverAiReady = Boolean(data.aiConfigured);
      updateAiIndicator();
    }
  } catch { /* static hosting */ }
}

function renderTabs() {
  $('#world-tabs').innerHTML = WORLDS.map(w => `
    <button type="button" class="world-tab ${w.id === worldId ? 'active' : ''}" data-world="${w.id}" aria-pressed="${w.id === worldId}">
      ${w.tag}
    </button>
  `).join('');
}

function mountSlidersIfNeeded() {
  if (mountedSlidersWorld === worldId) return;
  mountedSlidersWorld = worldId;
  const meta = getWorldMeta(worldId);
  $('#sliders-list').innerHTML = meta.controls.map(c => `
    <div class="slider-item">
      <label for="ctrl-${c.key}">
        <span>${c.label}</span>
        <output id="out-${c.key}">${params[c.key]}${c.unit}</output>
      </label>
      <input type="range" id="ctrl-${c.key}" data-param="${c.key}" min="${c.min}" max="${c.max}" step="${c.step}" value="${params[c.key]}">
      <span class="slider-hint">${c.hint}</span>
    </div>
  `).join('');
}

function syncSliders() {
  mountSlidersIfNeeded();
  const meta = getWorldMeta(worldId);
  $('#seed-val').textContent = params.seed;
  $('#seed-summary-val').textContent = params.seed;
  for (const c of meta.controls) {
    const input = $(`#ctrl-${c.key}`);
    const out = $(`#out-${c.key}`);
    if (input && Number(input.value) !== params[c.key]) input.value = params[c.key];
    if (out) out.textContent = `${params[c.key]}${c.unit}`;
  }
}

function buildEffectiveAnalysis() {
  if (claimSpec.analysis && Array.isArray(claimSpec.analysis.extractedConditions)) return claimSpec.analysis;
  const meta = getWorldMeta(worldId);
  const locked = claimSpec.premises?.locked || {};
  const lockedStr = Object.keys(locked).length
    ? Object.entries(locked).map(([k, v]) => {
        const c = meta.controls.find(ctrl => ctrl.key === k);
        return `${c ? c.label : k}=${v}${c ? c.unit.trim() : ''}`;
      }).join('、')
    : '同批 36 名顾客与相同服务窗口';
  return {
    claimType: claimSpec.predicate?.kind === 'comparative' ? '比较因果命题（控制变量对照）' : '固定前提预测命题',
    extractedConditions: [`已锁定初始条件：${lockedStr}`],
    omittedConditions: (meta.zhihuSource?.mapping || []).map(m => ({
      term: m.simplified,
      reason: `原讨论“${m.source}” → 模型采用“${m.modeled}”`,
      critical: false,
    })),
    metricLabel: `${claimSpec.predicate?.label || ''}`,
    thresholdBasis: claimSpec.predicate?.thresholdBasis || meta.thresholdBasis,
    observationScope: `固定抽样观察窗口：${claimSpec.predicate?.horizon || result?.end || 20} ${result?.unitLabel || ''}`,
    comparisonPlan: claimSpec.predicate?.kind === 'comparative' ? '控制同种子与其余变量不变，比较自变量低/高两档' : null,
    provenance: claimSpec.provenance || meta.zhihuSource,
  };
}

const METRIC_SWITCH_DEFAULTS = {
  involution: {
    grinderDelta: { op: '<', threshold: 0 },
    finalGrinders: { op: '<=', threshold: 10 },
    grinderRatio: { op: '<', threshold: 0.5 },
    wellbeingDelta: { op: '>', threshold: 0 },
  },
  echo: {
    polarization: { op: '<', threshold: 0.44 },
    extremeCount: { op: '<=', threshold: 10 },
    crossRatio: { op: '>=', threshold: 0.25 },
    stdDev: { op: '<', threshold: 0.35 },
  },
  wealth: {
    gini: { op: '<', threshold: 0.40 },
    top4Share: { op: '<', threshold: 0.35 },
    brokeCount: { op: '<=', threshold: 4 },
  },
  queue: {
    worseCount: { op: '==', threshold: 0 },
    meanDelta: { op: '<=', threshold: 0 },
    maxDelta: { op: '<=', threshold: 0 },
  },
};

function buildWagerPromptForMetric(wId, metric, predLabel) {
  const table = {
    involution: {
      grinderDelta: {
        wagerPrompt: '64 人办公室演化 20 周后，你押卷王人数会比开局 4 人更少（终局 - 开局 < 0）吗？',
        believeLabel: '我信：卷王比开局 4 人更少',
        doubtLabel: '不信：卷王不会比开局更少',
      },
      finalGrinders: {
        wagerPrompt: '64 人办公室演化 20 周后，你押终局卷王人数能压在 10 人以内（≤ 10 人）吗？',
        believeLabel: '我信：终局卷王 ≤ 10 人',
        doubtLabel: '不信：终局卷王超过 10 人',
      },
      grinderRatio: {
        wagerPrompt: '64 人办公室演化 20 周后，你押终局卷王占比能低于 50%（< 50%）吗？',
        believeLabel: '我信：卷王占比 < 50%',
        doubtLabel: '不信：卷王占比 ≥ 50%',
      },
      wellbeingDelta: {
        wagerPrompt: '64 人办公室演化 20 周后，你押「团队福利变化 > 0」（比开局更有福祉感）会成立吗？',
        believeLabel: '我信：团队福利变化 > 0',
        doubtLabel: '不信：团队福利没有变好（≤ 0）',
      },
    },
    echo: {
      polarization: {
        wagerPrompt: '42 位开局 0 极端网友讨论 24 轮，你押极化指数会保持温和（< 0.44）吗？',
        believeLabel: '我信：保持温和（极化 < 0.44）',
        doubtLabel: '不信：会陷入茧房（≥ 0.44）',
      },
      extremeCount: {
        wagerPrompt: '42 位网友讨论 24 轮后，你押极端观点人数能控制在 10 人以内（≤ 10 人）吗？',
        believeLabel: '我信：极端人数 ≤ 10 人',
        doubtLabel: '不信：极端人数 > 10 人',
      },
      crossRatio: {
        wagerPrompt: '42 位网友讨论 24 轮后，你押跨阵营互动占比能保持在 25% 以上（≥ 25%）吗？',
        believeLabel: '我信：跨阵营互动 ≥ 25%',
        doubtLabel: '不信：跨阵营互动 < 25%',
      },
      stdDev: {
        wagerPrompt: '42 位网友讨论 24 轮后，你押观点标准差会保持温和（< 0.35）吗？',
        believeLabel: '我信：观点标准差 < 0.35',
        doubtLabel: '不信：观点标准差 ≥ 0.35',
      },
    },
    wealth: {
      gini: {
        wagerPrompt: '36 人硬币局 60 轮后，你押基尼系数能压在均衡线以内（< 0.40）吗？',
        believeLabel: '我信：保持均衡（基尼 < 0.40）',
        doubtLabel: '不信：分化突破 0.40',
      },
      top4Share: {
        wagerPrompt: '36 人硬币局 60 轮后，你押前 4 名掌握财富占比会低于 35%（< 35%）吗？',
        believeLabel: '我信：前 4 占比 < 35%',
        doubtLabel: '不信：前 4 占比 ≥ 35%',
      },
      brokeCount: {
        wagerPrompt: '36 人硬币局 60 轮后，你押低资产困窘人数能压在 4 人以内（≤ 4 人）吗？',
        believeLabel: '我信：困窘人数 ≤ 4 人',
        doubtLabel: '不信：困窘人数 > 4 人',
      },
    },
    queue: {
      worseCount: {
        wagerPrompt: '同批 36 位顾客、相同窗口，你押「等待变慢人数 = 0」（没人被拖慢）能成立吗？',
        believeLabel: '我信：无人变慢（0 人）',
        doubtLabel: '不信：有人会被拖慢（> 0 人）',
      },
      meanDelta: {
        wagerPrompt: '同批 36 位顾客、相同窗口，你押平均等待变化能不差于先到先服务（≤ 0s）吗？',
        believeLabel: '我信：平均等待不增（≤ 0s）',
        doubtLabel: '不信：平均等待反而变长（> 0s）',
      },
      maxDelta: {
        wagerPrompt: '同批 36 位顾客、相同窗口，你押最长等待变化能不差于先到先服务（≤ 0s）吗？',
        believeLabel: '我信：最长等待不增（≤ 0s）',
        doubtLabel: '不信：最长等待被明显拉长',
      },
    },
  };
  return table[wId]?.[metric] || {
    wagerPrompt: `演化结束后，你押新判据「${predLabel}」会成立吗？`,
    believeLabel: `我信：${predLabel}`,
    doubtLabel: '不信：未达到该判据',
  };
}

function renderMetricSwitcher() {
  const sel = $('#metric-switch-select');
  const mMap = WORLD_METRICS[worldId] || {};
  const curMetric = claimSpec?.predicate?.metric || Object.keys(mMap)[0];
  sel.innerHTML = Object.entries(mMap).map(([k, m]) => `
    <option value="${esc(k)}" ${k === curMetric ? 'selected' : ''}>${esc(m.label)}</option>
  `).join('');
  sel.disabled = claimSpec?.predicate?.kind === 'comparative';
  sel.title = sel.disabled ? '比较命题固定按控制变量对比该核心指标' : '点击可现场切换检验指标并重判';
}

function renderParsePreview() {
  const meta = getWorldMeta(worldId);
  const p = claimSpec.predicate;
  const lockedKeys = Object.keys(claimSpec.premises?.locked || {});
  const lockedText = lockedKeys.length
    ? lockedKeys.map(k => {
        const ctrl = meta.controls.find(c => c.key === k);
        return `${ctrl ? ctrl.label : k}=${claimSpec.premises.locked[k]}${ctrl ? ctrl.unit.trim() : ''}`;
      }).join('、')
    : '同批样本与共享资源';

  $('#predicate-bar').innerHTML = `
    <span>判据：<code>${esc(p.label)}</code></span>
    <span>锁定前提：<code>${esc(lockedText)}</code></span>
  `;
  renderMetricSwitcher();

  const prov = claimSpec.provenance || meta.zhihuSource;
  $('#provenance-pill').textContent = claimSpec.isProxy ? '已确认代理假设' : (prov?.badge || '内置归纳示例');
  const linkEl = $('#zhihu-source-link');
  if (prov?.questionUrl) {
    linkEl.href = prov.questionUrl;
    linkEl.textContent = prov.linkLabel || '浏览知乎相关讨论检索 ↗';
    linkEl.hidden = false;
  } else {
    linkEl.hidden = true;
  }

  const an = buildEffectiveAnalysis();
  const extHtml = (an.extractedConditions || []).map(x => `<li>${esc(x)}</li>`).join('');
  const omHtml = (an.omittedConditions || []).map(o => `<li><strong>${esc(o.term)}</strong>：${esc(o.reason)}</li>`).join('');
  const mapRows = (prov?.mapping || meta.zhihuSource?.mapping || []).map(m => `
    <div class="parse-mapping-item">
      <strong>原讨论视角：</strong>${esc(m.source)} → <strong>沙盘简化：</strong>${esc(m.modeled)}（<em>省略：${esc(m.simplified)}</em>）
    </div>
  `).join('');

  $('#parse-detail-panel').innerHTML = `
    <div class="parse-row"><strong>命题类型与探索任务：</strong>${esc(an.claimType)} · ${esc(meta.explorationTask)}</div>
    ${claimSpec.isProxy && claimSpec.proxyAssumption ? `<div class="parse-row"><strong>已确认代理假设：</strong>${esc(claimSpec.proxyAssumption)}</div>` : ''}
    <div class="parse-row"><strong>已提取为模型条件：</strong><ul>${extHtml}</ul></div>
    <div class="parse-row"><strong>观察范围与阈值依据：</strong>${esc(an.observationScope)}；${esc(an.thresholdBasis)}</div>
    <div class="parse-row"><strong>模型简化与遗漏条件：</strong><ul>${omHtml}</ul></div>
    <div class="parse-mapping-box">
      <div class="parse-mapping-item"><strong>讨论来源（${esc(prov?.badge || '说明')}）：</strong>${esc(prov?.excerpt || claimSpec.claimText)}</div>
      ${mapRows}
      <div class="parse-mapping-item">注：内置示例仅归纳常见社区讨论逻辑，不代表具体某位答主全文立场；所有模拟数值均为确定性模型产出。</div>
    </div>
  `;
}

function formatChoiceButtonHtml(rawLabel) {
  const text = String(rawLabel || '').trim();
  const m = text.match(/^(.+?)（(.+)）$/) || text.match(/^(.+?)：(.+)$/);
  if (m) {
    return `<span class="choice-main">${esc(m[1].trim())}</span><span class="choice-sub">${esc(m[2].trim())}</span>`;
  }
  return `<span class="choice-main">${esc(text)}</span>`;
}

function renderStepRibbon() {
  const step1Ok = claimSpec?.supported !== false;
  const s1 = $('#step-1'), n1 = $('#step-num-1');
  s1.classList.toggle('done', step1Ok);
  s1.classList.toggle('active', !step1Ok);
  n1.textContent = step1Ok ? '✓' : '1';

  const isRunning = stagePhase === 'simulating';
  const isRevealed = stagePhase === 'revealed';

  const s2 = $('#step-2'), n2 = $('#step-num-2');
  s2.classList.toggle('done', isRunning || isRevealed);
  s2.classList.toggle('active', stagePhase === 'awaiting_wager');
  n2.textContent = (isRunning || isRevealed) ? '✓' : '2';

  const s3 = $('#step-3'), n3 = $('#step-num-3');
  s3.classList.toggle('done', isRevealed);
  s3.classList.toggle('active', isRunning);
  n3.textContent = isRevealed ? '✓' : '3';

  const s4 = $('#step-4'), n4 = $('#step-num-4');
  s4.classList.toggle('done', isRevealed && hasExploredRule);
  s4.classList.toggle('active', isRevealed && !hasExploredRule);
  n4.textContent = (isRevealed && hasExploredRule) ? '✓' : '4';

  const s5 = $('#step-5'), n5 = $('#step-num-5');
  s5.classList.toggle('done', isRevealed && hasExploredRule);
  s5.classList.toggle('active', isRevealed && hasExploredRule);
  n5.textContent = (isRevealed && hasExploredRule) ? '✓' : '5';

  let mobileText = '第 2/5 步 · 做出预测';
  if (!step1Ok) mobileText = '第 1/5 步 · 澄清命题前提';
  else if (isRunning) mobileText = '第 3/5 步 · 观察演化过程';
  else if (isRevealed && !hasExploredRule) mobileText = '第 4/5 步 · 解释原因并尝试干预';
  else if (isRevealed) mobileText = '第 5/5 步 · 同种子 A/B 干预对照';
  $('#step-mobile-text').textContent = mobileText;
}

const WORLD_UNIT_NOUNS = {
  involution: '个工位',
  echo: '位网友',
  wealth: '位玩家',
  queue: '位顾客',
};

function formatFirstDivCta(fd, unitLabel, wId) {
  if (!fd) return '本次对照未出现分叉';
  const noun = WORLD_UNIT_NOUNS[wId] || '个个体';
  const timePrefix = wId === 'queue' ? `时刻 ${fd.time} 秒` : `第 ${fd.time} ${unitLabel}`;
  if ((fd.batchCount || 1) > 1) {
    return `★ 看${timePrefix}：哪 ${fd.batchCount} ${noun}率先变了`;
  }
  return `★ 看${timePrefix}：${fd.name}率先变了`;
}

function updateComparisonContext() {
  const meta = getWorldMeta(worldId);
  // Check if user diverged from baselineParams, active claim is comparative, or user already explored & returned to identical baseline!
  const paramChanged = meta.controls.some(c => params[c.key] !== baselineParams[c.key]);
  if (paramChanged) {
    const syncBase = { ...baselineParams, seed: params.seed };
    abComparison = compareCounterfactual(worldId, syncBase, params, claimSpec);
  } else if (claimSpec.predicate?.kind === 'comparative' && result?.comparative) {
    const { controlKey, lowValue, highValue } = claimSpec.predicate;
    abComparison = compareCounterfactual(
      worldId,
      { ...params, [controlKey]: lowValue },
      { ...params, [controlKey]: highValue },
      claimSpec
    );
  } else if (hasExploredRule && stagePhase === 'revealed') {
    const syncBase = { ...baselineParams, seed: params.seed };
    abComparison = compareCounterfactual(worldId, syncBase, params, claimSpec);
  } else {
    abComparison = null;
    abViewActive = false;
  }

  const hasAb = Boolean(abComparison);
  const hasRealDelta = Boolean(abComparison && (abComparison.changedControls.length > 0 || claimSpec.predicate?.kind === 'comparative'));
  const fd = abComparison?.firstDivergence || null;
  $('#plate-mode-bar').hidden = stagePhase !== 'revealed' || !hasRealDelta;
  $('#mode-ab-btn').hidden = !hasRealDelta;
  $('#mode-single-btn').classList.toggle('active', !abViewActive);
  $('#mode-ab-btn').classList.toggle('active', abViewActive);
  $('#jump-diverge-btn').hidden = !hasRealDelta || !abViewActive || !fd;
  if (fd) {
    const tText = worldId === 'queue' ? `${fd.time}s` : `第${fd.time}${result.unitLabel}`;
    $('#jump-diverge-btn').textContent = (fd.batchCount || 1) > 1
      ? `★ 跳至首批分叉 (${tText} · ${fd.batchCount}人)`
      : `★ 跳至分叉 (${tText})`;
  }
  $('#canvas-frame').classList.toggle('ab-active', abViewActive && hasRealDelta);

  const witnessQuickBar = $('#witness-quick-bar');
  const witnessDivBtn = $('#witness-diverge-btn');
  const witnessPatchBtn = $('#witness-try-patch-btn');
  if (witnessQuickBar && witnessDivBtn && witnessPatchBtn) {
    const isRev = stagePhase === 'revealed';
    const showDiv = isRev && hasRealDelta && Boolean(fd);
    witnessQuickBar.hidden = !isRev;
    witnessDivBtn.hidden = !showDiv;
    if (showDiv) {
      witnessDivBtn.textContent = formatFirstDivCta(fd, result.unitLabel, worldId);
    }
    witnessPatchBtn.hidden = !isRev || showDiv;
  }

  // Also show A/B diff card even after restoring identical params (so "本次对照未出现分叉" can be seen directly!)
  if (abComparison) {
    $('#ab-diff-card').hidden = false;
    $('#ab-change-line').textContent = claimSpec.predicate?.kind === 'comparative' && !paramChanged
      ? `控制变量 A/B 对照 · ${abComparison.changeTag}`
      : `同种子 #${abComparison.seed} · ${abComparison.changeTag}`;

    const ctaBtn = $('#ab-primary-cta-btn');
    if (fd) {
      ctaBtn.disabled = false;
      ctaBtn.textContent = formatFirstDivCta(fd, result.unitLabel, worldId);
      $('#ab-first-div').textContent = (fd.batchCount || 1) > 1
        ? `首批分叉（${worldId === 'queue' ? fd.time + ' 秒' : '第 ' + fd.time + ' ' + result.unitLabel} · 共 ${fd.batchCount} 个同期变）：${fd.name} 为其中一位（方案1「${fd.stateA}」 vs 方案2「${fd.stateB}」）`
        : `首个分叉：${fd.name}（${worldId === 'queue' ? fd.time + ' 秒' : '第 ' + fd.time + ' ' + result.unitLabel}：方案1「${fd.stateA}」 vs 方案2「${fd.stateB}」）`;
    } else {
      ctaBtn.disabled = true;
      ctaBtn.textContent = '本次对照未出现分叉';
      $('#ab-first-div').textContent = '本次对照未出现分叉';
    }
    $('#ab-diffusion-story').textContent = abComparison.diffusionStory;
  } else {
    $('#ab-diff-card').hidden = true;
  }
}

function renderWorkbench() {
  const meta = getWorldMeta(worldId);
  $('#patch-input').placeholder = meta.patchPlaceholder || '输入你想修改的条件或参数…';

  // Single-variable presets (guaranteed 1 parameter difference from baselineParams!)
  const presets = SINGLE_VAR_PRESETS[worldId] || [];
  $('#single-var-chips').innerHTML = presets.map((pt, idx) => `
    <button type="button" class="patch-chip" data-single-idx="${idx}" title="${esc(pt.desc)}">${esc(pt.label)}</button>
  `).join('');

  // Render bounded minimal intervention metadata & user's current status
  const budgetVal = Number($('#min-budget-slider').value || 0);
  $('#min-budget-out').textContent = budgetVal === 0 ? '不限' : `≤ ${budgetVal}`;
  const previewMin = searchMinimalIntervention(worldId, baselineParams, params, budgetVal > 0 ? budgetVal : null, claimSpec);
  $('#min-scope-desc').textContent = `搜索范围：${previewMin.scopeDesc}`;
  $('#min-cost-formula').textContent = previewMin.costFormula;
  $('#min-user-status').textContent = `你当前方案相对基准成本 = ${previewMin.userCost} ｜ 5 个抽样种子中达标 ${previewMin.userPassCount} / ${previewMin.seedTotal}（目标：${previewMin.targetDesc}）`;
}

function renderStagePhaseUI() {
  renderStepRibbon();
  const isRevealed = stagePhase === 'revealed';
  const isRunning = stagePhase === 'simulating';

  $('#spread-primary').classList.toggle('phase-active', stagePhase !== 'awaiting_wager');
  $('#wager-card').hidden = stagePhase !== 'awaiting_wager';
  $('#running-card').hidden = !isRunning;
  $('#verdict-card').hidden = !isRevealed;
  $('#canvas-witness-strip').hidden = !isRevealed;
  // Single-focus discipline: hide intervention workbench before reveal so nothing competes with prediction!
  $('#intervention-workbench').hidden = !isRevealed;

  $('#spread2-veil').hidden = isRevealed;
  $('#spread2-content').hidden = !isRevealed;

  if (stagePhase === 'awaiting_wager') {
    $('#wager-question').textContent = claimSpec.wagerPrompt;
    $('#wager-believe-btn').innerHTML = formatChoiceButtonHtml(claimSpec.believeLabel);
    $('#wager-doubt-btn').innerHTML = formatChoiceButtonHtml(claimSpec.doubtLabel);
    $('#claim-text').classList.remove('struck');
    updateComparisonContext();
    return;
  }

  if (isRunning) {
    const rawChoice = wagerChoice === 'believe' ? claimSpec.believeLabel : claimSpec.doubtLabel;
    const choiceLabel = String(rawChoice || '').split(/[（：]/)[0].trim();
    $('#running-wager-badge').textContent = `已预测「${choiceLabel}」· 正在演化`;
    $('#claim-text').classList.remove('struck');
    updateRunningProgress();
    updateComparisonContext();
    return;
  }

  // Beat 4 & 5: Revealed state
  updateComparisonContext();

  const v = result.verdict;
  const strikeClaim = v.status === 'counterexample_found' && !v.premiseModified;
  $('#claim-text').classList.toggle('struck', strikeClaim);

  let wagerLine = '确定性模拟结果与原因解释';
  if (wagerChoice === 'believe' && !v.premiseModified) {
    wagerLine = v.predicatePassed ? '你预测「我信」—— 当前模拟条件支持你的判断' : '你预测「我信」—— 当前模拟条件出现反例';
  } else if (wagerChoice === 'doubt' && !v.premiseModified) {
    wagerLine = v.predicatePassed ? '你预测「不信」—— 这次模拟条件支持原命题' : '你预测「不信」—— 准确预判了反例出现';
  } else if (v.premiseModified) {
    wagerLine = '前提已变更 · 新规则反事实对照';
  }

  $('#wager-result-tag').textContent = wagerLine;
  $('#verdict-headline').textContent = v.shortHeadline || v.headline;

  const scopeEl = $('#premise-scope-banner');
  scopeEl.textContent = v.scopeLabel;
  scopeEl.classList.toggle('modified', v.premiseModified);

  // Surface unified A/B contrast explanation directly in right-column summary when in A/B mode!
  $('#verdict-summary').textContent = (abViewActive && abComparison?.contrastSummary)
    ? abComparison.contrastSummary
    : v.summary;

  const stamp = $('#verdict-stamp');
  stamp.textContent = v.stampText;
  stamp.className = `rubber-stamp ${v.stampTone === 'good' ? 'good' : v.stampTone === 'neutral' ? 'neutral' : ''}`;

  $('#metric-strip').innerHTML = result.metrics.map(m => `
    <div class="metric-chip">
      <span class="metric-chip-label">${esc(m.label)}</span>
      <span class="metric-chip-val ${m.tone}">${esc(m.value)}</span>
      <span class="metric-chip-sub">${esc(m.detail)}</span>
    </div>
  `).join('');

  // Render unified exploration lens + key witness directly under canvas
  $('#witness-name').textContent = result.witness.name;
  $('#witness-badge').textContent = result.witness.badge;
  $('#witness-story').textContent = result.witness.story;

  const lens = result.explorationLens;
  const lensEl = $('#lens-inline');
  if (lens) {
    lensEl.hidden = false;
    lensEl.innerHTML = `
      <div><strong>${esc(lens.title)}</strong>（${esc(lens.badge)}）</div>
      <ul class="lens-inline-points">${lens.points.map(pt => `<li>${esc(pt)}</li>`).join('')}</ul>
    `;
  } else {
    lensEl.hidden = true;
  }

  // Auto-open Transfer Quiz once user completes an intervention!
  if (hasExploredRule && $('#quiz-details') && !$('#quiz-details').dataset.userClosed) {
    $('#quiz-details').open = true;
  }

  renderWorkbench();
  renderTransferQuiz();
  renderPhaseMap();
  renderTrendChart();
}

function updateRunningProgress() {
  if (!result) return;
  const pct = Math.round((time / Math.max(1, result.end)) * 100);
  $('#running-progress-fill').style.width = `${pct}%`;
  $('#running-status').textContent = `正在逐步演化：第 ${Math.round(time)} / ${result.end} ${result.unitLabel}（${pct}%），到达终局后揭示原因并开放单变量对照…`;
}

function renderWitnessJumps() {
  const wrap = $('#witness-jumps');
  if (stagePhase !== 'revealed') { wrap.innerHTML = ''; return; }
  if (worldId === 'queue' && result.witness && result.witness.arrival !== undefined) {
    wrap.innerHTML = `
      <button type="button" class="jump-pill" data-jump="${result.witness.arrival}">到达 ${result.witness.arrival}s</button>
      <button type="button" class="jump-pill" data-jump="${result.witness.aEnd}">FIFO取餐 ${result.witness.aEnd}s</button>
      <button type="button" class="jump-pill" data-jump="${result.witness.bStart}">现规则开做 ${result.witness.bStart}s</button>
    `;
  } else if (result.witness) {
    wrap.innerHTML = `<button type="button" class="jump-pill" data-jump="${result.witness.keyTime}">⌖ 关键刻 (${result.witness.keyTime}${result.unitLabel})</button>`;
  } else {
    wrap.innerHTML = '';
  }
}

function renderTransferQuiz() {
  const quiz = WORLD_TRANSFER_QUIZZES[worldId];
  if (!quiz) return;
  const worldDone = learningLog.filter(x => x.worldId === worldId && x.allCorrect).length;
  $('#learning-log-stat').textContent = `本机已记录 ${learningLog.length} 次迁移校验（本沙盘全对 ${worldDone} 次）`;
  $('#quiz-q1').textContent = quiz.question;
  $('#quiz-q2').textContent = quiz.premiseQuestion;
  $('#quiz-pred-opts').innerHTML = quiz.predOptions.map(o => `
    <button type="button" class="quiz-opt-btn ${quizState.pred === o.id ? 'selected' : ''}" data-quiz-pred="${o.id}">${esc(o.label)}</button>
  `).join('');
  $('#quiz-premise-opts').innerHTML = quiz.premiseOptions.map(o => `
    <button type="button" class="quiz-opt-btn ${quizState.premise === o.id ? 'selected' : ''}" data-quiz-prem="${o.id}">${esc(o.label)}</button>
  `).join('');
}

function renderPhaseMap() {
  phase = scanPhaseBoundary(worldId, params, claimSpec, 5);
  $('#phase-tally').textContent = phase.tallyLabel;
  $('#phase-summary').textContent = phase.summary;
  $('#phase-x-label').textContent = `${phase.xAxis.label} →`;
  $('#phase-y-label').textContent = phase.yAxis.label;

  $('#phase-y-ticks').innerHTML = phase.yAxis.values.map(v => `<span>${v}${phase.yAxis.unit}</span>`).join('');
  $('#phase-x-ticks').innerHTML = phase.xAxis.values.map(v => `<span>${v}${phase.xAxis.unit}</span>`).join('');

  $('#phase-grid').innerHTML = phase.cells.map((cell, idx) => {
    const isCurrent = params[phase.xAxis.key] === cell.xv && params[phase.yAxis.key] === cell.yv;
    const cls = cell.stability === 'stable_fail' ? 'bad' : cell.stability === 'stable_pass' ? 'good' : 'mixed';
    const mark = cell.stability === 'stable_fail' ? '×' : cell.stability === 'stable_pass' ? '✓' : '~';
    const ariaStatus = cell.premiseModified ? '新规则对照' : '原前提检验';
    return `
      <button
        type="button"
        class="phase-cell ${cls} ${cell.isBoundary ? 'boundary' : ''} ${isCurrent ? 'current' : ''}"
        data-phase-idx="${idx}"
        title="${esc(phase.xAxis.label)}=${cell.xv}${phase.xAxis.unit}, ${esc(phase.yAxis.label)}=${cell.yv}${phase.yAxis.unit}（${ariaStatus}）：${cell.subLabel}"
        aria-label="${esc(phase.xAxis.label)} ${cell.xv}${phase.xAxis.unit}，${esc(phase.yAxis.label)} ${cell.yv}${phase.yAxis.unit}，${ariaStatus} ${cell.subLabel}"
      >
        <span class="phase-cell-mark">${mark}</span>
        <span class="phase-cell-sub">${esc(cell.subLabel)}</span>
      </button>
    `;
  }).join('');
}

function renderTrendChart() {
  const s = result.series;
  const maxV = Math.max(10, ...s.map(pt => Math.max(pt.a, pt.b)));
  const xAt = t => 36 + (t / Math.max(1, result.end)) * 366;
  const yAt = v => 132 - (v / maxV) * 108;
  const pathOf = key => s.map((pt, i) => `${i ? 'L' : 'M'}${xAt(pt.t).toFixed(1)},${yAt(pt[key]).toFixed(1)}`).join(' ');

  $('#chart-legend').innerHTML = `
    <span><i style="background:${INK.blue}"></i>${esc(result.seriesLabels.a)}</span>
    <span><i style="background:${INK.red}"></i>${esc(result.seriesLabels.b)}</span>
  `;

  const gridLines = [0, 0.5, 1].map(f => {
    const y = (132 - f * 108).toFixed(1);
    return `<line x1="36" x2="402" y1="${y}" y2="${y}" stroke="#D6CCB9" stroke-dasharray="3 4"/><text x="30" y="${Number(y) + 4}" text-anchor="end" fill="#554E45" font-size="11" font-family="monospace">${Math.round(maxV * f)}</text>`;
  }).join('');

  $('#trend-svg').innerHTML = `
    ${gridLines}
    <path d="${pathOf('a')}" fill="none" stroke="${INK.blue}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${pathOf('b')}" fill="none" stroke="${INK.red}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <line id="trend-cursor" x1="${xAt(time).toFixed(1)}" x2="${xAt(time).toFixed(1)}" y1="18" y2="136" stroke="#1D1B18" stroke-width="1.5" stroke-dasharray="3 3"/>
    <text x="36" y="149" fill="#554E45" font-size="11" font-family="monospace">0${result.unitLabel}</text>
    <text x="402" y="149" text-anchor="end" fill="#554E45" font-size="11" font-family="monospace">${result.end}${result.unitLabel}</text>
  `;
}

function renderFrame() {
  if (!result) return;
  const slider = $('#time-slider');
  slider.max = result.end;
  slider.value = Math.round(time);
  $('#time-readout').textContent = `第 ${Math.round(time)} / ${result.end} ${result.unitLabel}`;
  stage.render(result, time, highlightId, abViewActive ? abComparison : null);

  if (stagePhase === 'simulating') updateRunningProgress();

  const cur = $('#trend-cursor');
  if (cur) {
    const cx = (36 + (time / Math.max(1, result.end)) * 366).toFixed(1);
    cur.setAttribute('x1', cx);
    cur.setAttribute('x2', cx);
  }
}

function pause() {
  playing = false;
  cancelAnimationFrame(animFrame);
  $('#play-btn').textContent = '▶ 推演';
}

function finishReveal() {
  stagePhase = 'revealed';
  if (claimSpec.predicate?.kind === 'comparative') abViewActive = true;
  renderStagePhaseUI();
  renderWitnessJumps();
  renderFrame();
}

function play() {
  if (playing) return pause();
  if (time >= result.end) time = 0;
  if (stagePhase === 'awaiting_wager') {
    wagerChoice = wagerChoice || 'skip';
    stagePhase = 'simulating';
    renderStagePhaseUI();
  }
  playing = true;
  lastTick = performance.now();
  $('#play-btn').textContent = '❚❚ 暂停';

  const basePerSec = worldId === 'queue' ? 42 : worldId === 'wealth' ? 9.5 : 3.6;
  function step(now) {
    if (!playing) return;
    const dt = Math.min(0.15, (now - lastTick) / 1000);
    lastTick = now;
    time = Math.min(result.end, time + dt * basePerSec * speed);
    renderFrame();
    if (time >= result.end) {
      pause();
      if (stagePhase !== 'revealed') finishReveal();
    } else {
      animFrame = requestAnimationFrame(step);
    }
  }
  animFrame = requestAnimationFrame(step);
}

function rebuild({ nextPhase = null, initialTime = null, compileNote = null } = {}) {
  pause();
  $('#unsupported-card').hidden = true;
  document.body.classList.remove('has-unsupported');
  const meta = getWorldMeta(worldId);
  params = normalizeWorldParams(worldId, params);
  result = runWorld(worldId, params, claimSpec);
  highlightId = null;
  $('#picked-chip').hidden = true;

  if (nextPhase) stagePhase = nextPhase;
  if (stagePhase === 'awaiting_wager') wagerChoice = null;

  if (initialTime !== null) {
    time = Math.max(0, Math.min(result.end, initialTime));
  } else if (stagePhase === 'awaiting_wager') {
    time = 0;
  } else {
    time = worldId === 'queue' ? Math.min(80, result.end) : result.end;
  }

  $('#world-context').textContent = meta.context;
  $('#claim-text').textContent = `「${claimSpec.claimText}」`;
  renderParsePreview();

  if (compileNote !== null) {
    $('#compile-note').textContent = compileNote;
    $('#compile-note').hidden = !compileNote;
  }

  renderTabs();
  syncSliders();
  renderStagePhaseUI();
  renderWitnessJumps();
  renderFrame();
  updateNotesCount();

  if (location.hash.startsWith('#e=')) {
    history.replaceState(null, '', `#e=${encodeWorldState({ worldId, params, claimSpec })}`);
  }
}

function placeWager(choice) {
  wagerChoice = choice;
  stagePhase = 'simulating';
  time = 0;
  renderStagePhaseUI();
  renderWitnessJumps();
  renderFrame();
  play();
}

function applyBaselineSyncedParams(newParams, feedbackMsg = '') {
  params = normalizeWorldParams(worldId, newParams);
  hasExploredRule = true;
  abViewActive = true;
  minSearchResult = null;
  $('#min-result-box').hidden = true;
  wagerChoice = wagerChoice || 'skip';
  rebuild({ nextPhase: 'revealed', initialTime: worldId === 'queue' ? Math.min(80, result.end) : result.end });
  if (feedbackMsg) $('#patch-feedback').textContent = feedbackMsg;
}

async function applyRulePatch(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return toast('请先输入一句规则改动');

  cancelInFlightCompile();
  const seq = compileSeq;
  const reqWorldId = worldId;
  activeCompileAbort = new AbortController();

  $('#patch-submit').disabled = true;
  $('#patch-submit').textContent = '编译中…';
  $('#patch-feedback').textContent = '正在对照原前提并编译规则…';

  let res;
  try {
    res = await compileWithAdapter({
      mode: 'patch',
      text,
      worldId: reqWorldId,
      currentParams: params,
      customApiKey: sessionApiKey,
      customBaseUrl: sessionApiBase,
      customModel: sessionApiModel,
      signal: activeCompileAbort.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== compileSeq) return;
    $('#patch-submit').disabled = false;
    $('#patch-submit').textContent = '对照';
    $('#patch-feedback').textContent = '编译请求已取消或失败';
    return;
  }

  if (seq !== compileSeq || reqWorldId !== worldId) return;
  activeCompileAbort = null;
  $('#patch-submit').disabled = false;
  $('#patch-submit').textContent = '对照';

  if (!res.ok) {
    if (res.rateLimited) {
      const msg = res.errors?.[0] || '请求过于频繁，请稍后再试';
      $('#patch-feedback').textContent = msg;
      return toast(msg);
    }
    $('#patch-feedback').textContent = `校验未通过：${(res.errors || []).join('；')}`;
    return toast('规则未通过 Schema 校验');
  }
  if (!res.changed) {
    $('#patch-feedback').textContent = res.patchSummary || '当前参数未发生变化（保留原值）';
    return toast('未检测到新参数变化');
  }

  const sourceTag = res.engineSource === 'local-compiler' ? '离线编译' : res.engineSource;
  const notice = res.fallbackNotice ? `（${res.fallbackNotice}）` : '';
  applyBaselineSyncedParams(res.params, `✓ ${res.patchSummary}（${sourceTag}）${notice}`);
  $('#patch-input').value = '';
}

function renderUnsupportedBanner(compiled, rawText) {
  pause();
  const clarify = Boolean(compiled.needsClarification);
  const proxyReq = Boolean(compiled.requiresProxyConfirmation);
  const distillReq = Boolean(compiled.requiresDistillConfirmation);
  const predReq = Boolean(compiled.requiresPredicateConfirmation);
  $('#unsupported-kicker').textContent = predReq
    ? '判据边界与极性确认 · 防止模型擅自改写「减少 / 不高于 / 持平」口径'
    : proxyReq
    ? '代理变量确认 · 防止把模糊概念当成等价规则'
    : distillReq
    ? '长段讨论提炼确认 · 先核对原句与拟检验命题'
    : clarify
    ? '前提与结果双向校验 · 存在未建模变量'
    : '超出 4 套沙盘范围 · 拒绝强行裁决';
  $('#unsupported-stamp').textContent = predReq ? '需确认判据' : proxyReq ? '需确认代理' : distillReq ? '需确认提炼' : clarify ? '需澄清前提' : '无法判断';
  $('#unsupported-title').textContent = `${predReq ? '确认检验判据' : proxyReq ? '确认映射假设' : distillReq ? '确认 AI 提炼命题' : clarify ? '暂不裁决' : '无法判断'}：「${rawText.slice(0, 60)}${rawText.length > 60 ? '…' : ''}」`;
  $('#unsupported-reason').textContent = compiled.fallbackNotice
    ? `${compiled.unsupportedReason}（${compiled.fallbackNotice}）`
    : compiled.unsupportedReason;

  const an = compiled.analysis;
  if (an && (an.omittedConditions?.length || an.extractedConditions?.length)) {
    $('#clarify-analysis').hidden = false;
    const omittedLines = (an.omittedConditions || []).map(o => `<li><strong>${esc(o.term)}：</strong>${esc(o.reason)}</li>`).join('');
    $('#clarify-analysis').innerHTML = `
      <div><strong>${predReq ? '双方判据对比' : distillReq ? '原段 → 拟检验核对' : '已提取条件'}：</strong>${esc((an.extractedConditions || []).join('；') || '无')}</div>
      <ul>${omittedLines}</ul>
    `;
  } else {
    $('#clarify-analysis').hidden = true;
  }

  const proxies = compiled.clarificationProxies || [];
  if (proxies.length) {
    $('#clarify-proxies').hidden = false;
    $('#clarify-proxies').innerHTML = `
      <span class="kicker-ink">${predReq ? '请明确点选你要检验的判据后再盖章（绝不静默切换极性）：' : proxyReq ? '请明确选择是否采纳以下代理假设（不会未经你确认直接跑模型）：' : distillReq ? '请核对并确认是否按 AI 提炼命题运行（或改选其他规范表述）：' : '可选替代实验（由你确认替换前提，绝不悄悄偷换）：'}</span>
      ${proxies.map(px => `
        <button
          type="button"
          class="patch-chip ${(px.confirmProxy || px.confirmDistill || px.confirmedPredicate) ? 'ink-btn-accent' : ''}"
          data-proxy-claim="${esc(px.text)}"
          data-confirm-proxy="${px.confirmProxy ? '1' : '0'}"
          data-confirm-distill="${px.confirmDistill ? '1' : '0'}"
          data-confirmed-predicate="${esc(px.confirmedPredicate ? JSON.stringify(px.confirmedPredicate) : '')}"
          data-original-excerpt="${esc(px.originalExcerpt || '')}"
          data-proxy-assumption="${esc(px.proxyAssumption || '')}"
        >${esc(px.label)}</button>
      `).join('')}
    `;
  } else {
    $('#clarify-proxies').hidden = true;
  }

  $('#unsupported-card').hidden = false;
  document.body.classList.add('has-unsupported');
  $('#unsupported-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function submitNewClaim(rawText, options = {}) {
  const text = String(rawText || '').trim();
  if (!text) return toast('请先输入一条观点');

  const isProxy = Boolean(options === true || options?.isProxy);
  const allowConfirmedProxy = Boolean(options?.allowConfirmedProxy);
  const allowConfirmedDistill = Boolean(options?.allowConfirmedDistill);
  const confirmedPredicate = options?.confirmedPredicate || null;
  const originalExcerpt = String(options?.originalExcerpt || '').trim();
  const proxyAssumption = String(options?.proxyAssumption || '');
  const userSourceUrl = String(options?.sourceUrl ?? $('#claim-source-url-input')?.value ?? '').trim();

  cancelInFlightCompile();
  const seq = compileSeq;
  activeCompileAbort = new AbortController();
  $('#claim-submit-btn').disabled = true;
  $('#claim-submit-btn').textContent = '正在编译校验…';

  let compiled;
  try {
    compiled = await compileWithAdapter({
      mode: 'claim',
      text,
      worldId,
      currentParams: params,
      customApiKey: sessionApiKey,
      customBaseUrl: sessionApiBase,
      customModel: sessionApiModel,
      allowConfirmedProxy,
      allowConfirmedDistill,
      confirmedPredicate,
      proxyAssumption,
      userSourceUrl,
      signal: activeCompileAbort.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== compileSeq) return;
    $('#claim-submit-btn').disabled = false;
    $('#claim-submit-btn').textContent = '按此解析进入实验 →';
    return toast('编译请求已取消');
  }

  if (seq !== compileSeq) return;
  activeCompileAbort = null;
  $('#claim-submit-btn').disabled = false;
  $('#claim-submit-btn').textContent = '按此解析进入实验 →';
  closeDialog($('#claim-dialog'));

  if (!compiled.ok) {
    if (compiled.rateLimited) {
      return toast(compiled.errors?.[0] || '请求过于频繁，请稍后再试');
    }
    return toast(`编译输出未通过校验：${(compiled.errors || []).join('；')}`);
  }

  if (compiled.supported === false) {
    renderUnsupportedBanner(compiled, text);
    toast(compiled.fallbackNotice || (compiled.requiresPredicateConfirmation ? '在线与本地判据有分歧，请先点选确认判据' : compiled.requiresProxyConfirmation ? '请先确认概念代理假设' : compiled.requiresDistillConfirmation ? '请核对并确认 AI 提炼命题' : compiled.needsClarification ? '检测到未建模变量，已暂停裁决' : '该命题超出 4 套沙盘范围，系统已诚实拒答'));
    return;
  }

  worldId = compiled.worldId;
  params = compiled.params;
  baselineParams = { ...params };
  claimSpec = compiled.claimSpec;
  if (isProxy || allowConfirmedProxy) claimSpec.isProxy = true;
  if (proxyAssumption && !claimSpec.proxyAssumption) claimSpec.proxyAssumption = proxyAssumption;
  if (originalExcerpt) {
    claimSpec.provenance = { ...(claimSpec.provenance || {}), excerpt: originalExcerpt.slice(0, 600) };
  }
  hasExploredRule = false;
  abComparison = null;
  abViewActive = false;
  minSearchResult = null;
  quizState = { pred: null, premise: null };
  mountedSlidersWorld = null;
  $('#patch-feedback').textContent = '';
  $('#min-result-box').hidden = true;
  $('#quiz-feedback').hidden = true;
  $('#zhihu-draft-box').hidden = true;
  if ($('#quiz-details')) {
    $('#quiz-details').open = false;
    delete $('#quiz-details').dataset.userClosed;
  }
  if ($('#lens-details')) $('#lens-details').open = false;
  const tag = compiled.engineSource === 'local-compiler' ? '离线规则' : compiled.engineSource;
  const prefix = claimSpec.isProxy ? '[已确认代理假设] ' : '';
  const noticeSuffix = compiled.fallbackNotice ? ` · ${compiled.fallbackNotice}` : '';
  rebuild({ nextPhase: 'awaiting_wager', initialTime: 0, compileNote: `${prefix}${compiled.reasoning || ''} [${tag}${noticeSuffix}]` });
  toast(compiled.fallbackNotice || `已载入「${getWorldMeta(worldId).tag}」实验，请先做预测`);
}

function updateModalLivePreview(rawText) {
  const box = $('#modal-live-preview');
  const txt = String(rawText || '').trim();
  if (!txt) {
    box.className = 'modal-live-preview';
    box.innerHTML = '<strong>实时语义解析预览：</strong>输入观点后，这里会立刻显示提取条件、未建模项（如工资/音乐口味）、代理假设确认及建议对照方式。';
    return;
  }
  const an = analyzeClaimSemantics(txt, null, { userSourceUrl: $('#claim-source-url-input')?.value?.trim() || '' });
  const hasOnlineAi = Boolean(sessionApiKey.trim() || serverAiReady);
  if (!an.supported && hasOnlineAi && an.outcomeEvalKind === 'unclear' && !an.isOutOfDomain && !an.hasUnmodeledCause && !an.requiresProxyConfirmation && txt.length >= 25) {
    box.className = 'modal-live-preview';
    box.innerHTML = `
      <div><strong>解析状态：</strong>已连接在线大模型 · 检测到口语长句或知乎讨论片段</div>
      <div><strong>处理方式：</strong>提交后将由在线模型提炼核心机制观点，并继续通过同一套白名单与合约校验（仍会拦截未建模前提/结果）。</div>
    `;
    return;
  }
  if (!an.supported) {
    box.className = 'modal-live-preview warn';
    box.innerHTML = `
      <div><strong>解析状态：</strong>${an.requiresProxyConfirmation ? '⚠ 检测到需要你确认的代理假设（提交后将弹窗确认）' : an.needsClarification ? '⚠ 检测到未建模前提或结果（提交后将暂停裁决）' : '⚠ 超出 4 套模型范围（提交后将拒绝判断）'}</div>
      <div><strong>原因：</strong>${esc(an.unsupportedReason)}</div>
    `;
    return;
  }
  box.className = 'modal-live-preview';
  box.innerHTML = `
    <div><strong>匹配机制：</strong>${esc(an.worldTag)} · <strong>题型：</strong>${esc(an.claimType)}</div>
    <div><strong>提取条件：</strong>${esc(an.extractedConditions.join('；'))}</div>
    <div><strong>检验指标：</strong>${esc(an.metricLabel)}</div>
    ${an.comparisonPlan ? `<div><strong>对照设计：</strong>${esc(an.comparisonPlan)}</div>` : ''}
    <div><strong>主要简化：</strong>${esc((an.omittedConditions || []).slice(0, 2).map(o => o.term).join('；'))}</div>
  `;
}

function importReproducibleState(rawInput) {
  const clean = String(rawInput || '').trim();
  if (!clean) return toast('请先粘贴 IF3 复现码或分享链接');
  try {
    const data = decodeWorldState(clean);
    cancelInFlightCompile();
    worldId = data.worldId;
    params = data.params;
    claimSpec = data.claimSpec;
    baselineParams = data.baselineParams || normalizeWorldParams(worldId, { ...getWorldMeta(worldId).defaults, ...(claimSpec.premises?.locked || {}), seed: params.seed });
    abViewActive = Boolean(data.abMode);
    hasExploredRule = Boolean(data.abMode) || true;
    minSearchResult = null;
    quizState = { pred: null, premise: null };
    mountedSlidersWorld = null;
    wagerChoice = 'skip';
    if ($('#quiz-details')) {
      $('#quiz-details').open = false;
      delete $('#quiz-details').dataset.userClosed;
    }
    if ($('#lens-details')) $('#lens-details').open = false;
    closeDialog($('#import-dialog'));
    rebuild({ nextPhase: 'revealed', compileNote: data.abMode ? '已无损还原方案 1（原规则）、方案 2（干预后）与命题判据。' : '已通过复现码/链接精确还原命题、参数、种子、判据与原锁定前提。' });
    toast(data.abMode ? '已无损还原方案 1/2 对照实验' : '已成功还原复现实验');
  } catch (err) {
    toast(`还原失败：${err?.message || '复现码格式无效'}`);
  }
}

function updateNotesCount() { $('#notes-count').textContent = savedNotes.length; }

function persistNotes() {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(savedNotes));
    updateNotesCount();
    return true;
  } catch {
    toast('浏览器禁用了本地存储，可改用复制复现码或导出 PNG。');
    return false;
  }
}

function persistLearningLog() {
  try { localStorage.setItem(LEARNING_LOG_KEY, JSON.stringify(learningLog.slice(0, 50))); } catch { /* ignore */ }
}

function openNotesModal() {
  const body = $('#notes-body');
  if (!savedNotes.length) {
    body.innerHTML = '<p class="dialog-copy">笔记夹还是空的。揭示推演结果后，点「存入笔记夹」即可保存可复现参数与判据。</p>';
  } else {
    body.innerHTML = `<div class="notes-list">${savedNotes.map(n => `
      <div class="note-row">
        <div class="note-row-meta">
          <strong>${esc(n.claimSpec?.claimText || '')}</strong>
          <span>${esc(getWorldMeta(n.worldId).tag)} · 种子 #${n.params.seed} · ${esc(n.stampText || '')}</span>
        </div>
        <div class="note-row-actions">
          <button type="button" class="ink-btn" data-load-note="${esc(n.id)}">打开</button>
          <button type="button" class="ink-btn ink-btn-icon" data-del-note="${esc(n.id)}" aria-label="删除">×</button>
        </div>
      </div>
    `).join('')}</div>`;
  }
  openDialog($('#notes-dialog'));
}

function openAssumptionsModal() {
  const meta = getWorldMeta(worldId);
  const prov = claimSpec.provenance || meta.zhihuSource;
  $('#assumptions-body').innerHTML = `
    <p class="dialog-copy"><strong>当前沙盘：</strong>${esc(meta.tag)}（${esc(meta.context)}）</p>
    <p class="dialog-copy"><strong>当前命题前提：</strong>${esc(claimSpec.premises?.summary || '')}</p>
    <p class="dialog-copy"><strong>阈值依据：</strong>${esc(claimSpec.predicate?.thresholdBasis || meta.thresholdBasis)}</p>
    <ul class="assumptions-list">${meta.assumptions.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
    ${prov?.questionUrl ? `<p class="dialog-copy"><a class="link-note" href="${esc(prov.questionUrl)}" target="_blank" rel="noopener noreferrer">对照阅读知乎原提问：${esc(prov.questionTitle)} ↗</a></p>` : ''}
  `;
  openDialog($('#assumptions-dialog'));
}

function openInspectModal() {
  if (!result) return;
  const rows = result.individuals || [];
  $('#inspect-body').innerHTML = `
    <p class="dialog-copy">当前共 ${rows.length} 位个体。点击即可在画布上高亮定位（键盘与触屏均可便捷访问）。</p>
    <div class="inspect-list">${rows.map(item => `
      <div class="inspect-row">
        <div class="note-row-meta">
          <strong>${esc(item.name)} · ${esc(item.state)}</strong>
          <span>${esc(item.detail)}</span>
        </div>
        <button type="button" class="ink-btn" data-inspect-id="${item.id}">在画布高亮</button>
      </div>
    `).join('')}</div>
  `;
  openDialog($('#inspect-dialog'));
}

// =========================================================================
// Event Wiring
// =========================================================================
[$('#claim-dialog'), $('#import-dialog'), $('#ai-dialog'), $('#assumptions-dialog'), $('#notes-dialog'), $('#inspect-dialog')].forEach(bindDialog);

document.addEventListener('click', e => {
  const stepBtn = e.target.closest('[data-step-action]');
  if (stepBtn) {
    const act = stepBtn.dataset.stepAction;
    if (act === 'claim') $('#open-claim-btn').click();
    else if (act === 'wager') {
      if (stagePhase === 'awaiting_wager') $('#wager-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
      else $('#skip-wager-btn').click();
    } else if (act === 'observe') {
      $('#sketch-canvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (stagePhase === 'awaiting_wager') play();
    } else if (act === 'explain') {
      if (stagePhase !== 'revealed') $('#skip-wager-btn').click();
      $('#verdict-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (act === 'explore') {
      if (stagePhase !== 'revealed') $('#skip-wager-btn').click();
      $('#intervention-workbench').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return;
  }

  const tab = e.target.closest('[data-world]');
  if (tab) {
    cancelInFlightCompile();
    worldId = tab.dataset.world;
    params = normalizeWorldParams(worldId);
    baselineParams = { ...params };
    claimSpec = getDefaultClaimSpec(worldId);
    hasExploredRule = false;
    abComparison = null;
    abViewActive = false;
    minSearchResult = null;
    quizState = { pred: null, premise: null };
    mountedSlidersWorld = null;
    $('#patch-feedback').textContent = '';
    $('#min-result-box').hidden = true;
    $('#quiz-feedback').hidden = true;
    $('#zhihu-draft-box').hidden = true;
    $('#parse-detail-panel').hidden = true;
    $('#toggle-parse-detail-btn').setAttribute('aria-expanded', 'false');
    if ($('#quiz-details')) {
      $('#quiz-details').open = false;
      delete $('#quiz-details').dataset.userClosed;
    }
    if ($('#lens-details')) $('#lens-details').open = false;
    rebuild({ nextPhase: 'awaiting_wager', initialTime: 0, compileNote: '' });
    return;
  }

  const singleBtn = e.target.closest('[data-single-idx]');
  if (singleBtn) {
    const idx = Number(singleBtn.dataset.singleIdx);
    const preset = (SINGLE_VAR_PRESETS[worldId] || [])[idx];
    if (preset) {
      applyBaselineSyncedParams({ ...baselineParams, ...preset.patch, seed: params.seed }, `✓ 已切换单变量对照：${preset.label}（${preset.desc}）`);
      toast('已开启同种子 A/B 同步对比，可点击首批分叉按钮定位');
    }
    return;
  }

  const proxyBtn = e.target.closest('[data-proxy-claim]');
  if (proxyBtn) {
    let confirmedPredicate = null;
    if (proxyBtn.dataset.confirmedPredicate) {
      try { confirmedPredicate = JSON.parse(proxyBtn.dataset.confirmedPredicate); } catch { confirmedPredicate = null; }
    }
    submitNewClaim(proxyBtn.dataset.proxyClaim, {
      isProxy: proxyBtn.dataset.confirmProxy === '1',
      allowConfirmedProxy: proxyBtn.dataset.confirmProxy === '1',
      allowConfirmedDistill: proxyBtn.dataset.confirmDistill === '1',
      confirmedPredicate,
      originalExcerpt: proxyBtn.dataset.originalExcerpt || '',
      proxyAssumption: proxyBtn.dataset.proxyAssumption || '',
    });
    return;
  }

  const phaseCell = e.target.closest('[data-phase-idx]');
  if (phaseCell && phase) {
    cancelInFlightCompile();
    const cell = phase.cells[Number(phaseCell.dataset.phaseIdx)];
    if (cell) {
      hasExploredRule = true;
      wagerChoice = wagerChoice || 'skip';
      applyBaselineSyncedParams(cell.params, `✓ 已穿越至网格点：${phase.xAxis.label}=${cell.xv}${phase.xAxis.unit}，${phase.yAxis.label}=${cell.yv}${phase.yAxis.unit}`);
      toast(`已切换到：${phase.xAxis.label}=${cell.xv}${phase.xAxis.unit}，${phase.yAxis.label}=${cell.yv}${phase.yAxis.unit}`);
    }
    return;
  }

  const jumpBtn = e.target.closest('[data-jump]');
  if (jumpBtn) {
    pause();
    time = Number(jumpBtn.dataset.jump);
    highlightId = result.witness.id;
    $('#picked-text').textContent = `关键个体 ${result.witness.name}：${result.witness.badge}`;
    $('#picked-chip').hidden = false;
    renderFrame();
    return;
  }

  const inspectBtn = e.target.closest('[data-inspect-id]');
  if (inspectBtn) {
    const id = Number(inspectBtn.dataset.inspectId);
    const item = (result.individuals || []).find(x => x.id === id);
    highlightId = id;
    if (item) {
      $('#picked-text').textContent = `${item.name}（${item.state}）：${item.detail}`;
      $('#picked-chip').hidden = false;
    }
    closeDialog($('#inspect-dialog'));
    if (stagePhase === 'awaiting_wager') finishReveal();
    else renderFrame();
    return;
  }

  const sampleBtn = e.target.closest('[data-sample-claim]');
  if (sampleBtn) {
    $('#claim-input').value = sampleBtn.dataset.sampleClaim;
    updateModalLivePreview($('#claim-input').value);
    return;
  }

  const qPred = e.target.closest('[data-quiz-pred]');
  if (qPred) { quizState.pred = qPred.dataset.quizPred; renderTransferQuiz(); return; }
  const qPrem = e.target.closest('[data-quiz-prem]');
  if (qPrem) { quizState.premise = qPrem.dataset.quizPrem; renderTransferQuiz(); return; }

  const loadNote = e.target.closest('[data-load-note]');
  if (loadNote) {
    cancelInFlightCompile();
    const item = savedNotes.find(n => n.id === loadNote.dataset.loadNote);
    if (item) {
      worldId = item.worldId;
      params = normalizeWorldParams(worldId, item.params);
      claimSpec = item.claimSpec || getDefaultClaimSpec(worldId);
      baselineParams = normalizeWorldParams(worldId, { ...getWorldMeta(worldId).defaults, ...(claimSpec.premises?.locked || {}), seed: params.seed });
      hasExploredRule = true;
      abViewActive = false;
      minSearchResult = null;
      quizState = { pred: null, premise: null };
      mountedSlidersWorld = null;
      wagerChoice = 'skip';
      $('#quiz-feedback').hidden = true;
      $('#zhihu-draft-box').hidden = true;
      if ($('#quiz-details')) {
        $('#quiz-details').open = false;
        delete $('#quiz-details').dataset.userClosed;
      }
      if ($('#lens-details')) $('#lens-details').open = false;
      closeDialog($('#notes-dialog'));
      rebuild({ nextPhase: 'revealed', compileNote: '已从笔记夹载入可复现实验。' });
    }
    return;
  }

  const delNote = e.target.closest('[data-del-note]');
  if (delNote) {
    savedNotes = savedNotes.filter(n => n.id !== delNote.dataset.delNote);
    persistNotes();
    openNotesModal();
  }
});

// Live outcome metric swap: also sync wager prompts & clear existing wager so user bets cleanly on the new metric
$('#metric-switch-select').addEventListener('change', e => {
  const nextMetric = e.target.value;
  const preset = METRIC_SWITCH_DEFAULTS[worldId]?.[nextMetric];
  if (!preset || claimSpec.predicate?.kind === 'comparative') return;
  const nextLabel = describePredicate(worldId, { metric: nextMetric, op: preset.op, threshold: preset.threshold });
  claimSpec.predicate = {
    ...claimSpec.predicate,
    metric: nextMetric,
    op: preset.op,
    threshold: preset.threshold,
    label: nextLabel,
  };
  const nextWagerCopy = buildWagerPromptForMetric(worldId, nextMetric, nextLabel);
  claimSpec.wagerPrompt = nextWagerCopy.wagerPrompt;
  claimSpec.believeLabel = nextWagerCopy.believeLabel;
  claimSpec.doubtLabel = nextWagerCopy.doubtLabel;
  playing = false;
  wagerChoice = null;
  hasExploredRule = false;
  abViewActive = false;
  highlightId = null;
  $('#zhihu-draft-box').hidden = true;
  if ($('#quiz-details')) {
    $('#quiz-details').open = false;
    delete $('#quiz-details').dataset.userClosed;
  }
  if ($('#lens-details')) $('#lens-details').open = false;
  rebuild({
    nextPhase: 'awaiting_wager',
    initialTime: 0,
    compileNote: `已切换检验指标为「${claimSpec.predicate.label}」，已清空上一轮预测，请针对新指标重新下注。`,
  });
  toast('已切换检验指标，请先对新指标重新预测');
});

$('#toggle-parse-detail-btn').addEventListener('click', () => {
  const panel = $('#parse-detail-panel');
  const nextHidden = !panel.hidden;
  panel.hidden = nextHidden;
  $('#toggle-parse-detail-btn').setAttribute('aria-expanded', String(!nextHidden));
  $('#toggle-parse-detail-btn').textContent = nextHidden ? '前提拆解 ▾' : '收起拆解 ▴';
});

$('#verdict-basis-btn').addEventListener('click', () => {
  const panel = $('#parse-detail-panel');
  panel.hidden = false;
  $('#toggle-parse-detail-btn').setAttribute('aria-expanded', 'true');
  $('#toggle-parse-detail-btn').textContent = '收起拆解 ▴';
  panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

// Canvas single vs A/B switch + Dynamic First-Batch Divergence Jump
function jumpToFirstDivergence() {
  if (!abComparison?.firstDivergence) return;
  pause();
  abViewActive = true;
  updateComparisonContext();
  const fd = abComparison.firstDivergence;
  time = fd.time;
  highlightId = fd.id;
  const batchHint = (fd.batchCount || 1) > 1 ? `首批 ${fd.batchCount} 位同步变化：` : '首个分叉：';
  $('#picked-text').textContent = `★ ${batchHint}${fd.why}`;
  $('#picked-chip').hidden = false;
  renderFrame();
}

$('#mode-single-btn').addEventListener('click', () => {
  abViewActive = false;
  updateComparisonContext();
  renderFrame();
});
$('#mode-ab-btn').addEventListener('click', () => {
  if (!abComparison) return;
  abViewActive = true;
  updateComparisonContext();
  renderFrame();
});
$('#jump-diverge-btn').addEventListener('click', jumpToFirstDivergence);
$('#ab-primary-cta-btn').addEventListener('click', jumpToFirstDivergence);
$('#witness-diverge-btn')?.addEventListener('click', () => {
  jumpToFirstDivergence();
  $('#sketch-canvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
});
$('#witness-try-patch-btn')?.addEventListener('click', () => {
  $('#intervention-workbench').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#patch-input')?.focus();
});
$('#ab-playback-btn').addEventListener('click', () => {
  if (!abComparison) return;
  pause();
  abViewActive = true;
  updateComparisonContext();
  highlightId = abComparison.firstDivergence?.id ?? null;
  time = 0;
  play();
});

// Workbench Tabs (Single-var A/B vs Minimal Intervention)
$('#tab-ab-btn').addEventListener('click', () => {
  $('#tab-ab-btn').classList.add('active'); $('#tab-ab-btn').setAttribute('aria-selected', 'true');
  $('#tab-min-btn').classList.remove('active'); $('#tab-min-btn').setAttribute('aria-selected', 'false');
  $('#panel-ab').hidden = false;
  $('#panel-min').hidden = true;
});
$('#tab-min-btn').addEventListener('click', () => {
  $('#tab-min-btn').classList.add('active'); $('#tab-min-btn').setAttribute('aria-selected', 'true');
  $('#tab-ab-btn').classList.remove('active'); $('#tab-ab-btn').setAttribute('aria-selected', 'false');
  $('#panel-min').hidden = false;
  $('#panel-ab').hidden = true;
});

$('#min-budget-slider').addEventListener('input', () => {
  const b = Number($('#min-budget-slider').value);
  $('#min-budget-out').textContent = b === 0 ? '不限' : `≤ ${b}`;
});

$('#run-min-search-btn').addEventListener('click', () => {
  const b = Number($('#min-budget-slider').value);
  const limit = b > 0 ? b : null;
  minSearchResult = searchMinimalIntervention(worldId, baselineParams, params, limit, claimSpec);
  const box = $('#min-result-box');
  box.hidden = false;
  box.className = `min-result-box ${minSearchResult.feasible ? 'ok' : 'failed'}`;
  if (minSearchResult.feasible) {
    box.innerHTML = `
      <div><strong>网格最小成本参考解（非全局最优）：</strong>${esc(minSearchResult.note)}</div>
      <button type="button" class="ink-btn ink-btn-primary" id="apply-min-sol-btn">应用此方案并开启同种子 A/B 对照</button>
    `;
    $('#apply-min-sol-btn').addEventListener('click', () => {
      applyBaselineSyncedParams({ ...minSearchResult.bestParams, seed: params.seed }, `✓ 已应用最小干预网格参考解（成本 ${minSearchResult.bestCost}）：${minSearchResult.bestSummary}`);
    });
  } else {
    box.innerHTML = `<div><strong>搜索无解：</strong>${esc(minSearchResult.note)}</div>`;
  }
});

// Keyboard-safe slider handler: NEVER destroys focused <input type="range">!
$('#sliders-list').addEventListener('input', e => {
  const input = e.target.closest('[data-param]');
  if (!input) return;
  cancelInFlightCompile();
  const key = input.dataset.param;
  params = coerceWorldParams(worldId, { ...params, [key]: Number(input.value) });
  hasExploredRule = true;
  wagerChoice = wagerChoice || 'skip';
  rebuild({ nextPhase: 'revealed', initialTime: worldId === 'queue' ? time : result.end });
});

$('#play-btn').addEventListener('click', play);
$('#reset-time-btn').addEventListener('click', () => { pause(); time = 0; highlightId = null; $('#picked-chip').hidden = true; renderFrame(); });
$('#time-slider').addEventListener('input', e => {
  pause();
  time = Number(e.target.value);
  if ((stagePhase === 'awaiting_wager' && time > 0) || (stagePhase === 'simulating' && time >= result.end)) finishReveal();
  else renderFrame();
});
$('#speed-btn').addEventListener('click', () => {
  const list = [1, 2, 4];
  speed = list[(list.indexOf(speed) + 1) % list.length];
  $('#speed-btn').textContent = `${speed}×`;
});

$('#wager-believe-btn').addEventListener('click', () => placeWager('believe'));
$('#wager-doubt-btn').addEventListener('click', () => placeWager('doubt'));
$('#skip-wager-btn').addEventListener('click', () => {
  pause();
  wagerChoice = 'skip';
  time = worldId === 'queue' ? Math.min(80, result.end) : result.end;
  finishReveal();
});
$('#unlock-spread2-btn').addEventListener('click', () => $('#skip-wager-btn').click());
$('#jump-end-btn').addEventListener('click', () => { pause(); time = result.end; finishReveal(); });

$('#focus-witness-btn').addEventListener('click', () => {
  pause();
  highlightId = result.witness.id;
  time = result.witness.keyTime;
  $('#picked-text').textContent = `关键个体 ${result.witness.name}：${result.witness.badge}`;
  $('#picked-chip').hidden = false;
  renderFrame();
  $('#sketch-canvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('#clear-pick').addEventListener('click', () => { highlightId = null; $('#picked-chip').hidden = true; renderFrame(); });
$('#patch-form').addEventListener('submit', e => { e.preventDefault(); applyRulePatch($('#patch-input').value); });

$('#seed-roll-btn').addEventListener('click', () => {
  cancelInFlightCompile();
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const nextSeed = (buf[0] % 999999) + 1;
  params.seed = nextSeed;
  baselineParams.seed = nextSeed;
  hasExploredRule = true;
  wagerChoice = wagerChoice || 'skip';
  rebuild({ nextPhase: 'revealed' });
  toast(`已切换随机种子 #${params.seed}`);
});

$('#reset-params-btn').addEventListener('click', () => {
  cancelInFlightCompile();
  params = normalizeWorldParams(worldId, baselineParams);
  abViewActive = false;
  $('#patch-feedback').textContent = '';
  $('#min-result-box').hidden = true;
  rebuild({ nextPhase: 'revealed', initialTime: worldId === 'queue' ? Math.min(80, result.end) : result.end });
  toast('已恢复当前命题基准参数');
});

// Quiz Submission
$('#quiz-submit-btn').addEventListener('click', () => {
  if (!quizState.pred || !quizState.premise) {
    return toast('请先同时选择预测结果与适用前提');
  }
  const ev = evaluateTransferQuiz(worldId, quizState.pred, quizState.premise);
  if (!ev.ok) return;

  learningLog.unshift({
    worldId,
    ts: new Date().toISOString(),
    predCorrect: ev.predCorrect,
    premiseCorrect: ev.premiseCorrect,
    allCorrect: ev.allCorrect,
  });
  learningLog = learningLog.slice(0, 50);
  persistLearningLog();
  renderTransferQuiz();

  const fb = $('#quiz-feedback');
  fb.hidden = false;
  fb.className = `quiz-feedback ${ev.allCorrect ? '' : 'partial'}`;
  fb.innerHTML = `
    <div><strong>${ev.allCorrect ? '✓ 两题均回答正确' : `核对完成（预测${ev.predCorrect ? '正确' : '有偏差'} · 前提边界${ev.premiseCorrect ? '正确' : '有偏差'}）`}</strong></div>
    <div>${esc(ev.explanation)}</div>
    <div style="margin-top:6px"><button type="button" class="ink-btn" id="quiz-run-canvas-btn">把这组未见参数跑进上方画布检验</button></div>
  `;
  $('#quiz-run-canvas-btn').addEventListener('click', () => {
    hasExploredRule = true;
    applyBaselineSyncedParams(ev.testParams, '✓ 已载入迁移检验参数组并与方案 1 做同步对照');
    $('#sketch-canvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
});

// Claim Modal & Live Preview
$('#open-claim-btn').addEventListener('click', () => {
  $('#sample-claims').innerHTML = SAMPLE_ZHIHU_CLAIMS.map(s => `
    <button type="button" class="patch-chip" data-sample-claim="${esc(s.text)}">${esc(s.label)}</button>
  `).join('');
  $('#claim-input').value = '';
  $('#claim-source-url-input').value = '';
  updateModalLivePreview('');
  openDialog($('#claim-dialog'));
});
$('#claim-input').addEventListener('input', e => updateModalLivePreview(e.target.value));
$('#claim-source-url-input').addEventListener('input', () => updateModalLivePreview($('#claim-input').value));
$('#edit-claim-inline').addEventListener('click', () => $('#open-claim-btn').click());
$('#retry-claim-btn').addEventListener('click', () => $('#open-claim-btn').click());
$('#dismiss-unsupported-btn').addEventListener('click', () => {
  $('#unsupported-card').hidden = true;
  document.body.classList.remove('has-unsupported');
});
$('#claim-form').addEventListener('submit', e => {
  e.preventDefault();
  submitNewClaim($('#claim-input').value, { sourceUrl: $('#claim-source-url-input').value.trim() });
});

// Track user manually closing quiz details so rebuild doesn't annoyingly force-reopen
$('#quiz-details').addEventListener('toggle', () => {
  if (!$('#quiz-details').open && hasExploredRule) {
    $('#quiz-details').dataset.userClosed = '1';
  } else {
    delete $('#quiz-details').dataset.userClosed;
  }
});

// Import Modal & Inline Import
function openImportModalWithCurrentCode() {
  const abBase = abViewActive && abComparison ? abComparison.worldA.params : null;
  $('#modal-import-input').value = encodeCompactCode({ worldId, params, claimSpec, baselineParams: abBase });
  openDialog($('#import-dialog'));
}
$('#open-import-btn').addEventListener('click', openImportModalWithCurrentCode);
$('#mobile-import-trigger').addEventListener('click', openImportModalWithCurrentCode);
$('#modal-import-form').addEventListener('submit', e => { e.preventDefault(); importReproducibleState($('#modal-import-input').value); });
$('#inline-import-form').addEventListener('submit', e => { e.preventDefault(); importReproducibleState($('#import-code-input').value); });

$('#open-ai-btn').addEventListener('click', () => {
  $('#api-key-input').value = sessionApiKey;
  $('#api-base-input').value = sessionApiBase;
  $('#api-model-input').value = sessionApiModel;
  updateAiIndicator();
  openDialog($('#ai-dialog'));
});
$('#save-ai-key-btn').addEventListener('click', () => {
  sessionApiKey = $('#api-key-input').value.trim();
  sessionApiBase = $('#api-base-input').value.trim() || 'https://api.deepseek.com';
  sessionApiModel = $('#api-model-input').value.trim() || 'deepseek-flash';
  let targetHost = sessionApiBase;
  try { targetHost = new URL(sessionApiBase).host || sessionApiBase; } catch { /* fallback raw */ }
  updateAiIndicator();
  closeDialog($('#ai-dialog'));
  if (!sessionApiKey) {
    toast('已保持离线规则编译器');
  } else if (targetHost === 'api.deepseek.com') {
    toast(`已启用临时模型连接（${sessionApiModel} · 凭据仅在内存并发往 ${targetHost}）`);
  } else {
    toast(`已启用自定义接口：临时 Key 将直接发往主机 ${targetHost}（${sessionApiModel}）`);
  }
});
$('#clear-ai-key-btn').addEventListener('click', () => {
  sessionApiKey = '';
  $('#api-key-input').value = '';
  sessionApiModel = $('#api-model-input').value.trim() || 'deepseek-flash';
  updateAiIndicator();
  closeDialog($('#ai-dialog'));
  toast('已切回离线规则编译器');
});

$('#open-assumptions-btn').addEventListener('click', openAssumptionsModal);
$('#open-notes-btn').addEventListener('click', openNotesModal);
$('#open-inspect-btn').addEventListener('click', openInspectModal);

function handleExportPng() {
  if (stagePhase !== 'revealed') {
    pause();
    wagerChoice = wagerChoice || 'skip';
    time = worldId === 'queue' ? Math.min(80, result.end) : result.end;
    finishReveal();
  }
  const abActiveNow = Boolean(abViewActive && abComparison);
  const abBase = abActiveNow ? abComparison.worldA.params : null;
  const url = new URL(location.href);
  url.hash = `e=${encodeWorldState({ worldId, params, claimSpec, baselineParams: abBase })}`;
  const dataUrl = exportSketchCardPNG({
    meta: getWorldMeta(worldId),
    claimSpec,
    result,
    phase: phase || scanPhaseBoundary(worldId, params, claimSpec, 5),
    wagerChoice,
    shareUrl: url.href,
    abComparison: abActiveNow ? abComparison : null,
    baselineParams: abBase,
    snapshotTime: Math.round(time),
  });
  const btn = $('#export-png-btn');
  btn.dataset.lastPrintedLines = JSON.stringify(exportSketchCardPNG.lastPrintedLines || []);
  btn.dataset.lastPrintedCode = exportSketchCardPNG.lastPrintedCode || '';
  btn.dataset.lastDimensions = JSON.stringify(exportSketchCardPNG.lastDimensions || {});
  window.__lastExportedPngDataUrl = dataUrl;
  window.__lastExportedCompactCode = exportSketchCardPNG.lastPrintedCode;
  toast(abActiveNow ? '已导出 PNG 实验卡（含方案 1 与方案 2 完整 IF3 复现码）' : '已导出 PNG（含完整无截断 IF3 复现码）');
}
$('#export-png-btn').addEventListener('click', handleExportPng);
$('#verdict-export-btn').addEventListener('click', handleExportPng);

function composeCurrentZhihuDraft() {
  const abActiveNow = Boolean(abViewActive && abComparison);
  const abBase = abActiveNow ? abComparison.worldA.params : null;
  const compact = encodeCompactCode({ worldId, params, claimSpec, baselineParams: abBase });
  const includeCode = Boolean($('#draft-include-code')?.checked);
  return buildZhihuReplyDraft({
    worldId,
    claimSpec,
    result,
    abComparison: abActiveNow ? abComparison : null,
    compactCode: compact,
    includeCode,
  });
}

async function handleCopyZhihuDraft() {
  if (stagePhase !== 'revealed') finishReveal();
  const includeCode = Boolean($('#draft-include-code')?.checked);
  const draft = composeCurrentZhihuDraft();
  $('#zhihu-draft-text').value = draft;
  $('#zhihu-draft-box').hidden = false;
  $('#zhihu-draft-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    await navigator.clipboard.writeText(draft);
    toast(claimSpec?.isProxy
      ? `已生成并复制简练知乎草稿（已保留代理假设${includeCode ? '与复现码' : '，可按需勾选附带复现码'}）`
      : (includeCode ? '已生成并复制知乎回复草稿（含复现码）' : '已生成并复制简练知乎回复草稿'));
  } catch {
    toast('已生成知乎回复草稿，可在下方文本框直接全选复制');
  }
}
$('#copy-draft-btn').addEventListener('click', handleCopyZhihuDraft);
$('#share-draft-btn').addEventListener('click', handleCopyZhihuDraft);
$('#draft-include-code').addEventListener('change', () => {
  if (!$('#zhihu-draft-box').hidden) {
    $('#zhihu-draft-text').value = composeCurrentZhihuDraft();
  }
});
$('#draft-copy-code-btn').addEventListener('click', () => $('#copy-link-btn').click());
$('#draft-hide-btn').addEventListener('click', () => { $('#zhihu-draft-box').hidden = true; });

$('#copy-link-btn').addEventListener('click', async () => {
  const abBase = abViewActive && abComparison ? abComparison.worldA.params : null;
  const compact = encodeCompactCode({ worldId, params, claimSpec, baselineParams: abBase });
  const url = new URL(location.href);
  url.hash = `e=${encodeWorldState({ worldId, params, claimSpec, baselineParams: abBase })}`;
  history.replaceState(null, '', url.hash);
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)|^file:/i.test(url.href);
  const payload = isLocal ? compact : `${compact}\n${url.href}`;
  try {
    await navigator.clipboard.writeText(payload);
    toast(isLocal ? '已复制完整 IF3 复现码（本机链接跨设备不可用，推荐粘贴复现码）' : '已复制复现码与在线链接');
  } catch {
    $('#import-code-input').value = compact;
    toast('已将完整 IF3 复现码填入下方输入框，可直接复制');
  }
});

$('#save-note-btn').addEventListener('click', () => {
  savedNotes.unshift({
    id: crypto.randomUUID(),
    worldId,
    params: { ...params },
    claimSpec: structuredClone(claimSpec),
    stampText: result.verdict.stampText,
    created: new Date().toISOString(),
  });
  savedNotes = savedNotes.slice(0, 30);
  if (persistNotes()) toast('已存入「我的实验笔记夹」');
});

document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
new ResizeObserver(() => { if (result) renderFrame(); }).observe($('#canvas-frame'));

function bootFromHash() {
  cancelInFlightCompile();
  const encoded = new URLSearchParams(location.hash.slice(1)).get('e');
  if (encoded) {
    try {
      const data = decodeWorldState(encoded);
      worldId = data.worldId;
      params = data.params;
      claimSpec = data.claimSpec;
      baselineParams = data.baselineParams || normalizeWorldParams(worldId, { ...getWorldMeta(worldId).defaults, ...(claimSpec.premises?.locked || {}), seed: params.seed });
      abViewActive = Boolean(data.abMode);
      hasExploredRule = Boolean(data.abMode) || true;
      mountedSlidersWorld = null;
      wagerChoice = 'skip';
      rebuild({ nextPhase: 'revealed', compileNote: data.abMode ? '已从链接精确还原 A/B 双世界参数与判据。' : '已从分享链接精准还原参数、判据与锁定前提。' });
      return;
    } catch {
      toast('分享链接读取失败，已打开默认草稿纸。');
    }
  }
  rebuild({ nextPhase: 'awaiting_wager', initialTime: 0, compileNote: '' });
}

window.addEventListener('hashchange', bootFromHash);
updateAiIndicator();
checkServerHealth();
bootFromHash();
