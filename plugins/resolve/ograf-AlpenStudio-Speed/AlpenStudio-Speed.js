// AlpenStudio 5 – OGraf (EBU) non-real-time speed widget for DaVinci Resolve 21.1+.
// Deterministic: everything derives from the timestamp + scheduled state. No timers, no network.
const DEFAULTS = {
  label: 'SPEED', unit: 'km/h', speedSeries: '0,8,15,24,33,41,48,53,57,58,56,52,47,44,46,50,55,60,62,61',
  sampleRateHz: 2, offsetS: 0, accentColor: '#00c8ff', scale: 1, posX: 0.04, posY: 0.72, showGauge: true, maxSpeed: 100, sceneId: '',
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

const CSS = `
:host{position:absolute;inset:0;display:block;pointer-events:none;font-family:Arial,Helvetica,sans-serif}
.card{position:absolute;transform-origin:0 0;background:rgba(0,0,0,.55);border-left:8px solid var(--accent);padding:14px 26px 12px 22px;min-width:300px;border-radius:2px}
.lbl{color:rgba(255,255,255,.8);font-size:26px;letter-spacing:2px}
.val{color:var(--accent);font-size:84px;font-weight:700;line-height:1}
.unit{font-size:36px;margin-left:8px}
.gauge{height:10px;background:rgba(255,255,255,.15);margin-top:10px}
.bar{height:100%;background:var(--accent)}
.meta{color:rgba(255,255,255,.45);font-size:14px;margin-top:6px}
.est{color:#ffb300}`;

class AlpenStudioSpeed extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="card"><div class="lbl"></div><div class="val"><span class="num">0</span><span class="unit"></span></div><div class="gauge"><div class="bar"></div></div><div class="meta"></div></div>`;
    const q = (s) => root.querySelector(s);
    this._el = { card: q('.card'), lbl: q('.lbl'), num: q('.num'), unit: q('.unit'), gauge: q('.gauge'), bar: q('.bar'), meta: q('.meta') };
    this._schedule = [];
    this._initial = {};
    this._state = { ...DEFAULTS };
    this._series = [];
  }
  _apply() {
    const s = this._state;
    this._series = String(s.speedSeries).split(/[,\s;]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n));
    this.style.setProperty('--accent', s.accentColor);
    this._el.lbl.textContent = s.label;
    this._el.unit.textContent = s.unit;
    this._el.gauge.style.display = s.showGauge ? 'block' : 'none';
    this._el.card.style.left = `${(s.posX * 100).toFixed(3)}%`;
    this._el.card.style.top = `${(s.posY * 100).toFixed(3)}%`;
  }
  // linear interpolation of the telemetry series; outside range -> null (shown as "--", never invented)
  _speedAt(t) {
    const n = this._series.length; if (!n) return null;
    const x = (t + Number(this._state.offsetS || 0)) * Number(this._state.sampleRateHz || 1);
    if (x < 0 || x > n - 1) return null;
    const i = Math.floor(x), f = x - i;
    return i + 1 < n ? this._series[i] * (1 - f) + this._series[i + 1] * f : this._series[i];
  }
  _setFrame(t, visible) {
    const s = this._state;
    const intro = easeOut(clamp(visible / 0.4, 0, 1));
    this._el.card.style.opacity = String(intro);
    this._el.card.style.transform = `scale(${s.scale}) translateY(${((1 - intro) * 20).toFixed(1)}px)`;
    const v = this._speedAt(t);
    this._el.num.textContent = v === null ? '--' : Math.round(v).toString();
    this._el.bar.style.width = v === null ? '0%' : `${clamp(v / s.maxSpeed, 0, 1) * 100}%`;
    this._el.meta.textContent = (v === null ? 'keine Daten' : '') + (s.sceneId ? ` alpenstudio ${String(s.sceneId).slice(0, 8)}` : '');
    this._el.meta.className = v === null ? 'meta est' : 'meta';
  }
  async load(params) {
    this._initial = params?.data || {};
    this._state = { ...DEFAULTS, ...this._initial };
    this._apply(); this._setFrame(0, 1);
    return { statusCode: 200 };
  }
  async dispose() { this.shadowRoot.innerHTML = ''; return { statusCode: 200 }; }
  async updateAction(params) { this._state = { ...this._state, ...(params?.data || {}) }; this._apply(); return { statusCode: 200 }; }
  async playAction() { return { statusCode: 200 }; }
  async stopAction() { return { statusCode: 200 }; }
  async customAction() { return { statusCode: 200 }; }
  async setActionsSchedule(payload) {
    this._schedule = (payload?.schedule || payload?.actions || []).slice().sort((a, b) => a.timestamp - b.timestamp);
    return { statusCode: 200 };
  }
  async goToTime(payload) {
    const ts = payload?.timestamp ?? 0;
    this._state = { ...DEFAULTS, ...this._initial };
    let play = null, stop = null;
    for (const ev of this._schedule) {
      if (ev.timestamp > ts) break;
      const { type, params } = ev.action || {};
      if (type === 'updateAction') this._state = { ...this._state, ...(params?.data || {}) };
      else if (type === 'playAction') { play = ev.timestamp; stop = null; }
      else if (type === 'stopAction') { stop = ev.timestamp; }
    }
    this._apply();
    const t = ts / 1000;
    if (stop !== null) this._setFrame(t, 0.4 - Math.min((ts - stop) / 1000, 0.3) / 0.3 * 0.4);
    else this._setFrame(t, play !== null ? (ts - play) / 1000 : t);
    return { statusCode: 200 };
  }
}
export default AlpenStudioSpeed;
