// Hand-drawn ink & sketchbook canvas renderer for all 4 worlds + Offscreen Fixed-Aspect PNG Card Generator.
// Fixes:
//   - Queue "已取餐 ✓" badge placed in a dedicated non-overlapping lane footer/window slot (zero title collision).
//   - Wealth tied-richest labels deduplicated with X-axis collision avoidance; benchmark line label on paper pill.
//   - PNG export renders a dedicated fixed-aspect 940x450 offscreen snapshot at final time (zero mobile stretching),
//     uses non-overlapping claim/stamp columns, auto-scales long claims with explicit ellipsis, and prints full params,
//     model version, premise status, 5x5 axes, and reproducible #e= code.

import { WORLD_VERSION, encodeCompactCode, decodeWorldState } from './worlds.mjs';

export const INK = {
  paper: '#FAF6EE',
  paperWarm: '#F4EDE0',
  dot: '#D9CEBC',
  black: '#1F1D1A',
  graphite: '#5A5349',
  blue: '#1E56A0',
  blueSoft: '#DBE8FA',
  red: '#C83E2B',
  redSoft: '#FADDD8',
  green: '#227456',
  greenSoft: '#D7EFE5',
  ochre: '#B57014',
  ochreSoft: '#FBECC8',
  yellow: '#FCE277',
  yellowAlpha: 'rgba(252, 226, 119, 0.75)',
};

function hash(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export function sketchLine(c, x1, y1, x2, y2, seed = 1, color = INK.black, width = 1.6, wobble = 1.2) {
  const mx = (x1 + x2) / 2 + (hash(seed * 13 + 1) - 0.5) * wobble * 2;
  const my = (y1 + y2) / 2 + (hash(seed * 13 + 2) - 0.5) * wobble * 2;
  c.save();
  c.beginPath();
  c.moveTo(x1 + (hash(seed * 13 + 3) - 0.5) * wobble, y1 + (hash(seed * 13 + 4) - 0.5) * wobble);
  c.quadraticCurveTo(mx, my, x2 + (hash(seed * 13 + 5) - 0.5) * wobble, y2 + (hash(seed * 13 + 6) - 0.5) * wobble);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.stroke();
  c.restore();
}

export function sketchRect(c, x, y, w, h, seed = 1, { fill = null, stroke = INK.black, width = 1.5, wobble = 1.0, hatch = null } = {}) {
  const j = k => (hash(seed * 31 + k) - 0.5) * wobble;
  const p = [
    [x + j(1), y + j(2)],
    [x + w + j(3), y + j(4)],
    [x + w + j(5), y + h + j(6)],
    [x + j(7), y + h + j(8)],
  ];
  c.save();
  c.beginPath();
  c.moveTo(p[0][0], p[0][1]);
  c.lineTo(p[1][0], p[1][1]);
  c.lineTo(p[2][0], p[2][1]);
  c.lineTo(p[3][0], p[3][1]);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (hatch) {
    c.save();
    c.clip();
    c.strokeStyle = hatch;
    c.lineWidth = 0.85;
    for (let d = -h; d < w + h; d += 6) {
      c.beginPath();
      c.moveTo(x + d, y);
      c.lineTo(x + d - h, y + h);
      c.stroke();
    }
    c.restore();
  }
  if (stroke) {
    sketchLine(c, p[0][0], p[0][1], p[1][0], p[1][1], seed + 1, stroke, width, wobble * 0.65);
    sketchLine(c, p[1][0], p[1][1], p[2][0], p[2][1], seed + 2, stroke, width, wobble * 0.65);
    sketchLine(c, p[2][0], p[2][1], p[3][0], p[3][1], seed + 3, stroke, width, wobble * 0.65);
    sketchLine(c, p[3][0], p[3][1], p[0][0], p[0][1], seed + 4, stroke, width, wobble * 0.65);
  }
  c.restore();
}

export function sketchCircle(c, cx, cy, r, seed = 1, { fill = null, stroke = INK.black, width = 1.5, wobble = 0.07 } = {}) {
  const segs = 14;
  c.save();
  c.beginPath();
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const rad = r * (1 + (hash(seed * 19 + (i % segs)) - 0.5) * wobble * 2);
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.lineCap = 'round'; c.stroke(); }
  c.restore();
}

export function sketchHighlight(c, x, y, w, h, color = INK.yellowAlpha) {
  c.save();
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(x + 2, y + 1);
  c.lineTo(x + w, y - 1);
  c.lineTo(x + w - 2, y + h + 1);
  c.lineTo(x - 1, y + h);
  c.closePath();
  c.fill();
  c.restore();
}

function drawPaperDots(c, w, h) {
  c.fillStyle = INK.paper;
  c.fillRect(0, 0, w, h);
  c.fillStyle = INK.dot;
  for (let y = 16; y < h; y += 22) {
    for (let x = 16; x < w; x += 22) c.fillRect(x, y, 1.3, 1.3);
  }
}

function drawFace(c, cx, cy, r, mood, color) {
  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = Math.max(1.2, r * 0.14);
  c.lineCap = 'round';
  const ey = cy - r * 0.14;
  const ex = r * 0.32;

  if (mood === 'happy') {
    c.beginPath();
    c.arc(cx - ex, ey, r * 0.12, 0, Math.PI * 2);
    c.arc(cx + ex, ey, r * 0.12, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.arc(cx, cy + r * 0.05, r * 0.32, 0.18 * Math.PI, 0.82 * Math.PI);
    c.stroke();
  } else if (mood === 'grind') {
    c.beginPath();
    c.moveTo(cx - ex - r * 0.18, ey - r * 0.18); c.lineTo(cx - ex + r * 0.16, ey + r * 0.04);
    c.moveTo(cx + ex + r * 0.18, ey - r * 0.18); c.lineTo(cx + ex - r * 0.16, ey + r * 0.04);
    c.stroke();
    c.beginPath();
    c.arc(cx - ex, ey + r * 0.12, r * 0.1, 0, Math.PI * 2);
    c.arc(cx + ex, ey + r * 0.12, r * 0.1, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(cx - r * 0.28, cy + r * 0.36);
    c.lineTo(cx - r * 0.1, cy + r * 0.25);
    c.lineTo(cx + r * 0.1, cy + r * 0.36);
    c.lineTo(cx + r * 0.28, cy + r * 0.25);
    c.stroke();
  } else if (mood === 'sleep') {
    c.beginPath();
    c.moveTo(cx - ex - r * 0.15, ey); c.lineTo(cx - ex + r * 0.15, ey);
    c.moveTo(cx + ex - r * 0.15, ey); c.lineTo(cx + ex + r * 0.15, ey);
    c.moveTo(cx - r * 0.2, cy + r * 0.28); c.lineTo(cx + r * 0.2, cy + r * 0.28);
    c.stroke();
  } else if (mood === 'dizzy') {
    const d = r * 0.13;
    c.beginPath();
    c.moveTo(cx - ex - d, ey - d); c.lineTo(cx - ex + d, ey + d);
    c.moveTo(cx - ex + d, ey - d); c.lineTo(cx - ex - d, ey + d);
    c.moveTo(cx + ex - d, ey - d); c.lineTo(cx + ex + d, ey + d);
    c.moveTo(cx + ex + d, ey - d); c.lineTo(cx + ex - d, ey + d);
    c.stroke();
    c.beginPath();
    c.arc(cx, cy + r * 0.42, r * 0.24, 1.15 * Math.PI, 1.85 * Math.PI);
    c.stroke();
  }
  c.restore();
}

function drawTinyCrown(c, cx, cy, s, color = INK.ochre) {
  c.save();
  c.beginPath();
  c.moveTo(cx - s, cy);
  c.lineTo(cx - s * 1.15, cy - s * 0.9);
  c.lineTo(cx - s * 0.35, cy - s * 0.35);
  c.lineTo(cx, cy - s * 1.1);
  c.lineTo(cx + s * 0.35, cy - s * 0.35);
  c.lineTo(cx + s * 1.15, cy - s * 0.9);
  c.lineTo(cx + s, cy);
  c.closePath();
  c.fillStyle = INK.yellow;
  c.fill();
  c.strokeStyle = color;
  c.lineWidth = 1.3;
  c.lineJoin = 'round';
  c.stroke();
  c.restore();
}

export class SketchStage {
  constructor(canvas, { onPick, interactive = true } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onPick = onPick;
    this.hits = [];
    if (interactive) {
      const hitAt = e => {
        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        return this.hits.findLast(h => Math.hypot(h.x - x, h.y - y) <= h.r + 5);
      };
      canvas.addEventListener('click', e => { const h = hitAt(e); if (h) this.onPick?.(h); });
      canvas.addEventListener('pointermove', e => { canvas.style.cursor = hitAt(e) ? 'pointer' : 'default'; });
    }
  }

  renderToSize(result, time, highlightId, w, h, dpr = 1, abComparison = null) {
    const { canvas, ctx: c } = this;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.hits = [];
    drawPaperDots(c, w, h);

    if (abComparison && abComparison.worldA && abComparison.worldB) {
      this.renderComparison(c, w, h, abComparison, time, highlightId);
      return;
    }
    this.drawSingleWorld(c, w, h, result, time, highlightId);
  }

  drawSingleWorld(c, w, h, result, time, highlightId) {
    if (result.worldId === 'involution') this.renderInvolution(c, w, h, result, time, highlightId);
    else if (result.worldId === 'echo') this.renderEcho(c, w, h, result, time, highlightId);
    else if (result.worldId === 'wealth') this.renderWealth(c, w, h, result, time, highlightId);
    else this.renderQueue(c, w, h, result, time, highlightId);
  }

  render(result, time, highlightId = null, abComparison = null) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderToSize(result, time, highlightId, w, h, dpr, abComparison);
  }

  renderComparison(c, w, h, ab, time, highlightId) {
    const sideBySide = w >= 620;
    const fIdx = ab.divergedByStep.length > 1
      ? Math.max(0, Math.min(ab.divergedByStep.length - 1, Math.round(time)))
      : 0;
    const diffIds = ab.divergedByStep[fIdx]?.diffIds || [];
    const diffSet = new Set(diffIds);
    const fdActive = Boolean(ab.firstDivergence && time >= ab.firstDivergence.time);
    const firstId = fdActive ? ab.firstDivergence.id : null;
    const firstBatchSet = new Set(fdActive ? (ab.firstDivergence.batchIds || [firstId]) : []);

    c.font = `700 ${sideBySide ? 12.5 : 11.5}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(truncateText(c, `同种子 #${ab.seed} · 方案 1 vs 方案 2（${ab.changeTag}）`, w - 126), 12, 18);
    c.textAlign = 'right';
    c.fillStyle = diffSet.size > 0 ? INK.red : INK.green;
    c.fillText(`当前分叉 ${diffSet.size} 位`, w - 12, 18);

    const panels = sideBySide
      ? [
          { x: 6, y: 26, pw: (w - 22) / 2, ph: h - 30, world: ab.worldA, title: '方案 1 · 原规则', color: INK.blue, fill: INK.blueSoft },
          { x: 6 + (w - 22) / 2 + 10, y: 26, pw: (w - 22) / 2, ph: h - 30, world: ab.worldB, title: '方案 2 · 干预后', color: INK.green, fill: INK.greenSoft },
        ]
      : [
          { x: 6, y: 24, pw: w - 12, ph: (h - 36) / 2, world: ab.worldA, title: '方案 1 · 原规则', color: INK.blue, fill: INK.blueSoft },
          { x: 6, y: 24 + (h - 36) / 2 + 10, pw: w - 12, ph: (h - 36) / 2, world: ab.worldB, title: '方案 2 · 干预后', color: INK.green, fill: INK.greenSoft },
        ];

    if (sideBySide) {
      c.save();
      c.setLineDash([4, 4]);
      c.strokeStyle = '#C8BDA9';
      c.lineWidth = 1.4;
      c.beginPath(); c.moveTo(w / 2, 26); c.lineTo(w / 2, h - 6); c.stroke();
      c.restore();
    } else {
      c.save();
      c.setLineDash([4, 4]);
      c.strokeStyle = '#C8BDA9';
      c.lineWidth = 1.4;
      const my = 24 + (h - 36) / 2 + 5;
      c.beginPath(); c.moveTo(8, my); c.lineTo(w - 8, my); c.stroke();
      c.restore();
    }

    const mergedHits = [];
    for (const pan of panels) {
      c.save();
      c.fillStyle = pan.fill;
      c.fillRect(pan.x, pan.y, pan.pw, 20);
      c.strokeStyle = pan.color;
      c.lineWidth = 1.1;
      c.strokeRect(pan.x, pan.y, pan.pw, 20);
      c.font = '700 11.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = pan.color;
      c.textAlign = 'left';
      c.fillText(truncateText(c, pan.title, pan.pw - 14), pan.x + 7, pan.y + 14);
      c.restore();

      const bodyY = pan.y + 22;
      const bodyH = pan.ph - 22;
      this.hits = [];
      c.save();
      c.translate(pan.x, bodyY);
      c.beginPath();
      c.rect(0, 0, pan.pw, bodyH);
      c.clip();
      this.drawSingleWorld(c, pan.pw, bodyH, pan.world, time, highlightId ?? firstId);

      // Overlay divergence aura & first-batch divergence beacons inside panel
      for (const hItem of this.hits) {
        const isFirstBatch = firstBatchSet.has(hItem.id);
        if (diffSet.has(hItem.id) || isFirstBatch) {
          c.save();
          c.setLineDash([2.5, 2.5]);
          c.strokeStyle = isFirstBatch ? INK.red : INK.ochre;
          c.lineWidth = isFirstBatch ? 2.0 : 1.5;
          c.beginPath();
          c.arc(hItem.x, hItem.y, Math.min(18, hItem.r + 3), 0, Math.PI * 2);
          c.stroke();
          c.restore();
        }
        if (firstId !== null && hItem.id === firstId) {
          if (sideBySide && pan.pw >= 280) {
            const labelTxt = (ab.firstDivergence?.batchCount || 1) > 1 ? '★首批' : '★首叉';
            const bx = Math.max(26, Math.min(pan.pw - 26, hItem.x));
            const by = Math.max(28, hItem.y - hItem.r - 12);
            c.save();
            c.fillStyle = INK.yellow;
            c.strokeStyle = INK.red;
            c.lineWidth = 1;
            c.fillRect(bx - 18, by - 9, 36, 13);
            c.strokeRect(bx - 18, by - 9, 36, 13);
            c.fillStyle = INK.red;
            c.font = '700 9.5px "PingFang SC",sans-serif';
            c.textAlign = 'center';
            c.fillText(labelTxt, bx, by + 1);
            c.restore();
          } else {
            // On compact mobile stacked panels, place a small corner red beacon instead of text colliding with faces!
            const dotX = Math.min(pan.pw - 6, hItem.x + Math.min(10, hItem.r * 0.65));
            const dotY = Math.max(24, hItem.y - Math.min(10, hItem.r * 0.65));
            c.save();
            c.fillStyle = INK.red;
            c.strokeStyle = '#FFFDF8';
            c.lineWidth = 1.4;
            c.beginPath();
            c.arc(dotX, dotY, 4.2, 0, Math.PI * 2);
            c.fill();
            c.stroke();
            c.restore();
          }
        }
        mergedHits.push({
          ...hItem,
          x: hItem.x + pan.x,
          y: hItem.y + bodyY,
          detail: `${hItem.detail}（${pan.title.slice(0, 5)}）`,
        });
      }
      c.restore();
    }
    this.hits = mergedHits;
  }

  // -----------------------------------------------------------------------
  // 1. INVOLUTION: 8x8 Office Grid
  // -----------------------------------------------------------------------
  renderInvolution(c, w, h, res, time, highlightId) {
    const idx = Math.max(0, Math.min(res.frames.length - 1, Math.round(time)));
    const f = res.frames[idx];
    const N = 8;
    const compact = w < 480;
    const padTop = 36, padBottom = 30, padSide = 18;
    const gridSize = Math.min(w - padSide * 2, h - padTop - padBottom);
    const cell = gridSize / N;
    const ox = (w - gridSize) / 2;
    const oy = padTop + (h - padTop - padBottom - gridSize) / 2;

    c.font = `700 ${compact ? 12 : 13}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(compact ? `第 ${f.t}/${res.end} 周 · 办公室` : `第 ${f.t} / ${res.end} 周 · 8×8 办公室实况`, 14, 22);

    c.textAlign = 'right';
    c.font = `700 ${compact ? 11.5 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.blue;
    c.fillText(`准点 ${f.onTime}`, w - (compact ? 72 : 104), 22);
    c.fillStyle = INK.red;
    c.fillText(`卷王 ${f.grinders}`, w - 14, 22);

    sketchRect(c, ox - 5, oy - 5, gridSize + 10, gridSize + 10, 99, { fill: 'rgba(255,253,248,0.7)', stroke: INK.black, width: 1.6, wobble: 1.1 });

    // Explain-while-drawing live hand-drawn side margin notes on wide desktop & PNG snapshots
    const sideW = Math.min(176, ox - 24);
    if (sideW >= 126) {
      const lx = ox - sideW - 12;
      const ly = oy + 2;
      const barFont = '700 11.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';

      c.font = '700 12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.black;
      c.textAlign = 'left';
      c.fillText('实时人群账本', lx, ly + 8);
      sketchLine(c, lx, ly + 15, lx + sideW, ly + 15, 300, INK.graphite, 1, 0.4);

      const bars = [
        { label: '准点', val: f.onTime, stroke: INK.blue, fill: INK.blueSoft },
        { label: '卷王', val: f.grinders, stroke: INK.red, fill: INK.redSoft },
        { label: '躺平', val: f.slackers || 0, stroke: INK.ochre, fill: INK.ochreSoft },
      ];
      bars.forEach((b, k) => {
        const by = ly + 26 + k * 27;
        const bw = sideW - 66;
        c.font = barFont;
        c.fillStyle = b.stroke;
        c.textAlign = 'left';
        c.fillText(b.label, lx, by + 9);
        sketchRect(c, lx + 30, by - 1, bw, 11, 310 + k, { fill: 'rgba(255,253,248,0.86)', stroke: INK.graphite, width: 1, wobble: 0.4 });
        const fillW = Math.max(0, (b.val / 64) * (bw - 2));
        if (fillW > 0.5) {
          c.fillStyle = b.fill;
          c.fillRect(lx + 31, by, fillW, 9);
          c.fillStyle = b.stroke;
          c.fillRect(lx + 31, by, fillW, 4);
        }
        c.font = '700 11.5px Consolas,"PingFang SC",monospace';
        c.fillStyle = INK.black;
        c.textAlign = 'right';
        c.fillText(`${b.val}人`, lx + sideW, by + 9);
      });

      sketchRect(c, lx, ly + 112, sideW, 108, 301, { fill: 'rgba(255, 248, 220, 0.78)', stroke: '#C8BDA9', width: 1.2, wobble: 0.8 });
      c.font = '700 12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.black;
      c.textAlign = 'left';
      c.fillText('当前博弈账本', lx + 10, ly + 131);
      const ledgerRows = [
        { name: '加班抢跑', val: `+${res.params.overtimeBonus} 分`, color: INK.red },
        { name: '双卷内耗', val: `-${res.params.burnoutCost} 分`, color: INK.graphite },
        { name: '准点补贴', val: `+${res.params.onTimeSubsidy} 分`, color: res.params.onTimeSubsidy > 0 ? INK.green : INK.graphite },
        { name: '加班疲劳', val: '-3.2 福利', color: INK.blue },
      ];
      ledgerRows.forEach((row, k) => {
        const ny = ly + 151 + k * 19;
        c.font = '11.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
        c.fillStyle = INK.graphite;
        c.textAlign = 'left';
        c.fillText(row.name, lx + 10, ny);
        c.font = '700 11.5px Consolas,"PingFang SC",monospace';
        c.fillStyle = row.color;
        c.textAlign = 'right';
        c.fillText(row.val, lx + sideW - 10, ny);
      });

      const rx = ox + gridSize + 12;
      const ry = oy + 2;
      c.font = '700 12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.black;
      c.textAlign = 'left';
      c.fillText(truncateText(c, '绩效竞争 vs 真实幸福', sideW), rx, ry + 8);
      sketchLine(c, rx, ry + 15, rx + sideW, ry + 15, 302, INK.graphite, 1, 0.4);

      sketchRect(c, rx, ry + 20, sideW, 86, 303, { fill: 'rgba(255, 253, 248, 0.86)', stroke: '#C8BDA9', width: 1.2, wobble: 0.7 });
      const cx0 = rx + 8, cy0 = ry + 27, cw = sideW - 16, ch = 72;
      c.save();
      c.setLineDash([3, 3]);
      c.strokeStyle = 'rgba(90,83,73,0.28)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(cx0, cy0 + ch / 2);
      c.lineTo(cx0 + cw, cy0 + ch / 2);
      c.stroke();
      c.restore();

      const redPts = [], greenPts = [];
      for (let k = 0; k <= idx; k++) {
        const fr = res.frames[k];
        const px = cx0 + (k / Math.max(1, res.end)) * cw;
        const pyRed = cy0 + ch - (fr.grinders / 64) * ch;
        const wbNorm = Math.max(0.05, Math.min(0.95, (fr.avgWellbeing - 1.0) / 6.0));
        const pyGreen = cy0 + ch - wbNorm * ch;
        redPts.push([px, pyRed]);
        greenPts.push([px, pyGreen]);
      }
      const plotTrace = (pts, strokeColor) => {
        if (!pts.length) return;
        c.save();
        c.strokeStyle = strokeColor;
        c.lineWidth = 2;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.beginPath();
        pts.forEach(([px, py], i) => { if (i === 0) c.moveTo(px, py); else c.lineTo(px, py); });
        c.stroke();
        const [ex, ey] = pts[pts.length - 1];
        c.fillStyle = strokeColor;
        c.beginPath();
        c.arc(ex, ey, 3.2, 0, Math.PI * 2);
        c.fill();
        c.restore();
      };
      plotTrace(redPts, INK.red);
      plotTrace(greenPts, INK.green);

      c.font = '700 11px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.red;
      c.textAlign = 'left';
      c.fillText('● 卷王占比', rx, ry + 119);
      c.fillStyle = INK.green;
      c.textAlign = 'right';
      c.fillText('● 真实福利', rx + sideW, ry + 119);

      const isSpread = f.grinders > res.frames[0].grinders;
      const isRecede = f.grinders < res.frames[0].grinders;
      sketchRect(c, rx, ry + 130, sideW, 90, 304, {
        fill: isSpread ? 'rgba(251,226,222,0.72)' : 'rgba(217,239,229,0.72)',
        stroke: isSpread ? INK.red : INK.green,
        width: 1.2,
        wobble: 0.8,
      });
      c.font = '700 12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.black;
      c.textAlign = 'left';
      c.fillText(truncateText(c, `人均福利 ${f.avgWellbeing.toFixed(1)} 分`, sideW - 20), rx + 10, ry + 153);
      c.font = '11.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = INK.graphite;
      c.fillText(truncateText(c, `开局基准 ${res.frames[0].avgWellbeing.toFixed(1)} 分`, sideW - 20), rx + 10, ry + 175);
      c.font = '700 12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      c.fillStyle = isSpread ? INK.red : INK.green;
      c.fillText(isSpread ? '囚徒困境扩散 ↑' : isRecede ? '内卷逐步消退 ↓' : '暂处拉锯平衡', rx + 10, ry + 200);
    }

    for (let i = 0; i < N * N; i++) {
      const r = Math.floor(i / N), col = i % N;
      const x = ox + col * cell, y = oy + r * cell;
      const st = f.grid[i];
      const isHi = highlightId === i;
      const cx = x + cell / 2, cy = y + cell / 2;
      const faceR = Math.max(6.5, cell * 0.30);

      const bg = st === 1 ? INK.redSoft : st === 2 ? INK.ochreSoft : INK.blueSoft;
      const stroke = st === 1 ? INK.red : st === 2 ? INK.ochre : INK.blue;
      const hatch = st === 1 ? 'rgba(200, 62, 43, 0.14)' : null;
      const isHiNb = highlightId !== null && highlightId >= 0 && highlightId < N * N && (() => {
        const hr = Math.floor(highlightId / N), hc = highlightId % N;
        return (r === ((hr - 1 + N) % N) && col === hc) || (r === ((hr + 1) % N) && col === hc)
          || (r === hr && col === ((hc - 1 + N) % N)) || (r === hr && col === ((hc + 1) % N));
      })();

      if (isHi) sketchHighlight(c, x + 1, y + 1, cell - 2, cell - 2, INK.yellow);

      sketchRect(c, x + 2.5, y + 2.5, cell - 5, cell - 5, i + 10, {
        fill: isHi ? INK.yellow : bg,
        stroke: isHi ? INK.black : isHiNb ? INK.black : stroke,
        width: isHi ? 2.2 : isHiNb ? 1.8 : 1.1,
        wobble: 0.75,
        hatch,
      });

      sketchCircle(c, cx, cy + 1, faceR, i + 200, { fill: '#FFFDF8', stroke, width: 1.25, wobble: 0.05 });
      drawFace(c, cx, cy + 1, faceR, st === 1 ? 'grind' : st === 2 ? 'sleep' : 'happy', stroke);

      if (st === 1 && cell >= 28) {
        c.fillStyle = INK.red;
        c.beginPath();
        c.moveTo(cx + faceR * 0.72, cy - faceR * 0.72);
        c.lineTo(cx + faceR * 1.05, cy - faceR * 1.2);
        c.lineTo(cx + faceR * 0.48, cy - faceR * 1.0);
        c.closePath();
        c.fill();
      }

      this.hits.push({
        id: i, x: cx, y: cy, r: cell * 0.44,
        label: `${r + 1}排${col + 1}座`,
        detail: `第 ${f.t} 周：${st === 1 ? '卷王' : st === 2 ? '躺平' : '准点下班'} · 竞争分 ${f.scores[i].toFixed(1)} · 福利 ${f.wellbeings[i].toFixed(1)}`,
      });
    }

    c.font = `${compact ? 11 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.textAlign = 'center';
    c.fillStyle = INK.graphite;
    c.fillText(compact ? '蓝笑脸=准点  红怒脸=卷王  黄睡脸=躺平' : '蓝笑脸=准点下班   红怒脸+斜线=加班卷王   黄睡脸=透支躺平   （点击工位或打开个体清单查看）', w / 2, h - 10);
  }

  // -----------------------------------------------------------------------
  // 2. ECHO CHAMBER: 42-Node Social Network
  // -----------------------------------------------------------------------
  renderEcho(c, w, h, res, time, highlightId) {
    const idx = Math.max(0, Math.min(res.frames.length - 1, Math.round(time)));
    const f = res.frames[idx];
    const compact = w < 480;
    const padX = compact ? 26 : 40, padTop = 40, padBottom = 34;
    const innerW = w - padX * 2;
    const innerH = h - padTop - padBottom;

    c.font = `700 ${compact ? 12 : 13}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(compact ? `第 ${f.t}/${res.end} 轮 · 社交网` : `第 ${f.t} / ${res.end} 轮 · 社交网络演化（总边数 ${f.edges.length}）`, 14, 22);
    c.textAlign = 'right';
    c.font = `700 ${compact ? 11.5 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = f.polarization >= 0.44 ? INK.red : INK.green;
    c.fillText(`极端 ${f.extremeCount}/42 · 极化 ${f.polarization.toFixed(2)}`, w - 14, 22);

    c.save();
    c.setLineDash([4, 5]);
    c.strokeStyle = 'rgba(90, 83, 73, 0.35)';
    c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(w / 2, padTop); c.lineTo(w / 2, h - padBottom); c.stroke();
    c.setLineDash([]);
    c.font = `${compact ? 11 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.blue; c.textAlign = 'left'; c.fillText('← 蓝方', 14, h - 11);
    c.fillStyle = INK.green; c.textAlign = 'center'; c.fillText(compact ? '温和区' : '温和中间区（点击节点或打开个体清单查看）', w / 2, h - 11);
    c.fillStyle = INK.red; c.textAlign = 'right'; c.fillText('红方 →', w - 14, h - 11);
    c.restore();

    // Subtle watercolor camp mists when polarized so island separation pops immediately across a room!
    if (f.polarization >= 0.36) {
      const alpha = Math.min(0.22, (f.polarization - 0.30) * 0.42);
      const drawMist = (mx, my, rx, ry, rgb) => {
        const g = c.createRadialGradient(mx, my, 10, mx, my, rx);
        g.addColorStop(0, `rgba(${rgb}, ${alpha})`);
        g.addColorStop(1, `rgba(${rgb}, 0)`);
        c.fillStyle = g;
        c.beginPath();
        c.ellipse(mx, my, rx, ry, 0, 0, Math.PI * 2);
        c.fill();
      };
      drawMist(padX + innerW * 0.16, padTop + innerH * 0.5, innerW * 0.28, innerH * 0.44, '29, 83, 156');
      drawMist(padX + innerW * 0.84, padTop + innerH * 0.5, innerW * 0.28, innerH * 0.44, '196, 59, 40');
    }

    const pos = res.nodes.map((n, i) => {
      const op = f.opinions[i];
      const jitterX = (n.baseX - 0.5) * 0.24;
      const xNorm = Math.max(0.05, Math.min(0.95, 0.5 + op * 0.42 + jitterX));
      const yNorm = Math.max(0.08, Math.min(0.92, n.baseY));
      return { x: padX + xNorm * innerW, y: padTop + yNorm * innerH, op, hub: n.isHub };
    });

    for (const [u, v] of f.edges) {
      const a = pos[u], b = pos[v];
      const cross = a.op * b.op < 0 && Math.abs(a.op - b.op) > 0.22;
      const incident = highlightId !== null && (u === highlightId || v === highlightId);
      if (incident) continue;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
      c.strokeStyle = cross ? 'rgba(34, 116, 86, 0.42)' : highlightId !== null ? 'rgba(90, 83, 73, 0.10)' : 'rgba(90, 83, 73, 0.20)';
      c.lineWidth = cross ? 1.4 : 0.9;
      c.stroke();
    }
    if (highlightId !== null) {
      for (const [u, v] of f.edges) {
        if (u !== highlightId && v !== highlightId) continue;
        const a = pos[u], b = pos[v];
        const cross = a.op * b.op < 0 && Math.abs(a.op - b.op) > 0.22;
        c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
        c.strokeStyle = cross ? INK.green : INK.blue;
        c.lineWidth = 2.4;
        c.stroke();
      }
    }

    for (const [u, v, kind] of (f.sparks || [])) {
      const a = pos[u], b = pos[v];
      sketchLine(c, a.x, a.y, b.x, b.y, u * 7 + v, kind === 'bridge' ? INK.green : INK.ochre, 1.9, 1.8);
    }

    pos.forEach((pt, i) => {
      const r = pt.hub ? 11 : 7.6;
      const isHi = highlightId === i;
      const fill = Math.abs(pt.op) < 0.26 ? INK.greenSoft : pt.op < 0 ? INK.blueSoft : INK.redSoft;
      const stroke = Math.abs(pt.op) < 0.26 ? INK.green : pt.op < 0 ? INK.blue : INK.red;

      if (isHi) sketchCircle(c, pt.x, pt.y, r + 7, i + 77, { fill: INK.yellowAlpha, stroke: INK.black, width: 1.8 });
      sketchCircle(c, pt.x, pt.y, r, i + 300, { fill, stroke, width: pt.hub ? 2.0 : 1.4, wobble: 0.08 });
      if (pt.hub) {
        c.font = '700 8.5px sans-serif';
        c.fillStyle = stroke; c.textAlign = 'center'; c.fillText('V', pt.x, pt.y + 3);
      } else {
        drawFace(c, pt.x, pt.y, r * 0.85, Math.abs(pt.op) >= 0.62 ? 'grind' : 'happy', stroke);
      }
      if (isHi) {
        const lbl = `${String(i + 1).padStart(2, '0')}号 (${pt.op >= 0 ? '+' : ''}${pt.op.toFixed(2)})`;
        const lx = Math.max(46, Math.min(w - 46, pt.x));
        const ly = Math.max(padTop + 12, pt.y - r - 10);
        c.font = '700 11px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
        c.fillStyle = INK.black; c.textAlign = 'center'; c.fillText(lbl, lx, ly);
      }

      this.hits.push({
        id: i, x: pt.x, y: pt.y, r: r + 3,
        label: `${String(i + 1).padStart(2, '0')} 号网友${pt.hub ? '（大V）' : ''}`,
        detail: `初始立场 ${res.nodes[i].initialOpinion.toFixed(2)} → 第 ${f.t} 轮立场 ${pt.op.toFixed(2)}`,
      });
    });
  }

  // -----------------------------------------------------------------------
  // 3. WEALTH: 36 Hand-Drawn Coin Towers (Collision-Free Labels!)
  // -----------------------------------------------------------------------
  renderWealth(c, w, h, res, time, highlightId) {
    const idx = Math.max(0, Math.min(res.frames.length - 1, Math.round(time)));
    const f = res.frames[idx];
    const count = f.coins.length;
    const compact = w < 480;
    const padL = compact ? 16 : 36, padR = 16, padTop = 44, padBottom = 42;
    const chartW = w - padL - padR;
    const chartH = h - padTop - padBottom;
    const maxScale = Math.max(24, Math.ceil(Math.max(...f.coins) / 5) * 5 + 4);

    c.font = `700 ${compact ? 12 : 13}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(compact ? `第 ${f.t}/${res.end} 轮 · 总360币` : `第 ${f.t} / ${res.end} 轮 · 36 人硬币堆（严格守恒 360 币）`, 14, 22);
    c.textAlign = 'right';
    c.font = `700 ${compact ? 11.5 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = f.gini >= 0.40 ? INK.red : INK.green;
    c.fillText(`基尼 ${f.gini.toFixed(2)} · 前4占${Math.round(f.top4Share * 100)}%`, w - 14, 22);

    const baseY = padTop + chartH;
    const meanY = padTop + chartH * (1 - 10 / maxScale);

    // Draw dashed benchmark line first
    c.save();
    c.setLineDash([5, 4]);
    c.strokeStyle = INK.blue;
    c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(padL, meanY); c.lineTo(w - padR, meanY); c.stroke();
    c.setLineDash([]);
    c.restore();

    sketchLine(c, padL, baseY, w - padR, baseY, 404, INK.black, 1.7, 0.9);

    const colW = chartW / count;
    const maxCoinNow = Math.max(...f.coins);
    let lastRichLabelX = -100;
    let deferredHiTag = null;

    for (let i = 0; i < count; i++) {
      const val = f.coins[i];
      const barH = Math.max(2, (val / maxScale) * chartH);
      const bx = padL + i * colW + colW * 0.14;
      const bw = Math.max(4, colW * 0.72);
      const by = baseY - barH;
      const cx = bx + bw / 2;
      const isHi = highlightId === i;
      const isRichest = Math.abs(val - maxCoinNow) < 0.05 && val > 14;
      const isBroke = val < 2;

      const fill = isHi ? INK.yellow : isRichest ? INK.ochreSoft : isBroke ? INK.redSoft : INK.blueSoft;
      const stroke = isHi ? INK.black : isRichest ? INK.ochre : isBroke ? INK.red : INK.blue;

      sketchRect(c, bx, by, bw, barH, i + 500, {
        fill, stroke,
        width: isHi ? 2.1 : 1.15,
        wobble: 0.6,
        hatch: isRichest ? 'rgba(181, 112, 20, 0.25)' : null,
      });

      if (barH > 18) {
        c.strokeStyle = 'rgba(31, 29, 26, 0.16)';
        c.lineWidth = 0.8;
        for (let y = baseY - 8; y > by + 4; y -= 8) {
          c.beginPath(); c.moveTo(bx + 1, y); c.lineTo(bx + bw - 1, y); c.stroke();
        }
      }

      if (isRichest) {
        drawTinyCrown(c, cx, by - 4, Math.min(6.5, bw * 0.55), INK.ochre);
        if (cx - lastRichLabelX >= 38) {
          c.font = '700 10.5px Consolas,monospace';
          c.fillStyle = INK.ochre;
          c.textAlign = 'center';
          c.fillText(`${val.toFixed(0)}币`, Math.max(padL + 16, Math.min(w - padR - 16, cx)), Math.max(padTop + 4, by - 16));
          lastRichLabelX = cx;
        }
      } else if (isHi) {
        deferredHiTag = { cx, by, i, val };
      } else if (res.explorationLens?.paradoxId === i && w >= 520 && val < 14) {
        c.font = '700 9.5px "PingFang SC",sans-serif';
        c.fillStyle = INK.blue;
        c.textAlign = 'center';
        c.fillText('高胜率受损', Math.max(padL + 26, Math.min(w - padR - 26, cx)), Math.max(padTop + 12, by - 6));
      }

      if (colW >= 15) {
        const faceR = Math.min(6, colW * 0.30);
        const fy = baseY + 13;
        sketchCircle(c, cx, fy, faceR, i + 600, { fill: '#FFFDF8', stroke, width: 1.05 });
        drawFace(c, cx, fy, faceR, isBroke ? 'dizzy' : isRichest ? 'happy' : 'sleep', stroke);
      }

      this.hits.push({
        id: i, x: cx, y: Math.min(baseY - 6, by + barH / 2), r: Math.max(9, colW * 0.55),
        label: `${String(i + 1).padStart(2, '0')} 号玩家`,
        detail: `第 ${f.t} 轮持有 ${val.toFixed(1)} 枚硬币（开局 10.0 币）`,
      });
    }

    // Draw highlighted individual tag on topmost Z-layer so neighboring bars never cover it!
    if (deferredHiTag) {
      const { cx, by, i, val } = deferredHiTag;
      const tagText = `${String(i + 1).padStart(2, '0')}号:${val.toFixed(1)}币`;
      c.font = '700 10.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
      const tw = Math.ceil(c.measureText(tagText).width) + 10;
      const lx = Math.max(padL + tw / 2, Math.min(w - padR - tw / 2, cx));
      const ty = Math.max(padTop + 4, by - 24);
      c.fillStyle = INK.yellow;
      c.strokeStyle = INK.black;
      c.lineWidth = 1.1;
      c.fillRect(lx - tw / 2, ty, tw, 17);
      c.strokeRect(lx - tw / 2, ty, tw, 17);
      c.fillStyle = INK.red;
      c.textAlign = 'center';
      c.fillText(tagText, lx, ty + 12.5);
    }

    // Draw "起点 10 币" pill ABOVE bars so bars never slice through text!
    c.save();
    c.fillStyle = 'rgba(250, 246, 238, 0.92)';
    c.fillRect(padL + 2, meanY - 16, 62, 14);
    c.font = '700 10.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    c.fillStyle = INK.blue;
    c.textAlign = 'left';
    c.fillText('起点 10 币', padL + 5, meanY - 5);
    c.restore();

    for (const [winner, loser] of (f.pairs || []).slice(0, 3)) {
      const x1 = padL + (loser + 0.5) * colW;
      const x2 = padL + (winner + 0.5) * colW;
      const y1 = baseY - (f.coins[loser] / maxScale) * chartH - 4;
      const y2 = baseY - (f.coins[winner] / maxScale) * chartH - 4;
      const midY = Math.max(padTop + 8, Math.min(y1, y2) - 22);
      c.save();
      c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo((x1 + x2) / 2, midY, x2, y2);
      c.strokeStyle = 'rgba(181, 112, 20, 0.50)'; c.lineWidth = 1.25; c.setLineDash([3, 3]); c.stroke();
      c.restore();
    }

    c.font = `${compact ? 11 : 12}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.graphite;
    c.textAlign = 'center';
    c.fillText(compact ? '皇冠=最多币  红条=跌破2币（可用下方清单点选）' : '每人固定柱位 · 金冠=最多币 · 红条=跌破 2 币（点柱子或下方个体清单查看）', w / 2, h - 9);
  }

  // -----------------------------------------------------------------------
  // 4. QUEUE: Dual-Lane Cafeteria (Zero Badge/Title Overlap!)
  // -----------------------------------------------------------------------
  renderQueue(c, w, h, res, time, highlightId) {
    const qRes = res.queueResult;
    const compact = w < 480;
    const laneH = (h - 38) / 2;

    const drawLane = (sim, topY, shortLabel, fullLabel, accent, soft, isB) => {
      const waitList = res.queueAt(sim, time, res.params.threshold || 45);
      const doneCount = sim.jobs.filter(j => j.end <= time).length;
      const panelX = 12, panelW = w - 24, panelH = laneH - 8;

      sketchRect(c, panelX, topY, panelW, panelH, isB ? 702 : 701, {
        fill: 'rgba(255, 253, 248, 0.82)',
        stroke: INK.black,
        width: 1.4,
        wobble: 0.9,
      });

      // Lane header: concise left title, clean right stats (NEVER overlapped by witness badge!)
      c.font = `700 ${compact ? 11.5 : 12.5}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
      c.fillStyle = accent;
      c.textAlign = 'left';
      c.fillText(compact ? shortLabel : fullLabel, panelX + 10, topY + 19);

      c.font = `${compact ? 11 : 11.5}px Consolas,monospace`;
      c.fillStyle = INK.graphite;
      c.textAlign = 'right';
      c.fillText(`排队 ${waitList.length} · 完成 ${doneCount}/36`, panelX + panelW - 10, topY + 19);

      const winW = compact ? 86 : 94;
      const winX = panelX + panelW - winW - 10;
      const servers = sim.servers;
      const usableH = panelH - 32;
      const slotH = Math.min(36, usableH / servers - 4);
      const startWinY = topY + 26 + (usableH - servers * (slotH + 4)) / 2;

      for (let s = 0; s < servers; s++) {
        const wy = startWinY + s * (slotH + 4);
        const active = sim.jobs.find(j => j.server === s && j.start <= time && j.end > time);
        sketchRect(c, winX, wy, winW, slotH, s + (isB ? 810 : 800), {
          fill: active ? soft : '#F5F0E6',
          stroke: active ? accent : INK.graphite,
          width: 1.25,
        });
        c.font = '10px Consolas,monospace';
        c.fillStyle = INK.graphite;
        c.textAlign = 'left';
        c.fillText(`窗0${s + 1}`, winX + 4, wy + 13);

        if (active) {
          const prog = Math.max(0, Math.min(1, (time - active.start) / active.duration));
          c.fillStyle = accent;
          c.fillRect(winX + 4, wy + slotH - 7, (winW - 8) * prog, 4);
          const isHi = active.id === highlightId;
          if (isHi) sketchHighlight(c, winX - 2, wy - 2, winW + 4, slotH + 4, INK.yellowAlpha);
          c.font = '700 10.5px Consolas,monospace';
          c.fillStyle = isHi ? INK.red : INK.black;
          c.textAlign = 'right';
          c.fillText(`#${String(active.id).padStart(2, '0')}${active.large ? '大' : ''}`, winX + winW - 4, wy + 13);
          this.hits.push({
            id: active.id, x: winX + winW / 2, y: wy + slotH / 2, r: 18,
            label: `${String(active.id).padStart(2, '0')} 号顾客`,
            detail: `${active.large ? '大单' : '小单'} ${active.duration}s · ${isB ? '现规则组' : 'FIFO 组'}取餐中`,
          });
        }
      }

      // If highlighted person already finished in this lane, show badge cleanly at bottom-left of lane (zero collision!)
      if (highlightId != null) {
        const hp = sim.jobs.find(j => j.id === highlightId);
        if (hp && hp.end <= time) {
          const bw = 104, bh = 18;
          const bx = panelX + 10, by = topY + panelH - bh - 6;
          sketchHighlight(c, bx, by, bw, bh, INK.greenSoft);
          c.font = '700 10.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
          c.fillStyle = INK.green;
          c.textAlign = 'left';
          c.fillText(`${String(hp.id).padStart(2, '0')}号已取餐 ✓`, bx + 6, by + 13);
        }
      }

      const queueAreaW = winX - panelX - 20;
      const perRow = Math.max(7, Math.floor(queueAreaW / 28));
      waitList.forEach((job, idx) => {
        const row = Math.floor(idx / perRow);
        const col = idx % perRow;
        const px = winX - 20 - col * Math.min(28, queueAreaW / perRow);
        const py = topY + 50 + row * 33;
        if (py > topY + panelH - 18) return;
        const isHi = job.id === highlightId;
        const r = job.large ? 10 : 7.5;
        const waited = Math.round(time - job.arrival);

        if (isHi) sketchCircle(c, px, py, r + 5, job.id + 900, { fill: INK.yellow, stroke: INK.red, width: 1.9 });
        if (job.large) {
          sketchRect(c, px - r, py - r, r * 2, r * 2, job.id + 950, {
            fill: isHi ? INK.yellow : soft,
            stroke: isHi ? INK.red : accent,
            width: 1.4,
            hatch: 'rgba(31, 29, 26, 0.12)',
          });
        } else {
          sketchCircle(c, px, py, r, job.id + 950, { fill: isHi ? INK.yellow : '#FFFDF8', stroke: isHi ? INK.red : accent, width: 1.35 });
        }
        drawFace(c, px, py, r * 0.78, waited > 90 ? 'grind' : 'happy', isHi ? INK.red : accent);

        if (isHi || idx < 3) {
          c.font = '700 9.5px Consolas,monospace';
          c.fillStyle = isHi ? INK.red : INK.black;
          c.textAlign = 'center';
          c.fillText(String(job.id).padStart(2, '0'), px, py - r - (isHi ? 7 : 6.5));
        }

        this.hits.push({
          id: job.id, x: px, y: py, r: r + 2,
          label: `${String(job.id).padStart(2, '0')} 号顾客`,
          detail: `${job.large ? '大单' : '小单'}(${job.duration}s) · ${isB ? '现规则组' : 'FIFO 组'}已等 ${waited}s`,
        });
      });
    };

    c.font = `700 ${compact ? 12 : 13}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(compact ? `${Math.floor(time)}/${res.end}s · 双窗口` : `时刻 ${Math.floor(time)} / ${res.end} 秒 · 同批 36 人双窗口对照`, 14, 20);
    c.textAlign = 'right';
    c.font = `${compact ? 11 : 11.5}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
    c.fillStyle = INK.graphite;
    c.fillText(compact ? '方框=大单 · 圆脸=小单' : '方框+斜线=大订单(38-62s) · 圆脸=小订单(7-18s)', w - 14, 20);

    drawLane(qRes.a, 28, '先到先服务 (FIFO)', '先到先服务 (FIFO 对照基准)', INK.blue, INK.blueSoft, false);
    drawLane(
      qRes.b,
      28 + laneH + 2,
      res.policy === 'aging' ? `等待补偿(${res.params.threshold}s)` : '小订单优先',
      `${res.policy === 'aging' ? `等待补偿（超 ${res.params.threshold}s 优先）` : '小订单优先（无等待补偿）'}`,
      INK.red,
      INK.redSoft,
      true
    );
  }
}

// =========================================================================
// LOSSLESS OFFSCREEN RE-RENDERED PNG DISCOVERY CARD (1080 x Dynamic >=1440)
// =========================================================================
export function exportSketchCardPNG({
  meta,
  claimSpec,
  result,
  phase,
  wagerChoice,
  shareUrl = '',
  abComparison = null,
  baselineParams = null,
  snapshotTime = null,
  triggerDownload = true,
  canvasFactory = null,
}) {
  const makeCanvas = canvasFactory || ((cw, ch) => {
    const el = document.createElement('canvas');
    el.width = cw;
    el.height = ch;
    return el;
  });

  const W = 1080;
  const effectiveBase = abComparison?.worldA?.params || baselineParams || null;
  const verdict = result.verdict;
  const claimText = claimSpec?.claimText || meta.claim;
  const compactCode = encodeCompactCode({
    worldId: result.worldId,
    params: result.params,
    claimSpec,
    baselineParams: effectiveBase,
  });
  const proxyLine = claimSpec?.isProxy && claimSpec?.proxyAssumption ? `代理假设：${claimSpec.proxyAssumption}` : '';

  // Measure claim wrap + lossless IF3 code lines FIRST so footer NEVER truncates or overflows!
  const probeCanvas = makeCanvas(W, 200);
  const pc = probeCanvas.getContext('2d');
  const claimMaxW = W - 360;
  let fontSize = 29;
  pc.font = `900 ${fontSize}px "Source Han Serif SC","Noto Serif SC","Songti SC","STSong","PingFang SC",serif`;
  let claimLines = wrapText(pc, `「${claimText}」`, claimMaxW);
  if (claimLines.length > 3) {
    fontSize = 23;
    pc.font = `900 ${fontSize}px "Source Han Serif SC","Noto Serif SC","Songti SC","STSong","PingFang SC",serif`;
    claimLines = wrapText(pc, `「${claimText}」`, claimMaxW);
  }
  if (claimLines.length > 4) {
    fontSize = 19.5;
    pc.font = `900 ${fontSize}px "Source Han Serif SC","Noto Serif SC","Songti SC","STSong","PingFang SC",serif`;
    claimLines = wrapText(pc, `「${claimText}」`, claimMaxW);
  }

  pc.font = '13px Consolas,"PingFang SC",monospace';
  const codeLines = wrapText(pc, compactCode, W - 144);
  const lineStep = 18;
  const baseFootH = 148;
  const neededFootH = 66 + codeLines.length * lineStep + 48;
  const footH = Math.max(baseFootH, neededFootH);

  const lineH = Math.round(fontSize * 1.4);
  const claimBottomY = 146 + claimLines.length * lineH;
  const stripY = Math.max(claimBottomY + 8, 224);
  const stripH = proxyLine ? 84 : 62;
  const snapY = stripY + stripH + 12;
  const botH = 222;
  const baseH = 1440;
  const snapBoxH = Math.max(380, baseH - 44 - baseFootH - 18 - botH - 126 - 18 - 40 - snapY);
  const myBase = snapY + snapBoxH + 38;
  const botY = myBase + 18 + 126;
  const footY = botY + botH + 18;
  const H = footY + footH + 44;

  // Immediate round-trip sanity check on the exact lines about to be drawn onto PNG
  const joinedCode = codeLines.join('');
  decodeWorldState(joinedCode);
  exportSketchCardPNG.lastPrintedLines = [...codeLines];
  exportSketchCardPNG.lastPrintedCode = joinedCode;
  exportSketchCardPNG.lastDimensions = { width: W, height: H };

  const off = makeCanvas(W, H);
  const c = off.getContext('2d');

  // 1. Paper & outer frame
  drawPaperDots(c, W, H);
  sketchRect(c, 26, 26, W - 52, H - 52, 11, { stroke: INK.black, width: 2.8, wobble: 1.8 });

  // 2. Top Header
  sketchHighlight(c, 58, 52, 310, 34, INK.yellowAlpha);
  c.font = '900 25px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.black;
  c.textAlign = 'left';
  c.fillText('如果实验室 · 可复现实验卡', 66, 78);

  c.font = '17px Consolas,monospace';
  c.fillStyle = INK.graphite;
  c.textAlign = 'right';
  const provTag = claimSpec?.provenance?.badge || meta.zhihuSource?.badge || '规则编译';
  c.fillText(`v${WORLD_VERSION} · ${meta.tag} · ${provTag} · #${result.params.seed}`, W - 58, 76);
  sketchLine(c, 56, 102, W - 56, 102, 12, INK.black, 1.8, 1.2);

  // 3. Non-Overlapping Claim Column (Left: max 720px) + Dedicated Rubber Stamp Column (Right: 230px)
  c.font = `900 ${fontSize}px "Source Han Serif SC","Noto Serif SC","Songti SC","STSong","PingFang SC",serif`;
  let cy = 146;
  const hiColor = verdict.stampTone === 'bad' ? 'rgba(250,221,216,0.85)' : verdict.stampTone === 'good' ? 'rgba(215,239,229,0.85)' : INK.yellowAlpha;
  for (const ln of claimLines) {
    const lw = Math.min(claimMaxW, c.measureText(ln).width + 12);
    sketchHighlight(c, 58, cy - fontSize + 2, lw, fontSize + 6, hiColor);
    c.fillStyle = INK.black;
    c.textAlign = 'left';
    c.fillText(ln, 62, cy);
    if (verdict.status === 'counterexample_found' && !verdict.premiseModified) {
      sketchLine(c, 60, cy - fontSize * 0.34, 62 + lw - 10, cy - fontSize * 0.36, cy, INK.red, 3, 1.4);
    }
    cy += lineH;
  }

  // Dedicated Stamp on Right
  const stampColor = verdict.stampTone === 'bad' ? INK.red : verdict.stampTone === 'good' ? INK.green : INK.graphite;
  c.save();
  c.translate(W - 172, 174);
  c.rotate(-0.08);
  sketchRect(c, -108, -32, 216, 64, 88, { fill: 'rgba(250,246,238,0.95)', stroke: stampColor, width: 3.6, wobble: 1.4 });
  c.font = '900 24px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = stampColor;
  c.textAlign = 'center';
  c.fillText(verdict.stampText, 0, 9);
  c.restore();

  // Premise & Predicate Strip directly below claim (+ explicit proxy assumption if confirmed)
  sketchRect(c, 58, stripY, W - 116, stripH, 19, { fill: verdict.premiseModified ? '#FFF2DD' : '#F4F8F5', stroke: verdict.premiseModified ? INK.ochre : INK.graphite, width: 1.5 });
  c.font = '700 17px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = verdict.premiseModified ? INK.ochre : INK.black;
  c.textAlign = 'left';
  c.fillText(truncateText(c, verdict.scopeLabel, W - 144), 74, stripY + 25);
  c.font = '16px Consolas,"PingFang SC",monospace';
  c.fillStyle = INK.graphite;
  c.fillText(truncateText(c, verdict.predicateReadout, W - 144), 74, stripY + 49);
  if (proxyLine) {
    c.font = '700 14px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    c.fillStyle = INK.blue;
    c.fillText(truncateText(c, proxyLine, W - 144), 74, stripY + 72);
  }

  // 4. Snapshot Box
  const snapW = W - 116;
  const captionH = 26;
  const innerSnapH = snapBoxH - captionH - 6;
  const snapTime = Number.isFinite(snapshotTime)
    ? Math.max(0, Math.min(result.end, Math.round(snapshotTime)))
    : result.worldId === 'queue'
    ? Math.min(result.queueResult.worse.length ? (result.witness?.aEnd || 80) : Math.round(result.end * 0.35), result.end)
    : result.end;
  const snapCanvas = makeCanvas(snapW - 8, innerSnapH);
  const offStage = new SketchStage(snapCanvas, { interactive: false });
  offStage.renderToSize(
    result,
    snapTime,
    abComparison?.firstDivergence?.id ?? result.witness?.id ?? null,
    snapW - 8,
    innerSnapH,
    1,
    abComparison
  );

  sketchRect(c, 58, snapY, snapW, snapBoxH, 21, { fill: '#FFFDF8', stroke: INK.black, width: 2.2, wobble: 1.2 });
  c.drawImage(snapCanvas, 62, snapY + 4, snapW - 8, innerSnapH);

  const capY = snapY + 4 + innerSnapH;
  c.fillStyle = '#F4EDE0';
  c.fillRect(61, capY, snapW - 6, captionH);
  sketchLine(c, 61, capY, 61 + snapW - 6, capY, 22, '#CFC5B4', 1.1, 0.5);
  c.font = '13.5px Consolas,"PingFang SC",monospace';
  c.fillStyle = INK.graphite;
  c.textAlign = 'left';
  c.fillText(abComparison ? `实验演化快照 · 方案 1 vs 方案 2 同步对比（${provTag}）` : `实验演化快照 · ${meta.tag}（${provTag}）`, 72, capY + 18);
  c.textAlign = 'right';
  c.fillText(`快照时刻：${snapTime} / ${result.end}${result.unitLabel}`, W - 70, capY + 18);

  // 5. Verdict Insight Headline (Auto-shrink to prevent ellipsis!) & 3 Metrics
  let my = myBase;
  const cardHeadline = verdict.cardInsight || verdict.shortHeadline || verdict.headline;
  let headFontSize = 23;
  c.font = `900 ${headFontSize}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
  while (headFontSize > 16 && c.measureText(cardHeadline).width > W - 116) {
    headFontSize -= 1.5;
    c.font = `900 ${headFontSize}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
  }
  c.fillStyle = INK.black;
  c.textAlign = 'left';
  // Final safety net: after auto-shrink bottoms out at 16px, still ellipsize instead of overflowing the card edge
  c.fillText(truncateText(c, cardHeadline, W - 116), 58, my);

  my += 18;
  const cardW = (W - 116 - 28) / 3;
  result.metrics.forEach((m, i) => {
    const cx = 58 + i * (cardW + 14);
    sketchRect(c, cx, my, cardW, 108, 40 + i, { fill: '#FFFDF8', stroke: INK.black, width: 1.6 });
    c.font = '16px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    c.fillStyle = INK.graphite;
    c.fillText(truncateText(c, m.label, cardW - 24), cx + 14, my + 28);
    c.font = '900 30px Consolas,monospace';
    c.fillStyle = m.tone === 'bad' ? INK.red : INK.green;
    c.fillText(truncateText(c, m.value, cardW - 24), cx + 14, my + 67);
    c.font = '14px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    c.fillStyle = INK.graphite;
    c.fillText(truncateText(c, m.detail, cardW - 24), cx + 14, my + 93);
  });

  // 6. Witness (Dual-Baseline Clarified!) + Mini 5x5 Multi-Seed Grid side-by-side
  sketchRect(c, 58, botY, 594, botH, 61, { fill: '#FFF9DF', stroke: INK.black, width: 1.8 });
  c.font = '700 17px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.red;
  c.textAlign = 'left';
  c.fillText(truncateText(c, `关键个体：${result.witness.name}（${result.witness.badge}）`, 558), 76, botY + 32);

  let witnessParagraph = result.witness.story;
  if (abComparison?.firstDivergence) {
    witnessParagraph = result.worldId === 'queue'
      ? `【方案1 vs 方案2】${abComparison.firstDivergence.why} 【相对先到先服务(FIFO)】现规则下 ${result.witness.name} ${result.witness.badge}（注意两项参照不同）。`
      : `【两方案对照】${abComparison.firstDivergence.why} 【终局变化】${abComparison.contrastSummary || result.witness.story}`;
  }
  c.font = '15.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.black;
  const wLines = wrapText(c, witnessParagraph, 558);
  wLines.slice(0, 6).forEach((ln, idx) => {
    const outLn = idx === 5 && wLines.length > 6 ? ln.slice(0, -1) + '…' : ln;
    c.fillText(outLn, 76, botY + 62 + idx * 25);
  });

  const pmX = 672, pmW = W - 58 - pmX;
  sketchRect(c, pmX, botY, pmW, botH, 62, { fill: '#FFFDF8', stroke: INK.black, width: 1.8 });
  c.font = '700 15.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.black;
  c.fillText(phase.allPremiseModified ? `5×5 新规则网格（每格${phase.seedTotal}种子）` : `5×5 网格（每格${phase.seedTotal}种子）`, pmX + 16, botY + 27);
  c.font = '12.5px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = phase.anyPremiseModified ? INK.ochre : INK.graphite;
  c.fillText(truncateText(c, `${phase.shortTally}${phase.anyPremiseModified && !phase.allPremiseModified ? ' (*改前提)' : ''}`, pmW - 24), pmX + 16, botY + 46);

  const cellS = 25;
  const gridOx = pmX + 24, gridOy = botY + 56;
  phase.cells.forEach(cell => {
    const gx = gridOx + cell.col * (cellS + 6);
    const gy = gridOy + cell.row * (cellS + 4);
    const fill = cell.stability === 'stable_fail' ? INK.redSoft : cell.stability === 'stable_pass' ? INK.greenSoft : INK.ochreSoft;
    const stroke = cell.stability === 'stable_fail' ? INK.red : cell.stability === 'stable_pass' ? INK.green : INK.ochre;
    sketchRect(c, gx, gy, cellS, cellS, cell.row * 5 + cell.col + 90, { fill, stroke, width: 1.3 });
    c.font = '700 13.5px sans-serif';
    c.fillStyle = stroke;
    c.textAlign = 'center';
    c.fillText(cell.stability === 'stable_fail' ? '×' : cell.stability === 'stable_pass' ? '✓' : '~', gx + cellS / 2, gy + 17);
  });
  c.textAlign = 'left';
  c.font = '12px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.graphite;
  c.fillText(truncateText(c, `横:${phase.xAxis.label}  纵:${phase.yAxis.label}`, pmW - 24), pmX + 14, botY + botH - 12);

  // 7. Complete Lossless Reproducible Metadata Footer (Dynamic height, ZERO truncation of IF3!)
  sketchRect(c, 58, footY, W - 116, footH, 71, { fill: '#F4EDE0', stroke: INK.graphite, width: 1.2 });
  const paramStr = meta.controls.map(ctrl => `${ctrl.label}=${result.params[ctrl.key]}${ctrl.unit.trim()}`).join(' · ') + ` · 种子=${result.params.seed}`;
  const abDiffs = abComparison
    ? meta.controls
        .filter(ctrl => abComparison.worldA.params[ctrl.key] !== result.params[ctrl.key])
        .map(ctrl => `${ctrl.label}=${abComparison.worldA.params[ctrl.key]}${ctrl.unit.trim()}`)
        .join(' · ')
    : '';
  const abSuffix = abDiffs ? ` ｜ 方案1原值：${abDiffs}` : '';
  const fullParamLine = `完整参数：${paramStr}${abSuffix}`;
  const wagerText = wagerChoice === 'believe' ? '预测：我信' : wagerChoice === 'doubt' ? '预测：不信' : '模式：直接推演';
  const isLocal = !shareUrl || /^https?:\/\/(127\.0\.0\.1|localhost)|^file:/i.test(shareUrl);

  let pFont = 13.5;
  c.font = `${pFont}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
  while (pFont > 11 && c.measureText(fullParamLine).width > W - 144) {
    pFont -= 0.5;
    c.font = `${pFont}px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif`;
  }
  c.fillStyle = INK.black;
  c.fillText(fullParamLine, 72, footY + 24);

  c.font = '700 13px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.graphite;
  c.fillText(`完整 IF3 复现码（共 ${codeLines.length} 行，逐行拼接可无损导回全部命题与 A/B 参数）：`, 72, footY + 46);

  c.font = '13px Consolas,"PingFang SC",monospace';
  c.fillStyle = INK.blue;
  codeLines.forEach((ln, idx) => {
    c.fillText(ln, 72, footY + 66 + idx * lineStep);
  });

  const infoY = footY + 66 + codeLines.length * lineStep + 6;
  c.font = '13px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
  c.fillStyle = INK.graphite;
  if (isLocal) {
    c.fillText(`${wagerText} · 本机地址(127.0.0.1)仅本机可访问，跨设备可在页面点「导入复现码」粘贴上方完整 IF3 码`, 72, infoY);
  } else {
    c.fillText(truncateText(c, `${wagerText} ｜ 在线复现：${shareUrl}`, W - 144), 72, infoY);
  }
  c.fillText('边界声明：有限简化模拟与 5 种子抽样，仅用于前提推演与机制对照，不直接构成现实因果实证', 72, infoY + 20);

  const dataUrl = off.toDataURL ? off.toDataURL('image/png') : '';
  if (triggerDownload && typeof document !== 'undefined' && dataUrl) {
    const link = document.createElement('a');
    link.download = `如果实验室-${meta.tag}-种子${result.params.seed}.png`;
    link.href = dataUrl;
    link.click();
  }
  return dataUrl;
}

function wrapText(c, text, maxW) {
  const lines = [];
  let cur = '';
  for (const ch of text) {
    if (c.measureText(cur + ch).width > maxW && cur) {
      lines.push(cur);
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function truncateText(c, text, maxW) {
  if (c.measureText(text).width <= maxW) return text;
  let out = text;
  while (out.length > 1 && c.measureText(out + '…').width > maxW) out = out.slice(0, -1);
  return out + '…';
}
