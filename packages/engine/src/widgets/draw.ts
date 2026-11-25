/**
 * Widget drawing – pure Canvas-2D code shared by the UI preview (browser canvas) and the final
 * render (@napi-rs/canvas in Node). Time-based only (tSec / tUtcMs), never frame-based.
 */
import { replayOps, type DrawOp } from './displaylist.ts';
import { DEFAULT_STYLE, animValue, convertUnit, defaultUnit, resolveLayout, type WidgetDefinition, type StreamName } from './model.ts';

/** Minimal 2D context surface used (satisfied by CanvasRenderingContext2D and @napi-rs/canvas). */
export type Ctx = {
  save(): void; restore(): void; translate(x: number, y: number): void; rotate(a: number): void; scale(x: number, y: number): void;
  beginPath(): void; closePath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void; fill(): void; stroke(): void; clip(): void;
  fillRect(x: number, y: number, w: number, h: number): void; clearRect(x: number, y: number, w: number, h: number): void;
  fillText(t: string, x: number, y: number, maxW?: number): void; measureText(t: string): { width: number };
  setLineDash(d: number[]): void;
  fillStyle: unknown; strokeStyle: unknown; lineWidth: number; font: string; textAlign: string; textBaseline: string;
  globalAlpha: number; lineCap: string; lineJoin: string; shadowColor: string; shadowBlur: number;
  drawImage?(img: unknown, x: number, y: number, w: number, h: number): void;
};

export interface Sample { v: number; q: number }

export interface WidgetData {
  /** absolute time (UTC ms) for this frame after sync */
  tUtcMs: number;
  /** seconds since start of the clip/sequence (for animations) */
  tSec: number;
  /** value in BASE units (m/s, m, bpm, g …) with smoothing window in seconds */
  value(stream: StreamName, smoothingS?: number): Sample | null;
  /** series for graphs: times relative to tUtcMs */
  series(stream: StreamName, fromMs: number, toMs: number, n: number): (number | null)[];
  /** track points (lat/lon) and the index nearest to tUtcMs */
  track(): { pts: { lat: number; lon: number }[]; index: number } | null;
  tz?: string;
  images?: Record<string, unknown>;
  /** prepared sandboxes for script widgets (see widgets/sandbox.ts ScriptHost) */
  scripts?: { get(code: string): { frame(data: unknown, tS: number, w: number, h: number): DrawOp[] } | Error | undefined };
}

const Q_INTERP = 1;
const Q_FALLBACK = 3;
const Q_INVALID = 4;

function rgba(c: string, alphaMul = 1): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(c);
  if (!m) return c;
  const a = (m[4] ? parseInt(m[4], 16) / 255 : 1) * alphaMul;
  return `rgba(${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)},${a.toFixed(3)})`;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** Set a font that fits `text` into maxW (shrinks size instead of squashing glyphs). */
function fitFont(ctx: Ctx, text: string, weight: number | string, px: number, family: string, maxW: number): void {
  ctx.font = `${weight} ${Math.round(px)}px ${family}`;
  const w = ctx.measureText(text).width;
  if (w > maxW && w > 0) ctx.font = `${weight} ${Math.max(6, Math.floor((px * maxW) / w))}px ${family}`;
}

function fmt(v: number, decimals: number): string {
  return v.toFixed(decimals).replace('.', ',');
}

/** Quality marker: interpolated → '≈', fallback → source badge, invalid/missing → '—'. */
function qualityTag(q: number): string {
  return q === Q_FALLBACK ? '⇄' : q >= Q_INTERP && q < Q_INVALID ? '≈' : '';
}

export function drawWidget(ctx: Ctx, def: WidgetDefinition, W: number, H: number, data: WidgetData): void {
  const st = { ...DEFAULT_STYLE, ...(def.style ?? {}) };
  const r0 = resolveLayout(def, W, H);
  const t = data.tSec;
  const op = animValue(def, 'opacity', t, st.opacity);
  if (op <= 0.001) return;
  const dx = animValue(def, 'x', t, 0) * W;
  const dy = animValue(def, 'y', t, 0) * H;
  const sc = animValue(def, 'scale', t, 1);
  const rot = animValue(def, 'rotation', t, 0);
  ctx.save();
  ctx.globalAlpha = op;
  const cx = r0.x + r0.w / 2 + dx;
  const cy = r0.y + r0.h / 2 + dy;
  ctx.translate(cx, cy);
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  if (sc !== 1) ctx.scale(sc, sc);
  ctx.translate(-r0.w / 2, -r0.h / 2);
  const r = { x: 0, y: 0, w: r0.w, h: r0.h };
  if (st.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = Math.max(2, r.h * 0.04); }
  switch (def.type) {
    case 'speedometer': drawGauge(ctx, def, r, data, st); break;
    case 'digital': drawDigital(ctx, def, r, data, st); break;
    case 'bar': drawBar(ctx, def, r, data, st); break;
    case 'graph': case 'elevation': drawGraph(ctx, def, r, data, st); break;
    case 'minimap': drawMinimap(ctx, def, r, data, st); break;
    case 'gforce': drawGforce(ctx, def, r, data, st); break;
    case 'clock': drawClock(ctx, def, r, data, st); break;
    case 'text': drawText(ctx, def, r, st); break;
    case 'image': {
      const img = def.image && data.images?.[def.image.relPath];
      if (img && ctx.drawImage) ctx.drawImage(img, 0, 0, r.w, r.h);
      break;
    }
    case 'script': drawScript(ctx, def, r, data, st); break;
  }
  ctx.restore();
}

type St = typeof DEFAULT_STYLE & NonNullable<WidgetDefinition['style']>;
type R = { x: number; y: number; w: number; h: number };

function panel(ctx: Ctx, r: R, st: St, dashed = false): void {
  roundRect(ctx, r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * st.radius);
  ctx.fillStyle = rgba(st.background);
  ctx.fill();
  ctx.shadowBlur = 0;
  if (dashed) {
    ctx.setLineDash([Math.max(3, r.h * 0.05), Math.max(3, r.h * 0.05)]);
    ctx.strokeStyle = rgba('#FFC857');
    ctx.lineWidth = Math.max(1, r.h * 0.02);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function valueOf(def: WidgetDefinition, data: WidgetData): { s: Sample | null; unit: string; dec: number } {
  const b = def.binding!;
  const unit = b.unit ?? defaultUnit(b.stream);
  const raw = data.value(b.stream, b.smoothingS ?? 0);
  return { s: raw ? { v: convertUnit(raw.v, unit), q: raw.q } : null, unit, dec: b.decimals ?? 0 };
}

function drawDigital(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const { s, unit, dec } = valueOf(def, data);
  const uncertain = !s || s.q >= Q_INTERP;
  panel(ctx, r, st, st.showQuality && uncertain);
  const pad = r.h * 0.12;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (st.label) {
    ctx.fillStyle = rgba(st.accent);
    fitFont(ctx, st.label, st.fontWeight, r.h * 0.28, st.font, r.w * 0.28);
    ctx.fillText(st.label, r.x + pad, r.y + r.h * 0.5);
  }
  const txt = s ? `${st.showQuality ? qualityTag(s.q) : ''}${fmt(s.v, dec)}` : '—';
  ctx.textAlign = 'right';
  const unitW = st.showUnit && unit ? r.w * 0.2 : 0;
  const labelW = st.label ? r.w * 0.3 : 0;
  ctx.fillStyle = rgba(st.color, s ? 1 : 0.6);
  const avail = r.w - 2 * pad - unitW - labelW;
  fitFont(ctx, txt, st.fontWeight, r.h * 0.62, st.font, avail);
  ctx.fillText(txt, r.x + r.w - pad - unitW, r.y + r.h * 0.54);
  if (unitW) {
    ctx.textAlign = 'left';
    fitFont(ctx, unit, 600, r.h * 0.26, st.font, unitW);
    ctx.fillStyle = rgba(st.color, 0.75);
    ctx.fillText(unit, r.x + r.w - unitW - pad * 0.5, r.y + r.h * 0.6);
  }
}

function drawGauge(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const { s, unit, dec } = valueOf(def, data);
  const b = def.binding!;
  const min = b.min ?? 0;
  const max = b.max ?? (b.stream === 'speed' ? 100 : 200);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R0 = Math.min(r.w, r.h) / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, R0, 0, Math.PI * 2);
  ctx.fillStyle = rgba(st.background);
  ctx.fill();
  ctx.shadowBlur = 0;
  const a0 = Math.PI * 0.75;
  const a1 = Math.PI * 2.25;
  const lw = R0 * 0.12;
  ctx.lineCap = 'round';
  ctx.lineWidth = lw;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.arc(cx, cy, R0 - lw, a0, a1);
  ctx.stroke();
  const f = s ? Math.max(0, Math.min(1, (s.v - min) / (max - min))) : 0;
  if (s) {
    if (st.showQuality && s.q >= Q_INTERP) ctx.setLineDash([lw * 0.6, lw * 0.5]);
    ctx.strokeStyle = rgba(st.accent);
    ctx.beginPath();
    ctx.arc(cx, cy, R0 - lw, a0, a0 + (a1 - a0) * f);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // ticks
  ctx.lineWidth = Math.max(1, R0 * 0.015);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i <= 10; i++) {
    const a = a0 + ((a1 - a0) * i) / 10;
    const r1 = R0 - lw * 1.9;
    const r2 = r1 - (i % 5 === 0 ? R0 * 0.1 : R0 * 0.05);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rgba(st.color, s ? 1 : 0.6);
  ctx.font = `${st.fontWeight} ${Math.round(R0 * 0.55)}px ${st.font}`;
  ctx.fillText(s ? `${st.showQuality ? qualityTag(s.q) : ''}${fmt(s.v, dec)}` : '—', cx, cy + R0 * 0.02);
  ctx.font = `600 ${Math.round(R0 * 0.17)}px ${st.font}`;
  ctx.fillStyle = rgba(st.color, 0.75);
  if (st.showUnit) ctx.fillText(unit, cx, cy + R0 * 0.42);
  if (st.label) {
    ctx.fillStyle = rgba(st.accent);
    ctx.fillText(st.label, cx, cy - R0 * 0.42);
  }
}

function drawBar(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const { s, unit, dec } = valueOf(def, data);
  const b = def.binding!;
  panel(ctx, r, st, st.showQuality && (!s || s.q >= Q_INTERP));
  const pad = r.h * 0.18;
  const f = s ? Math.max(0, Math.min(1, (s.v - (b.min ?? 0)) / ((b.max ?? 100) - (b.min ?? 0)))) : 0;
  roundRect(ctx, r.x + pad, r.y + r.h * 0.58, (r.w - 2 * pad) * f, r.h * 0.22, r.h * 0.1);
  ctx.fillStyle = rgba(st.accent);
  ctx.fill();
  ctx.font = `${st.fontWeight} ${Math.round(r.h * 0.34)}px ${st.font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rgba(st.color);
  ctx.fillText(`${st.label ? st.label + ' ' : ''}${s ? fmt(s.v, dec) : '—'} ${st.showUnit ? unit : ''}`, r.x + pad, r.y + r.h * 0.32, r.w - 2 * pad);
}

function drawGraph(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const b = def.binding!;
  panel(ctx, r, st);
  const win = (b.windowS ?? 120) * 1000;
  const N = Math.max(16, Math.min(400, Math.round(r.w / 3)));
  const ser = data.series(b.stream, data.tUtcMs - win * 0.8, data.tUtcMs + win * 0.2, N).map((v) => (v === null ? null : convertUnit(v, b.unit ?? defaultUnit(b.stream))));
  const vals = ser.filter((v): v is number => v !== null);
  if (vals.length < 2) return;
  const lo = b.min ?? Math.min(...vals);
  const hi = b.max ?? Math.max(...vals);
  const span = hi - lo || 1;
  const pad = r.h * 0.12;
  const X = (i: number) => r.x + pad + ((r.w - 2 * pad) * i) / (N - 1);
  const Y = (v: number) => r.y + r.h - pad - ((r.h - 2 * pad) * (v - lo)) / span;
  ctx.beginPath();
  let started = false;
  let firstI = 0;
  let lastI = 0;
  ser.forEach((v, i) => {
    if (v === null) return;
    if (!started) { ctx.moveTo(X(i), Y(v)); started = true; firstI = i; } else ctx.lineTo(X(i), Y(v));
    lastI = i;
  });
  ctx.lineTo(X(lastI), r.y + r.h - pad);
  ctx.lineTo(X(firstI), r.y + r.h - pad);
  ctx.closePath();
  ctx.fillStyle = rgba(st.accent, 0.25);
  ctx.fill();
  ctx.beginPath();
  started = false;
  ser.forEach((v, i) => {
    if (v === null) { started = false; return; }
    if (!started) { ctx.moveTo(X(i), Y(v)); started = true; } else ctx.lineTo(X(i), Y(v));
  });
  ctx.strokeStyle = rgba(st.accent);
  ctx.lineWidth = Math.max(1.5, r.h * 0.03);
  ctx.lineJoin = 'round';
  ctx.stroke();
  // now marker at 80 %
  const nowI = Math.round((N - 1) * 0.8);
  const nv = ser[nowI];
  if (nv !== null && nv !== undefined) {
    ctx.beginPath();
    ctx.arc(X(nowI), Y(nv), Math.max(3, r.h * 0.05), 0, Math.PI * 2);
    ctx.fillStyle = rgba(st.color);
    ctx.fill();
    ctx.font = `${st.fontWeight} ${Math.round(r.h * 0.2)}px ${st.font}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`${fmt(nv, b.decimals ?? 0)} ${st.showUnit ? b.unit ?? defaultUnit(b.stream) : ''}`, r.x + r.w - pad, r.y + pad * 0.6);
  }
}

function drawMinimap(ctx: Ctx, _def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const tr = data.track();
  ctx.beginPath();
  ctx.arc(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 2, 0, Math.PI * 2);
  ctx.fillStyle = rgba(st.background);
  ctx.fill();
  ctx.shadowBlur = 0;
  if (!tr || tr.pts.length < 2) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 2 - 2, 0, Math.PI * 2);
  ctx.clip();
  let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
  for (const p of tr.pts) { la0 = Math.min(la0, p.lat); la1 = Math.max(la1, p.lat); lo0 = Math.min(lo0, p.lon); lo1 = Math.max(lo1, p.lon); }
  const kx = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  const spanX = (lo1 - lo0) * kx || 1e-6;
  const spanY = la1 - la0 || 1e-6;
  const s = (Math.min(r.w, r.h) * 0.78) / Math.max(spanX, spanY);
  const ox = r.x + r.w / 2 - (((lo0 + lo1) / 2) * kx) * s;
  const oy = r.y + r.h / 2 + ((la0 + la1) / 2) * s;
  const P = (p: { lat: number; lon: number }) => [ox + p.lon * kx * s, oy - p.lat * s] as const;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.5, r.w * 0.012);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  tr.pts.forEach((p, i) => { const [x, y] = P(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = rgba(st.accent);
  ctx.lineWidth = Math.max(2, r.w * 0.02);
  ctx.beginPath();
  for (let i = 0; i <= tr.index && i < tr.pts.length; i++) { const [x, y] = P(tr.pts[i]!); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  ctx.stroke();
  const cur = tr.pts[Math.min(tr.index, tr.pts.length - 1)]!;
  const [x, y] = P(cur);
  ctx.beginPath();
  ctx.arc(x, y, Math.max(3, r.w * 0.035), 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
}

function drawGforce(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const { s, dec } = valueOf(def, data);
  const max = def.binding?.max ?? 3;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R0 = Math.min(r.w, r.h) / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, R0, 0, Math.PI * 2);
  ctx.fillStyle = rgba(st.background);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1;
  for (const k of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.arc(cx, cy, R0 * k, 0, Math.PI * 2); ctx.stroke(); }
  const f = s ? Math.min(1, s.v / max) : 0;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(3, R0 * 0.08) + R0 * 0.7 * f * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = rgba(st.accent);
  ctx.fill();
  ctx.font = `${st.fontWeight} ${Math.round(R0 * 0.34)}px ${st.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rgba(st.color);
  ctx.fillText(s ? `${fmt(s.v, dec)} g` : '—', cx, cy + R0 * 0.55);
}

function drawClock(ctx: Ctx, _def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  panel(ctx, r, st);
  const d = new Date(data.tUtcMs);
  const txt = new Intl.DateTimeFormat('de-AT', { timeZone: data.tz ?? 'Europe/Vienna', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
  fitFont(ctx, txt, st.fontWeight, r.h * 0.6, st.font, r.w * 0.9);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rgba(st.color);
  ctx.fillText(txt, r.x + r.w / 2, r.y + r.h * 0.54);
}

function drawText(ctx: Ctx, def: WidgetDefinition, r: R, st: St): void {
  ctx.shadowBlur = 0;
  ctx.font = `${st.fontWeight} ${Math.round(r.h * 0.7)}px ${st.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = rgba(st.color);
  ctx.fillText(def.text ?? st.label ?? '', r.x + r.w / 2, r.y + r.h / 2, r.w);
}

const SCRIPT_STREAMS: StreamName[] = ['speed', 'altitude', 'heart_rate', 'gforce', 'vertical_speed', 'distance', 'temperature', 'cadence', 'slope'];

function drawScript(ctx: Ctx, def: WidgetDefinition, r: R, data: WidgetData, st: St): void {
  const code = def.script?.code ?? '';
  const box = data.scripts?.get(code);
  let err: string | null = null;
  if (!box) err = 'Sandbox nicht vorbereitet';
  else if (box instanceof Error) err = box.message;
  else {
    const snap: Record<string, unknown> = { time: data.tUtcMs };
    for (const s of SCRIPT_STREAMS) snap[s] = data.value(s, def.binding?.smoothingS ?? 0);
    try {
      const ops = box.frame(snap, data.tSec, Math.round(r.w), Math.round(r.h));
      ctx.shadowBlur = 0;
      replayOps(ctx, ops);
      return;
    } catch (e) { err = (e as Error).message; }
  }
  // visible error state instead of silently missing output (rule 9)
  ctx.shadowBlur = 0;
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = '#FF5D73';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.rect(r.x + 1, r.y + 1, r.w - 2, r.h - 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#FF5D73';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  fitFont(ctx, `Skript-Fehler: ${err}`, 600, Math.max(10, r.h * 0.18), st.font, r.w - 8);
  ctx.fillText(`Skript-Fehler: ${err}`, r.x + 4, r.y + 4);
}

export function drawWidgetSet(ctx: Ctx, defs: WidgetDefinition[], W: number, H: number, data: WidgetData): void {
  for (const d of defs) drawWidget(ctx, d, W, H, data);
}
