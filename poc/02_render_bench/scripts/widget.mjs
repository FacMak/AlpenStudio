// Time-based demo widget (speedometer + info card). Pure function of time t (seconds),
// independent of output FPS -> identical look at 30/60/120 fps.
// Works with any Canvas2D-compatible context (@napi-rs/canvas, skia-canvas, browser).

export const WIDGET_W = 760;
export const WIDGET_H = 420;

/** Synthetic telemetry (placeholder for GPMF speed). Smooth, deterministic. */
export function demoTelemetry(t) {
  const speed = 42 + 28 * Math.sin(t * 0.7) + 6 * Math.sin(t * 2.3); // km/h
  const alt = 1840 - t * 3.1;                                       // m
  const g = 1 + 0.6 * Math.sin(t * 3.1);
  return { speed: Math.max(0, speed), alt, g };
}

/**
 * Draw the widget. `scale` lets the same widget scale for 16:9 vs 9:16 or 4K vs 1080p.
 * Origin (0,0) is the widget's top-left corner.
 */
export function drawWidget(ctx, t, { scale = 1, data = demoTelemetry(t) } = {}) {
  const W = WIDGET_W * scale, H = WIDGET_H * scale;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.clearRect(0, 0, WIDGET_W, WIDGET_H);

  // Card background with rounded corners, 55 % alpha (tests semi-transparency)
  ctx.fillStyle = 'rgba(12,16,24,0.55)';
  roundRect(ctx, 0, 0, WIDGET_W, WIDGET_H, 28); ctx.fill();

  // Dial
  const cx = 210, cy = 230, r = 160;
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, vmax = 100;
  ctx.lineWidth = 22; ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();
  const frac = Math.min(1, data.speed / vmax);
  const grad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
  grad.addColorStop(0, '#2ee6a6'); grad.addColorStop(0.6, '#ffd23f'); grad.addColorStop(1, '#ff4d4d');
  ctx.strokeStyle = grad;
  ctx.beginPath(); ctx.arc(cx, cy, r, a0, a0 + (a1 - a0) * frac); ctx.stroke();

  // Ticks
  ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  for (let v = 0; v <= vmax; v += 10) {
    const a = a0 + (a1 - a0) * (v / vmax);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - 40), cy + Math.sin(a) * (r - 40));
    ctx.lineTo(cx + Math.cos(a) * (r - 24), cy + Math.sin(a) * (r - 24));
    ctx.stroke();
  }
  // Needle
  const an = a0 + (a1 - a0) * frac;
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(an) * (r - 30), cy + Math.sin(an) * (r - 30)); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(cx, cy, 12, 0, Math.PI * 2); ctx.fill();

  // Text
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 72px Arial';
  ctx.fillText(data.speed.toFixed(1), cx, cy + 110);
  ctx.font = '28px Arial';
  ctx.fillText('km/h', cx, cy + 145);

  ctx.textAlign = 'left';
  ctx.font = 'bold 32px Arial';
  ctx.fillText('RUN 3 · Zwölfer', 410, 70, WIDGET_W - 430); // maxWidth: never overflow the card
  ctx.font = '30px Arial';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText(`Höhe   ${data.alt.toFixed(0)} m`, 410, 150);
  ctx.fillText(`G      ${data.g.toFixed(2)} g`, 410, 200);
  ctx.fillText(`t      ${t.toFixed(3)} s`, 410, 250);

  // G bar
  ctx.fillStyle = 'rgba(255,255,255,0.15)'; roundRect(ctx, 410, 290, 300, 26, 13); ctx.fill();
  ctx.fillStyle = '#4da3ff'; roundRect(ctx, 410, 290, Math.max(26, 300 * Math.min(1, data.g / 2)), 26, 13); ctx.fill();
  // Marker that data is synthetic (CLAUDE.md §1.1 rule 9: make data provenance visible)
  ctx.font = 'italic 22px Arial'; ctx.fillStyle = 'rgba(255,200,80,0.9)';
  ctx.fillText('SYNTHETISCHE DATEN', 410, 370);
  ctx.restore();
  return { w: W, h: H };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
