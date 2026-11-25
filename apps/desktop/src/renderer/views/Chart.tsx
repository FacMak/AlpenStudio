import { useEffect, useRef } from 'react';

export interface Series { values: (number | null)[]; color: string; label: string; dashed?: boolean }

const COLORS = ['#33c3f0', '#ff9f43', '#7c5cff', '#3ddc97', '#ff5d73', '#ffd166'];
export const seriesColor = (i: number) => COLORS[i % COLORS.length]!;

/** Lightweight canvas line chart: x = time grid (ms), shaded intervals, optional cursor. */
export function LineChart({ x, series, shade = [], cursor, height = 200, unit = '', onClick }: {
  x: number[]; series: Series[]; shade?: { a: number; b: number; color: string }[]; cursor?: number | null; height?: number; unit?: string; onClick?: (t: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || x.length < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    const H = height;
    c.width = W * dpr;
    c.height = H * dpr;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
    if (!all.length) { g.fillStyle = '#8b94a5'; g.fillText('keine Daten', 10, 20); return; }
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const pad = { l: 46, r: 10, t: 10, b: 22 };
    const x0 = x[0]!;
    const x1 = x[x.length - 1]!;
    const X = (t: number) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r);
    const Y = (v: number) => H - pad.b - ((v - lo) / (hi - lo)) * (H - pad.t - pad.b);
    for (const s of shade) { g.fillStyle = s.color; g.fillRect(X(s.a), pad.t, Math.max(1, X(s.b) - X(s.a)), H - pad.t - pad.b); }
    g.strokeStyle = '#262c37';
    g.fillStyle = '#8b94a5';
    g.font = '11px Segoe UI';
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4;
      const y = Y(v);
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
      g.fillText(`${v.toFixed(Math.abs(hi - lo) < 10 ? 1 : 0)}${unit}`, 4, y + 4);
    }
    for (let i = 0; i <= 5; i++) {
      const t = x0 + ((x1 - x0) * i) / 5;
      g.fillText(new Date(t).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna' }), X(t) - 22, H - 6);
    }
    series.forEach((s) => {
      g.strokeStyle = s.color;
      g.lineWidth = 1.6;
      g.setLineDash(s.dashed ? [5, 4] : []);
      g.beginPath();
      let pen = false;
      s.values.forEach((v, i) => {
        if (v === null || !Number.isFinite(v) || x[i] === undefined) { pen = false; return; }
        if (!pen) { g.moveTo(X(x[i]!), Y(v)); pen = true; } else g.lineTo(X(x[i]!), Y(v));
      });
      g.stroke();
    });
    g.setLineDash([]);
    if (cursor !== undefined && cursor !== null && cursor >= x0 && cursor <= x1) {
      g.strokeStyle = '#fff';
      g.beginPath(); g.moveTo(X(cursor), pad.t); g.lineTo(X(cursor), H - pad.b); g.stroke();
    }
    let lx = pad.l + 6;
    series.forEach((s) => { g.fillStyle = s.color; g.fillText(`■ ${s.label}`, lx, pad.t + 10); lx += g.measureText(`■ ${s.label}`).width + 14; });
  }, [x, series, shade, cursor, height, unit]);
  return <canvas ref={ref} className="chart" style={{ height, cursor: onClick ? 'crosshair' : 'default' }} onClick={(e) => {
    if (!onClick || x.length < 2) return;
    const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
    const f = (e.clientX - r.left - 46) / (r.width - 56);
    onClick(x[0]! + f * (x[x.length - 1]! - x[0]!));
  }} />;
}
