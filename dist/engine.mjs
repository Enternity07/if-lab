export const VERSION = 2;
export const RULES = { fifo: '先到先服务', sjf: '小订单优先', aging: '等待补偿', separate: '各排各的队' };
export const SCENARIOS = [
  { id: 'efficiency', number: '01', title: '效率与公平', subtitle: '平均更快，每个人都更快吗？', claim: '先做小订单，所有人都能更快拿到饭。', intro: '同样的顾客，同样的窗口。只改变服务的先后顺序，观察“平均更快”背后的另一面。', baseline: 'fifo', policy: 'sjf', category: '排队与决策', longRatio: 30, interval: 5, threshold: 45, seed: 42 },
  { id: 'queues', number: '02', title: '一条队伍的选择', subtitle: '合并队伍，谁会等得更久？', claim: '把几条队伍合成一条，每个人都能少等一会。', intro: '左边的顾客各选最短队伍，右边的顾客共同排队。窗口资源相同，观察分配方式带来的变化。', baseline: 'separate', policy: 'fifo', category: '分配与效率', longRatio: 35, interval: 6, threshold: 45, seed: 27 },
  { id: 'patience', number: '03', title: '等待也有重量', subtitle: '给等待更久的人，一点优先权。', claim: '给久等的人插队补偿，既保公平又不会拖慢大家。', intro: '在小订单优先的基础上，给超过等待阈值的顾客优先权，看看效率和最长等待如何变化。', baseline: 'sjf', policy: 'aging', category: '公平与规则', longRatio: 25, interval: 4, threshold: 45, seed: 83 },
];

export function normalizeConfig(input = {}) {
  const scenario = SCENARIOS.find(s => s.id === input.scenario) || SCENARIOS[0];
  const bound = (v, d, lo, hi) => {
    if (v === null || v === undefined || v === '') return d;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    scenario: scenario.id,
    count: 36,
    servers: Math.round(bound(input.servers, 2, 1, 3)),
    longRatio: Math.round(bound(input.longRatio, scenario.longRatio, 10, 70)),
    interval: Math.round(bound(input.interval, scenario.interval, 2, 12)),
    threshold: Math.round(bound(input.threshold, scenario.threshold, 15, 120)),
    seed: Math.round(bound(input.seed, scenario.seed, 1, 999999)),
    policy: ['fifo', 'sjf', 'aging'].includes(input.policy) ? input.policy : scenario.policy,
  };
}

export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function generateJobs(config) {
  const rng = random(config.seed);
  let arrival = 0;
  return Array.from({ length: config.count }, (_, i) => {
    if (i) arrival += Math.max(1, Math.round(-Math.log(Math.max(0.001, rng())) * config.interval));
    const large = rng() < config.longRatio / 100;
    const duration = large ? 38 + Math.floor(rng() * 25) : 7 + Math.floor(rng() * 12);
    return { id: i + 1, arrival, duration, large };
  });
}

// Discrete-event, non-preemptive queue. Every policy receives the identical immutable jobs.
export function simulate(jobs, rule, serverCount, threshold = 45) {
  const ordered = jobs.map(j => ({ ...j })).sort((a, b) => a.arrival - b.arrival || a.id - b.id);
  const servers = Array.from({ length: serverCount }, () => ({ busyUntil: 0, active: null, queue: [] }));
  const waiting = [];
  const result = [];
  let cursor = 0, time = 0;
  while (result.length < ordered.length) {
    for (const s of servers) if (s.active && s.busyUntil <= time) s.active = null;
    while (cursor < ordered.length && ordered[cursor].arrival <= time) {
      const job = ordered[cursor++];
      if (rule === 'separate') {
        const selected = servers.map((s, i) => ({ i, n: s.queue.length + (s.active ? 1 : 0) })).sort((a, b) => a.n - b.n || a.i - b.i)[0].i;
        job.queue = selected;
        servers[selected].queue.push(job);
      } else waiting.push(job);
    }
    for (let i = 0; i < servers.length; i++) {
      const s = servers[i];
      if (s.active) continue;
      const pool = rule === 'separate' ? s.queue : waiting;
      if (!pool.length) continue;
      pool.sort((a, b) => {
        if (rule === 'sjf') return a.duration - b.duration || a.arrival - b.arrival || a.id - b.id;
        if (rule === 'aging') {
          const oldA = time - a.arrival >= threshold, oldB = time - b.arrival >= threshold;
          if (oldA !== oldB) return oldA ? -1 : 1;
          if (!oldA) return a.duration - b.duration || a.arrival - b.arrival || a.id - b.id;
        }
        return a.arrival - b.arrival || a.id - b.id;
      });
      const job = pool.shift();
      const item = { ...job, start: time, end: time + job.duration, wait: time - job.arrival, server: i };
      s.active = item;
      s.busyUntil = item.end;
      result.push(item);
    }
    if (result.length === ordered.length) break;
    const nextArrival = cursor < ordered.length ? ordered[cursor].arrival : Infinity;
    const nextFinish = Math.min(...servers.filter(s => s.active).map(s => s.busyUntil));
    const next = Math.min(nextArrival, nextFinish);
    if (!Number.isFinite(next) || next <= time) throw new Error('Simulation cannot advance');
    time = next;
  }
  const sorted = result.sort((a, b) => a.id - b.id);
  const waits = sorted.map(j => j.wait).sort((a, b) => a - b);
  return {
    jobs: sorted,
    rule,
    servers: serverCount,
    mean: waits.reduce((s, x) => s + x, 0) / waits.length,
    max: Math.max(...waits),
    p95: waits[Math.max(0, Math.ceil(waits.length * 0.95) - 1)],
    end: Math.max(...sorted.map(j => j.end)),
    work: sorted.reduce((s, j) => s + j.duration, 0),
  };
}

export function compare(input) {
  const config = normalizeConfig(input);
  const scenario = SCENARIOS.find(s => s.id === config.scenario);
  const jobs = generateJobs(config);
  const a = simulate(jobs, scenario.baseline, config.servers, config.threshold);
  const b = simulate(jobs, config.policy, config.servers, config.threshold);
  const changes = jobs.map(j => ({ id: j.id, delta: b.jobs[j.id - 1].wait - a.jobs[j.id - 1].wait, a: a.jobs[j.id - 1], b: b.jobs[j.id - 1] }));
  const worse = changes.filter(j => j.delta > 0).sort((x, y) => y.delta - x.delta);
  return { config, scenario, a, b, changes, worse, better: changes.filter(j => j.delta < 0), unchanged: changes.filter(j => j.delta === 0), end: Math.max(a.end, b.end) };
}

export function queueAt(sim, time, threshold = 45) {
  const waiting = sim.jobs.filter(j => j.arrival <= time && j.start > time);
  return waiting.sort((a, b) => {
    if (sim.rule === 'sjf') return a.duration - b.duration || a.arrival - b.arrival || a.id - b.id;
    if (sim.rule === 'aging') {
      const oldA = time - a.arrival >= threshold, oldB = time - b.arrival >= threshold;
      if (oldA !== oldB) return oldA ? -1 : 1;
      if (!oldA) return a.duration - b.duration || a.arrival - b.arrival || a.id - b.id;
    }
    return a.arrival - b.arrival || a.id - b.id;
  });
}

export function queueSeries(sim, end) {
  return Array.from({ length: 61 }, (_, i) => {
    const t = i / 60 * end;
    return { t, n: sim.jobs.filter(j => j.arrival <= t && j.start > t).length };
  });
}

export function searchCandidates(config) {
  const base = normalizeConfig(config), candidates = [base];
  for (const ratioDelta of [-10, 10, -20, 20]) candidates.push(normalizeConfig({ ...base, longRatio: base.longRatio + ratioDelta }));
  for (const gapDelta of [-1, 1, -2, 2]) candidates.push(normalizeConfig({ ...base, interval: base.interval + gapDelta }));
  for (let i = 1; i <= 16; i++) candidates.push({ ...base, seed: (base.seed + i * 137) % 999999 || 1 });
  return [...new Map(candidates.map(c => [JSON.stringify(c), c])).values()];
}

export function encodeExperiment(config, title = '') {
  const json = JSON.stringify({ version: VERSION, config: normalizeConfig(config), title: String(title).slice(0, 80) });
  const bytes = new TextEncoder().encode(json);
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function decodeExperiment(value) {
  if (value.length > 3000) throw new Error('分享链接过长');
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if ((data.version !== VERSION && data.version !== 1) || !data.config || typeof data.config !== 'object') throw new Error('实验版本不兼容');
  return { config: normalizeConfig(data.config), title: String(data.title || '').slice(0, 80) };
}
