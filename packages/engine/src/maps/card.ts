/**
 * Run info card + attribution footer, drawn with Canvas 2D on top of the map frame.
 * Kept outside MapLibre (no glyph/sprite dependency) and resolution-independent (scale by height).
 * Data quality is explicit: synthetic / modelled values are labelled.
 */

export interface CardData {
  pisteName: string;
  difficulty: string;
  difficultyColor: string;
  speedKmh: number;
  maxSpeedKmh: number;
  altitudeM: number;
  distanceKm: number;
  dropM: number;
  elapsedS: number;
  clockLocal: string;
  dataBadge?: string; // e.g. 'SYNTHETISCH'
  weather?: { text: string; badge: 'modelliert' | 'gemessen' };
  attribution: string[];
  dark: boolean;
  drawFooter: boolean;
}

type Ctx = any; // CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function drawRunCard(ctx: Ctx, width: number, height: number, d: CardData): void {
  const u = height / 1080; // layout unit
  const x = 48 * u, w = 470 * u, h = 250 * u, y = height - h - 56 * u;
  ctx.save();
  ctx.fillStyle = d.dark ? 'rgba(12,16,24,0.78)' : 'rgba(255,255,255,0.86)';
  roundRect(ctx, x, y, w, h, 18 * u);
  ctx.fill();
  const fg = d.dark ? '#f2f5f8' : '#141a22';
  const sub = d.dark ? '#9fb0c4' : '#56606c';
  ctx.fillStyle = d.difficultyColor;
  ctx.beginPath();
  ctx.arc(x + 30 * u, y + 38 * u, 10 * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.font = `600 ${28 * u}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText(d.pisteName.slice(0, 26), x + 50 * u, y + 38 * u);
  if (d.dataBadge) {
    ctx.font = `700 ${14 * u}px "Segoe UI", system-ui, sans-serif`;
    const bw = ctx.measureText(d.dataBadge).width + 16 * u;
    ctx.fillStyle = '#ff9f1a';
    roundRect(ctx, x + w - bw - 18 * u, y + 26 * u, bw, 24 * u, 6 * u);
    ctx.fill();
    ctx.fillStyle = '#1a1200';
    ctx.fillText(d.dataBadge, x + w - bw - 10 * u, y + 38.5 * u);
  }
  // big speed
  ctx.fillStyle = fg;
  ctx.font = `700 ${76 * u}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'alphabetic';
  const sp = Math.round(d.speedKmh).toString();
  ctx.fillText(sp, x + 26 * u, y + 140 * u);
  const spw = ctx.measureText(sp).width;
  ctx.font = `500 ${24 * u}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = sub;
  ctx.fillText('km/h', x + 34 * u + spw, y + 140 * u);
  // stats grid
  const stats: [string, string][] = [
    ['Höhe', `${Math.round(d.altitudeM)} m`],
    ['Distanz', `${d.distanceKm.toFixed(2)} km`],
    ['Max', `${Math.round(d.maxSpeedKmh)} km/h`],
    ['Hm ↓', `${Math.round(d.dropM)} m`],
    ['Zeit', mmss(d.elapsedS)],
    ['Uhr', d.clockLocal],
  ];
  stats.forEach(([k, v], i) => {
    const cx = x + 240 * u + (i % 2) * 118 * u;
    const cy = y + 86 * u + Math.floor(i / 2) * 44 * u;
    ctx.fillStyle = sub;
    ctx.font = `500 ${14 * u}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(k, cx, cy);
    ctx.fillStyle = fg;
    ctx.font = `600 ${20 * u}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(v, cx, cy + 22 * u);
  });
  if (d.weather) {
    ctx.fillStyle = sub;
    ctx.font = `500 ${16 * u}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(`${d.weather.text}  ·  ${d.weather.badge}`, x + 26 * u, y + h - 24 * u);
  }
  ctx.restore();
  if (d.drawFooter && d.attribution.length) {
    ctx.save();
    ctx.font = `500 ${13 * u}px "Segoe UI", system-ui, sans-serif`;
    const text = d.attribution.join('  |  ');
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = d.dark ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.7)';
    ctx.fillRect(width - tw - 24 * u, height - 26 * u, tw + 24 * u, 26 * u);
    ctx.fillStyle = d.dark ? '#d0d8e2' : '#26303a';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width - tw - 12 * u, height - 13 * u);
    ctx.restore();
  }
}
