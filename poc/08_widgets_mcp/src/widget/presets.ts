/** Demo widget set "Ski HUD" – one definition for 16:9 and 9:16 (portrait overrides where needed). */
import { WidgetSet, type WidgetInput } from './schema.ts';

export const SPEED_BAR_SCRIPT = `
function draw(ctx, data, t, size) {
  const s = data.speed;
  const v = s && s.value != null ? s.value * 3.6 : 0;
  const f = Math.min(1, v / 100);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(0, 0, size.w, size.h);
  const n = 20, sh = size.h / n;
  for (let i = 0; i < n; i++) {
    const on = i < f * n;
    ctx.fillStyle = on ? (i > 15 ? '#ff3b3b' : i > 10 ? '#ffd23f' : '#7dff8a') : 'rgba(255,255,255,0.15)';
    ctx.fillRect(2, size.h - (i + 1) * sh + 1, size.w - 4, sh - 2);
  }
  if (!s || s.quality === 'missing') { ctx.strokeStyle = '#9a9a9a'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, size.w - 2, size.h - 2); }
}`;

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="#e63c2e"/><path d="M20 70 L45 30 L58 50 L66 40 L82 70 Z" fill="#fff"/></svg>`;

const fadeIn = [{ property: 'opacity' as const, keyframes: [{ t: 0, v: 0, ease: 'linear' as const }, { t: 0.8, v: 1, ease: 'ease-out' as const }] }];

export const SKI_HUD: { schemaVersion: 1; name: string; widgets: WidgetInput[] } = {
  schemaVersion: 1,
  name: 'Ski HUD',
  widgets: [
    { schemaVersion: 1, id: 'gauge', name: 'Speed', type: 'speed_gauge', binding: { stream: 'speed', unit: 'km/h', smoothingS: 0.5 },
      props: { min: 0, max: 100, majorTicks: 10, minorTicks: 1 }, layout: { anchor: 'bottom-left', x: 0, y: 1, size: 0.34 },
      animations: [{ property: 'scale', keyframes: [{ t: 0, v: 0.6, ease: 'linear' }, { t: 0.6, v: 1, ease: 'back-out' }] }, ...fadeIn] },
    { schemaVersion: 1, id: 'hr', name: 'Heart rate', type: 'heart_rate', binding: { stream: 'heart_rate', unit: 'bpm' },
      layout: { anchor: 'top-right', x: 1, y: 0, size: 0.11, aspect: 2.4 }, animations: fadeIn },
    { schemaVersion: 1, id: 'map', name: 'Track', type: 'minimap', layout: { anchor: 'top-left', x: 0, y: 0, size: 0.28 } },
    { schemaVersion: 1, id: 'alt', name: 'Altitude', type: 'altitude_graph', binding: { stream: 'altitude', unit: 'm' }, props: { windowS: 60, label: 'ALT' },
      layout: { anchor: 'bottom-right', x: 1, y: 1, size: 0.2, aspect: 2.6, portrait: { anchor: 'bottom', x: 0.5, y: 0.78 } } },
    { schemaVersion: 1, id: 'g', name: 'G-Force', type: 'gforce', binding: { stream: 'gforce', smoothingS: 0.3 }, layout: { anchor: 'right', x: 1, y: 0.5, size: 0.22 } },
    { schemaVersion: 1, id: 'title', name: 'Title', type: 'text', props: { text: 'Saalbach – Run 1' },
      layout: { anchor: 'top', x: 0.5, y: 0, size: 0.06, aspect: 8, portrait: { y: 0.2 } },
      animations: [...fadeIn, { property: 'offsetY', keyframes: [{ t: 0, v: -0.05, ease: 'linear' }, { t: 0.8, v: 0, ease: 'ease-out' }] }] },
    { schemaVersion: 1, id: 'progress', name: 'Run progress', type: 'progress', props: { mode: 'time', durationS: 60 },
      layout: { anchor: 'bottom', x: 0.5, y: 1, size: 0.025, aspect: 20, portrait: { y: 0.6 } } },
    { schemaVersion: 1, id: 'logo', name: 'Logo', type: 'image', props: { svg: LOGO_SVG }, layout: { anchor: 'top-right', x: 1, y: 0.18, size: 0.08 } },
    { schemaVersion: 1, id: 'speedbar', name: 'Speed bar (script)', type: 'script', props: { source: SPEED_BAR_SCRIPT, engine: 'quickjs', streams: ['speed'] },
      layout: { anchor: 'left', x: 0, y: 0.45, size: 0.2, aspect: 0.25 } },
    { schemaVersion: 1, id: 'speed_digital', name: 'Speed (digital)', type: 'digital', binding: { stream: 'speed', unit: 'km/h', decimals: 1 }, props: { label: 'SPEED' },
      layout: { anchor: 'top', x: 0.5, y: 0.1, size: 0.09, aspect: 2.6, portrait: { y: 0.27 } } },
  ],
};

export function skiHud(): WidgetSet { return WidgetSet.parse(SKI_HUD); }
