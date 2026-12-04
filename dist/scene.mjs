import { queueAt } from './engine.mjs';

export class QueueScene {
  constructor(canvas, { tone = 'green', onSelect } = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.tone = tone;
    this.hits = []; this.positions = new Map(); this.previousTime = -1; this.previousSim = null;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const hit = e => { const r = canvas.getBoundingClientRect(); return this.hits.findLast(p => Math.hypot(p.x - (e.clientX - r.left), p.y - (e.clientY - r.top)) < p.r + 5); };
    canvas.addEventListener('click', e => { const p = hit(e); if (p) onSelect?.(p.id); });
    canvas.addEventListener('pointermove', e => { canvas.style.cursor = hit(e) ? 'pointer' : 'default'; });
  }
  render(sim, time, threshold, highlight) {
    const { canvas, ctx: c } = this, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const isB = this.tone === 'amber', ink = '#272d29', accent = isB ? '#ca5b32' : '#244ce8', light = isB ? '#e9906b' : '#6b88f4';
    const u = Math.min((w - 46) / 20, (h - 42) / 10.2);
    const origin = { x: w / 2 - 2 * u, y: Math.max(23, (h - 10 * u) / 2 + 4) };
    const point = (x, y, z = 0) => ({ x: origin.x + (x - y) * u, y: origin.y + (x + y) * u * .5 - z * u });
    const polygon = (points, fill, stroke, width = 1) => {
      c.beginPath(); points.forEach((p, i) => i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)); c.closePath();
      if (fill) { c.fillStyle = fill; c.fill(); }
      if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
    };
    const line = (a, b, color, width = 1) => { c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.strokeStyle = color; c.lineWidth = width; c.stroke(); };
    const block = (x, y, dx, dy, z, colors, stroke = '#aab2a4') => {
      polygon([point(x, y + dy), point(x + dx, y + dy), point(x + dx, y + dy, z), point(x, y + dy, z)], colors[1], stroke, .65);
      polygon([point(x + dx, y), point(x + dx, y + dy), point(x + dx, y + dy, z), point(x + dx, y, z)], colors[2], stroke, .65);
      polygon([point(x, y, z), point(x + dx, y, z), point(x + dx, y + dy, z), point(x, y + dy, z)], colors[0], stroke, .65);
    };
    polygon([point(.25, .3, -.25), point(12.25, .3, -.25), point(12.25, 8.3, -.25), point(.25, 8.3, -.25)], '#e4e6dd');
    block(0, 0, 12, 8, -.12, ['#f5f6ef', '#d9ded1', '#e7eade'], '#cbd1c2');
    for (let x = 1; x < 12; x++) line(point(x, 0), point(x, 8), '#e0e4d8', .6);
    for (let y = 1; y < 8; y++) line(point(0, y), point(12, y), '#e0e4d8', .6);
    for (const [x, y, sx, sy] of [[0,0,1,1],[12,0,-1,1],[0,8,1,-1],[12,8,-1,-1]]) {
      line(point(x, y), point(x + sx * .55, y), '#5e6958', 1.15);
      line(point(x, y), point(x, y + sy * .55), '#5e6958', 1.15);
    }
    const stations = Array.from({ length: sim.servers }, (_, i) => ({ x: 9.2, y: sim.servers === 1 ? 3.25 : .75 + i * 5.55 / (sim.servers - 1) }));
    stations.forEach((s, i) => {
      block(s.x, s.y, 1.65, 1.35, .75, ['#ffffff', '#e7eae0', '#cbd3bf'], '#65725d');
      polygon([point(s.x + .2, s.y + .1, .76), point(s.x + 1.4, s.y + .1, .76), point(s.x + 1.4, s.y + .42, .76), point(s.x + .2, s.y + .42, .76)], ink);
      const label = point(s.x + 1, s.y + .7, 1.35);
      c.font = `${Math.max(9, u * .42)}px Consolas,monospace`; c.textAlign = 'center'; c.fillStyle = ink; c.fillText(`0${i + 1}`, label.x, label.y);
      const active = sim.jobs.find(j => j.server === i && j.start <= time && j.end > time);
      if (active) {
        const progress = (time - active.start) / active.duration;
        polygon([point(s.x + .2, s.y + .1, .78), point(s.x + .2 + progress * 1.2, s.y + .1, .78), point(s.x + .2 + progress * 1.2, s.y + .42, .78), point(s.x + .2, s.y + .42, .78)], accent);
      }
    });
    const waiting = queueAt(sim, time, threshold), people = [];
    waiting.forEach((job, i) => {
      let x, y;
      if (sim.rule === 'separate') {
        const rank = waiting.filter(j => j.queue === job.queue && j.arrival < job.arrival).length;
        x = 7.5 - (rank % 8) * .88; y = stations[job.queue].y + .6 + Math.floor(rank / 8) * .63;
      } else {
        const row = Math.floor(i / 8), pos = i % 8;
        x = row % 2 ? .8 + pos * .88 : 7 - pos * .88; y = 2 + row * 1.25;
      }
      people.push({ job, x, y });
    });
    if (waiting.length > 1) {
      c.setLineDash([2, 4]);
      for (let i = 1; i < people.length; i++) if (sim.rule !== 'separate' || people[i].job.queue === people[i - 1].job.queue) line(point(people[i-1].x, people[i-1].y), point(people[i].x, people[i].y), '#9ba695', .8);
      c.setLineDash([]);
    }
    for (const job of sim.jobs) {
      if (job.start <= time && job.end > time) people.push({ job, x: 8.35, y: stations[job.server].y + .65, active: true });
      else if (job.end <= time && time - job.end < 4) people.push({ job, x: 10.6 + (time - job.end) / 4, y: 7.4, leaving: true });
    }
    const animate = this.previousSim === sim && time > this.previousTime && time - this.previousTime < 2 && !this.reduced.matches;
    this.previousTime = time; this.previousSim = sim; this.hits = [];
    const liveIds = new Set(people.map(p => p.job.id));
    for (const id of this.positions.keys()) if (!liveIds.has(id)) this.positions.delete(id);
    people.sort((a, b) => a.x + a.y - b.x - b.y).forEach(({ job, x, y, active, leaving }) => {
      const previous = this.positions.get(job.id);
      if (animate && previous) { x = previous.x + (x - previous.x) * .2; y = previous.y + (y - previous.y) * .2; }
      this.positions.set(job.id, { x, y });
      const p = point(x, y), r = u * (job.large ? .26 : .20), selected = job.id === highlight;
      c.globalAlpha = leaving ? .5 : 1;
      c.fillStyle = '#313a2520'; c.beginPath(); c.ellipse(p.x + r * .7, p.y + 2, r * 1.65, r * .65, 0, 0, Math.PI * 2); c.fill();
      if (selected) { c.strokeStyle = ink; c.lineWidth = 1.3; c.beginPath(); c.ellipse(p.x, p.y, r * 2.2, r * 1.1, 0, 0, Math.PI * 2); c.stroke(); }
      const headY = p.y - r * 2.2;
      c.fillStyle = accent; c.beginPath(); c.roundRect(p.x - r * .8, p.y - r * 2.1, r * 1.6, r * 2.1, [r * .6,r * .6,r * .3,r * .3]); c.fill();
      c.fillStyle = light; c.beginPath(); c.arc(p.x, headY - r * .4, r * .72, 0, Math.PI * 2); c.fill();
      if (job.large) { c.fillStyle = isB ? '#85381d' : '#18339a'; c.fillRect(p.x + r * .45, p.y - r * 1.7, r * .9, r * 1.05); }
      if (active || selected) {
        c.font = `${Math.max(8, u * .38)}px Consolas,monospace`; c.textAlign = 'center'; c.fillStyle = selected ? ink : accent;
        c.fillText(String(job.id).padStart(2,'0'), p.x, headY - r * 1.7);
      }
      this.hits.push({ id: job.id, x: p.x, y: headY + r, r: Math.max(9, r * 1.4) }); c.globalAlpha = 1;
    });
    const entry = point(.15, 7.55), exit = point(11.25, 7.65);
    c.font = '9px Consolas,monospace'; c.fillStyle = '#52604c'; c.textAlign = 'left'; c.fillText('IN ↗', entry.x - 10, entry.y + 18); c.textAlign = 'right'; c.fillText('OUT →', exit.x + 9, exit.y + 18);
    if (time >= sim.end) { c.fillStyle = ink; c.font = '12px "Noto Sans SC",sans-serif'; c.textAlign = 'center'; c.fillText('36 位顾客，全部完成。', w / 2, h / 2); }
  }
}
