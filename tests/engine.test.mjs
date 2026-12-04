import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, simulate, compare, SCENARIOS, queueAt, searchCandidates, encodeExperiment, decodeExperiment } from '../dist/engine.mjs';

test('hand-calculated FIFO and shortest-job counterexample', () => {
  const jobs = [{ id: 1, arrival: 0, duration: 10 }, { id: 2, arrival: 1, duration: 20 }, { id: 3, arrival: 2, duration: 2 }];
  const original = structuredClone(jobs);
  const a = simulate(jobs, 'fifo', 1), b = simulate(jobs, 'sjf', 1);
  assert.deepEqual(a.jobs.map(j => j.wait), [0, 9, 28]);
  assert.deepEqual(b.jobs.map(j => j.wait), [0, 11, 8]);
  assert.ok(b.mean < a.mean);
  assert.ok(b.jobs[1].wait > a.jobs[1].wait);
  assert.deepEqual(jobs, original);
});

test('waiting compensation prioritizes a visitor after the threshold', () => {
  const jobs = [{ id: 1, arrival: 0, duration: 20 }, { id: 2, arrival: 1, duration: 30 }, { id: 3, arrival: 18, duration: 2 }];
  assert.equal(simulate(jobs, 'aging', 1, 15).jobs[1].start, 20);
  assert.equal(simulate(jobs, 'sjf', 1).jobs[2].start, 20);
});

test('separate queues preserve a selected queue, while common queues use any free worker', () => {
  const jobs = [{ id: 1, arrival: 0, duration: 10 }, { id: 2, arrival: 0, duration: 2 }, { id: 3, arrival: 1, duration: 2 }];
  assert.equal(simulate(jobs, 'separate', 2).jobs[2].start, 10);
  assert.equal(simulate(jobs, 'fifo', 2).jobs[2].start, 2);
});

test('all scenarios conserve jobs and work, respect arrivals, and never overlap services', () => {
  for (const scenario of SCENARIOS) for (const servers of [1, 2, 3]) for (const seed of [1, 42, 999999]) {
    const result = compare({ scenario: scenario.id, servers, seed });
    assert.equal(result.a.work, result.b.work);
    assert.equal(result.changes.length, result.worse.length + result.better.length + result.unchanged.length);
    for (const sim of [result.a, result.b]) {
      assert.equal(new Set(sim.jobs.map(j => j.id)).size, 36);
      for (const j of sim.jobs) { assert.ok(j.start >= j.arrival); assert.equal(j.end - j.start, j.duration); assert.equal(j.wait, j.start - j.arrival); }
      for (let i = 0; i < servers; i++) {
        const assigned = sim.jobs.filter(j => j.server === i).sort((a, b) => a.start - b.start);
        for (let k = 1; k < assigned.length; k++) assert.ok(assigned[k].start >= assigned[k - 1].end);
      }
      assert.equal(queueAt(sim, sim.end).length, 0);
    }
  }
});

test('same seed is reproducible and identical rules have identical outcomes', () => {
  assert.deepEqual(compare({ seed: 912 }), compare({ seed: 912 }));
  const result = compare({ scenario: 'efficiency', policy: 'fifo' });
  assert.equal(result.worse.length, 0); assert.equal(result.better.length, 0);
});

test('Unicode sharing round-trips and rejects malformed/version-incompatible payloads', () => {
  const config = normalizeConfig({ scenario: 'patience', seed: 2394, servers: 3 });
  assert.deepEqual(decodeExperiment(encodeExperiment(config, '午餐实验 🌱')), { config, title: '午餐实验 🌱' });
  assert.throws(() => decodeExperiment('%%%'));
  assert.throws(() => decodeExperiment(btoa(JSON.stringify({ version: 999, config: {} }))));
});

test('counterexample search has a finite bound and preserves shared resources', () => {
  const config = normalizeConfig({ servers: 3 }); const candidates = searchCandidates(config);
  assert.ok(candidates.length <= 25); assert.deepEqual(candidates[0], config);
  assert.ok(candidates.every(c => c.servers === config.servers && c.policy === config.policy && c.scenario === config.scenario));
  const found = candidates.map(compare).find(r => r.worse.length);
  assert.ok(found); assert.ok(found.worse[0].b.wait > found.worse[0].a.wait);
});
