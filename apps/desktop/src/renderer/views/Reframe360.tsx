import { useEffect, useRef, useState } from 'react';
import { engine, app, useLoad, useEngineEvent, fmt, mediaUrl, type MediaDto } from '../api.ts';
import { useApp, guard } from '../App.tsx';

interface Key { t: number; yaw: number; pitch: number; roll?: number; hfov: number }
interface TrackPt { t: number; yaw: number; pitch: number; conf: number; state: string }
interface State { mode: 'manual' | 'follow'; keyframes: Key[]; target?: { t: number; yaw: number; pitch: number; sizeDeg: number }; corrections: { t: number; yaw: number; pitch: number }[]; track?: TrackPt[]; smoothing: 'oneEuro' | 'spring'; hfov: number; pitchOffset: number }
const DEF: State = { mode: 'manual', keyframes: [{ t: 0, yaw: 0, pitch: 0, hfov: 90 }], corrections: [], smoothing: 'oneEuro', hfov: 90, pitchOffset: 0 };

const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
function camAt(keys: Key[], t: number): Key {
  const k = [...keys].sort((a, b) => a.t - b.t);
  if (!k.length) return { t, yaw: 0, pitch: 0, hfov: 90 };
  if (t <= k[0]!.t) return k[0]!;
  if (t >= k[k.length - 1]!.t) return k[k.length - 1]!;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i]!, b = k[i + 1]!;
    if (t >= a.t && t <= b.t) { const f0 = (t - a.t) / Math.max(1, b.t - a.t); const f = f0 * f0 * (3 - 2 * f0); return { t, yaw: wrap(a.yaw + wrap(b.yaw - a.yaw) * f), pitch: a.pitch + (b.pitch - a.pitch) * f, hfov: a.hfov + (b.hfov - a.hfov) * f }; }
  }
  return k[0]!;
}
function trackAt(tr: TrackPt[] | undefined, t: number): TrackPt | null {
  if (!tr?.length) return null;
  let j = 0;
  while (j + 1 < tr.length && tr[j + 1]!.t <= t) j++;
  return tr[j]!;
}

const VS = `#version 300 es
in vec2 p; out vec2 v; void main(){ v=p; gl_Position=vec4(p,0.,1.); }`;
// Same convention as engine/x360/sphere.ts: dir = Ry(yaw)·Rx(-pitch)·(x,y,1); u=(yaw+180)/360, v=(90-pitch)/180
const FS = `#version 300 es
precision highp float; in vec2 v; out vec4 o; uniform sampler2D tex; uniform float yaw, pitch, tx, ty;
void main(){
  vec3 d = normalize(vec3(v.x*tx, v.y*ty, 1.0));
  float cp=cos(pitch), sp=sin(pitch);
  d = vec3(d.x, d.y*cp + d.z*sp, -d.y*sp + d.z*cp);
  float cy=cos(yaw), sy=sin(yaw);
  d = vec3(d.x*cy + d.z*sy, d.y, -d.x*sy + d.z*cy);
  float lon = atan(d.x, d.z); float lat = asin(clamp(d.y,-1.,1.));
  o = texture(tex, vec2(lon/6.2831853+0.5, 0.5-lat/3.1415927));
}`;

export function Reframe360() {
  const { projectId, project, toast, go } = useApp();
  const pid = projectId!;
  const { data: media } = useLoad(() => engine.listMedia({ projectId: pid, kind: 'video' }), [pid], ['media-changed', 'projects-changed']);
  const eq = (media ?? []).filter((m) => m.projection === 'equirect_2to1' || (m.width && m.height && m.width === 2 * m.height));
  const [sel, setSel] = useState<string | null>(null);
  const m = eq.find((x) => x.id === sel) ?? eq[0];
  if (!media) return null;
  if (!m) return <div className="empty" style={{ padding: 40 }}>Keine 360°-Clips (2:1 Equirect) im Projekt. Insta360 X6: zuerst in Insta360 Studio als 2:1-Panorama-MP4 exportieren und hier importieren.</div>;
  const saved = ((project?.settings.reframe as Record<string, State> | undefined) ?? {})[m.id];
  return <Editor key={m.id} m={m} eq={eq} onSel={setSel} pid={pid} initial={saved ?? DEF} allReframe={(project?.settings.reframe as Record<string, State>) ?? {}} toast={toast} go={go} />;
}

function Editor({ m, eq, onSel, pid, initial, allReframe, toast, go }: { m: MediaDto; eq: MediaDto[]; onSel: (id: string) => void; pid: string; initial: State; allReframe: Record<string, State>; toast: (s: string, k?: 'ok' | 'err') => void; go: (v: never) => void }) {
  const [st, setSt] = useState<State>(initial);
  const [cam, setCam] = useState({ yaw: initial.keyframes[0]?.yaw ?? 0, pitch: initial.keyframes[0]?.pitch ?? 0, hfov: initial.hfov });
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [pick, setPick] = useState<null | 'target' | 'correct'>(null);
  const [prog, setProg] = useState<number | null>(null);
  const [tMs, setTMs] = useState(0);
  const vid = useRef<HTMLVideoElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const camRef = useRef(cam);
  camRef.current = cam;
  const stRef = useRef(st);
  stRef.current = st;
  const { data: ps } = useLoad(() => app.proxyStatus(m.id), [m.id, prog]);
  useEngineEvent(['x360-progress'], (_c, p) => { const x = p as { assetId: string; progress: number }; if (x.assetId === m.id) setProg(x.progress); });

  // WebGL2 render loop
  useEffect(() => {
    const c = cv.current!;
    const v = vid.current!;
    const gl = c.getContext('webgl2', { preserveDrawingBuffer: false })!;
    const sh = (t: number, s: string) => { const x = gl.createShader(t)!; gl.shaderSource(x, s); gl.compileShader(x); return x; };
    const pr = gl.createProgram()!;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(pr);
    gl.useProgram(pr);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); // seamless across ±180°
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const U = (n: string) => gl.getUniformLocation(pr, n);
    let raf = 0;
    const draw = () => {
      const W = c.clientWidth, H = c.clientHeight;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      gl.viewport(0, 0, W, H);
      if (v.readyState >= 2) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
      const t = v.currentTime * 1000;
      const s = stRef.current;
      let k = camRef.current;
      if (!v.paused || s.mode === 'follow') {
        if (s.mode === 'follow') { const tp = trackAt(s.track, t); if (tp) k = { yaw: tp.yaw, pitch: tp.pitch + s.pitchOffset, hfov: s.hfov }; }
        else { const c2 = camAt(s.keyframes, t); k = { yaw: c2.yaw, pitch: c2.pitch, hfov: c2.hfov }; }
      }
      const tx = Math.tan((k.hfov * Math.PI) / 360);
      gl.uniform1f(U('yaw'), (k.yaw * Math.PI) / 180);
      gl.uniform1f(U('pitch'), (k.pitch * Math.PI) / 180);
      gl.uniform1f(U('tx'), tx);
      gl.uniform1f(U('ty'), tx * (H / W));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      raf = requestAnimationFrame(draw);
    };
    draw();
    const onT = () => setTMs(v.currentTime * 1000);
    v.addEventListener('timeupdate', onT);
    return () => { cancelAnimationFrame(raf); v.removeEventListener('timeupdate', onT); };
  }, [m.id, ps?.exists]);

  // drag to look around; click to pick target/correction
  function screenToYawPitch(e: React.MouseEvent): { yaw: number; pitch: number } {
    const r = cv.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 2 - 1;
    const y = -(((e.clientY - r.top) / r.height) * 2 - 1);
    const tx = Math.tan((cam.hfov * Math.PI) / 360);
    let d = [x * tx, y * tx * (r.height / r.width), 1];
    const p = (cam.pitch * Math.PI) / 180, yw = (cam.yaw * Math.PI) / 180;
    d = [d[0]!, d[1]! * Math.cos(p) + d[2]! * Math.sin(p), -d[1]! * Math.sin(p) + d[2]! * Math.cos(p)];
    d = [d[0]! * Math.cos(yw) + d[2]! * Math.sin(yw), d[1]!, -d[0]! * Math.sin(yw) + d[2]! * Math.cos(yw)];
    const n = Math.hypot(d[0]!, d[1]!, d[2]!);
    return { yaw: wrap((Math.atan2(d[0]!, d[2]!) * 180) / Math.PI), pitch: (Math.asin(d[1]! / n) * 180) / Math.PI };
  }
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  function onDown(e: React.MouseEvent) {
    if (pick) {
      const yp = screenToYawPitch(e);
      const t = (vid.current?.currentTime ?? 0) * 1000;
      if (pick === 'target') setSt((s) => ({ ...s, target: { t, ...yp, sizeDeg: 6 }, corrections: [], track: undefined }));
      else setSt((s) => ({ ...s, corrections: [...s.corrections.filter((c) => Math.abs(c.t - t) > 50), { t, ...yp }].sort((a, b) => a.t - b.t) }));
      toast(pick === 'target' ? 'Ziel gesetzt – jetzt „Tracking starten“' : 'Korrektur-Keyframe gesetzt – Tracking erneut starten');
      setPick(null);
      return;
    }
    drag.current = { x: e.clientX, y: e.clientY, yaw: cam.yaw, pitch: cam.pitch };
  }
  function onMove(e: React.MouseEvent) {
    const d = drag.current;
    if (!d) return;
    const k = cam.hfov / (cv.current?.clientWidth ?? 1000);
    setCam((c) => ({ ...c, yaw: wrap(d.yaw - (e.clientX - d.x) * k), pitch: Math.max(-89, Math.min(89, d.pitch + (e.clientY - d.y) * k)) }));
  }

  async function persist(s = st) {
    await guard(engine.updateProject(pid, { settings: { reframe: { ...allReframe, [m.id]: s } } }), toast, 'Reframing gespeichert (nicht-destruktiv)');
  }
  async function runTrack() {
    if (!st.target) { toast('Zuerst Ziel im Bild wählen', 'err'); return; }
    setProg(0);
    const tr = await guard(app.track360(m.id, st.target, st.corrections), toast);
    setProg(null);
    if (tr) {
      const lost = tr.filter((x) => x.state !== 'track').length;
      const ns = { ...st, track: tr, mode: 'follow' as const };
      setSt(ns);
      await persist(ns);
      toast(`${tr.length} Frames getrackt · ${lost} Frames Verdeckung/Coasting – bei Bedarf Korrektur setzen`);
    }
  }
  async function exportIt(a: '16:9' | '9:16') {
    await persist();
    const j = await guard(engine.queueRender({ projectId: pid, preset: { kind: 'reframe', assetId: m.id, state: st, aspect: a } }), toast, `Reframing ${a} eingereiht`);
    if (j) go('render' as never);
  }
  const tp = trackAt(st.track, tMs);

  return (
    <div className="split" style={{ height: '100%' }}>
      <div className="left col" style={{ gap: 10 }}>
        <div className="row">
          <select value={m.id} onChange={(e) => onSel(e.target.value)}>{eq.map((x) => <option key={x.id} value={x.id}>{x.label ?? x.name}</option>)}</select>
          <div className="pill-toggle"><button className={aspect === '16:9' ? 'on' : ''} onClick={() => setAspect('16:9')}>16:9</button><button className={aspect === '9:16' ? 'on' : ''} onClick={() => setAspect('9:16')}>9:16</button></div>
          <div className="pill-toggle"><button className={st.mode === 'manual' ? 'on' : ''} onClick={() => setSt({ ...st, mode: 'manual' })}>Manuelle Kamera</button><button className={st.mode === 'follow' ? 'on' : ''} disabled={!st.track} onClick={() => setSt({ ...st, mode: 'follow' })}>Ziel folgen</button></div>
          <span className="sp" />
          {!ps?.exists && <button className="btn sm" onClick={() => guard(app.ensureProxy(m.id), toast, 'Proxy erzeugt')}>2:1-Proxy erzeugen (flüssige Vorschau)</button>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', background: '#000', borderRadius: 8 }}>
          <canvas ref={cv} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={() => { drag.current = null; }} onMouseLeave={() => { drag.current = null; }}
            onWheel={(e) => setCam((c) => ({ ...c, hfov: Math.max(30, Math.min(140, c.hfov + e.deltaY * 0.05)) }))}
            style={{ width: aspect === '16:9' ? '100%' : 'auto', height: aspect === '16:9' ? 'auto' : '62vh', aspectRatio: aspect === '16:9' ? '16/9' : '9/16', cursor: pick ? 'crosshair' : 'grab' }} />
        </div>
        <video ref={vid} src={mediaUrl(m.id)} controls style={{ width: '100%', height: 40 }} crossOrigin="anonymous" />
        <div className="muted small">Ziehen = umsehen · Mausrad = Brennweite · Naht bei ±180° wird nahtlos gerendert (identische Projektion wie Export). {pick && <b style={{ color: 'var(--warn)' }}>Jetzt ins Bild klicken: {pick === 'target' ? 'Hauptziel' : 'korrigierte Zielposition'}</b>}</div>
      </div>
      <div className="right col">
        <h2>{m.label ?? m.name}</h2>
        <div className="kv"><div>Format</div><div>{m.width}×{m.height} · {fmt.fps(m.fpsNum, m.fpsDen)}</div><div>Kamera</div><div>Gier {cam.yaw.toFixed(1)}° · Nick {cam.pitch.toFixed(1)}° · FOV {cam.hfov.toFixed(0)}°</div><div>Zeit</div><div>{fmt.dur(tMs)}</div></div>
        <h3>Manuelle Kamerafahrt (Keyframes)</h3>
        <div className="row"><button className="btn sm primary" onClick={() => setSt((s) => ({ ...s, keyframes: [...s.keyframes.filter((k) => Math.abs(k.t - tMs) > 50), { t: tMs, yaw: cam.yaw, pitch: cam.pitch, hfov: cam.hfov }].sort((a, b) => a.t - b.t) }))}>＋ Keyframe bei {fmt.dur(tMs)}</button></div>
        {st.keyframes.map((k, i) => (
          <div key={i} className="row small"><span className="sp">{fmt.dur(k.t)} · {k.yaw.toFixed(0)}° / {k.pitch.toFixed(0)}° · {k.hfov.toFixed(0)}°</span>
            <button className="btn sm" onClick={() => { if (vid.current) vid.current.currentTime = k.t / 1000; setCam({ yaw: k.yaw, pitch: k.pitch, hfov: k.hfov }); }}>↦</button>
            <button className="btn sm danger" onClick={() => setSt((s) => ({ ...s, keyframes: s.keyframes.filter((_, j) => j !== i) }))}>✕</button></div>
        ))}
        <h3>Objekttracking (lokal)</h3>
        <div className="row">
          <button className="btn sm" onClick={() => { vid.current?.pause(); setPick('target'); }}>◎ Ziel im Bild wählen</button>
          <button className="btn sm primary" disabled={!st.target || prog !== null} onClick={runTrack}>{prog !== null ? `Tracking ${Math.round(prog * 100)} %` : 'Tracking starten'}</button>
        </div>
        {st.target && <div className="small muted">Ziel bei {fmt.dur(st.target.t)} · {st.target.yaw.toFixed(1)}° / {st.target.pitch.toFixed(1)}°</div>}
        {st.track && (
          <>
            <div className="small">{st.track.length} Frames · {st.track.filter((x) => x.state === 'track').length} sicher · {st.track.filter((x) => x.state === 'coast').length} überbrückt · {st.track.filter((x) => x.state === 'lost').length} verloren</div>
            {tp && <div className="small">Aktuell: <span className={`badge ${tp.state === 'track' ? 'ok' : 'warn'}`}>{tp.state === 'track' ? 'verfolgt' : tp.state === 'coast' ? 'verdeckt (geschätzt)' : 'verloren'}</span> Konfidenz {(tp.conf * 100).toFixed(0)} %</div>}
            <button className="btn sm" onClick={() => { vid.current?.pause(); setPick('correct'); }}>✎ Korrektur an aktueller Stelle</button>
            {st.corrections.map((c, i) => <div key={i} className="row small"><span className="sp">Korrektur {fmt.dur(c.t)}</span><button className="btn sm danger" onClick={() => setSt((s) => ({ ...s, corrections: s.corrections.filter((_, j) => j !== i) }))}>✕</button></div>)}
            <label className="f">Glättung<select value={st.smoothing} onChange={(e) => setSt({ ...st, smoothing: e.target.value as 'spring' })}><option value="oneEuro">One-Euro (reaktiv)</option><option value="spring">Feder (cineastisch)</option></select></label>
            <label className="f">Bildausschnitt FOV {st.hfov}°<input type="range" min={40} max={130} value={st.hfov} onChange={(e) => setSt({ ...st, hfov: Number(e.target.value) })} /></label>
            <label className="f">Nick-Versatz {st.pitchOffset}°<input type="range" min={-30} max={30} value={st.pitchOffset} onChange={(e) => setSt({ ...st, pitchOffset: Number(e.target.value) })} /></label>
          </>
        )}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn" onClick={() => persist()}>Speichern</button>
          <button className="btn primary" onClick={() => exportIt('16:9')}>Export 16:9</button>
          <button className="btn primary" onClick={() => exportIt('9:16')}>Export 9:16</button>
        </div>
        <div className="muted small">Hinweis: Tracking/Naht wurden mit synthetischen 360°-Clips verifiziert; die reale X6-Stitching-Naht ist noch mit echten Dateien zu prüfen.</div>
      </div>
    </div>
  );
}
