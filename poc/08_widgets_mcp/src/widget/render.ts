/**
 * Widget renderer on @napi-rs/canvas (Skia). Pure function of (widgets, telemetry, tS, W, H):
 * no frame counters, no wall clock -> deterministic, FPS-independent.
 * Output for the PoC-2 pipeline: RGBA (straight alpha) via getImageData.
 */
import { createCanvas, loadImage, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import type { WidgetDef, StyleDef } from './schema.ts';
import { resolveLayout, type Rect } from './layout.ts';
import { evalAnimations } from './animation.ts';
import { sampleBinding, sampleStream, formatSample, lowerIndex, type Quality, type Sample, type TelemetryView } from './data.ts';
import { replayOps, type DrawOp } from '../sandbox/displaylist.ts';

type Ctx = SKRSContext2D;

export interface ScriptRunner {
  /** returns a validated display list for the script widget at time tS (box-local coordinates) */
  run(widget: WidgetDef & { type: 'script' }, data: Record<string, Sample>, tS: number, w: number, h: number): DrawOp[];
}

export interface RenderOptions {
  images?: Map<string, Image>;
  scripts?: ScriptRunner;
  /** draw widget boxes (debug) */
  debugBoxes?: boolean;
  background?: string;
}

export interface RenderStats { rects: Record<string, Rect>; qualities: Record<string, Quality> }

export async function prepareImages(widgets: WidgetDef[], readRel?: (rel: string) => Buffer): Promise<Map<string, Image>> {
  const m = new Map<string, Image>();
  for (const w of widgets) {
    if (w.type !== 'image') continue;
    const key = w.id ?? w.name;
    if (w.props.svg) m.set(key, await loadImage(Buffer.from(w.props.svg)));
    else if (w.props.relPath && readRel) m.set(key, await loadImage(readRel(w.props.relPath)));
  }
  return m;
}

export function renderWidgets(ctx: Ctx, widgets: WidgetDef[], view: TelemetryView, tS: number, W: number, H: number, opts: RenderOptions = {}): RenderStats {
  const stats: RenderStats = { rects: {}, qualities: {} };
  const minDim = Math.min(W, H);
  for (const w of widgets) {
    if (w.visibleFromS !== undefined && tS < w.visibleFromS) continue;
    if (w.visibleToS !== undefined && tS > w.visibleToS) continue;
    const r = resolveLayout(w.layout, W, H);
    const key = w.id ?? w.name;
    stats.rects[key] = r;
    const a = evalAnimations(w.animations, tS - (w.visibleFromS ?? 0));
    const alpha = a.opacity * w.style.opacity;
    if (alpha <= 0.001) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(r.x + r.w / 2 + a.offsetX * minDim, r.y + r.h / 2 + a.offsetY * minDim);
    if (a.rotation) ctx.rotate((a.rotation * Math.PI) / 180);
    if (a.scale !== 1) ctx.scale(a.scale, a.scale);
    ctx.translate(-r.w / 2, -r.h / 2);
    if (w.style.shadow > 0) {
      ctx.shadowColor = `rgba(0,0,0,${w.style.shadow})`;
      ctx.shadowBlur = Math.min(r.w, r.h) * 0.03;
    }
    const q = drawWidget(ctx, w, view, tS, r.w, r.h, opts);
    if (q) stats.qualities[key] = q;
    ctx.restore();
    if (opts.debugBoxes) { ctx.strokeStyle = '#00ff00'; ctx.lineWidth = 1; ctx.strokeRect(r.x, r.y, r.w, r.h); }
  }
  return stats;
}

export function renderFrame(widgets: WidgetDef[], view: TelemetryView, tS: number, W: number, H: number, opts: RenderOptions = {}): { canvas: Canvas; stats: RenderStats } {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  if (opts.background) { ctx.fillStyle = opts.background; ctx.fillRect(0, 0, W, H); }
  const stats = renderWidgets(ctx, widgets, view, tS, W, H, opts);
  return { canvas, stats };
}

/** straight-alpha RGBA for FFmpeg rawvideo rgba (PoC 2: getImageData, not canvas.data()) */
export function frameRGBA(canvas: Canvas): Uint8ClampedArray {
  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
}

// ---------------------------------------------------------------- helpers
function font(st: StyleDef, px: number, italic = false): string {
  return `${italic ? 'italic ' : ''}${st.fontWeight} ${Math.max(1, px).toFixed(2)}px ${st.fontFamily}`;
}

function valueColor(st: StyleDef, s: Sample): string {
  if (s.quality === 'fallback') return st.quality.fallbackColor;
  if (s.quality === 'missing') return '#9a9a9a';
  return st.color;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function panel(ctx: Ctx, st: StyleDef, w: number, h: number): void {
  ctx.fillStyle = st.background;
  roundRect(ctx, 0, 0, w, h, Math.min(w, h) * st.cornerRel);
  ctx.fill();
}

/** small badge with the data origin / quality, e.g. "GARMIN" for fallback, "INTERP" for interpolated */
function qualityBadge(ctx: Ctx, st: StyleDef, s: Sample, x: number, y: number, px: number): void {
  if (!st.quality.showBadges || s.quality === 'measured') return;
  const txt = s.quality === 'fallback' ? (s.origin ?? 'fallback').toUpperCase() : s.quality === 'missing' ? 'NO DATA' : s.quality === 'interpolated' ? 'INTERP' : 'EST';
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.font = font(st, px);
  const tw = ctx.measureText(txt).width;
  ctx.fillStyle = s.quality === 'fallback' ? st.quality.fallbackColor : '#606060';
  roundRect(ctx, x, y, tw + px * 0.8, px * 1.4, px * 0.3);
  ctx.fill();
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(txt, x + px * 0.4, y + px * 0.72);
  ctx.restore();
}

const QDASH: Record<Quality, number[]> = { measured: [], fallback: [], interpolated: [6, 5], estimated: [2, 4], missing: [] };

function drawWidget(ctx: Ctx, w: WidgetDef, view: TelemetryView, tS: number, bw: number, bh: number, opts: RenderOptions): Quality | null {
  const st = w.style;
  const m = Math.min(bw, bh);
  switch (w.type) {
    case 'digital':
    case 'heart_rate': {
      panel(ctx, st, bw, bh);
      const s = w.binding ? sampleBinding(view, w.binding, tS) : { value: null, quality: 'missing' as const, unit: '' };
      const label = w.props.label;
      let color = valueColor(st, s);
      if (w.type === 'heart_rate' && s.value !== null && s.quality !== 'fallback') {
        const z = w.props.zones.filter((zz) => s.value! >= zz).length;
        color = ['#ffffff', '#7fd1ff', '#7dff8a', '#ffd23f', '#ff8c2e', '#ff3b3b'][Math.min(z, 5)]!;
      }
      const txt = w.binding ? formatSample(s, w.binding, st.quality) : st.quality.missingText;
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const hasLabel = !!label;
      ctx.font = font(st, bh * (hasLabel ? 0.48 : 0.6), s.quality === 'interpolated' || s.quality === 'estimated');
      const unitTxt = s.unit && s.unit !== 'none' ? s.unit : '';
      ctx.fillText(txt, bw * (w.type === 'heart_rate' ? 0.55 : 0.45), bh * (hasLabel ? 0.58 : 0.52));
      ctx.font = font(st, bh * 0.2);
      ctx.fillStyle = st.color;
      if (unitTxt) { ctx.textAlign = 'right'; ctx.fillText(unitTxt, bw * 0.96, bh * 0.75); }
      if (hasLabel) { ctx.textAlign = 'left'; ctx.fillText(label, bw * 0.05, bh * 0.18); }
      if (w.type === 'heart_rate') drawHeart(ctx, bw * 0.12, bh * 0.55, bh * 0.22, st.accent, tS, s.value);
      qualityBadge(ctx, st, s, bw * 0.62, bh * 0.05, bh * 0.13);
      return s.quality;
    }
    case 'speed_gauge': return drawGauge(ctx, w, view, tS, bw, bh);
    case 'altitude_graph': return drawGraph(ctx, w, view, tS, bw, bh);
    case 'minimap': return drawMinimap(ctx, w, view, tS, bw, bh);
    case 'gforce': return drawGforce(ctx, w, view, tS, bw, bh);
    case 'text': {
      ctx.fillStyle = st.color;
      ctx.font = font(st, bh * 0.6);
      ctx.textBaseline = 'middle';
      ctx.textAlign = w.props.align;
      const x = w.props.align === 'left' ? 0 : w.props.align === 'right' ? bw : bw / 2;
      ctx.fillText(w.props.text, x, bh / 2, bw);
      return null;
    }
    case 'image': {
      const img = opts.images?.get(w.id ?? w.name);
      if (!img) { ctx.strokeStyle = '#ff00ff'; ctx.strokeRect(0, 0, bw, bh); return 'missing'; }
      const k = (w.props.fit === 'contain' ? Math.min : Math.max)(bw / img.width, bh / img.height);
      const iw = img.width * k, ih = img.height * k;
      ctx.drawImage(img, (bw - iw) / 2, (bh - ih) / 2, iw, ih);
      return null;
    }
    case 'progress': {
      panel(ctx, st, bw, bh);
      let f: number;
      let q: Quality = 'measured';
      if (w.props.mode === 'time') f = tS / w.props.durationS;
      else {
        const s = w.binding ? sampleBinding(view, w.binding, tS) : null;
        q = s?.quality ?? 'missing';
        f = s?.value == null ? 0 : (s.value - w.props.min) / (w.props.max - w.props.min);
      }
      f = Math.min(1, Math.max(0, f));
      const pad = m * 0.2;
      ctx.fillStyle = q === 'fallback' ? st.quality.fallbackColor : st.accent;
      roundRect(ctx, pad, pad, (bw - 2 * pad) * f, bh - 2 * pad, (bh - 2 * pad) / 2);
      ctx.fill();
      return q;
    }
    case 'script': {
      if (!opts.scripts) return 'missing';
      const data: Record<string, Sample> = {};
      for (const k of w.props.streams) data[k] = sampleBinding(view, { stream: k, component: 0, smoothingS: 0, decimals: 0, prefix: '', suffix: '', maxGapS: 2 }, tS);
      const ops = opts.scripts.run(w, data, tS, bw, bh);
      replayOps(ctx, ops);
      return null;
    }
  }
}

function drawHeart(ctx: Ctx, cx: number, cy: number, s: number, color: string, tS: number, v: number | null): void {
  // beat pulse driven by time in seconds and the HR value -> FPS-independent
  const bps = (v ?? 60) / 60;
  const ph = (tS * bps) % 1;
  const k = 1 + 0.12 * Math.max(0, Math.sin(ph * Math.PI * 2)) ** 4;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(k * s / 2, k * s / 2);
  ctx.beginPath();
  ctx.moveTo(0, 0.7);
  ctx.bezierCurveTo(-1.4, -0.2, -0.6, -1.2, 0, -0.45);
  ctx.bezierCurveTo(0.6, -1.2, 1.4, -0.2, 0, 0.7);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawGauge(ctx: Ctx, w: WidgetDef & { type: 'speed_gauge' }, view: TelemetryView, tS: number, bw: number, bh: number): Quality {
  const st = w.style, p = w.props;
  const m = Math.min(bw, bh);
  const cx = bw / 2, cy = bh / 2, R = m * 0.46;
  const lw = m * st.strokeRel;
  const a0 = (p.startDeg * Math.PI) / 180, sweep = (p.sweepDeg * Math.PI) / 180;
  ctx.fillStyle = st.background;
  ctx.beginPath(); ctx.arc(cx, cy, R + lw * 0.3, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  // track
  ctx.lineCap = 'round';
  ctx.lineWidth = lw;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath(); ctx.arc(cx, cy, R - lw, a0, a0 + sweep); ctx.stroke();
  // ticks + labels
  const total = p.majorTicks * (p.minorTicks + 1);
  ctx.strokeStyle = st.color;
  ctx.fillStyle = st.color;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = font(st, m * 0.06);
  for (let i = 0; i <= total; i++) {
    const major = i % (p.minorTicks + 1) === 0;
    const a = a0 + (sweep * i) / Math.max(1, total);
    const r1 = R - lw * 1.8, r2 = r1 - (major ? m * 0.07 : m * 0.035);
    ctx.lineWidth = major ? m * 0.012 : m * 0.006;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); ctx.stroke();
    if (major) {
      const val = p.min + ((p.max - p.min) * i) / Math.max(1, total);
      const rl = r2 - m * 0.06;
      ctx.fillText(String(Math.round(val)), cx + Math.cos(a) * rl, cy + Math.sin(a) * rl);
    }
  }
  const s = w.binding ? sampleBinding(view, w.binding, tS) : { value: null, quality: 'missing' as const, unit: '' };
  if (s.value !== null) {
    const f = Math.min(1, Math.max(0, (s.value - p.min) / (p.max - p.min)));
    ctx.lineWidth = lw;
    ctx.strokeStyle = s.quality === 'fallback' ? st.quality.fallbackColor : st.accent;
    ctx.setLineDash(QDASH[s.quality].map((d) => d * lw * 0.25));
    ctx.beginPath(); ctx.arc(cx, cy, R - lw, a0, a0 + sweep * f); ctx.stroke();
    ctx.setLineDash([]);
    if (p.showNeedle) {
      const a = a0 + sweep * f;
      ctx.lineWidth = m * 0.02;
      ctx.strokeStyle = ctx.strokeStyle;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * R * 0.62, cy + Math.sin(a) * R * 0.62); ctx.stroke();
      ctx.beginPath(); ctx.fillStyle = st.color; ctx.arc(cx, cy, m * 0.03, 0, Math.PI * 2); ctx.fill();
    }
  }
  // value sits in the open bottom sector of the dial
  ctx.fillStyle = valueColor(st, s);
  ctx.font = font(st, m * 0.14, s.quality === 'interpolated' || s.quality === 'estimated');
  ctx.fillText(w.binding ? formatSample(s, w.binding, st.quality) : '--', cx, cy + m * 0.3);
  ctx.fillStyle = st.color;
  ctx.font = font(st, m * 0.05);
  ctx.fillText(s.unit || p.label, cx, cy + m * 0.41);
  if (p.label && s.unit) ctx.fillText(p.label, cx, cy - m * 0.12);
  qualityBadge(ctx, st, s, cx - m * 0.09, cy + m * 0.1, m * 0.05);
  return s.quality;
}

const QCOLORS = (st: StyleDef): Record<Quality, string> => ({ measured: st.accent, interpolated: st.accent, estimated: st.accent, fallback: st.quality.fallbackColor, missing: '#808080' });

/** draws a polyline split into runs of equal quality; gaps (missing) break the line */
function qualityPolyline(ctx: Ctx, st: StyleDef, pts: { x: number; y: number; q: Quality }[], lw: number): void {
  const col = QCOLORS(st);
  let i = 0;
  while (i < pts.length) {
    if (pts[i]!.q === 'missing') { i++; continue; }
    const q = pts[i]!.q;
    ctx.beginPath();
    ctx.moveTo(pts[i]!.x, pts[i]!.y);
    let j = i + 1;
    while (j < pts.length && pts[j]!.q === q) { ctx.lineTo(pts[j]!.x, pts[j]!.y); j++; }
    if (j < pts.length && pts[j]!.q !== 'missing') ctx.lineTo(pts[j]!.x, pts[j]!.y);
    ctx.strokeStyle = col[q];
    ctx.lineWidth = lw;
    ctx.setLineDash(QDASH[q].map((d) => d * lw * 0.6));
    ctx.stroke();
    ctx.setLineDash([]);
    i = j;
  }
}

function drawGraph(ctx: Ctx, w: WidgetDef & { type: 'altitude_graph' }, view: TelemetryView, tS: number, bw: number, bh: number): Quality {
  const st = w.style, b = w.binding ?? { stream: 'altitude', component: 0, smoothingS: 0, decimals: 0, prefix: '', suffix: '', maxGapS: 2, unit: undefined };
  panel(ctx, st, bw, bh);
  ctx.shadowBlur = 0;
  const s = view.streams.get(b.stream);
  const cur = sampleBinding(view, b, tS);
  if (!s) return 'missing';
  const half = w.props.windowS / 2;
  const N = Math.max(32, Math.round(bw / 3));
  const pad = Math.min(bw, bh) * 0.1;
  const vals: { t: number; v: number | null; q: Quality }[] = [];
  for (let i = 0; i <= N; i++) {
    const t = tS - half + (2 * half * i) / N;
    const r = sampleStream(s, b.component, view.originMs + t * 1000, b.smoothingS, b.maxGapS);
    vals.push({ t, v: r.value, q: r.quality });
  }
  const finite = vals.filter((v) => v.v !== null).map((v) => v.v!);
  const lo = finite.length ? Math.min(...finite) : 0, hi = finite.length ? Math.max(...finite) : 1;
  const span = Math.max(1e-6, hi - lo);
  const X = (i: number) => pad + ((bw - 2 * pad) * i) / N;
  const Y = (v: number) => bh - pad - ((bh - 2.6 * pad) * (v - lo)) / span;
  if (w.props.fill) {
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    let open = false;
    vals.forEach((p, i) => {
      if (p.v === null) { if (open) { ctx.lineTo(X(i - 1), bh - pad); ctx.closePath(); open = false; } return; }
      if (!open) { ctx.moveTo(X(i), bh - pad); open = true; }
      ctx.lineTo(X(i), Y(p.v));
    });
    if (open) { ctx.lineTo(X(N), bh - pad); ctx.closePath(); }
    ctx.fill();
  }
  qualityPolyline(ctx, st, vals.map((p, i) => ({ x: X(i), y: p.v === null ? 0 : Y(p.v), q: p.v === null ? 'missing' : p.q })), Math.min(bw, bh) * st.strokeRel * 0.5);
  // cursor at "now"
  ctx.strokeStyle = st.color; ctx.lineWidth = Math.max(1, bh * 0.01);
  ctx.beginPath(); ctx.moveTo(bw / 2, pad * 0.6); ctx.lineTo(bw / 2, bh - pad); ctx.stroke();
  ctx.fillStyle = valueColor(st, cur);
  ctx.font = font(st, bh * 0.16, cur.quality === 'interpolated');
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(`${formatSample(cur, b, st.quality)} ${cur.unit}`, pad, pad * 0.5);
  if (w.props.label) { ctx.textAlign = 'right'; ctx.fillStyle = st.color; ctx.font = font(st, bh * 0.1); ctx.fillText(w.props.label, bw - pad, pad * 0.5); }
  qualityBadge(ctx, st, cur, bw * 0.55, pad * 0.5, bh * 0.08);
  return cur.quality;
}

function drawMinimap(ctx: Ctx, w: WidgetDef & { type: 'minimap' }, view: TelemetryView, tS: number, bw: number, bh: number): Quality {
  const st = w.style;
  const pos = view.streams.get('position');
  const m = Math.min(bw, bh);
  ctx.fillStyle = st.background;
  if (w.props.shape === 'round') { ctx.beginPath(); ctx.arc(bw / 2, bh / 2, m / 2, 0, Math.PI * 2); ctx.fill(); ctx.save(); ctx.clip(); }
  else panel(ctx, st, bw, bh);
  ctx.shadowBlur = 0;
  if (!pos || pos.t.length < 2) { if (w.props.shape === 'round') ctx.restore(); return 'missing'; }
  const n = pos.t.length, nc = pos.components.length;
  let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
  for (let i = 0; i < n; i++) { const la = pos.values[i * nc]!, lo = pos.values[i * nc + 1]!; if (pos.quality[i]! >= 4) continue; la0 = Math.min(la0, la); la1 = Math.max(la1, la); lo0 = Math.min(lo0, lo); lo1 = Math.max(lo1, lo); }
  const kx = Math.cos((((la0 + la1) / 2) * Math.PI) / 180);
  const ex = (lo1 - lo0) * kx, ny = la1 - la0;
  const pad = m * 0.14;
  const sc = (m - 2 * pad) / Math.max(ex, ny, 1e-9);
  const ox = bw / 2 - (ex * sc) / 2, oy = bh / 2 + (ny * sc) / 2;
  const P = (la: number, lo: number) => ({ x: ox + (lo - lo0) * kx * sc, y: oy - (la - la0) * sc });
  const step = Math.max(1, Math.floor(n / 1500));
  const qn: Quality[] = ['measured', 'interpolated', 'estimated', 'fallback', 'missing'];
  const tq = view.originMs + tS * 1000;
  const iNow = lowerIndex(pos.t, tq);
  const pts: { x: number; y: number; q: Quality }[] = [];
  for (let i = 0; i < n; i += step) {
    const gap = i > 0 && pos.t[i]! - pos.t[Math.max(0, i - step)]! > 2000 * step;
    const q = gap ? 'missing' : qn[Math.min(4, pos.quality[i]!)]!;
    pts.push({ ...P(pos.values[i * nc]!, pos.values[i * nc + 1]!), q });
  }
  // remaining (faded) then completed (quality-styled)
  ctx.globalAlpha *= 0.35;
  qualityPolyline(ctx, st, pts, m * w.props.trackWidthRel);
  ctx.globalAlpha /= 0.35;
  const done = pts.slice(0, Math.max(0, Math.floor(iNow / step) + 1));
  qualityPolyline(ctx, st, done, m * w.props.trackWidthRel * 1.3);
  const cur = sampleStream(pos, 0, tq, 0, 2), cur2 = sampleStream(pos, 1, tq, 0, 2);
  if (cur.value !== null && cur2.value !== null) {
    const p = P(cur.value, cur2.value);
    ctx.fillStyle = cur.quality === 'fallback' ? st.quality.fallbackColor : st.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, m * 0.035, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = st.accent; ctx.lineWidth = m * 0.012; ctx.stroke();
  }
  if (w.props.shape === 'round') ctx.restore();
  return cur.quality;
}

function drawGforce(ctx: Ctx, w: WidgetDef & { type: 'gforce' }, view: TelemetryView, tS: number, bw: number, bh: number): Quality {
  const st = w.style, p = w.props;
  const m = Math.min(bw, bh), cx = bw / 2, cy = bh / 2, R = m * 0.44;
  ctx.fillStyle = st.background;
  ctx.beginPath(); ctx.arc(cx, cy, R * 1.08, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = m * 0.008;
  for (const k of [0.5, 1]) { ctx.beginPath(); ctx.arc(cx, cy, R * k, 0, Math.PI * 2); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
  const base = { stream: 'gforce', smoothingS: w.binding?.smoothingS ?? 0.3, decimals: 1, prefix: '', suffix: '', maxGapS: 1, unit: undefined };
  const at = (t: number) => ({ x: sampleBinding(view, { ...base, component: 0 }, t), y: sampleBinding(view, { ...base, component: 1 }, t) });
  // trail sampled on a fixed time grid (seconds), not per frame
  const steps = 24;
  for (let i = steps; i >= 0; i--) {
    const t = tS - (p.trailS * i) / steps;
    const g = at(t);
    if (g.x.value === null || g.y.value === null) continue;
    ctx.fillStyle = `rgba(255,255,255,${(0.5 * (steps - i)) / steps})`;
    ctx.beginPath(); ctx.arc(cx + (g.x.value / p.maxG) * R, cy - (g.y.value / p.maxG) * R, m * 0.012, 0, Math.PI * 2); ctx.fill();
  }
  const g = at(tS);
  const mag = sampleBinding(view, { ...base, component: 2 }, tS);
  if (g.x.value !== null && g.y.value !== null) {
    ctx.fillStyle = g.x.quality === 'fallback' ? st.quality.fallbackColor : st.accent;
    ctx.beginPath(); ctx.arc(cx + Math.max(-1, Math.min(1, g.x.value / p.maxG)) * R, cy - Math.max(-1, Math.min(1, g.y.value / p.maxG)) * R, m * 0.04, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = valueColor(st, mag);
  ctx.font = font(st, m * 0.11, mag.quality === 'interpolated');
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(`${formatSample(mag, base, st.quality)} g`, cx, cy + R * 0.72);
  qualityBadge(ctx, st, mag, cx - m * 0.1, cy - R * 0.8, m * 0.06);
  return mag.quality;
}
