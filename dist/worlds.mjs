// Four deterministic micro-world engines + Proposition/Premise/Verdict Contract + Multi-Seed 5x5 Boundary Scanner.
// Architecture guarantee:
//   - runWorld() computes objective simulation facts only (never hardcodes a single claim polarity).
//   - evaluateVerdict() evaluates any ClaimSpec's executable predicate + premise contract -> 3-state verdict.
//   - scanPhaseBoundary() evaluates 5 deterministic seeds per cell and detects real adjacent label flips.

import { random, compare as compareQueue, queueAt, queueSeries } from './engine.mjs';

export const WORLD_VERSION = 3;
export const MAX_CLAIM_LENGTH = 300;

export const ALLOWED_OPS = ['==', '<=', '<', '>=', '>'];

export const WORLD_METRICS = {
  involution: {
    finalGrinders: { label: '终局加班人数', unit: '人', min: 0, max: 64 },
    grinderDelta: { label: '加班人数变化（终局−开局）', unit: '人', min: -64, max: 64 },
    grinderRatio: { label: '终局内卷占比', unit: '', min: 0, max: 1 },
    wellbeingDelta: { label: '团队真实福利变化', unit: '分', min: -20, max: 20 },
  },
  echo: {
    polarization: { label: '极化撕裂指数', unit: '', min: 0, max: 1 },
    extremeCount: { label: '极端立场人数', unit: '人', min: 0, max: 42 },
    crossRatio: { label: '跨阵营连接占比', unit: '', min: 0, max: 1 },
    stdDev: { label: '立场离散度', unit: '', min: 0, max: 1 },
  },
  wealth: {
    gini: { label: '基尼系数', unit: '', min: 0, max: 1 },
    top4Share: { label: '前 4 人财富占比', unit: '', min: 0, max: 1 },
    brokeCount: { label: '跌破 2 币人数', unit: '人', min: 0, max: 36 },
  },
  queue: {
    worseCount: { label: '等待变慢人数', unit: '人', min: 0, max: 36 },
    meanDelta: { label: '平均等待变化（B−A）', unit: '秒', min: -500, max: 500 },
    maxDelta: { label: '最长等待变化（B−A）', unit: '秒', min: -500, max: 500 },
  },
};

export const WORLDS = [
  {
    id: 'involution',
    tag: '职场内卷',
    shortTitle: '996 传染病',
    claim: '大家都讨厌加班，只要多数人想准点下班，内卷就会逐渐消退。',
    defaultClaimSpec: {
      supported: true,
      worldId: 'involution',
      claimText: '大家都讨厌加班，只要多数人想准点下班，内卷就会逐渐消退。',
      premises: {
        locked: { onTimeSubsidy: 0 },
        summary: '64 人 8×8 办公室，全员均承受加班真实疲劳损耗（-3.2 分），每周仅按可观测绩效竞争分向邻居学习，无外部准点补贴（观察 20 周）。',
      },
      predicate: {
        metric: 'grinderDelta',
        op: '<',
        threshold: 0,
        horizon: 20,
        label: '20 周后加班人数少于开局',
      },
      wagerPrompt: '64 人都讨厌加班，开局 60 人准点下班、只有 4 个卷王。20 周后加班人数会少于开局吗？',
      believeLabel: '我信 · 会消退（20 周后 < 4 人）',
      doubtLabel: '不信 · 会蔓延（20 周后 ≥ 4 人）',
    },
    context: '机制沙盘 · 8×8 空间演化博弈（绩效分与真实福利分离）',
    patchPlaceholder: '例如：把加班惩罚提到 7 分，或给准点下班发 4 分保护补贴…',
    thresholdBasis: '判据以开局加班人数为基准（净变化 < 0 才算消退，避免从 4 人涨到 9 人仍误判消退）。',
    explorationTask: '观察局部 4 邻居绩效比较如何触发连锁模仿，以及显性竞争分与真实身心福利两本账为何背离',
    zhihuSource: {
      isExample: true,
      badge: '内置归纳示例',
      linkLabel: '浏览知乎相关讨论检索 ↗',
      questionTitle: '站内讨论检索：内卷与囚徒困境机制',
      questionUrl: 'https://www.zhihu.com/search?type=content&q=%E5%86%85%E5%8D%B7+%E5%9B%9A%E5%BE%92%E5%9B%B0%E5%A2%83',
      searchUrl: 'https://www.zhihu.com/search?type=content&q=%E5%86%85%E5%8D%B7+%E5%9B%9A%E5%BE%92%E5%9B%B0%E5%A2%83',
      excerpt: '常见讨论观点（归纳示例）：多数个体主观上反感无效加班，但当晋升绩效按相对工时竞争时，少数抢跑会迫使相邻同事跟进以防垫底。',
      mapping: [
        { source: '主观讨厌加班、越卷越累', modeled: '全员加班固定承担 -3.2 真实福利损耗', simplified: '未建模基本工资涨幅、跨公司跳槽与真实业务产出增长' },
        { source: '局部抢跑带动团队效仿', modeled: '8×8 环形网格每周向更高竞争分的 4 邻居概率模仿', simplified: '未建模跨部门层级汇报与非对称考核权重' },
      ],
    },
    assumptions: [
      '模型明确区分两张账本：①「相对绩效竞争分」决定个体向邻居模仿策略；②「真实净福利」衡量身心健康，全员加班均承担 -3.2 疲劳负效用（刻画“大家其实都讨厌加班”）。',
      '64 位同事位于 8×8 环形格子，每周与上下左右 4 位邻居博弈：双准点均得 6 分；卷王遇准点人抢走额外绩效加分，准点人被比下去扣分；双卷王则承受加班透支/惩罚。',
      '默认判据严格检验“加班人数是否少于开局（grinderDelta < 0）”，避免“从 4 人涨到 9 人仍算消退”的宽松漏洞。',
      '本模型仅展示囚徒困境在局部竞争中的演化机制，系数为教学标定值，不代表真实企业实证统计。',
    ],
    controls: [
      { key: 'overtimeBonus', label: '卷王绩效加分', min: 0, max: 10, step: 1, unit: ' 分', hint: '加班比准点多拿的显性考核分' },
      { key: 'burnoutCost', label: '加班惩罚/内耗', min: 0, max: 10, step: 1, unit: ' 分', hint: '双卷王竞争内耗及公司对无效加班的扣分' },
      { key: 'initialGrinders', label: '开局卷王人数', min: 1, max: 16, step: 1, unit: ' 人', hint: '64 人中开局选择加班的人数' },
      { key: 'onTimeSubsidy', label: '准点保护补贴', min: 0, max: 8, step: 1, unit: ' 分', hint: '制度补丁：给准点下班者的绩效保护（改变原无补贴前提）' },
    ],
    phaseAxes: {
      x: { key: 'overtimeBonus', label: '卷王绩效加分', values: [1, 3, 5, 7, 9], unit: '分' },
      y: { key: 'burnoutCost', label: '加班惩罚/内耗', values: [9, 7, 5, 3, 1], unit: '分' },
    },
    patches: [
      { label: '绩效剔除工时，加分降到 2 分', text: '把加班绩效加分降到 2 分，不按工时打分' },
      { label: '八点熄灯罚 7 分 + 准点补贴 4 分', text: '把加班惩罚提到 7 分，并给准点下班发 4 分保护补贴' },
      { label: '末位淘汰：加分拉到 9 分、惩罚降到 1 分', text: '把卷王加分拉到 9 分，把加班惩罚降到 1 分' },
    ],
    defaults: { overtimeBonus: 6, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 0, seed: 42 },
  },
  {
    id: 'echo',
    tag: '信息茧房',
    shortTitle: '观点撕裂网',
    claim: '只要所有信息公开透明，大家就能越聊越缓和，不会陷入重度信息茧房。',
    defaultClaimSpec: {
      supported: true,
      worldId: 'echo',
      claimText: '只要所有信息公开透明，大家就能越聊越缓和，不会陷入重度信息茧房。',
      premises: {
        locked: { bridgeRate: 0 },
        summary: '42 位初始温和节点（严格 0 极端者），无外部强制异见注入，受有界信任、对立排斥与同质取关重连共同作用（观察 24 轮）。',
      },
      predicate: {
        metric: 'polarization',
        op: '<',
        threshold: 0.44,
        horizon: 24,
        label: '24 轮后极化撕裂指数低于 0.44',
      },
      wagerPrompt: '42 位温和网友（0 极端者）在公开社交网中讨论，默认开启同质推荐与取关重连。24 轮后极化指数会保持在 0.44 以下吗？',
      believeLabel: '我信 · 会缓和（24 轮极化 < 0.44）',
      doubtLabel: '不信 · 会撕裂（24 轮极化 ≥ 0.44）',
    },
    context: '机制沙盘 · 有界信任 + 排斥推力 + 边守恒同质重连',
    patchPlaceholder: '例如：把跨营温和曝光提到 35%，或把算法同质过滤降到 40%…',
    thresholdBasis: '极化指数 0.44 为本 42 节点模型的教学参考线（对应观点双峰分离且跨营连边大幅萎缩，并非真实平台经验常数）。',
    explorationTask: '拆解同质过滤、逆火排斥与取关重连如何共同切断跨阵营连边并把温和节点推向两极',
    zhihuSource: {
      isExample: true,
      badge: '内置归纳示例',
      linkLabel: '浏览知乎相关讨论检索 ↗',
      questionTitle: '站内讨论检索：算法推荐与信息茧房',
      questionUrl: 'https://www.zhihu.com/search?type=content&q=%E7%AE%97%E6%B3%95%E6%8E%A8%E8%8D%90+%E4%BF%A1%E6%81%AF%E8%8C%A7%E6%88%BF',
      searchUrl: 'https://www.zhihu.com/search?type=content&q=%E7%AE%97%E6%B3%95%E6%8E%A8%E8%8D%90+%E4%BF%A1%E6%81%AF%E8%8C%A7%E6%88%BF',
      excerpt: '常见讨论观点（归纳示例）：推荐同质度过高会收窄信息接触面；也有研究指出用户自身的选择性接触与取关行为同样参与造茧。',
      mapping: [
        { source: '只看同温层内容、反感对立并拉黑取关', modeled: '有界信任半径 + 对立排斥推力 + 边守恒同质重连', simplified: '未建模多平台主动搜索、突发公共事件与账号封禁' },
      ],
    },
    assumptions: [
      '42 位节点开局立场严格均匀分布在 [-0.54, +0.54]，初始极端者（|立场| ≥ 0.62）严格为 0 人。',
      '本模型显式包含三种耦合机制：有界信任（只消化包容半径内声音）、对立排斥（超出排斥阈值且情绪高时被推远）、同质重连（取关对立邻居并改连未连接的同阵营节点）。',
      '重连严格排除自身与已有邻居，找不到新目标则保留原边；因此在无外部加边（破壁注入=0）时，社交网络总边数严格守恒，不会因去重悄悄丢边。',
      '破壁异见注入仅控制每轮向跨阵营温和声音曝光的概率，不会暗中篡改情绪极化强度或取关概率；因此模拟结果反映多机制叠加，而非单一推荐算法因果证明。',
    ],
    controls: [
      { key: 'homophily', label: '算法同质过滤', min: 0, max: 100, step: 5, unit: '%', hint: '越高则包容半径越窄，越只吸收相近观点' },
      { key: 'outrage', label: '对立排斥强度', min: 0, max: 100, step: 5, unit: '%', hint: '看到超出包容半径观点时的反感推远力度' },
      { key: 'bridgeRate', label: '跨营温和曝光', min: 0, max: 60, step: 5, unit: '%', hint: '制度补丁：每轮向温和中间/跨营声音曝光的比例' },
      { key: 'unfollowProb', label: '道不同取关率', min: 0, max: 80, step: 5, unit: '%', hint: '邻居分歧过大时取关并改连同阵营的概率' },
    ],
    phaseAxes: {
      x: { key: 'homophily', label: '算法同质过滤', values: [20, 40, 60, 80, 95], unit: '%' },
      y: { key: 'bridgeRate', label: '跨营温和曝光', values: [50, 35, 20, 10, 0], unit: '%' },
    },
    patches: [
      { label: '跨营温和曝光提到 40%，同质过滤降到 40%', text: '把破壁异见注入提到 40%，算法同质过滤降到 40%' },
      { label: '对立排斥降到 15%，取关率降到 10%', text: '把对立排斥降到 15%，降低取关率到 10%' },
      { label: '纯回音室：同质 95%、排斥 85%、不做异见注入', text: '算法同质过滤拉到 95%，对立排斥 85%，不做任何异见注入' },
    ],
    defaults: { homophily: 80, outrage: 65, bridgeRate: 0, unfollowProb: 45, seed: 37 },
  },
  {
    id: 'wealth',
    tag: '马太效应',
    shortTitle: '公平硬币局',
    claim: '只要起点完全相同、交易绝对公平，60 轮内财富就会保持大致均衡。',
    defaultClaimSpec: {
      supported: true,
      worldId: 'wealth',
      claimText: '只要起点完全相同、交易绝对公平，60 轮内财富就会保持大致均衡。',
      premises: {
        locked: { bias: 0, taxRate: 0, floor: 0 },
        summary: '36 人全员 10.0 币起点、总财富恒定 360.0 币、50/50 绝对公平硬币、无税收且无兜底（观察 60 轮有限模拟）。',
      },
      predicate: {
        metric: 'gini',
        op: '<',
        threshold: 0.40,
        horizon: 60,
        label: '60 轮后基尼系数低于 0.40',
      },
      wagerPrompt: '36 人起点全为 10 币，随机配对按穷方身家 25% 下注抛绝对公平的 50/50 硬币。60 轮后基尼系数会保持在 0.40 以下吗？',
      believeLabel: '我信 · 保持均衡（60 轮基尼 < 0.40）',
      doubtLabel: '不信 · 走向分化（60 轮基尼 ≥ 0.40）',
    },
    context: '机制沙盘 · Yard-Sale 乘性财富交换模型（严格零期望与总财富守恒）',
    patchPlaceholder: '例如：每 3 轮征收 8% 调节税均分，或设置 3 币对称兜底线…',
    thresholdBasis: '基尼系数 0.40 借用常见分配警戒刻度作 36 人 60 轮有限交换的教学对照线，不代表宏观统计实证。',
    explorationTask: '对比总体基尼分布与个体际遇轨迹，理解为何 50/50 零期望硬币下高胜率个体仍可能因乘性比例下注缩水',
    zhihuSource: {
      isExample: true,
      badge: '内置归纳示例',
      linkLabel: '浏览知乎相关讨论检索 ↗',
      questionTitle: '站内讨论检索：马太效应、起点公平与运气分化',
      questionUrl: 'https://www.zhihu.com/search?type=content&q=%E9%A9%AC%E5%A4%AA%E6%95%88%E5%BA%94+%E8%B5%B7%E7%82%B9%E5%85%AC%E5%B9%B3+%E8%BF%90%E6%B0%94',
      searchUrl: 'https://www.zhihu.com/search?type=content&q=%E9%A9%AC%E5%A4%AA%E6%95%88%E5%BA%94+%E8%B5%B7%E7%82%B9%E5%85%AC%E5%B9%B3+%E8%BF%90%E6%B0%94',
      excerpt: '常见讨论观点（归纳示例）：即使开局资源完全均等且单次输赢公平，按剩余资本比例下注也会放大随机运气，在有限轮次内形成少数集中。',
      mapping: [
        { source: '同一起点、公平博弈仍分化', modeled: '36 人各 10 币（总财富守恒 360 币），按较穷方可用余额比例对称下注', simplified: '未建模劳动创造增量财富、教育资本、信贷杠杆与通胀' },
      ],
    },
    assumptions: [
      '36 位参与者起手严格持有 10.0 币，总财富严格守恒在 360.0 币（无增发、无外援）。',
      '经典 Yard-Sale 规则：单局赌注在抛硬币前对称确定为 min(甲可用余额, 乙可用余额) × 冒险比例，其中可用余额 = max(0, 当前财富 − 兜底线)。',
      '交易前对称限额保证：当「富人胜率优势 = 0%」时，无论是否开启兜底线，每笔交易对双方的数学期望都严格为 0。',
      '本实验仅反映 60 轮有限步数内的乘性随机交换特性，不直接构成现实社会财富分配的因果实证。',
    ],
    controls: [
      { key: 'stakeRate', label: '单局冒险比例', min: 5, max: 45, step: 5, unit: '%', hint: '每次拿出较穷一方可用余额的百分之几作为对称赌注' },
      { key: 'taxRate', label: '调节税均分率', min: 0, max: 20, step: 1, unit: '%', hint: '制度补丁：每 3 轮按比例抽税平分给全员（会改变原无税前提）' },
      { key: 'floor', label: '对称兜底底线', min: 0, max: 5, step: 1, unit: ' 币', hint: '制度补丁：交易前保留的不可涉险底线（保持零期望对称）' },
      { key: 'bias', label: '富人胜率优势', min: 0, max: 10, step: 1, unit: '%', hint: '0% 为严格 50/50 公平硬币；>0% 将破坏绝对公平前提' },
    ],
    phaseAxes: {
      x: { key: 'stakeRate', label: '单局冒险比例', values: [10, 18, 25, 35, 45], unit: '%' },
      y: { key: 'taxRate', label: '调节税均分率', values: [16, 12, 8, 4, 0], unit: '%' },
    },
    patches: [
      { label: '征收 8% 调节税全民分红 + 兜底 2 币', text: '加上 8% 调节税均分给所有人，兜底 2 币' },
      { label: '单局风险压到 10% + 4% 调节税', text: '限制单局冒险比例到 10%，再配 4% 调节税' },
      { label: '零税 + 富人胜率优势 6%（非公平对照）', text: '把调节税清零，给富人加 6% 信息优势，赌注 30%' },
    ],
    defaults: { stakeRate: 25, taxRate: 0, floor: 0, bias: 0, seed: 19 },
  },
  {
    id: 'queue',
    tag: '排队公平',
    shortTitle: '小订单优先',
    claim: '先做小订单，所有人都能更快拿到饭。',
    defaultClaimSpec: {
      supported: true,
      worldId: 'queue',
      claimText: '先做小订单，所有人都能更快拿到饭。',
      premises: {
        locked: { threshold: 0 },
        summary: '同批 36 位顾客、相同到达时刻与订单耗时、相同同速窗口，A=先到先服务 vs B=纯小订单优先（无等待补偿）。',
      },
      predicate: {
        metric: 'worseCount',
        op: '==',
        threshold: 0,
        horizon: 475,
        label: '36 人中等待变慢人数严格为 0',
      },
      wagerPrompt: '同批 36 人、相同 2 个窗口，把“先到先服务”改为“小订单优先”。真的没有一个人会等得更久吗？',
      believeLabel: '我信 · 无人变慢（变慢人数 = 0）',
      doubtLabel: '不信 · 有人被拖慢（变慢人数 > 0）',
    },
    context: '经典对照 · 36 人同批输入双世界离散事件排队引擎',
    patchPlaceholder: '例如：启用 45 秒等待补偿，或加开到 3 个服务窗口…',
    thresholdBasis: '原命题含“所有人”全称断言，故严格以 36 人中等待变慢人数 == 0 作检验判据；只要至少 1 人更慢即构成反例。',
    explorationTask: '在服务窗口和总工时守恒时，权衡全体平均等待缩减与少数大单长尾拖慢之间的帕累托代价',
    zhihuSource: {
      isExample: true,
      badge: '内置归纳示例',
      linkLabel: '浏览知乎相关讨论检索 ↗',
      questionTitle: '站内讨论检索：先来后到与短任务优先排队公平性',
      questionUrl: 'https://www.zhihu.com/search?type=content&q=%E5%85%88%E6%9D%A5%E5%90%8E%E5%88%B0+%E5%B0%8F%E5%8D%95%E4%BC%98%E5%85%88+%E6%8E%92%E9%98%9F%E5%85%AC%E5%B9%B3',
      searchUrl: 'https://www.zhihu.com/search?type=content&q=%E5%85%88%E6%9D%A5%E5%90%8E%E5%88%B0+%E5%B0%8F%E5%8D%95%E4%BC%98%E5%85%88+%E6%8E%92%E9%98%9F%E5%85%AC%E5%B9%B3',
      excerpt: '常见讨论观点（归纳示例）：小单优先能降低整体平均等待、提高吞吐感，但可能让先来的大单被后到小单反复插队，造成严重长尾延迟。',
      mapping: [
        { source: '优先小单带来整体快与大单慢的冲突', modeled: '同批 36 位顾客并行运行 A（先到先服务）与 B（小单优先/等待补偿）双通道', simplified: '未建模顾客中途弃单、付费加急插队与并行备餐' },
      ],
    },
    assumptions: [
      'A/B 两个世界接收完全相同的 36 份不可变订单、同窗口数、同处理速度，非抢占服务且时长已知。',
      '大订单耗时 38–62 秒，小订单耗时 7–18 秒；指数到达间隔取整且至少 1 秒。',
      '等待补偿阈值 = 0 表示纯小订单优先；> 0 表示等待超阈值后强制优先（会改变原“纯小订单优先”前提）。',
      '样本仅包含 36 位顾客，结果针对该有限样本，不自动等同现实排队实证。',
    ],
    controls: [
      { key: 'servers', label: '服务窗口数', min: 1, max: 3, step: 1, unit: ' 个', hint: 'A/B 两世界始终共享相同窗口数' },
      { key: 'longRatio', label: '大订单生成概率', min: 10, max: 70, step: 5, unit: '%', hint: '大订单越密集，小单插队效应越明显' },
      { key: 'interval', label: '平均到达间隔', min: 2, max: 12, step: 1, unit: ' 秒', hint: '越小越拥挤' },
      { key: 'threshold', label: '等待补偿阈值', min: 0, max: 120, step: 15, unit: ' 秒', hint: '0=纯小订单优先；>0=等待超该秒数强制优先' },
    ],
    phaseAxes: {
      x: { key: 'interval', label: '平均到达间隔', values: [2, 4, 6, 9, 12], unit: '秒' },
      y: { key: 'longRatio', label: '大订单占比', values: [65, 50, 35, 20, 10], unit: '%' },
    },
    patches: [
      { label: '启用 45 秒等待补偿（压低长尾）', text: '启用等待补偿，等超过 45 秒的顾客强制插队优先' },
      { label: '加开到 3 个窗口看缓解幅度', text: '把窗口数增加到 3 个，同时保持小订单优先' },
      { label: '午高峰挤兑：间隔 2 秒、大单 50%', text: '到达间隔压到 2 秒，大订单占比 50%，关闭补偿' },
    ],
    defaults: { servers: 2, longRatio: 30, interval: 5, threshold: 0, seed: 42 },
  },
];

export function getWorldMeta(id) {
  return WORLDS.find(w => w.id === id) || WORLDS[0];
}

export function getDefaultClaimSpec(worldId) {
  const meta = getWorldMeta(worldId);
  return structuredClone(meta.defaultClaimSpec);
}

export function normalizeWorldParams(worldId, input = {}) {
  const meta = getWorldMeta(worldId);
  const out = {};
  const bound = (v, d, lo, hi) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return d;
    return Math.min(hi, Math.max(lo, v));
  };
  for (const c of meta.controls) {
    out[c.key] = Math.round(bound(input[c.key], meta.defaults[c.key], c.min, c.max));
  }
  out.seed = Math.round(bound(input.seed, meta.defaults.seed, 1, 999999));
  return out;
}

// Coercive normalizer used strictly for HTML range inputs / URL query params (where DOM values arrive as strings)
export function coerceWorldParams(worldId, input = {}) {
  const clean = {};
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const [k, v] of Object.entries(input)) {
      if (v === null || v === undefined || v === '' || typeof v === 'boolean' || Array.isArray(v)) continue;
      const n = Number(v);
      if (Number.isFinite(n)) clean[k] = n;
    }
  }
  return normalizeWorldParams(worldId, clean);
}

// =========================================================================
// EXECUTABLE PREDICATE & PREMISE CONTRACT EVALUATOR (3-State Verdict!)
// =========================================================================
export function evalOp(actual, op, threshold) {
  if (op === '==') return Math.abs(actual - threshold) < 1e-9;
  if (op === '<=') return actual <= threshold + 1e-9;
  if (op === '<') return actual < threshold - 1e-9;
  if (op === '>=') return actual >= threshold - 1e-9;
  if (op === '>') return actual > threshold + 1e-9;
  return false;
}

export function formatMetricValue(worldId, metricKey, value) {
  const m = WORLD_METRICS[worldId]?.[metricKey];
  if (!m) return String(value);
  if (metricKey === 'polarization' || metricKey === 'gini' || metricKey === 'stdDev') return Number(value).toFixed(2);
  if (metricKey === 'grinderRatio' || metricKey === 'crossRatio' || metricKey === 'top4Share') return `${Math.round(value * 100)}%`;
  if (metricKey === 'wellbeingDelta' || metricKey === 'meanDelta') return `${value > 0 ? '+' : ''}${Number(value).toFixed(1)}${m.unit}`;
  if (metricKey === 'grinderDelta' || metricKey === 'maxDelta') return `${value > 0 ? '+' : ''}${Math.round(value)}${m.unit}`;
  return `${Math.round(value)}${m.unit}`;
}

export function describePredicate(worldId, pred) {
  const m = WORLD_METRICS[worldId]?.[pred.metric];
  const name = m ? m.label : pred.metric;
  const opText = { '==': '等于', '<=': '不超过', '<': '小于', '>=': '达到或超过', '>': '大于' }[pred.op] || pred.op;
  const valText = formatMetricValue(worldId, pred.metric, pred.threshold);
  return `${name} ${opText} ${valText}`;
}

export function checkPremises(claimSpec, currentParams) {
  if (!claimSpec || !claimSpec.supported) return { modified: false, diffs: [] };
  const locked = claimSpec.premises?.locked || {};
  const meta = getWorldMeta(claimSpec.worldId);
  const diffs = [];
  for (const [key, expected] of Object.entries(locked)) {
    const actual = currentParams[key];
    if (actual !== expected) {
      const ctrl = meta.controls.find(c => c.key === key);
      diffs.push({
        key,
        label: ctrl ? ctrl.label : key,
        expected: `${expected}${ctrl ? ctrl.unit : ''}`,
        actual: `${actual}${ctrl ? ctrl.unit : ''}`,
      });
    }
  }
  return { modified: diffs.length > 0, diffs };
}

function buildCardInsight(simResult) {
  const mv = simResult?.metricValues;
  if (!mv) return '';
  if (simResult.worldId === 'queue') {
    const maxPart = mv.maxDelta <= 0 ? `缩短 ${Math.abs(Math.round(mv.maxDelta))} 秒` : `拉长 +${Math.round(mv.maxDelta)} 秒`;
    return `${mv.worseCount} 人比先到先服务慢，最长等待${maxPart}（均值 ${mv.meanDelta > 0 ? '+' : ''}${Math.round(mv.meanDelta)} 秒）`;
  }
  if (simResult.worldId === 'involution') {
    return `20 周终局加班 ${mv.finalGrinders}/64 人（较开局 ${mv.grinderDelta > 0 ? '+' : ''}${mv.grinderDelta} 人），福利变化 ${mv.wellbeingDelta > 0 ? '+' : ''}${Number(mv.wellbeingDelta).toFixed(1)} 分`;
  }
  if (simResult.worldId === 'echo') {
    return `24 轮极化指数 ${Number(mv.polarization).toFixed(2)}，极端立场 ${mv.extremeCount}/42 人，跨营连接 ${Math.round(mv.crossRatio * 100)}%`;
  }
  if (simResult.worldId === 'wealth') {
    return `60 轮基尼系数 ${Number(mv.gini).toFixed(2)}，前 4 人占 ${Math.round(mv.top4Share * 100)}%，跌破 2 币 ${mv.brokeCount} 人`;
  }
  return '';
}

export function evaluateVerdict(simResult, claimSpec, currentParams) {
  const meta = getWorldMeta(simResult?.worldId || claimSpec?.worldId || 'involution');
  const cardInsight = buildCardInsight(simResult);
  if (!claimSpec || claimSpec.supported === false) {
    return {
      status: 'unsupported',
      falsified: false,
      predicatePassed: false,
      premiseModified: false,
      modifiedPremises: [],
      stampText: '无法判断',
      stampTone: 'neutral',
      scopeLabel: claimSpec?.needsClarification
        ? '存在未建模关键条件 · 需要澄清代理假设或放弃强行检验'
        : '超出当前 4 类机制范围 · 拒绝强行裁决',
      headline: claimSpec?.needsClarification ? '命题包含当前模型未建模的条件' : '当前模型无法判断这条命题',
      shortHeadline: claimSpec?.needsClarification ? '含未建模条件 · 暂不裁决' : '超出机制范围 · 无法判断',
      cardInsight: claimSpec?.needsClarification ? '含未建模条件 · 暂不裁决' : '超出机制范围 · 无法判断',
      ruleLine: '',
      thresholdBasis: '',
      summary: claimSpec?.unsupportedReason || '该命题无法映射到本工具支持的 4 套确定性机制（职场内卷/信息茧房/马太效应/排队公平），系统拒绝硬套结论。',
      predicateReadout: '无匹配可执行判据',
    };
  }

  const pred = claimSpec.predicate;
  const predDesc = pred.label || describePredicate(simResult.worldId, pred);
  const premiseCheck = checkPremises(claimSpec, currentParams);
  const thresholdBasis = pred.thresholdBasis || meta.thresholdBasis || '';

  // Comparative proposition path: control all variables except controlKey across same seed!
  if (pred.kind === 'comparative' && simResult.comparative) {
    const { controlKey, lowValue, highValue, lowMetric, highMetric, delta } = simResult.comparative;
    const passed = Number.isFinite(delta) ? evalOp(delta, pred.op, pred.threshold) : false;
    const lowStr = formatMetricValue(simResult.worldId, pred.metric, lowMetric);
    const highStr = formatMetricValue(simResult.worldId, pred.metric, highMetric);
    const rawDelta = formatMetricValue(simResult.worldId, pred.metric, delta);
    const deltaStr = delta > 0 && !String(rawDelta).startsWith('+') ? `+${rawDelta}` : String(rawDelta);
    const ctrl = meta.controls.find(c => c.key === controlKey);
    const u = ctrl ? ctrl.unit.trim() : '';
    const compStr = `${ctrl ? ctrl.label : controlKey} ${lowValue}${u}→${highValue}${u}：${lowStr} → ${highStr}（Δ=${deltaStr}）`;
    const status = passed ? 'supported_in_sample' : 'counterexample_found';

    if (premiseCheck.modified) {
      const diffStr = premiseCheck.diffs.map(d => `${d.label} ${d.expected}→${d.actual}`).join('；');
      return {
        status,
        falsified: !passed,
        predicatePassed: passed,
        premiseModified: true,
        modifiedPremises: premiseCheck.diffs,
        stampText: passed ? '新规则达标' : '新规则未达标',
        stampTone: passed ? 'good' : 'bad',
        scopeLabel: `前提已变更（${diffStr}）· 新背景条件下的控制变量对照`,
        headline: passed
          ? `新背景下控制变量支持：${compStr}`
          : `新背景下控制变量未支持：${compStr}`,
        shortHeadline: passed ? `新规则差值 Δ=${deltaStr}（符合比较方向）` : `新规则差值 Δ=${deltaStr}（未达比较门槛）`,
        cardInsight: compStr,
        ruleLine: `对比判据：「${predDesc}」（${compStr}）`,
        thresholdBasis,
        summary: `你已修改原锁定前提（${diffStr}）。固定种子 #${simResult.params.seed} 仅改变${ctrl ? ctrl.label : controlKey}，比较低值(${lowValue}${u})与高值(${highValue}${u})的模拟结果。`,
        predicateReadout: `同种子 #${simResult.params.seed} 控制其余参数不变：${compStr}`,
      };
    }

    return {
      status,
      falsified: !passed,
      predicatePassed: passed,
      premiseModified: false,
      modifiedPremises: [],
      stampText: passed ? '控制变量支持' : '对照发现反例',
      stampTone: passed ? 'good' : 'bad',
      scopeLabel: `原前提控制变量检验（同种子 #${simResult.params.seed}，仅对比 ${ctrl ? ctrl.label : controlKey}=${lowValue}${u} vs ${highValue}${u}）`,
      headline: passed
        ? `当前对照支持「越…越…」关系：${compStr}`
        : `当前对照未支持「越…越…」关系：${compStr}`,
      shortHeadline: passed ? `控制变量差值 Δ=${deltaStr}（符合比较方向）` : `控制变量差值 Δ=${deltaStr}（未达比较门槛）`,
      cardInsight: compStr,
      ruleLine: `对比判据：「${predDesc}」（${compStr}）`,
      thresholdBasis,
      summary: `检验比较命题不能只看单点终值：系统在同一随机种子 #${simResult.params.seed} 下固定其余变量，对比${ctrl ? ctrl.label : controlKey}从 ${lowValue}${u} 到 ${highValue}${u} 的模拟结果差异（Δ=${deltaStr}）。`,
      predicateReadout: `同种子 #${simResult.params.seed} 单变量对照：${compStr}`,
    };
  }

  const actual = simResult.metricValues?.[pred.metric];
  const passed = Number.isFinite(actual) ? evalOp(actual, pred.op, pred.threshold) : false;
  const actualStr = formatMetricValue(simResult.worldId, pred.metric, actual);
  const status = passed ? 'supported_in_sample' : 'counterexample_found';

  if (premiseCheck.modified) {
    const diffStr = premiseCheck.diffs.map(d => `${d.label} ${d.expected}→${d.actual}`).join('；');
    return {
      status,
      falsified: !passed,
      predicatePassed: passed,
      premiseModified: true,
      modifiedPremises: premiseCheck.diffs,
      stampText: passed ? '新规则达标' : '新规则未达标',
      stampTone: passed ? 'good' : 'bad',
      scopeLabel: `前提已变更（${diffStr}）· 新规则下对照推演，不视为推翻原命题`,
      headline: passed
        ? `新前提下达标：模拟结果 ${actualStr}（满足「${predDesc}」）`
        : `新前提下仍未达标：模拟结果 ${actualStr}（未满足「${predDesc}」）`,
      shortHeadline: passed ? `新规则模拟结果 ${actualStr}（满足判据）` : `新规则模拟结果 ${actualStr}（仍未达标）`,
      cardInsight,
      ruleLine: `${passed ? '满足' : '未满足'}判据：「${predDesc}」`,
      thresholdBasis,
      summary: `你已修改原命题锁定的前提（${diffStr}），因此本次推演属于「规则修订后的反事实对照」，仅说明该新规则下是否达标。${simResult.factualSummary}`,
      predicateReadout: `判据：${predDesc} ｜ 模拟结果：${actualStr}（前提已变更）`,
    };
  }

  return {
    status,
    falsified: !passed,
    predicatePassed: passed,
    premiseModified: false,
    modifiedPremises: [],
    stampText: passed ? '当前条件支持' : '发现反例 !',
    stampTone: passed ? 'good' : 'bad',
    scopeLabel: `在原前提下检验（观察 ${pred.horizon || simResult.end} ${simResult.unitLabel} · 单样本抽样不构成普遍证明）`,
    headline: passed
      ? `当前条件支持命题：模拟结果 ${actualStr}（满足「${predDesc}」）`
      : `发现反例：模拟结果 ${actualStr}（违背「${predDesc}」）`,
    shortHeadline: passed ? `模拟结果 ${actualStr}（满足原判据）` : `模拟结果 ${actualStr}（违背原判据）`,
    cardInsight,
    ruleLine: `${passed ? '满足' : '违背'}判据：「${predDesc}」`,
    thresholdBasis,
    summary: simResult.factualSummary,
    predicateReadout: `判据：${predDesc} ｜ 模拟结果：${actualStr}`,
  };
}

// =========================================================================
// ENGINE 1: 8x8 Spatial Evolutionary Game (Dual Ledger: KPI vs True Wellbeing)
// =========================================================================
function simulateInvolution(rawParams) {
  const p = normalizeWorldParams('involution', rawParams);
  const rng = random(p.seed);
  const N = 8, total = N * N, steps = 20;
  let grid = Array(total).fill(0);

  const slots = Array.from({ length: total }, (_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  for (let k = 0; k < p.initialGrinders; k++) grid[slots[k]] = 1;

  // Ledger 1: Observable relative competitive KPI (drives strategy imitation)
  const competitivePayoff = (me, other) => {
    const base = 6;
    if (me === 0 && other === 0) return base + p.onTimeSubsidy;
    if (me === 0 && other === 1) return base - p.overtimeBonus * 0.78 + p.onTimeSubsidy;
    if (me === 1 && other === 0) return base + p.overtimeBonus - p.burnoutCost * 0.42;
    if (me === 1 && other === 1) return base - p.burnoutCost * 0.92;
    return base - 1.6 + p.onTimeSubsidy * 0.3;
  };

  // Ledger 2: True personal wellbeing (everyone genuinely dislikes overtime: explicit -3.2 fatigue cost)
  const trueWellbeing = (me, other) => {
    if (me === 0) return 6.0 + (other === 1 ? -1.0 : 0) + p.onTimeSubsidy * 0.25;
    if (me === 1) return 6.0 - 3.2 - (other === 1 ? p.burnoutCost * 0.35 : 0);
    return 4.2;
  };

  const neighbors = idx => {
    const r = Math.floor(idx / N), c = idx % N;
    return [
      ((r - 1 + N) % N) * N + c,
      ((r + 1) % N) * N + c,
      r * N + ((c - 1 + N) % N),
      r * N + ((c + 1) % N),
    ];
  };

  const evalLedgers = g => {
    const scores = g.map((s, i) => neighbors(i).reduce((acc, nb) => acc + competitivePayoff(s, g[nb]), 0) / 4);
    const wellbeings = g.map((s, i) => neighbors(i).reduce((acc, nb) => acc + trueWellbeing(s, g[nb]), 0) / 4);
    return { scores, wellbeings };
  };

  const initialGrid = [...grid];
  const firstFlippedAt = Array(total).fill(-1);
  const frames = [];

  const snapshot = (t, scores, wellbeings) => {
    const grinders = grid.filter(s => s === 1).length;
    const onTime = grid.filter(s => s === 0).length;
    const slackers = grid.filter(s => s === 2).length;
    const avgScore = scores.reduce((a, b) => a + b, 0) / total;
    const avgWellbeing = wellbeings.reduce((a, b) => a + b, 0) / total;
    frames.push({ t, grid: [...grid], scores: [...scores], wellbeings: [...wellbeings], grinders, onTime, slackers, avgScore, avgWellbeing });
  };

  const initL = evalLedgers(grid);
  snapshot(0, initL.scores, initL.wellbeings);

  for (let t = 1; t <= steps; t++) {
    const { scores } = evalLedgers(grid);
    const next = [...grid];
    for (let i = 0; i < total; i++) {
      const nbs = neighbors(i);
      let bestIdx = i, bestScore = scores[i];
      for (const nb of nbs) {
        if (scores[nb] > bestScore + 0.05) {
          bestScore = scores[nb];
          bestIdx = nb;
        }
      }
      if (bestIdx !== i && grid[bestIdx] !== grid[i]) {
        const diff = bestScore - scores[i];
        const prob = Math.min(0.92, 0.25 + diff * 0.14);
        if (rng() < prob) {
          next[i] = grid[bestIdx];
          if (initialGrid[i] === 0 && next[i] === 1 && firstFlippedAt[i] === -1) firstFlippedAt[i] = t;
        }
      } else if (grid[i] === 1 && scores[i] < 1.8 && rng() < 0.35) {
        next[i] = 2;
      } else if (grid[i] === 2 && p.onTimeSubsidy >= 2 && rng() < 0.35) {
        next[i] = 0;
      }
    }
    grid = next;
    const nextL = evalLedgers(grid);
    snapshot(t, nextL.scores, nextL.wellbeings);
  }

  const init = frames[0], final = frames[frames.length - 1];
  const grinderDelta = final.grinders - p.initialGrinders;
  const wellbeingDelta = final.avgWellbeing - init.avgWellbeing;
  const grinderPct = Math.round((final.grinders / total) * 100);

  let witnessId = firstFlippedAt.findIndex(t => t > 0);
  let witnessStory = '';
  let witnessKeyTime = 4;
  if (witnessId >= 0) {
    witnessKeyTime = firstFlippedAt[witnessId];
    const r = Math.floor(witnessId / N) + 1, c = (witnessId % N) + 1;
    witnessStory = `第 ${r} 排 ${c} 座同事开局准点下班，但第 ${witnessKeyTime} 周在绩效竞争中落后于相邻卷王，被迫切换为加班策略；20 周后办公室加班人数从 ${p.initialGrinders} 人变为 ${final.grinders} 人。`;
  } else {
    witnessId = initialGrid.findIndex(s => s === 1);
    if (witnessId < 0) witnessId = 0;
    const r = Math.floor(witnessId / N) + 1, c = (witnessId % N) + 1;
    witnessKeyTime = Math.min(steps, 8);
    witnessStory = `第 ${r} 排 ${c} 座开局为卷王，但在当前参数下加班绩效加分（${p.overtimeBonus}）无法跑赢惩罚与保护（惩罚 ${p.burnoutCost}、补贴 ${p.onTimeSubsidy}），最终未能向周围扩散。`;
  }

  const wbTrend = Math.abs(wellbeingDelta) < 0.05
    ? `团队真实福利基本持平（${init.avgWellbeing.toFixed(1)} → ${final.avgWellbeing.toFixed(1)}）`
    : wellbeingDelta < 0
    ? `团队真实福利从 ${init.avgWellbeing.toFixed(1)} 降至 ${final.avgWellbeing.toFixed(1)}`
    : `团队真实福利从 ${init.avgWellbeing.toFixed(1)} 升至 ${final.avgWellbeing.toFixed(1)}`;

  const factualSummary = `开局 ${total - p.initialGrinders} 人准点、${p.initialGrinders} 人加班；20 周后加班人数${grinderDelta > 0 ? `增加 ${grinderDelta} 人至 ${final.grinders} 人` : grinderDelta < 0 ? `减少 ${-grinderDelta} 人至 ${final.grinders} 人` : `保持 ${final.grinders} 人不变`}，${wbTrend}。`;

  const individuals = final.grid.map((st, i) => ({
    id: i,
    name: `${Math.floor(i / N) + 1}排${(i % N) + 1}座`,
    state: st === 1 ? '卷王' : st === 2 ? '透支躺平' : '准点下班',
    detail: `竞争分 ${final.scores[i].toFixed(1)} · 真实福利 ${final.wellbeings[i].toFixed(1)}`,
  }));

  const flippedCount = firstFlippedAt.filter(t => t > 0).length;
  const explorationLens = {
    title: '模仿传播与双账本背离',
    badge: '机制任务 · 追踪局部模仿波前',
    points: [
      `竞争账本均值 ${final.avgScore.toFixed(1)} 分 vs 真实福利均值 ${final.avgWellbeing.toFixed(1)} 分（加班 -3.2 疲劳耗散使全员福利净变 ${wellbeingDelta >= 0 ? '+' : ''}${wellbeingDelta.toFixed(1)} 分）`,
      `局部传播：开局 ${p.initialGrinders} 名卷王通过上下左右 4 邻居绩效比较，共带动 ${flippedCount} 人改选加班`,
    ],
    hint: '点击画布中任意工位，可显示其上下左右 4 位邻居的连线，对照“个体为何被高分邻居吸过去”。',
  };

  return {
    worldId: 'involution',
    params: p,
    end: steps,
    unitLabel: '周',
    factualSummary,
    explorationLens,
    metricValues: {
      finalGrinders: final.grinders,
      grinderDelta,
      grinderRatio: final.grinders / total,
      wellbeingDelta,
    },
    metrics: [
      { label: '终局加班人数', value: `${final.grinders} / 64`, detail: `开局 ${p.initialGrinders} 人 · 终局占 ${grinderPct}%`, tone: grinderDelta < 0 ? 'good' : 'bad' },
      { label: '准点守住人数', value: `${final.onTime}`, detail: `开局 ${total - p.initialGrinders} 人 · 躺平 ${final.slackers} 人`, tone: final.onTime >= total - p.initialGrinders ? 'good' : 'bad' },
      { label: '团队真实净福利', value: final.avgWellbeing.toFixed(1), detail: `开局 ${init.avgWellbeing.toFixed(1)}（独立于绩效分）`, tone: wellbeingDelta >= -0.1 ? 'good' : 'bad' },
    ],
    witness: {
      id: witnessId,
      name: `${Math.floor(witnessId / N) + 1}排${(witnessId % N) + 1}座`,
      badge: grinderDelta > 0 ? `第 ${witnessKeyTime} 周被迫跟卷` : grinderDelta < 0 ? '内卷未能扩散' : '维持开局僵持',
      story: witnessStory,
      keyTime: witnessKeyTime,
    },
    individuals,
    series: frames.map(f => ({ t: f.t, a: f.onTime, b: f.grinders })),
    seriesLabels: { a: '准点派', b: '卷王派' },
    frames,
  };
}

// =========================================================================
// ENGINE 2: Social Network Polarization (0 Initial Extremes + Edge-Conserving Rewiring)
// =========================================================================
function simulateEcho(rawParams) {
  const p = normalizeWorldParams('echo', rawParams);
  const rng = random(p.seed);
  const count = 42, steps = 24;
  const EXTREME_THRESHOLD = 0.62;

  // Strictly inside [-0.54, +0.54] -> GUARANTEED 0 initial extremes!
  const nodes = Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.12;
    const radius = 0.34 + (i % 3) * 0.22 + (rng() - 0.5) * 0.06;
    const baseOp = ((i / (count - 1)) * 2 - 1) * 0.48 + (rng() - 0.5) * 0.08;
    const opinion = Math.max(-0.54, Math.min(0.54, baseOp));
    return {
      id: i,
      baseX: 0.5 + Math.cos(angle) * radius * 0.92,
      baseY: 0.5 + Math.sin(angle) * radius * 0.78,
      opinion,
      initialOpinion: opinion,
      isHub: i % 10 === 0,
    };
  });

  // Build undirected simple graph via adjacency sets
  const adjSets = Array.from({ length: count }, () => new Set());
  const addLink = (u, v) => {
    if (u === v || adjSets[u].has(v)) return false;
    adjSets[u].add(v);
    adjSets[v].add(u);
    return true;
  };
  const removeLink = (u, v) => {
    adjSets[u].delete(v);
    adjSets[v].delete(u);
  };
  const exportEdges = () => {
    const list = [];
    for (let u = 0; u < count; u++) {
      for (const v of adjSets[u]) if (u < v) list.push([u, v]);
    }
    return list;
  };

  for (let i = 0; i < count; i++) {
    addLink(i, (i + 1) % count);
    addLink(i, (i + 2) % count);
    addLink(i, (i + Math.floor(rng() * (count - 4)) + 2) % count);
    if (nodes[i].isHub) {
      for (let k = 0; k < 4; k++) addLink(i, Math.floor(rng() * count));
    }
  }

  const measure = (ops, ed) => {
    const crossEdges = ed.filter(([u, v]) => ops[u] * ops[v] < 0 && Math.abs(ops[u] - ops[v]) > 0.22).length;
    const crossRatio = ed.length ? crossEdges / ed.length : 0;
    const extremeCount = ops.filter(x => Math.abs(x) >= EXTREME_THRESHOLD).length;
    const mean = ops.reduce((a, b) => a + b, 0) / ops.length;
    const stdDev = Math.sqrt(ops.reduce((a, b) => a + (b - mean) ** 2, 0) / ops.length);
    const polarization = Math.min(1, stdDev * 1.15 * (0.55 + 0.45 * (1 - crossRatio)));
    const converged = stdDev < 0.30 && extremeCount <= 2;
    return { crossEdges, crossRatio, extremeCount, stdDev, polarization, converged };
  };

  let opinions = nodes.map(n => n.opinion);
  const frames = [];
  const record = (t, activeSparks = []) => {
    const ed = exportEdges();
    const m = measure(opinions, ed);
    frames.push({ t, opinions: [...opinions], edges: ed, sparks: activeSparks, ...m });
  };

  record(0);
  // Decoupled parameters: homophily controls confidence bound, outrage controls repulsion, bridgeRate ONLY controls cross-camp exposure!
  const confidenceBound = 1.40 - (p.homophily / 100) * 1.02; // 20% -> 1.20, 80% -> 0.58, 95% -> 0.43
  const repulsionBound = confidenceBound + 0.14;
  const unfollowThreshold = 1.15 - (p.homophily / 100) * 0.55;
  const driftedMost = { id: 0, delta: 0, keyTime: 10 };
  let totalRewires = 0;

  for (let t = 1; t <= steps; t++) {
    const nextOps = [...opinions];
    const sparks = [];
    const outrageFactor = p.outrage / 100;

    for (let i = 0; i < count; i++) {
      const nbs = [...adjSets[i]];
      let agreeSum = 0, agreeW = 0, repulse = 0;

      for (const nb of nbs) {
        const diff = opinions[nb] - opinions[i];
        const dist = Math.abs(diff);
        const w = nodes[nb].isHub ? 1.8 : 1;
        if (dist <= confidenceBound) {
          agreeSum += diff * w;
          agreeW += w;
        } else if (dist >= repulsionBound) {
          // Explicit backfire repulsion (no magic echoDrift!)
          repulse -= Math.sign(diff) * outrageFactor * 0.085 * w;
        }
      }

      // BridgeRate strictly controls cross-camp constructive exposure to another real node (never alters outrage or unfollowProb)
      let bridgePull = 0;
      if (p.bridgeRate > 0 && rng() < p.bridgeRate / 100) {
        // Pick a real user from the opposite side or center
        const crossPool = [];
        for (let k = 0; k < count; k++) {
          if (k !== i && (opinions[k] * opinions[i] <= 0 || Math.abs(opinions[k]) < 0.35)) crossPool.push(k);
        }
        if (crossPool.length) {
          const pick = crossPool[Math.floor(rng() * crossPool.length)];
          bridgePull = (opinions[pick] - opinions[i]) * 0.24;
          sparks.push([pick, i, 'bridge']);
        }
      }

      const stepDelta = (agreeW ? (agreeSum / agreeW) * 0.28 : 0) + repulse + bridgePull;
      nextOps[i] = Math.max(-0.98, Math.min(0.98, opinions[i] + stepDelta));

      const absShift = Math.abs(nextOps[i] - nodes[i].initialOpinion);
      if (Math.abs(nodes[i].initialOpinion) < 0.25 && absShift > driftedMost.delta) {
        driftedMost.id = i;
        driftedMost.delta = absShift;
        driftedMost.keyTime = t;
      }
    }

    // Strict edge-conserving homophily rewiring: excludes self AND existing neighbors!
    const currentEdges = exportEdges();
    for (const [u, v] of currentEdges) {
      if (!adjSets[u].has(v)) continue;
      const dist = Math.abs(nextOps[u] - nextOps[v]);
      if (dist > unfollowThreshold && rng() < (p.unfollowProb / 100) * 0.42) {
        const candidates = [];
        for (let k = 0; k < count; k++) {
          if (k !== u && !adjSets[u].has(k) && Math.abs(nextOps[k] - nextOps[u]) < 0.45) {
            candidates.push(k);
          }
        }
        if (candidates.length) {
          const target = candidates[Math.floor(rng() * candidates.length)];
          removeLink(u, v);
          addLink(u, target);
          totalRewires++;
          sparks.push([u, target, 'rewire']);
        }
      }
    }

    opinions = nextOps;
    record(t, sparks.slice(0, 8));
  }

  const init = frames[0], final = frames[frames.length - 1];
  const crossPct = Math.round(final.crossRatio * 100);
  const initCrossPct = Math.round(init.crossRatio * 100);
  const wNode = nodes[driftedMost.id];
  const wEnd = final.opinions[driftedMost.id];

  const stateNarrative = final.converged
    ? `立场离散度从 ${init.stdDev.toFixed(2)} 收敛至 ${final.stdDev.toFixed(2)}，极端者仅 ${final.extremeCount} 人，网络走向温和共识。`
    : final.polarization >= 0.44
    ? `有界信任、对立排斥与同质取关重连叠加后，极端立场人数从 0 人升至 ${final.extremeCount}/${count} 人，极化指数达 ${final.polarization.toFixed(2)}，跨阵营连接从 ${initCrossPct}% 降至 ${crossPct}%。`
    : `未形成重度信息茧房（极化指数 ${final.polarization.toFixed(2)}，极端者 ${final.extremeCount} 人），但离散度仍为 ${final.stdDev.toFixed(2)}，网络保持多元温和分歧而未完全收敛为单一共识。`;

  const witnessStory = `第 ${driftedMost.id + 1} 号用户开局为温和中间派（立场 ${wNode.initialOpinion >= 0 ? '+' : ''}${wNode.initialOpinion.toFixed(2)}），到第 ${driftedMost.keyTime} 轮偏移幅度最大，终局立场为 ${wEnd >= 0 ? '+' : ''}${wEnd.toFixed(2)}。网络总边数严格保持 ${init.edges.length} 条未丢失。`;

  const individuals = final.opinions.map((op, i) => ({
    id: i,
    name: `${String(i + 1).padStart(2, '0')} 号网友${nodes[i].isHub ? '（大V）' : ''}`,
    state: Math.abs(op) >= EXTREME_THRESHOLD ? (op < 0 ? '极蓝' : '极红') : Math.abs(op) < 0.25 ? '温和中间' : op < 0 ? '偏蓝' : '偏红',
    detail: `初 ${nodes[i].initialOpinion >= 0 ? '+' : ''}${nodes[i].initialOpinion.toFixed(2)} → 终 ${op >= 0 ? '+' : ''}${op.toFixed(2)}`,
  }));

  let hubShiftSum = 0, hubCount = 0, peerShiftSum = 0, peerCount = 0;
  for (let i = 0; i < count; i++) {
    const sh = Math.abs(final.opinions[i] - nodes[i].initialOpinion);
    if (nodes[i].isHub) { hubShiftSum += sh; hubCount++; }
    else { peerShiftSum += sh; peerCount++; }
  }
  const explorationLens = {
    title: '连接重连与观点漂移共演化',
    badge: '机制任务 · 观察先断桥还是先极端',
    points: [
      `关系重排：24 轮共发生 ${totalRewires} 次同质取关改连，跨阵营连接从 ${initCrossPct}% 变为 ${crossPct}%（总边数严格守恒 ${final.edges.length} 条）`,
      `大 V（权重 1.8×）平均位移 ${(hubShiftSum / Math.max(1, hubCount)).toFixed(2)}，普通节点平均位移 ${(peerShiftSum / Math.max(1, peerCount)).toFixed(2)}`,
    ],
    hint: '点击画布中任意网友节点，可加粗高亮 TA 剩下的跨阵营绿桥与同温层连线。',
  };

  return {
    worldId: 'echo',
    params: p,
    end: steps,
    unitLabel: '轮',
    factualSummary: stateNarrative,
    explorationLens,
    metricValues: {
      polarization: final.polarization,
      extremeCount: final.extremeCount,
      crossRatio: final.crossRatio,
      stdDev: final.stdDev,
    },
    metrics: [
      { label: '极化撕裂指数', value: final.polarization.toFixed(2), detail: `开局极化 ${init.polarization.toFixed(2)} · 离散度 ${final.stdDev.toFixed(2)}`, tone: final.polarization < 0.44 ? 'good' : 'bad' },
      { label: '极端立场人数', value: `${final.extremeCount} / 42`, detail: `开局严格 ${init.extremeCount} 人 · 终局占 ${Math.round((final.extremeCount / count) * 100)}%`, tone: final.extremeCount <= 10 ? 'good' : 'bad' },
      { label: '跨阵营连接', value: `${crossPct}%`, detail: `开局 ${initCrossPct}% · 总边数 ${final.edges.length}`, tone: final.converged || crossPct >= 20 ? 'good' : 'bad' },
    ],
    witness: {
      id: driftedMost.id,
      name: `${String(driftedMost.id + 1).padStart(2, '0')} 号网友`,
      badge: Math.abs(wEnd) >= EXTREME_THRESHOLD ? '温和派走向极端' : '最大立场漂移者',
      story: witnessStory,
      keyTime: driftedMost.keyTime,
    },
    individuals,
    nodes,
    series: frames.map(f => ({ t: f.t, a: Math.round(f.crossRatio * 100), b: Math.round((f.extremeCount / count) * 100) })),
    seriesLabels: { a: '跨阵营连接%', b: '极端立场%' },
    frames,
  };
}

// =========================================================================
// ENGINE 3: Yard-Sale Multiplicative Wealth Exchange (Symmetric Pre-Trade Floor)
// =========================================================================
export function computeGini(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const total = sorted.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let num = 0;
  for (let i = 0; i < n; i++) num += (2 * (i + 1) - n - 1) * sorted[i];
  return num / (n * total);
}

function simulateWealth(rawParams) {
  const p = normalizeWorldParams('wealth', rawParams);
  const rng = random(p.seed);
  const count = 36, steps = 60, initCoin = 10;
  const totalWealth = count * initCoin; // Strictly conserved = 360.0
  let coins = Array(count).fill(initCoin);
  const wins = Array(count).fill(0);
  const games = Array(count).fill(0);
  const frames = [];

  const snap = (t, pairs = []) => {
    const sorted = [...coins].sort((a, b) => b - a);
    const top4Share = sorted.slice(0, 4).reduce((a, b) => a + b, 0) / totalWealth;
    const brokeCount = coins.filter(c => c < 2).length;
    const gini = computeGini(coins);
    frames.push({ t, coins: [...coins], pairs, gini, top4Share, brokeCount, maxCoin: sorted[0] });
  };

  snap(0);

  for (let t = 1; t <= steps; t++) {
    const order = Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const pairs = [];
    for (let k = 0; k < count; k += 2) {
      const a = order[k], b = order[k + 1];
      // Symmetric pre-trade stake bounded by BOTH players' above-floor balance!
      // Guarantees strict zero expected change for both sides whenever bias === 0.
      const availA = Math.max(0, coins[a] - p.floor);
      const availB = Math.max(0, coins[b] - p.floor);
      const stake = Math.min(availA, availB) * (p.stakeRate / 100);
      if (stake <= 0.0001) continue;

      let probA = 0.5;
      if (p.bias > 0 && coins[a] !== coins[b]) {
        probA = coins[a] > coins[b] ? 0.5 + p.bias / 100 : 0.5 - p.bias / 100;
      }
      const aWins = rng() < probA;
      const winner = aWins ? a : b;
      const loser = aWins ? b : a;

      coins[winner] += stake;
      coins[loser] -= stake;
      wins[winner]++;
      games[a]++;
      games[b]++;
      pairs.push([winner, loser, stake]);
    }

    if (p.taxRate > 0 && t % 3 === 0) {
      let pool = 0;
      for (let i = 0; i < count; i++) {
        const tax = coins[i] * (p.taxRate / 100);
        coins[i] -= tax;
        pool += tax;
      }
      const dividend = pool / count;
      for (let i = 0; i < count; i++) coins[i] += dividend;
    }

    snap(t, pairs.slice(0, 6));
  }

  const final = frames[frames.length - 1];
  const topPct = Math.round(final.top4Share * 100);

  let witnessId = 0, bestParadox = -Infinity;
  for (let i = 0; i < count; i++) {
    const winRate = games[i] ? wins[i] / games[i] : 0.5;
    const score = winRate * 2 - coins[i] / initCoin;
    if (score > bestParadox) { bestParadox = score; witnessId = i; }
  }
  const wRate = games[witnessId] ? Math.round((wins[witnessId] / games[witnessId]) * 100) : 50;
  const richestId = coins.indexOf(final.maxCoin);

  // Strictly parameter-faithful factual narrative (never falsely claims 50/50 when bias>0, never credits tax when tax=0!)
  const coinRuleDesc = p.bias === 0
    ? '硬币保持 50/50 对称公平'
    : `富方胜率已倾斜至 ${50 + p.bias}% / ${50 - p.bias}%（已非绝对公平硬币）`;
  const policyDesc = p.taxRate > 0 || p.floor > 0
    ? `启用了${p.taxRate > 0 ? ` ${p.taxRate}% 调节税均分` : ''}${p.taxRate > 0 && p.floor > 0 ? '与' : ''}${p.floor > 0 ? ` ${p.floor} 币对称兜底` : ''}`
    : `未启用税收与兜底（单局冒险比例 ${p.stakeRate}%）`;

  const factualSummary = `60 轮有限模拟中，总财富严格守恒 360 币，${coinRuleDesc}，${policyDesc}。终局基尼系数 ${final.gini.toFixed(2)}，前 4 人占有 ${topPct}%（最富 ${String(richestId + 1).padStart(2, '0')} 号 ${final.maxCoin.toFixed(1)} 币），${final.brokeCount} 人跌破 2 币。`;

  const individuals = final.coins.map((c, i) => ({
    id: i,
    name: `${String(i + 1).padStart(2, '0')} 号玩家`,
    state: c < 2 ? '跌破2币' : i === richestId ? '头号富豪' : c >= 10 ? '高于均值' : '低于均值',
    detail: `持有 ${c.toFixed(1)} 币 · 胜率 ${games[i] ? Math.round((wins[i] / games[i]) * 100) : 50}%（${wins[i]}/${games[i]}）`,
  }));

  const sortedAsc = [...final.coins].sort((a, b) => a - b);
  const bottomHalfPct = Math.round((sortedAsc.slice(0, Math.floor(count / 2)).reduce((a, b) => a + b, 0) / totalWealth) * 100);
  const richestWinRate = games[richestId] ? Math.round((wins[richestId] / games[richestId]) * 100) : 50;
  const explorationLens = {
    title: '总体基尼分布 vs 个体际遇反差',
    badge: '机制任务 · 对比高胜率受损者与头号赢家',
    points: [
      `总体分布：前 4 人占有 ${topPct}% 财富（总守恒 360 币），后 50%（18 人）合计仅占 ${bottomHalfPct}%`,
      `个体反差：${String(witnessId + 1).padStart(2, '0')} 号胜率 ${wRate}% 却只剩 ${coins[witnessId].toFixed(1)} 币；头号赢家 ${String(richestId + 1).padStart(2, '0')} 号胜率 ${richestWinRate}% 持有 ${final.maxCoin.toFixed(1)} 币`,
    ],
    paradoxId: witnessId,
    richestId,
    hint: '乘性比例下注下“先赢后输”与“先输后赢”等价但对数收益为负：10×(1-0.25)×(1+0.25)=9.38 < 10。',
  };

  return {
    worldId: 'wealth',
    params: p,
    end: steps,
    unitLabel: '轮',
    totalWealth,
    factualSummary,
    explorationLens,
    metricValues: {
      gini: final.gini,
      top4Share: final.top4Share,
      brokeCount: final.brokeCount,
    },
    metrics: [
      { label: '基尼系数（60轮）', value: final.gini.toFixed(2), detail: '开局 0.00（绝对均等）', tone: final.gini < 0.40 ? 'good' : 'bad' },
      { label: '前 4 人占有财富', value: `${topPct}%`, detail: `首富 ${final.maxCoin.toFixed(1)} / 360 币`, tone: topPct < 35 ? 'good' : 'bad' },
      { label: '跌破 2 币人数', value: `${final.brokeCount} / 36`, detail: p.floor > 0 ? `对称底线 ${p.floor} 币` : '无底线保护', tone: final.brokeCount <= 4 ? 'good' : 'bad' },
    ],
    witness: {
      id: witnessId,
      name: `${String(witnessId + 1).padStart(2, '0')} 号玩家`,
      badge: `胜率 ${wRate}% 却剩 ${coins[witnessId].toFixed(1)} 币`,
      story: `${String(witnessId + 1).padStart(2, '0')} 号在 ${games[witnessId]} 局中赢了 ${wins[witnessId]} 局（胜率 ${wRate}%），终局余额 ${coins[witnessId].toFixed(1)} 币（开局 10.0 币）。`,
      keyTime: Math.min(steps, 40),
    },
    individuals,
    richestId,
    series: frames.map(f => ({ t: f.t, a: Math.round(f.gini * 100), b: Math.round(f.top4Share * 100) })),
    seriesLabels: { a: '基尼×100', b: '前4人占比%' },
    frames,
  };
}

// =========================================================================
// ENGINE 4: Twin-World Queue Fairness (wraps proven dist/engine.mjs)
// =========================================================================
function simulateQueueWorld(rawParams) {
  const p = normalizeWorldParams('queue', rawParams);
  const policy = p.threshold > 0 ? 'aging' : 'sjf';
  const res = compareQueue({
    scenario: 'efficiency',
    servers: p.servers,
    longRatio: p.longRatio,
    interval: p.interval,
    threshold: p.threshold > 0 ? p.threshold : 45,
    seed: p.seed,
    policy,
  });

  const victim = res.worse[0] || res.changes[0];
  const meanDelta = res.b.mean - res.a.mean;
  const maxDelta = res.b.max - res.a.max;
  const seriesA = queueSeries(res.a, res.end);
  const seriesB = queueSeries(res.b, res.end);

  const factualSummary = `同批 36 人、相同 ${p.servers} 个窗口，B 组采用「${policy === 'aging' ? `等待补偿 ${p.threshold}s` : '纯小订单优先'}」：平均等待 ${res.a.mean.toFixed(1)}s → ${res.b.mean.toFixed(1)}s（${meanDelta > 0 ? '+' : ''}${meanDelta.toFixed(1)}s），最长等待 ${res.a.max}s → ${res.b.max}s；共 ${res.worse.length} 人变慢、${res.better.length} 人变快、${res.unchanged.length} 人不变。`;

  const individuals = [...res.changes].sort((a, b) => b.delta - a.delta || a.id - b.id).map(c => ({
    id: c.id,
    name: `${String(c.id).padStart(2, '0')} 号顾客（${c.a.large ? '大单' : '小单'} ${c.a.duration}s）`,
    state: c.delta > 0 ? `多等 +${c.delta}s` : c.delta < 0 ? `少等 ${c.delta}s` : '等待不变',
    detail: `A 等 ${c.a.wait}s → B 等 ${c.b.wait}s`,
  }));

  const savedTotalSec = Math.round(res.better.reduce((acc, c) => acc + Math.max(0, -c.delta), 0));
  const harmedTotalSec = Math.round(res.worse.reduce((acc, c) => acc + Math.max(0, c.delta), 0));
  const explorationLens = {
    title: '平均效率收益 vs 长尾受损代价',
    badge: '机制任务 · 核算谁省了时间、谁替大家买单',
    points: [
      `平均收益：${res.better.length} 人合计少等 ${savedTotalSec} 秒，全体人均等待 ${meanDelta <= 0 ? '缩短 ' + Math.abs(meanDelta).toFixed(1) : '增加 ' + meanDelta.toFixed(1)} 秒`,
      `长尾代价：${res.worse.length} 人合计多等 ${harmedTotalSec} 秒，P95 等待 ${res.a.p95}s → ${res.b.p95}s（最惨个体差 ${maxDelta > 0 ? '+' : ''}${maxDelta}s）`,
    ],
    hint: '窗口数量与制作速度不变时，小单优先本质是在“多数小单省时”与“少数大单被反复插队”之间重新分配等待。',
  };

  return {
    worldId: 'queue',
    params: p,
    policy,
    end: res.end,
    unitLabel: '秒',
    factualSummary,
    explorationLens,
    metricValues: {
      worseCount: res.worse.length,
      meanDelta,
      maxDelta,
    },
    metrics: [
      { label: '平均等待（FIFO→现规则）', value: `${res.a.mean.toFixed(0)}→${res.b.mean.toFixed(0)}s`, detail: `P95: ${res.a.p95}→${res.b.p95}s`, tone: meanDelta <= 0 ? 'good' : 'bad' },
      { label: '最长等待（FIFO→现规则）', value: `${res.a.max}→${res.b.max}s`, detail: maxDelta > 0 ? `大单长尾恶化 +${maxDelta}s` : `长尾缩短 ${maxDelta}s`, tone: maxDelta <= 0 ? 'good' : 'bad' },
      { label: '比 FIFO 更慢人数', value: `${res.worse.length} / 36`, detail: `${res.better.length} 人变快 · ${res.unchanged.length} 人不变`, tone: res.worse.length === 0 ? 'good' : 'bad' },
    ],
    witness: {
      id: victim.id,
      name: `${String(victim.id).padStart(2, '0')} 号顾客`,
      badge: victim.delta > 0 ? `比 FIFO 多等 +${victim.delta} 秒` : '相对 FIFO 未被拖慢',
      story: `${String(victim.id).padStart(2, '0')} 号第 ${victim.a.arrival} 秒到达（${victim.a.large ? '大' : '小'}订单需 ${victim.a.duration} 秒）。先到先服务第 ${victim.a.start} 秒开做、第 ${victim.a.end} 秒拿到；现规则第 ${victim.b.start} 秒开做、第 ${victim.b.end} 秒拿到（相对 FIFO 差 ${victim.delta > 0 ? '+' : ''}${victim.delta} 秒）。`,
      keyTime: Math.max(0, victim.a.end),
      arrival: victim.a.arrival,
      aEnd: victim.a.end,
      bStart: victim.b.start,
    },
    individuals,
    queueResult: res,
    queueAt,
    series: seriesA.map((pt, idx) => ({ t: Math.round(pt.t), a: pt.n, b: seriesB[idx].n })),
    seriesLabels: { a: '先到先服务 (FIFO)', b: policy === 'aging' ? `等待补偿(${p.threshold}s)` : '小订单优先' },
  };
}

function simulateWorldCore(worldId, params = {}) {
  if (worldId === 'involution') return simulateInvolution(params);
  if (worldId === 'echo') return simulateEcho(params);
  if (worldId === 'wealth') return simulateWealth(params);
  return simulateQueueWorld(params);
}

export function runWorld(worldId, params = {}, claimSpec = null) {
  const sim = simulateWorldCore(worldId, params);
  const spec = claimSpec || getDefaultClaimSpec(sim.worldId);
  const meta = getWorldMeta(sim.worldId);

  if (spec.predicate?.kind === 'comparative') {
    const { controlKey, lowValue, highValue, metric } = spec.predicate;
    const ctrl = meta.controls.find(c => c.key === controlKey);
    if (ctrl) {
      const lowSim = simulateWorldCore(sim.worldId, { ...sim.params, [controlKey]: lowValue });
      const highSim = simulateWorldCore(sim.worldId, { ...sim.params, [controlKey]: highValue });
      const span = highValue - lowValue;
      const mid1 = Math.round(lowValue + span / 3);
      const mid2 = Math.round(lowValue + (2 * span) / 3);
      const gradientLevels = [...new Set([lowValue, mid1, mid2, highValue])];
      const gradientPoints = gradientLevels.map(lv => {
        const gSim = lv === lowValue ? lowSim : lv === highValue ? highSim : simulateWorldCore(sim.worldId, { ...sim.params, [controlKey]: lv });
        return { value: lv, metricValue: gSim.metricValues[metric] };
      });
      const lowMetric = lowSim.metricValues[metric];
      const highMetric = highSim.metricValues[metric];
      sim.comparative = {
        controlKey,
        controlLabel: ctrl.label,
        unit: ctrl.unit.trim(),
        lowValue,
        highValue,
        lowSim,
        highSim,
        lowMetric,
        highMetric,
        delta: highMetric - lowMetric,
        gradientPoints,
      };
    }
  }

  const verdict = evaluateVerdict(sim, spec, sim.params);
  return { ...sim, claimSpec: spec, verdict, falsified: verdict.falsified };
}

// =========================================================================
// MULTI-SEED 5x5 PARAMETER GRID + UNIFIED PREMISE STATUS
// =========================================================================
export function scanPhaseBoundary(worldId, baseParams = {}, claimSpec = null, seedCount = 5) {
  const meta = getWorldMeta(worldId);
  const norm = normalizeWorldParams(worldId, baseParams);
  const spec = claimSpec || getDefaultClaimSpec(worldId);
  let x = { ...meta.phaseAxes.x };
  const y = { ...meta.phaseAxes.y };

  // For comparative claims varying X, swap X to a non-control context variable so the grid tests robustness across backgrounds
  if (spec.predicate?.kind === 'comparative' && spec.predicate.controlKey === x.key) {
    const altAxis = meta.controls.find(c => c.key !== spec.predicate.controlKey && c.key !== y.key);
    if (altAxis) {
      const step5 = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round((altAxis.min + (altAxis.max - altAxis.min) * f) / altAxis.step) * altAxis.step);
      x = { key: altAxis.key, label: altAxis.label, values: step5, unit: altAxis.unit.trim() };
    }
  }

  const seedOffsets = [0, 101, 211, 307, 409].slice(0, Math.max(1, seedCount));
  const cells = [];

  let stableFailCount = 0;
  let mixedCount = 0;
  let stablePassCount = 0;

  for (let row = 0; row < y.values.length; row++) {
    for (let col = 0; col < x.values.length; col++) {
      const xv = x.values[col], yv = y.values[row];
      let failHits = 0;
      let baseRes = null;

      for (let si = 0; si < seedOffsets.length; si++) {
        const s = ((norm.seed - 1 + seedOffsets[si]) % 999999) + 1;
        const cellParams = normalizeWorldParams(worldId, { ...norm, [x.key]: xv, [y.key]: yv, seed: s });
        const r = runWorld(worldId, cellParams, spec);
        if (si === 0) baseRes = r;
        if (!r.verdict.predicatePassed) failHits++;
      }

      const stability = failHits === 0 ? 'stable_pass' : failHits === seedOffsets.length ? 'stable_fail' : 'mixed';
      if (stability === 'stable_fail') stableFailCount++;
      else if (stability === 'stable_pass') stablePassCount++;
      else mixedCount++;

      const premiseModified = baseRes.verdict.premiseModified;
      const subLabel = premiseModified
        ? (stability === 'stable_pass' ? `${seedOffsets.length}/${seedOffsets.length}达标*` : `${failHits}/${seedOffsets.length}未达*`)
        : (stability === 'stable_pass' ? `${seedOffsets.length}/${seedOffsets.length}支持` : `${failHits}/${seedOffsets.length}反例`);

      cells.push({
        row, col, xv, yv,
        params: baseRes.params,
        failHits,
        seedTotal: seedOffsets.length,
        stability,
        premiseModified,
        subLabel,
        majorityFail: failHits > seedOffsets.length / 2,
        falsified: !baseRes.verdict.predicatePassed,
        headline: baseRes.verdict.headline,
        witnessName: baseRes.witness.name,
        witnessBadge: baseRes.witness.badge,
        isBoundary: false,
      });
    }
  }

  // Detect TRUE adjacent transition pairs where majority verdict flips!
  const transitions = [];
  const at = (r, c) => cells[r * x.values.length + c];
  for (let r = 0; r < y.values.length; r++) {
    for (let c = 0; c < x.values.length; c++) {
      const cur = at(r, c);
      if (cur.stability === 'mixed') cur.isBoundary = true;
      for (const [dr, dc] of [[0, 1], [1, 0]]) {
        const nr = r + dr, nc = c + dc;
        if (nr < y.values.length && nc < x.values.length) {
          const nb = at(nr, nc);
          if (cur.majorityFail !== nb.majorityFail) {
            cur.isBoundary = true;
            nb.isBoundary = true;
            transitions.push({
              from: { xv: cur.xv, yv: cur.yv, failHits: cur.failHits },
              to: { xv: nb.xv, yv: nb.yv, failHits: nb.failHits },
            });
          }
        }
      }
    }
  }

  const allPremiseModified = cells.every(c => c.premiseModified);
  const anyPremiseModified = cells.some(c => c.premiseModified);
  const tallyLabel = allPremiseModified
    ? `新规则网格 · 5种子一致达标 ${stablePassCount} · 分歧 ${mixedCount} · 一致未达 ${stableFailCount}`
    : `5种子一致反例 ${stableFailCount} · 种子分歧 ${mixedCount} · 一致支持 ${stablePassCount}`;
  const shortTally = allPremiseModified
    ? `新规达标 ${stablePassCount} · 分歧 ${mixedCount} · 未达 ${stableFailCount}`
    : `全反例 ${stableFailCount} · 分歧 ${mixedCount} · 全支持 ${stablePassCount}`;

  const primaryEdge = transitions[0] || null;
  let summary = '';
  const premPrefix = allPremiseModified
    ? '注意：当前背景参数已修改原锁定前提，本网格展示「新规则是否达标」；'
    : anyPremiseModified
    ? '注意：带 * 格修改了原命题锁定前提，仅代表新规则下达标而非原命题成立；'
    : '';
  if (stableFailCount === 25) {
    summary = `${premPrefix}5×5 网格（每格 ${seedOffsets.length} 种子）：25/25 格在所抽 5 个种子下均未满足判据，当前坐标范围内未见翻转边界。`;
  } else if (stablePassCount === 25) {
    summary = `${premPrefix}5×5 网格（每格 ${seedOffsets.length} 种子）：25/25 格在所抽 5 个种子下均满足判据；有限抽样不构成普遍证明。`;
  } else if (primaryEdge) {
    summary = `${premPrefix}5×5 网格（每格 ${seedOffsets.length} 种子）：${stableFailCount} 格一致反例/未达、${mixedCount} 格种子分歧、${stablePassCount} 格一致支持/达标。相邻翻转边界位于「${x.label}=${primaryEdge.from.xv}→${primaryEdge.to.xv}${x.unit}，${y.label}=${primaryEdge.from.yv}→${primaryEdge.to.yv}${y.unit}」间；5 种子一致仅表示方向一致，不等同大样本统计稳定性。`;
  } else {
    summary = `${premPrefix}5×5 网格（每格 ${seedOffsets.length} 种子）：${stableFailCount} 格一致反例/未达、${mixedCount} 格种子分歧、${stablePassCount} 格一致支持/达标；5 种子一致仅表示方向一致，不等同大样本统计稳定性。`;
  }

  return {
    worldId,
    xAxis: x,
    yAxis: y,
    total: cells.length,
    seedTotal: seedOffsets.length,
    stableFailCount,
    mixedCount,
    stablePassCount,
    allPremiseModified,
    anyPremiseModified,
    tallyLabel,
    shortTally,
    falsifiedCount: cells.filter(c => c.majorityFail).length,
    survivedCount: cells.filter(c => !c.majorityFail).length,
    transitions,
    cells,
    summary,
  };
}

// =========================================================================
// SINGLE-VARIABLE A/B COUNTERFACTUAL ENGINE, MINIMAL INTERVENTION & TRANSFER QUIZ
// =========================================================================
export const SINGLE_VAR_PRESETS = {
  involution: [
    { label: '仅改：准点补贴设 4 分', patch: { onTimeSubsidy: 4 }, desc: '其余不变，仅给准点下班加 4 分保护' },
    { label: '仅改：加班加分降为 2 分', patch: { overtimeBonus: 2 }, desc: '其余不变，大幅削弱加班显性加分' },
    { label: '仅改：加班惩罚提至 8 分', patch: { burnoutCost: 8 }, desc: '其余不变，加重双卷内耗与加班扣分' },
  ],
  echo: [
    { label: '仅改：跨营曝光设 35%', patch: { bridgeRate: 35 }, desc: '其余不变，每轮引入 35% 跨阵营温和曝光' },
    { label: '仅改：同质过滤降至 35%', patch: { homophily: 35 }, desc: '其余不变，拓宽算法包容半径至低过滤' },
    { label: '仅改：对立排斥降至 15%', patch: { outrage: 15 }, desc: '其余不变，压低看见异见时的逆火反感' },
  ],
  wealth: [
    { label: '仅改：调节税率设 8%', patch: { taxRate: 8 }, desc: '其余不变，每 3 轮抽 8% 调节税全民均分' },
    { label: '仅改：对称兜底设 3 币', patch: { floor: 3 }, desc: '其余不变，保留 3 币不可涉险对称底线' },
    { label: '仅改：冒险比例压到 10%', patch: { stakeRate: 10 }, desc: '其余不变，把单局下注比例从 25% 降到 10%' },
  ],
  queue: [
    { label: '仅改：开启 45s 等待补偿', patch: { threshold: 45 }, desc: '其余不变，B 组等待超 45 秒即强制优先' },
    { label: '仅改：加开到 3 个窗口', patch: { servers: 3 }, desc: '其余不变，窗口数从 2 个增至 3 个' },
    { label: '仅改：严格 30s 等待补偿', patch: { threshold: 30 }, desc: '其余不变，缩短防饿死阈值到 30 秒' },
  ],
};

export function compareCounterfactual(worldId, baseParams = {}, altParams = {}, claimSpec = null) {
  const meta = getWorldMeta(worldId);
  const normA = normalizeWorldParams(worldId, baseParams);
  const normB = normalizeWorldParams(worldId, { ...altParams, seed: normA.seed });
  const spec = claimSpec || getDefaultClaimSpec(worldId);
  const worldA = runWorld(worldId, normA, spec);
  const worldB = runWorld(worldId, normB, spec);

  const changedControls = [];
  for (const ctrl of meta.controls) {
    if (normA[ctrl.key] !== normB[ctrl.key]) {
      changedControls.push({
        key: ctrl.key,
        label: ctrl.label,
        from: normA[ctrl.key],
        to: normB[ctrl.key],
        unit: ctrl.unit.trim(),
      });
    }
  }
  const changeTag = changedControls.length
    ? changedControls.map(c => `${c.label} ${c.from}${c.unit}→${c.to}${c.unit}`).join('、')
    : '无参数差异（与方案 1 完全同构）';

  let firstDivergence = null;
  const divergedByStep = [];
  let diffusionStory = '本次对照未出现分叉：两套世界在相同随机种子与当前参数下演化完全一致。';
  let contrastSummary = '本次对照未出现分叉：两套世界在相同种子下演化轨迹完全一致。';

  if (worldId === 'involution') {
    const N = 8;
    const stateLabel = s => s === 1 ? '卷王' : s === 2 ? '躺平' : '准点下班';
    for (let t = 0; t <= worldA.end; t++) {
      const fA = worldA.frames[t], fB = worldB.frames[t];
      const diffIds = [];
      for (let i = 0; i < 64; i++) {
        if (fA.grid[i] !== fB.grid[i]) diffIds.push(i);
      }
      if (!firstDivergence && t >= 1 && diffIds.length > 0) {
        const repId = diffIds[0];
        const r = Math.floor(repId / N) + 1, c = (repId % N) + 1;
        const batchCount = diffIds.length;
        const repName = `${r}排${c}座`;
        const sA = stateLabel(fA.grid[repId]);
        const sB = stateLabel(fB.grid[repId]);
        firstDivergence = {
          time: t,
          id: repId,
          name: repName,
          batchCount,
          batchIds: [...diffIds],
          isSingle: batchCount === 1,
          stateA: sA,
          stateB: sB,
          why: batchCount > 1
            ? `第 ${t} 周首批 ${batchCount} 个工位同步分叉（${repName}为其中一位：方案1「${sA}」，方案2「${sB}」，竞争分 ${fA.scores[repId].toFixed(1)} → ${fB.scores[repId].toFixed(1)}）。`
            : `第 ${t} 周 ${repName}率先分叉（方案1「${sA}」 vs 方案2「${sB}」，竞争分 ${fA.scores[repId].toFixed(1)} → ${fB.scores[repId].toFixed(1)}）。`,
        };
      }
      divergedByStep.push({ t, diffCount: diffIds.length, diffIds });
    }
    const endA = worldA.frames.at(-1), endB = worldB.frames.at(-1);
    if (firstDivergence) {
      diffusionStory = `${firstDivergence.why} 随后邻居示范效应逐周传开，第 ${worldA.end} 周已有 ${divergedByStep.at(-1).diffCount} 个工位命运不同：加班人数 ${endA.grinders} → ${endB.grinders} 人，团队福利 ${endA.avgWellbeing.toFixed(1)} → ${endB.avgWellbeing.toFixed(1)}。`;
      if (worldB.verdict.premiseModified && !worldB.verdict.predicatePassed && endB.grinders < endA.grinders) {
        contrastSummary = `同一批 64 人，规则干预把终局加班人数从 ${endA.grinders} 人压到 ${endB.grinders} 人（大幅缓解），但开局只有 ${normB.initialGrinders} 人，因此仍未达到「${spec.predicate.label}」的判据——缓解蔓延与彻底消退是两回事。`;
      } else if (worldB.verdict.premiseModified && worldB.verdict.predicatePassed) {
        contrastSummary = `同一批 64 人，规则干预把终局加班人数从 ${endA.grinders} 人降到 ${endB.grinders} 人，低于开局 ${normB.initialGrinders} 人，在新规则下满足了「${spec.predicate.label}」。`;
      } else {
        contrastSummary = `同一批 64 人在同种子 #${normA.seed} 下对照：20 周加班人数从 ${endA.grinders} 人变为 ${endB.grinders} 人，人均真实福利 ${endA.avgWellbeing.toFixed(1)} → ${endB.avgWellbeing.toFixed(1)} 分。`;
      }
    }
  } else if (worldId === 'echo') {
    for (let t = 0; t <= worldA.end; t++) {
      const fA = worldA.frames[t], fB = worldB.frames[t];
      const diffIds = [];
      let maxGap = 0, maxIdx = -1;
      for (let i = 0; i < 42; i++) {
        const gap = Math.abs(fA.opinions[i] - fB.opinions[i]);
        if (gap >= 0.08) diffIds.push(i);
        if (gap > maxGap) { maxGap = gap; maxIdx = i; }
      }
      if (!firstDivergence && t >= 1 && (diffIds.length > 0 || maxGap >= 0.04)) {
        const batchIds = diffIds.length ? [...diffIds] : [maxIdx];
        const pid = maxIdx >= 0 ? maxIdx : batchIds[0];
        const batchCount = batchIds.length;
        const repName = `${String(pid + 1).padStart(2, '0')} 号网友`;
        const sA = `${fA.opinions[pid] >= 0 ? '+' : ''}${fA.opinions[pid].toFixed(2)}`;
        const sB = `${fB.opinions[pid] >= 0 ? '+' : ''}${fB.opinions[pid].toFixed(2)}`;
        firstDivergence = {
          time: t,
          id: pid,
          name: repName,
          batchCount,
          batchIds,
          isSingle: batchCount === 1,
          stateA: sA,
          stateB: sB,
          why: batchCount > 1
            ? `第 ${t} 轮首批 ${batchCount} 位网友同步分叉（其中 ${repName} 差异最大：方案1 ${sA} vs 方案2 ${sB}），跨阵营交互概率改变了邻接吸收与取关决策。`
            : `第 ${t} 轮：${repName} 率先出现显著立场分叉（方案1 ${sA} vs 方案2 ${sB}），跨阵营交互概率改变了邻接吸收与取关决策。`,
        };
      }
      divergedByStep.push({ t, diffCount: diffIds.length, diffIds });
    }
    const endA = worldA.frames.at(-1), endB = worldB.frames.at(-1);
    if (firstDivergence) {
      diffusionStory = `${firstDivergence.why} 到第 ${worldA.end} 轮共有 ${divergedByStep.at(-1).diffCount} 位节点立场差 ≥ 0.08：极化指数 ${endA.polarization.toFixed(2)} → ${endB.polarization.toFixed(2)}，跨营连接 ${Math.round(endA.crossRatio * 100)}% → ${Math.round(endB.crossRatio * 100)}%。`;
      contrastSummary = `同种子 #${normA.seed} 下 42 位网友演化 24 轮：极化指数从 ${endA.polarization.toFixed(2)} 变为 ${endB.polarization.toFixed(2)}，极端立场人数 ${endA.extremeCount} → ${endB.extremeCount} 人，跨阵营连接 ${Math.round(endA.crossRatio * 100)}% → ${Math.round(endB.crossRatio * 100)}%。`;
    }
  } else if (worldId === 'wealth') {
    for (let t = 0; t <= worldA.end; t++) {
      const fA = worldA.frames[t], fB = worldB.frames[t];
      const diffIds = [];
      let maxGap = 0, maxIdx = -1;
      for (let i = 0; i < 36; i++) {
        const gap = Math.abs(fA.coins[i] - fB.coins[i]);
        if (gap >= 0.4) diffIds.push(i);
        if (gap > maxGap) { maxGap = gap; maxIdx = i; }
      }
      if (!firstDivergence && t >= 1 && diffIds.length > 0) {
        const batchIds = [...diffIds];
        const pid = maxIdx >= 0 ? maxIdx : batchIds[0];
        const batchCount = batchIds.length;
        const repName = `${String(pid + 1).padStart(2, '0')} 号玩家`;
        const sA = `${fA.coins[pid].toFixed(1)} 币`;
        const sB = `${fB.coins[pid].toFixed(1)} 币`;
        firstDivergence = {
          time: t,
          id: pid,
          name: repName,
          batchCount,
          batchIds,
          isSingle: batchCount === 1,
          stateA: sA,
          stateB: sB,
          why: batchCount > 1
            ? `第 ${t} 轮首批 ${batchCount} 位玩家资产同步分叉（其中 ${repName} 差幅最大：方案1 ${sA} vs 方案2 ${sB}），同批次抛硬币结果因下注尺度/再分配规则不同被放大或缓冲。`
            : `第 ${t} 轮：${repName} 资产率先分叉（方案1 ${sA} vs 方案2 ${sB}），同批次抛硬币结果因下注尺度/再分配规则不同被放大或缓冲。`,
        };
      }
      divergedByStep.push({ t, diffCount: diffIds.length, diffIds });
    }
    const endA = worldA.frames.at(-1), endB = worldB.frames.at(-1);
    if (firstDivergence) {
      diffusionStory = `${firstDivergence.why} 乘性复利滚动至第 60 轮，${divergedByStep.at(-1).diffCount} 人资产明显分流：基尼系数 ${endA.gini.toFixed(2)} → ${endB.gini.toFixed(2)}，跌破 2 币人数 ${endA.brokeCount} → ${endB.brokeCount} 人。`;
      contrastSummary = `同种子 #${normA.seed} 守恒 360 币下演化 60 轮：基尼系数从 ${endA.gini.toFixed(2)} 变为 ${endB.gini.toFixed(2)}，前 4 人占比 ${Math.round(endA.top4Share * 100)}% → ${Math.round(endB.top4Share * 100)}%，跌破 2 币人数 ${endA.brokeCount} → ${endB.brokeCount} 人。`;
    }
  } else {
    // Queue: compare rule B trajectory under baseline params vs intervened params
    const jobsA = worldA.queueResult.b.jobs;
    const jobsB = worldB.queueResult.b.jobs;
    const byIdA = new Map(jobsA.map(j => [j.id, j]));
    const sortedB = [...jobsB].sort((x, y) => x.start - y.start || x.id - y.id);
    const changed = [];
    for (const jb of sortedB) {
      const ja = byIdA.get(jb.id);
      if (ja && (ja.start !== jb.start || ja.end !== jb.end)) {
        changed.push({ ja, jb, divTime: Math.min(ja.start, jb.start) });
      }
    }
    const diffIds = changed.map(x => x.jb.id);
    if (changed.length > 0) {
      const minTime = Math.min(...changed.map(x => Math.min(x.ja.start, x.jb.start)));
      const batch = changed.filter(x => Math.min(x.ja.start, x.jb.start) === minTime);
      const batchIds = batch.map(x => x.jb.id);
      const first = batch[0];
      const batchCount = batchIds.length;
      const repName = `${String(first.jb.id).padStart(2, '0')} 号顾客`;
      const sA = `第${first.ja.start}s开做(等${first.ja.wait}s)`;
      const sB = `第${first.jb.start}s开做(等${first.jb.wait}s)`;
      firstDivergence = {
        time: minTime,
        id: first.jb.id,
        name: repName,
        batchCount,
        batchIds,
        isSingle: batchCount === 1,
        stateA: sA,
        stateB: sB,
        why: batchCount > 1
          ? `时刻 ${minTime} 秒首批 ${batchCount} 位顾客调度同步分叉（其中 ${repName}，${first.ja.large ? '大单' : '小单'}${first.ja.duration}s：方案1等 ${first.ja.wait}s，方案2等 ${first.jb.wait}s）。`
          : `时刻 ${minTime} 秒：${repName}（${first.ja.large ? '大单' : '小单'}${first.ja.duration}s）率先出现调度分叉：方案1等 ${first.ja.wait}s，方案2等 ${first.jb.wait}s。`,
      };
    }
    const maxEnd = Math.max(worldA.end, worldB.end);
    for (let t = 0; t <= maxEnd; t++) {
      const activeIds = changed.filter(x => x.divTime <= t).map(x => x.jb.id);
      divergedByStep.push({ t, diffCount: activeIds.length, diffIds: activeIds });
    }
    if (firstDivergence) {
      diffusionStory = `${firstDivergence.why} 窗口占用产生链式推移，截至第 ${maxEnd} 秒累计 ${diffIds.length}/36 名顾客等待改变：比 FIFO 更慢人数 ${worldA.metricValues.worseCount} → ${worldB.metricValues.worseCount}，最长等待差 ${Math.round(worldA.metricValues.maxDelta)}s → ${Math.round(worldB.metricValues.maxDelta)}s。`;
      contrastSummary = `同批 36 人同种子 #${normA.seed} 对照：比 FIFO 更慢人数由 ${worldA.metricValues.worseCount} 变为 ${worldB.metricValues.worseCount} 人，最长等待差由 ${Math.round(worldA.metricValues.maxDelta)}s 变为 ${Math.round(worldB.metricValues.maxDelta)}s。`;
    }
  }

  return {
    worldId,
    seed: normA.seed,
    worldA,
    worldB,
    changedControls,
    isSingleVariable: changedControls.length === 1,
    changeTag,
    firstDivergence,
    divergedByStep,
    diffusionStory,
    contrastSummary,
  };
}

export function searchMinimalIntervention(worldId, baseParams = {}, currentParams = null, budgetLimit = null) {
  const meta = getWorldMeta(worldId);
  const base = normalizeWorldParams(worldId, baseParams);
  const cur = currentParams ? normalizeWorldParams(worldId, currentParams) : base;
  const seedOffsets = [0, 101, 211, 307, 409];

  let specs = [];
  let costFormula = '';
  let scopeDesc = '';
  let targetDesc = '';
  let calcCost = () => 0;
  let isPass = r => r.metricValues[meta.defaultClaimSpec.predicate.metric] !== undefined && evalOp(r.metricValues[meta.defaultClaimSpec.predicate.metric], meta.defaultClaimSpec.predicate.op, meta.defaultClaimSpec.predicate.threshold);

  if (worldId === 'involution') {
    costFormula = '干预成本 = |Δ加班加分|/2 + |Δ加班惩罚|/2 + |Δ准点补贴|';
    scopeDesc = '固定开局人数与种子组，扫描离散网格：加分∈[1,2,4,6,8] × 惩罚∈[1,3,5,7,9] × 补贴∈[0,2,4,6,8]（125组×5种子）';
    targetDesc = '5 个抽样种子均满足「20 周后加班人数 < 开局」';
    calcCost = p => Math.abs(p.overtimeBonus - base.overtimeBonus) / 2 + Math.abs(p.burnoutCost - base.burnoutCost) / 2 + Math.abs(p.onTimeSubsidy - base.onTimeSubsidy);
    for (const ob of [1, 2, 4, 6, 8]) {
      for (const bc of [1, 3, 5, 7, 9]) {
        for (const sub of [0, 2, 4, 6, 8]) {
          specs.push({ ...base, overtimeBonus: ob, burnoutCost: bc, onTimeSubsidy: sub });
        }
      }
    }
  } else if (worldId === 'echo') {
    costFormula = '干预成本 = |Δ同质过滤|/15 + |Δ跨营曝光|/10 + |Δ对立排斥|/20';
    scopeDesc = '固定取关率与种子组，扫描离散网格：同质∈[35,50,65,80,95]% × 曝光∈[0,15,30,45,60]% × 排斥∈[20,40,65,85]%（100组×5种子）';
    targetDesc = '5 个抽样种子均满足「24 轮后极化指数 < 0.44」';
    calcCost = p => Math.abs(p.homophily - base.homophily) / 15 + Math.abs(p.bridgeRate - base.bridgeRate) / 10 + Math.abs(p.outrage - base.outrage) / 20;
    for (const h of [35, 50, 65, 80, 95]) {
      for (const br of [0, 15, 30, 45, 60]) {
        for (const out of [20, 40, 65, 85]) {
          specs.push({ ...base, homophily: h, bridgeRate: br, outrage: out });
        }
      }
    }
  } else if (worldId === 'wealth') {
    costFormula = '干预成本 = |Δ调节税率|/2 + |Δ兜底底线| + |Δ冒险比例|/10';
    scopeDesc = '保持富人胜率偏差不变，扫描离散网格：冒险∈[10,15,25,35,45]% × 税∈[0,4,8,12,16]% × 兜底∈[0,2,4,5]币（100组×5种子）';
    targetDesc = '5 个抽样种子均满足「60 轮后基尼系数 < 0.40」';
    calcCost = p => Math.abs(p.taxRate - base.taxRate) / 2 + Math.abs(p.floor - base.floor) + Math.abs(p.stakeRate - base.stakeRate) / 10;
    for (const sr of [10, 15, 25, 35, 45]) {
      for (const tx of [0, 4, 8, 12, 16]) {
        for (const fl of [0, 2, 4, 5]) {
          specs.push({ ...base, stakeRate: sr, taxRate: tx, floor: fl });
        }
      }
    }
  } else {
    costFormula = '干预成本 = |Δ窗口数|×3 + (从0开启补偿? 1 + (60−min(60,阈值))/30 : 关闭补偿? 1 : |Δ阈值|/30)';
    scopeDesc = '固定大单占比与到达间隔，仅在离散网格（窗口∈[1,2,3] × 等待补偿∈[0,15,30,45,60,90]s，共 18 组 × 5 种子）内检索';
    targetDesc = '5 个抽样种子均满足「36 人中等待变慢人数 = 0」（允许打平，不等同于全员严格更快）';
    const threshCost = p => {
      if (p.threshold === base.threshold) return 0;
      if (base.threshold === 0 && p.threshold > 0) return 1 + (60 - Math.min(60, p.threshold)) / 30;
      if (base.threshold > 0 && p.threshold === 0) return 1;
      return Math.abs(p.threshold - base.threshold) / 30;
    };
    calcCost = p => Math.abs(p.servers - base.servers) * 3 + threshCost(p);
    for (const sv of [1, 2, 3]) {
      for (const th of [0, 15, 30, 45, 60, 90]) {
        specs.push({ ...base, servers: sv, threshold: th });
      }
    }
  }

  const evalAcrossSeeds = cand => {
    let passCount = 0;
    for (const off of seedOffsets) {
      const s = ((base.seed - 1 + off) % 999999) + 1;
      const sim = simulateWorldCore(worldId, { ...cand, seed: s });
      if (isPass(sim)) passCount++;
    }
    return passCount;
  };

  const curPass = evalAcrossSeeds(cur);
  const curCost = Number(calcCost(cur).toFixed(2));
  const limit = Number.isFinite(budgetLimit) ? budgetLimit : Infinity;

  let best = null;
  let bestNearPass = 0;
  for (const cand of specs) {
    const cost = Number(calcCost(cand).toFixed(2));
    if (cost <= 0 || cost > limit) continue;
    const passCount = evalAcrossSeeds(cand);
    if (passCount > bestNearPass) bestNearPass = passCount;
    if (passCount === seedOffsets.length) {
      const diffs = meta.controls.filter(c => cand[c.key] !== base[c.key]).length;
      if (!best || cost < best.cost - 1e-6 || (Math.abs(cost - best.cost) < 1e-6 && diffs < best.changedCount)) {
        best = { params: cand, cost, passCount, changedCount: diffs };
      }
    }
  }

  const formatDiff = cand => meta.controls
    .filter(c => cand[c.key] !== base[c.key])
    .map(c => `${c.label} ${base[c.key]}${c.unit.trim()}→${cand[c.key]}${c.unit.trim()}`)
    .join('，');

  if (!best) {
    return {
      worldId,
      feasible: false,
      evaluatedCount: specs.length,
      budgetLimit: Number.isFinite(budgetLimit) ? budgetLimit : null,
      costFormula,
      scopeDesc,
      targetDesc,
      userCost: curCost,
      userPassCount: curPass,
      seedTotal: seedOffsets.length,
      bestPassWithinBudget: bestNearPass,
      note: `在「${scopeDesc}」${Number.isFinite(budgetLimit) ? `且成本上限 ≤ ${budgetLimit}` : ''}内，未找到 5/5 种子全部达标的方案（预算内最高仅 ${bestNearPass}/5 达标；仅反映该离散候选池与 5 个抽样种子的检索结果，不代表全局无解）。`,
    };
  }

  return {
    worldId,
    feasible: true,
    evaluatedCount: specs.length,
    budgetLimit: Number.isFinite(budgetLimit) ? budgetLimit : null,
    costFormula,
    scopeDesc,
    targetDesc,
    userCost: curCost,
    userPassCount: curPass,
    seedTotal: seedOffsets.length,
    bestParams: best.params,
    bestCost: best.cost,
    bestSummary: formatDiff(best.params),
    note: `在离散测试网格（${specs.length} 组，非全局连续最优）中，已知最低成本达标参考解为「${formatDiff(best.params)}」（成本 ${best.cost}，5/5 抽样种子全部达标）。`,
  };
}

export const WORLD_TRANSFER_QUIZZES = {
  involution: {
    question: '迁移检验：把卷王绩效加分调高到 8 分、加班内耗保持 3 分，仅给准点下班发 2 分保护补贴（seed #42），20 周后会怎样？',
    testParams: { overtimeBonus: 8, burnoutCost: 3, initialGrinders: 4, onTimeSubsidy: 2, seed: 42 },
    predOptions: [
      { id: 'fade', label: 'A. 有了 2 分准点补贴，卷王会消退到 4 人以下' },
      { id: 'spread', label: 'B. 2 分补贴压不住 8 分加分诱惑，卷王仍会大幅蔓延' },
    ],
    correctPredId: 'spread',
    premiseQuestion: '为什么该结论只在这套沙盘前提下成立，而不是现实职场铁律？',
    premiseOptions: [
      { id: 'pm_ok', label: '因为模型假设员工工资与晋升只看相对工时、且无法跳槽，也未建模加班过劳阈值上限外的离职' },
      { id: 'pm_no', label: '因为 8×8 网格证明任何公司给少于 8 分补贴就绝对必然全民加班' },
    ],
    correctPremiseId: 'pm_ok',
    explanation: '在当前双账本设定（overtimeBonus=8, onTimeSubsidy=2）下，卷王邻近格的显性竞争分仍显著高于准点邻居，因此模仿波前在 20 周仍会铺满全盘（+60 人）。但现实中薪资谈判、团队规模与劳动法规均可改写这一边界。',
  },
  echo: {
    question: '迁移检验：算法同质过滤仍高达 85%，但每轮强制加入 35% 跨营温和曝光（其余不变，seed #37），24 轮后极化会？',
    testParams: { homophily: 85, outrage: 65, bridgeRate: 35, unfollowProb: 45, seed: 37 },
    predOptions: [
      { id: 'under', label: 'A. 跨营连接保底后，极化指数会回落到 0.44 教学阈值以下' },
      { id: 'over', label: 'B. 只要过滤 ≥ 80%，任何跨营曝光都必然使极化超过 0.70' },
    ],
    correctPredId: 'under',
    premiseQuestion: '把这一结果外推到真实社交平台时，必须补上哪个被省略前提？',
    premiseOptions: [
      { id: 'pm_ok', label: '真实用户还会跨平台主动检索，且可能因频繁收到异见反而直接弃用应用或关闭推荐' },
      { id: 'pm_no', label: '平台只要把后台某个跨营系数设为 35%，就能从数学上永久消灭任何争吵' },
    ],
    correctPremiseId: 'pm_ok',
    explanation: '在 homophily=85%、bridgeRate=35%（seed #37）下，模拟极化指数从 0.70 降至 0.36（< 0.44），说明中等强度的温和桥梁曝光在模型内足以阻止全盘极化。',
  },
  wealth: {
    question: '迁移检验：不开调节税（0%），仅设 4 币对称兜底线，把单局冒险比例调为 30%（seed #19），60 轮后基尼系数会怎样？',
    testParams: { stakeRate: 30, taxRate: 0, floor: 4, bias: 0, seed: 19 },
    predOptions: [
      { id: 'mid', label: 'A. 无人跌破 4 币底线，但上层富余资金仍继续滚雪球，基尼系数约 0.41（仍超过 0.40）' },
      { id: 'flat', label: 'B. 只要保住 4 币底线，基尼系数必然稳稳压在 0.20 以下' },
    ],
    correctPredId: 'mid',
    premiseQuestion: '为什么「兜底」与「调节税」在这个 Yard-Sale 模型中效果不同？',
    premiseOptions: [
      { id: 'pm_ok', label: '对称兜底只能托住底部（0 人破产），但不会对高出底线的超额资本做二次平分；不过现实还存在工资与新创造财富' },
      { id: 'pm_no', label: '因为 36 人抛硬币证明现实社会发低保完全不能降低基尼系数' },
    ],
    correctPremiseId: 'pm_ok',
    explanation: '在 stakeRate=30%、floor=4、taxRate=0%（seed #19）下，无人跌破 2 币（0/36），但基尼系数仍达 0.41，因为 4 币之上那部分剩余资本仍在按比例进行零期望乘性交换。',
  },
  queue: {
    question: '迁移检验：2 个窗口、大单比例升至 50%、平均间隔 4 秒，开启 45 秒等待补偿（seed #42），关于平均值和变慢人数的正确描述是？',
    testParams: { servers: 2, longRatio: 50, interval: 4, threshold: 45, seed: 42 },
    predOptions: [
      { id: 'tradeoff', label: 'A. 全体平均等待反而略缩短（-2 秒），但仍有 17 人等待变慢、最长等待略增（+2 秒）' },
      { id: 'winwin', label: 'B. 只要加上 45 秒等待补偿，36 个人全员都会变快且无人多等' },
    ],
    correctPredId: 'tradeoff',
    premiseQuestion: '这个结论说明调度规则在窗口资源受限时遵循什么边界？',
    premiseOptions: [
      { id: 'pm_ok', label: '不增加服务窗口或缩短制作耗时时，插队与防饿死都是在平均效率与个体公平之间做零和权衡，非全员帕累托改进' },
      { id: 'pm_no', label: '任何食堂只要改软件排队逻辑，就绝不可能让哪怕一位大单顾客多等一秒' },
    ],
    correctPremiseId: 'pm_ok',
    explanation: '在 longRatio=50%、interval=4s、threshold=45s（seed #42）下，平均等待对比 FIFO 为 -2.0s，最长等待 +2s，仍有 17 人比先到先服务更慢，直观印证了“平均更快≠无人变慢”。',
  },
};

export function evaluateTransferQuiz(worldId, predChoice, premiseChoice) {
  const quiz = WORLD_TRANSFER_QUIZZES[worldId];
  if (!quiz) return { ok: false, message: '未找到该世界的迁移测验' };
  const sim = runWorld(worldId, quiz.testParams);
  const predCorrect = predChoice === quiz.correctPredId;
  const premiseCorrect = premiseChoice === quiz.correctPremiseId;
  return {
    ok: true,
    predCorrect,
    premiseCorrect,
    allCorrect: predCorrect && premiseCorrect,
    explanation: quiz.explanation,
    actualSummary: sim.factualSummary,
    testParams: quiz.testParams,
  };
}

export function buildZhihuReplyDraft({ worldId, claimSpec, result, abComparison = null, compactCode = '', includeCode = false }) {
  const meta = getWorldMeta(worldId);
  const pred = claimSpec?.predicate || meta.defaultClaimSpec.predicate;
  const verdict = result?.verdict;
  const seed = result.params.seed;
  const lines = [];

  if (abComparison && abComparison.firstDivergence) {
    if (worldId === 'involution') {
      const endA = abComparison.worldA.metricValues.finalGrinders;
      const endB = abComparison.worldB.metricValues.finalGrinders;
      const init = result.params.initialGrinders;
      const tail = endB < endA && !verdict?.predicatePassed
        ? `大幅缓解了蔓延；但因开局仅 ${init} 人，仍未满足「${pred.label}」——缓解与消退是两回事。`
        : `，第 ${abComparison.firstDivergence.time} 周就有 ${abComparison.firstDivergence.batchCount} 个工位行为分叉（当前判为「${verdict?.stampText || ''}」）。`;
      lines.push(`我用 64 人局部模仿模型（同种子 #${seed}）跑了对照：${abComparison.changeTag}后，20 周加班人数从 ${endA} 人降至 ${endB} 人，${tail}`);
    } else if (worldId === 'echo' && result?.comparative) {
      const c = result.comparative;
      lines.push(`同一批 42 位网友在同种子 #${seed} 下控制其余条件不变：把${c.controlLabel}从 ${c.lowValue}${c.unit} 调到 ${c.highValue}${c.unit}，24 轮极化指数由 ${c.lowMetric.toFixed(2)} 升至 ${c.highMetric.toFixed(2)}（差值 ${c.delta >= 0 ? '+' : ''}${c.delta.toFixed(2)}）。`);
    } else if (worldId === 'wealth') {
      const gA = abComparison.worldA.metricValues.gini.toFixed(2);
      const gB = abComparison.worldB.metricValues.gini.toFixed(2);
      lines.push(`用 36 人总财富守恒模型（种子 #${seed}）做同批对照：${abComparison.changeTag}后，60 轮基尼系数从 ${gA} 变为 ${gB}，同时破产人数由 ${abComparison.worldA.metricValues.brokeCount} 变为 ${abComparison.worldB.metricValues.brokeCount} 人。`);
    } else {
      const wA = abComparison.worldA.metricValues;
      const wB = abComparison.worldB.metricValues;
      lines.push(`用同批 36 人双窗口排队模型（种子 #${seed}）对比：${abComparison.changeTag}后，相对先到先服务(FIFO)的最长等待差从 ${Math.round(wA.maxDelta)}s 变为 ${Math.round(wB.maxDelta)}s，人均等待变化 ${wA.meanDelta.toFixed(1)}s→${wB.meanDelta.toFixed(1)}s，但仍有 ${wB.worseCount} 人比 FIFO 更慢。`);
    }
  } else if (result?.comparative) {
    const c = result.comparative;
    lines.push(`在「${meta.tag}」（同种子 #${seed}）下只改变${c.controlLabel}（${c.lowValue}${c.unit} vs ${c.highValue}${c.unit}），对应结果从 ${formatMetricValue(worldId, pred.metric, c.lowMetric)} 变为 ${formatMetricValue(worldId, pred.metric, c.highMetric)}，${verdict?.stampText || ''}。`);
  } else {
    const firstMetric = result.metrics?.[0];
    lines.push(`我用「${meta.tag}」推演模型（种子 #${seed}）检验了一个常见直觉：在「${pred.label}」判据下结果为「${verdict?.stampText || ''}」（${firstMetric ? `${firstMetric.label} ${firstMetric.value}` : ''}，典型个体如 ${result.witness.name} ${result.witness.badge}）。`);
  }

  if (claimSpec?.isProxy && claimSpec?.proxyAssumption) {
    const compactProxy = String(claimSpec.proxyAssumption)
      .replace(/^已显式确认代理假设：/, '')
      .replace(/，这并非真实推荐系统准确率的唯一含义。?$/, '');
    lines.push(`说明：讨论中采用了已确认的代理假设——${compactProxy}。`);
  }

  lines.push('注：以上仅在明确设定的简化前提下做反事实比较，帮你拆清分歧点，不直接等同现实统计结论。');

  if (includeCode) {
    const code = compactCode || encodeCompactCode({
      worldId,
      params: result.params,
      claimSpec,
      baselineParams: abComparison?.worldA?.params || null,
    });
    lines.push(`复现码：${code}`);
  }
  return lines.join('\n');
}

// =========================================================================
// REPRODUCIBLE CODECS (Mandatory CRC32 Integrity Checksum + Base64 URL)
// =========================================================================
export function computeIf3Checksum(body) {
  const bytes = new TextEncoder().encode(String(body || ''));
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : (crc >>> 1);
    }
  }
  return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0');
}

const WORLD_TO_CODE = { involution: 'I', echo: 'E', wealth: 'W', queue: 'Q' };
const CODE_TO_WORLD = { I: 'involution', E: 'echo', W: 'wealth', Q: 'queue' };
const KEY_TO_SHORT = {
  overtimeBonus: 'ob', burnoutCost: 'bc', initialGrinders: 'ig', onTimeSubsidy: 'sub',
  homophily: 'hm', outrage: 'ou', bridgeRate: 'br', unfollowProb: 'uf',
  stakeRate: 'sr', taxRate: 'tx', floor: 'fl', bias: 'bi',
  servers: 'sv', longRatio: 'lr', interval: 'iv', threshold: 'th',
  finalGrinders: 'fg', grinderDelta: 'gd', grinderRatio: 'gr', wellbeingDelta: 'wb',
  polarization: 'pl', extremeCount: 'ex', crossRatio: 'cr', stdDev: 'sd',
  gini: 'gn', top4Share: 't4', brokeCount: 'bk',
  worseCount: 'wc', meanDelta: 'md', maxDelta: 'mx',
};
const SHORT_TO_KEY = Object.fromEntries(Object.entries(KEY_TO_SHORT).map(([k, v]) => [v, k]));

function toB64Url(str) {
  const bytes = new TextEncoder().encode(str);
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function fromB64Url(b64) {
  if (!b64 || typeof b64 !== 'string' || !/^[A-Za-z0-9_-]+$/.test(b64) || b64.length % 4 === 1) {
    throw new Error('复现码编码不完整或包含非法字符');
  }
  const bytes = Uint8Array.from(atob(b64.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function encodeCompactCode(state) {
  const meta = getWorldMeta(state.worldId);
  const p = normalizeWorldParams(meta.id, state.params);
  const pSeg = [...meta.controls.map(c => p[c.key]), p.seed].join(',');
  const pred = state.claimSpec?.predicate || meta.defaultClaimSpec.predicate;
  const mTok = KEY_TO_SHORT[pred.metric] || pred.metric;
  const predSeg = pred.kind === 'comparative' && pred.controlKey
    ? `${mTok}~${KEY_TO_SHORT[pred.controlKey] || pred.controlKey}:${pred.lowValue}:${pred.highValue}${pred.op}${pred.threshold}`
    : `${mTok}${pred.op}${pred.threshold}`;
  const locked = state.claimSpec?.premises?.locked || {};
  const lockSeg = Object.keys(locked).length
    ? Object.entries(locked).map(([k, v]) => `${KEY_TO_SHORT[k] || k}:${v}`).join(',')
    : '-';
  const claim = String(state.claimSpec?.claimText || state.customClaim || meta.claim).slice(0, MAX_CLAIM_LENGTH);

  const extras = [];
  if (state.baselineParams) {
    const baseA = normalizeWorldParams(meta.id, { ...state.baselineParams, seed: p.seed });
    if (meta.controls.some(c => baseA[c.key] !== p[c.key])) {
      extras.push(`ab=${meta.controls.map(c => baseA[c.key]).join(',')}`);
    }
  }
  if (state.claimSpec?.isProxy && state.claimSpec?.proxyAssumption) {
    extras.push(`px=${toB64Url(String(state.claimSpec.proxyAssumption).slice(0, 180))}`);
  }

  const parts = ['IF3', WORLD_TO_CODE[meta.id] || 'I', pSeg, predSeg, lockSeg];
  if (claim !== meta.claim || extras.length > 0) {
    parts.push(claim !== meta.claim ? toB64Url(claim) : '-');
  }
  if (extras.length > 0) {
    parts.push(extras.join(';'));
  }
  const body = parts.join('|');
  return `${body}|ck=${computeIf3Checksum(body)}`;
}

export function encodeWorldState(state) {
  const meta = getWorldMeta(state.worldId);
  const p = normalizeWorldParams(state.worldId, state.params);
  const payload = {
    v: WORLD_VERSION,
    w: state.worldId,
    p,
    c: String(state.claimSpec?.claimText || state.customClaim || '').slice(0, MAX_CLAIM_LENGTH),
    pred: state.claimSpec?.predicate || null,
    lk: state.claimSpec?.premises?.locked || null,
  };
  if (state.baselineParams) {
    const baseA = normalizeWorldParams(meta.id, { ...state.baselineParams, seed: p.seed });
    if (meta.controls.some(c => baseA[c.key] !== p[c.key])) {
      payload.ab = Object.fromEntries(meta.controls.map(c => [c.key, baseA[c.key]]));
    }
  }
  if (state.claimSpec?.isProxy && state.claimSpec?.proxyAssumption) {
    payload.px = String(state.claimSpec.proxyAssumption).slice(0, 180);
  }
  return toB64Url(JSON.stringify(payload));
}

export function decodeWorldState(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') throw new Error('链接参数或复现码为空');
  let trimmed = rawInput.trim().replace(/\s+/g, '');

  // Support pasting full URL containing #e=... or ?e=...
  if (trimmed.includes('e=')) {
    const m = trimmed.match(/[#?&]e=([A-Za-z0-9_-]+)/) || trimmed.match(/^e=([A-Za-z0-9_-]+)$/);
    if (m) trimmed = m[1];
  }

  // Decode lossless compact ASCII IF3|... code WITH MANDATORY ck=<8hex> checksum!
  if (trimmed.startsWith('IF3|')) {
    const rawParts = trimmed.split('|');
    const lastSeg = rawParts[rawParts.length - 1] || '';
    if (!lastSeg.startsWith('ck=')) {
      throw new Error('该 IF3 复现码缺少完整性校验段（不兼容无校验和的旧版码，或尾部已遭截断），已拒绝导入');
    }
    if (!/^ck=[0-9a-f]{8}$/.test(lastSeg)) {
      throw new Error('IF3 复现码校验段格式损坏，已拒绝导入');
    }
    const body = rawParts.slice(0, -1).join('|');
    if (computeIf3Checksum(body) !== lastSeg.slice(3)) {
      throw new Error('IF3 复现码完整性校验失败（可能被截断、删改或漏复制末尾行），已拒绝导入');
    }

    const parts = rawParts.slice(0, -1);
    if (parts.length < 5 || parts.length > 7) throw new Error('IF3 复现码分段数量异常（含多余或损坏分段）');
    const worldId = CODE_TO_WORLD[parts[1]];
    if (!worldId) throw new Error('IF3 世界标识无效');
    const meta = getWorldMeta(worldId);
    const nums = parts[2].split(',').map(Number);
    if (nums.length !== meta.controls.length + 1 || nums.some(n => !Number.isFinite(n))) {
      throw new Error('IF3 参数列表无效');
    }
    const paramObj = {};
    meta.controls.forEach((c, i) => { paramObj[c.key] = nums[i]; });
    paramObj.seed = nums[meta.controls.length];
    const params = normalizeWorldParams(worldId, paramObj);

    const spec = getDefaultClaimSpec(worldId);
    const hasCustomClaim = Boolean(parts[5] && parts[5] !== '-');
    if (hasCustomClaim) spec.claimText = fromB64Url(parts[5]).slice(0, MAX_CLAIM_LENGTH);

    const predMatch = parts[3].match(/^([a-z0-9_]+)(?:~([a-z0-9_]+):(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?))?(==|<=|<|>=|>)(-?\d+(?:\.\d+)?)$/i);
    if (predMatch) {
      const metric = SHORT_TO_KEY[predMatch[1]] || predMatch[1];
      const op = predMatch[5];
      const threshold = Number(predMatch[6]);
      if (WORLD_METRICS[worldId]?.[metric] && ALLOWED_OPS.includes(op) && Number.isFinite(threshold)) {
        if (predMatch[2]) {
          const controlKey = SHORT_TO_KEY[predMatch[2]] || predMatch[2];
          const lowValue = Number(predMatch[3]);
          const highValue = Number(predMatch[4]);
          const ctrl = meta.controls.find(c => c.key === controlKey);
          const u = ctrl ? ctrl.unit.trim() : '';
          spec.predicate = {
            kind: 'comparative',
            metric,
            controlKey,
            lowValue,
            highValue,
            op,
            threshold,
            horizon: spec.predicate.horizon,
            label: `控制同种子与其余参数不变，${ctrl ? ctrl.label : controlKey} ${lowValue}${u}→${highValue}${u} 变化 ${op} ${threshold}`,
          };
          spec.wagerPrompt = `围绕观点「${spec.claimText}」，控制同种子其余参数不变，对比${ctrl ? ctrl.label : controlKey}低值与高值结果成立吗？`;
        } else {
          spec.predicate = {
            metric,
            op,
            threshold,
            horizon: spec.predicate.horizon,
            label: describePredicate(worldId, { metric, op, threshold }),
          };
          if (hasCustomClaim) {
            spec.wagerPrompt = `围绕观点「${spec.claimText}」，你押「${spec.predicate.label}」会成立吗？`;
            spec.believeLabel = `我信 · 满足判据（${spec.predicate.label}）`;
            spec.doubtLabel = `不信 · 违背判据（可能出现反例）`;
          }
        }
      }
    }

    if (parts[4] !== '-') {
      const allowed = new Set(meta.controls.map(c => c.key));
      const lk = {};
      for (const item of parts[4].split(',')) {
        const [sk, sv] = item.split(':');
        const k = SHORT_TO_KEY[sk] || sk;
        const v = Number(sv);
        if (allowed.has(k) && Number.isFinite(v)) lk[k] = v;
      }
      spec.premises = { ...spec.premises, locked: lk };
    } else {
      spec.premises = { ...spec.premises, locked: {} };
    }

    let baselineParams = normalizeWorldParams(worldId, { ...meta.defaults, ...(spec.premises?.locked || {}), seed: params.seed });
    let abMode = false;
    if (parts[6] !== undefined) {
      if (!parts[6]) throw new Error('IF3 扩展段为空');
      for (const tok of parts[6].split(';')) {
        if (!tok) throw new Error('IF3 扩展段包含空字段');
        if (tok.startsWith('ab=')) {
          const abNums = tok.slice(3).split(',').map(Number);
          if (abNums.length !== meta.controls.length || abNums.some(n => !Number.isFinite(n))) {
            throw new Error('IF3 A/B 基准参数列表无效');
          }
          const baseObj = { seed: params.seed };
          meta.controls.forEach((c, i) => { baseObj[c.key] = abNums[i]; });
          baselineParams = normalizeWorldParams(worldId, baseObj);
          abMode = true;
        } else if (tok.startsWith('px=')) {
          spec.isProxy = true;
          spec.proxyAssumption = fromB64Url(tok.slice(3)).slice(0, 180);
        } else {
          throw new Error('IF3 扩展段包含未知或损坏字段');
        }
      }
    }

    if (hasCustomClaim || spec.isProxy) {
      spec.provenance = {
        isExample: false,
        badge: spec.isProxy ? '已确认代理假设' : '复现码导入命题',
        questionUrl: '',
        questionTitle: '',
        excerpt: spec.claimText,
        mapping: meta.zhihuSource?.mapping || [],
      };
    }

    return { worldId, params, claimSpec: spec, baselineParams, abMode };
  }

  if (trimmed.length > 8000) throw new Error('链接参数无效');
  const data = JSON.parse(fromB64Url(trimmed));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('链接格式无效');

  // Backward compatibility with legacy engine.mjs links ({ version: 1|2, config: {...}, title }) AND v1 { v: 1, config }
  const isLegacyQueue = (data.version === 1 || data.version === 2 || data.v === 1) && data.config && typeof data.config === 'object';
  if (isLegacyQueue) {
    const legacySpec = getDefaultClaimSpec('queue');
    if (data.title) legacySpec.claimText = String(data.title).slice(0, MAX_CLAIM_LENGTH);
    const lp = coerceWorldParams('queue', {
      servers: data.config.servers,
      longRatio: data.config.longRatio,
      interval: data.config.interval,
      threshold: data.config.policy === 'aging' ? data.config.threshold : 0,
      seed: data.config.seed,
    });
    return {
      worldId: 'queue',
      params: lp,
      claimSpec: legacySpec,
      baselineParams: normalizeWorldParams('queue', { ...getWorldMeta('queue').defaults, seed: lp.seed }),
      abMode: false,
    };
  }

  if ((data.v !== WORLD_VERSION && data.v !== 2) || !WORLDS.some(w => w.id === data.w)) {
    throw new Error('实验版本不兼容');
  }

  const baseSpec = getDefaultClaimSpec(data.w);
  const meta = getWorldMeta(data.w);
  const decodedParams = coerceWorldParams(data.w, data.p || {});
  if (data.c) baseSpec.claimText = String(data.c).slice(0, MAX_CLAIM_LENGTH);
  if (data.pred && typeof data.pred === 'object') {
    const mWhitelist = WORLD_METRICS[data.w] || {};
    if (mWhitelist[data.pred.metric] && ALLOWED_OPS.includes(data.pred.op) && typeof data.pred.threshold === 'number' && Number.isFinite(data.pred.threshold)) {
      baseSpec.predicate = {
        ...baseSpec.predicate,
        ...data.pred,
        metric: data.pred.metric,
        op: data.pred.op,
        threshold: data.pred.threshold,
        label: String(data.pred.label || describePredicate(data.w, data.pred)).slice(0, 100),
      };
      baseSpec.wagerPrompt = `围绕观点「${baseSpec.claimText}」，你押「${baseSpec.predicate.label}」会成立吗？`;
      baseSpec.believeLabel = `我信 · 满足判据（${baseSpec.predicate.label}）`;
      baseSpec.doubtLabel = `不信 · 违背判据（可能出现反例）`;
    }
  }
  if (data.lk && typeof data.lk === 'object' && !Array.isArray(data.lk)) {
    const allowed = new Set(meta.controls.map(c => c.key));
    const restoredLocked = {};
    for (const [k, v] of Object.entries(data.lk)) {
      if (allowed.has(k) && typeof v === 'number' && Number.isFinite(v)) restoredLocked[k] = v;
    }
    baseSpec.premises = { ...baseSpec.premises, locked: restoredLocked };
  }

  let baselineParams = normalizeWorldParams(data.w, { ...meta.defaults, ...(baseSpec.premises?.locked || {}), seed: decodedParams.seed });
  let abMode = false;
  if (data.ab && typeof data.ab === 'object' && !Array.isArray(data.ab)) {
    baselineParams = coerceWorldParams(data.w, { ...data.ab, seed: decodedParams.seed });
    abMode = true;
  }
  if (typeof data.px === 'string' && data.px.trim()) {
    baseSpec.isProxy = true;
    baseSpec.proxyAssumption = data.px.trim().slice(0, 180);
  }
  if (baseSpec.claimText !== meta.claim || baseSpec.isProxy) {
    baseSpec.provenance = {
      isExample: false,
      badge: baseSpec.isProxy ? '已确认代理假设' : '复现码导入命题',
      questionUrl: '',
      questionTitle: '',
      excerpt: baseSpec.claimText,
      mapping: meta.zhihuSource?.mapping || [],
    };
  }

  return {
    worldId: data.w,
    params: decodedParams,
    claimSpec: baseSpec,
    baselineParams,
    abMode,
  };
}
