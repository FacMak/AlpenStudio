import { useEffect, useRef, useState } from 'react';
import { engine, app, useLoad, fmt, mediaUrl, type SequenceDto, type MediaDto } from '../api.ts';
import { useApp, guard } from '../App.tsx';

type Item = { assetId: string; inMs: number; outMs: number; audio: 'original' | 'mute' };

export function Montage() {
  const { projectId, toast, go } = useApp();
  const pid = projectId!;
  const { data: seqs, reload } = useLoad(() => engine.listSequences(pid), [pid], ['projects-changed']);
  const { data: media } = useLoad(() => engine.listMedia({ projectId: pid, kind: 'video' }), [pid], ['media-changed', 'projects-changed']);
  const [seqId, setSeqId] = useState<string | null>(null);
  const seq = seqs?.find((s) => s.id === seqId) ?? seqs?.[0];
  useEffect(() => { if (seq && seq.id !== seqId) setSeqId(seq.id); }, [seq?.id]);

  if (!seqs) return null;
  if (!seq) return (
    <div className="empty">
      <p>Noch keine Sequenz in diesem Projekt.</p>
      <button className="btn primary" onClick={async () => { const s = await guard(engine.createSequence(pid, 'Sequenz 1'), toast); if (s) { setSeqId(s.id); reload(); } }}>Sequenz anlegen</button>
    </div>
  );
  return <SequenceEditor key={seq.id} seq={seq} seqs={seqs} media={media ?? []} onSel={setSeqId} pid={pid} toast={toast} go={go} reload={reload} />;
}

function SequenceEditor({ seq, seqs, media, onSel, pid, toast, go, reload }: { seq: SequenceDto; seqs: SequenceDto[]; media: MediaDto[]; onSel: (id: string) => void; pid: string; toast: (m: string, k?: 'ok' | 'err') => void; go: (v: never) => void; reload: () => void }) {
  const [items, setItems] = useState<Item[]>(seq.items.map((i) => ({ assetId: i.assetId, inMs: i.inMs, outMs: i.outMs, audio: i.audio })));
  const [selIdx, setSelIdx] = useState<number | null>(items.length ? 0 : null);
  const [srcId, setSrcId] = useState<string | null>(media[0]?.id ?? null);
  const [marks, setMarks] = useState<{ in: number; out: number | null }>({ in: 0, out: null });
  const [dirty, setDirty] = useState(false);
  const [playAll, setPlayAll] = useState<number | null>(null);
  const vref = useRef<HTMLVideoElement>(null);
  const { data: fmtInfo } = useLoad(() => engine.sequenceFormat(seq.id), [seq.id, seq.items.length]);
  const { data: sets } = useLoad(() => engine.listWidgetSets(pid), [pid], ['widgets-changed']);
  const { data: widgets } = useLoad(() => engine.listWidgets(pid), [pid], ['widgets-changed']);
  const [withWidgets, setWithWidgets] = useState(false);
  const [codec, setCodec] = useState<'hevc' | 'h264'>('hevc');
  const [quality, setQuality] = useState<'fast' | 'quality'>('fast');
  const mById = new Map(media.map((m) => [m.id, m]));
  const src = srcId ? mById.get(srcId) : undefined;
  const sel = selIdx !== null ? items[selIdx] : undefined;
  const curAsset = playAll !== null ? items[playAll]?.assetId : sel ? sel.assetId : srcId;

  const update = (n: Item[]) => { setItems(n); setDirty(true); };

  useEffect(() => {
    const v = vref.current;
    if (!v) return;
    const it = playAll !== null ? items[playAll] : null;
    const onLoad = () => { if (it) { v.currentTime = it.inMs / 1000; void v.play(); } else if (sel) v.currentTime = sel.inMs / 1000; };
    const onTime = () => {
      if (it && v.currentTime * 1000 >= it.outMs) {
        const next = (playAll ?? 0) + 1;
        if (next < items.length) setPlayAll(next); else { v.pause(); setPlayAll(null); }
      }
    };
    v.addEventListener('loadedmetadata', onLoad);
    v.addEventListener('timeupdate', onTime);
    if (v.readyState >= 1) onLoad();
    return () => { v.removeEventListener('loadedmetadata', onLoad); v.removeEventListener('timeupdate', onTime); };
  }, [curAsset, playAll, selIdx]);
  useEffect(() => { if (vref.current && playAll !== null && items[playAll]) vref.current.muted = items[playAll]!.audio === 'mute'; }, [playAll]);

  function addClip() {
    if (!src) return;
    const out = marks.out ?? src.durationMs ?? 1000;
    if (out <= marks.in) { toast('Out muss nach In liegen', 'err'); return; }
    update([...items, { assetId: src.id, inMs: Math.round(marks.in), outMs: Math.round(out), audio: 'original' }]);
    setSelIdx(items.length);
    setMarks({ in: 0, out: null });
  }
  function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const n = [...items];
    [n[i], n[j]] = [n[j]!, n[i]!];
    update(n);
    setSelIdx(j);
  }
  async function save() {
    const r = await guard(engine.setSequenceItems(seq.id, items), toast, 'Sequenz gespeichert');
    if (r) { setDirty(false); reload(); }
  }
  async function exportSeq() {
    if (dirty) await save();
    const setId = sets?.[0]?.id;
    let widgetSetId: string | undefined;
    if (withWidgets) {
      if (setId) widgetSetId = setId;
      else if (widgets?.length) widgetSetId = await engine.saveWidgetSet({ projectId: pid, name: 'Standard', items: widgets.filter((w) => w.projectId === pid).map((w, z) => ({ widgetId: w.id, z, layout: {} })) });
      else { toast('Keine Widgets im Projekt – zuerst unter „Widgets & KI“ anlegen', 'err'); return; }
    }
    const job = await guard(engine.queueRender({ projectId: pid, sequenceId: seq.id, preset: { kind: withWidgets ? 'montage+widgets' : 'montage', codec, quality, widgetSetId } }), toast, 'Export in Render-Queue eingereiht');
    if (job) go('render' as never);
  }
  const total = items.reduce((a, i) => a + i.outMs - i.inMs, 0);
  const curTime = () => (vref.current?.currentTime ?? 0) * 1000;

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row">
        <select value={seq.id} onChange={(e) => onSel(e.target.value)}>{seqs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <button className="btn sm" onClick={async () => { const s = await guard(engine.createSequence(pid, `Sequenz ${seqs.length + 1}`), toast); if (s) onSel(s.id); }}>+ Neue Sequenz</button>
        <span className="sp" />
        <span className="muted small">Format: {fmtInfo ? `${fmtInfo.width}×${fmtInfo.height} @ ${fmt.fps(fmtInfo.fpsNum, fmtInfo.fpsDen)}` : '–'} {seq.width ? '(manuell)' : '(vom ersten Clip)'} · Dauer {fmt.dur(total)}</span>
        <button className="btn" disabled={!items.length} onClick={() => { setSelIdx(null); setPlayAll(0); }}>▶ Sequenz abspielen</button>
        <button className="btn primary" disabled={!dirty} onClick={save}>Speichern</button>
      </div>
      <div className="grid" style={{ gridTemplateColumns: '280px 1fr 300px' }}>
        <div className="card col" style={{ maxHeight: 520, overflow: 'auto' }}>
          <h2>Clips im Projekt</h2>
          {!media.length && <div className="muted small">Keine Videos im Projekt.</div>}
          {media.map((m) => (
            <div key={m.id} className={`seq-item ${srcId === m.id && selIdx === null ? 'sel' : ''}`} onClick={() => { setSrcId(m.id); setSelIdx(null); setPlayAll(null); setMarks({ in: 0, out: null }); }}>
              <b>{m.label ?? m.name}</b><div className="muted">{fmt.time(m.capturedUtcMs)} · {fmt.dur(m.durationMs)} · {m.width}×{m.height} {fmt.fps(m.fpsNum, m.fpsDen)}</div>
            </div>
          ))}
        </div>
        <div className="col">
          <div className="video-box">{curAsset && <video ref={vref} key={curAsset} src={mediaUrl(curAsset)} controls preload="metadata" />}</div>
          {selIdx === null && playAll === null && src && (
            <div className="row">
              <button className="btn" onClick={() => setMarks((m) => ({ ...m, in: curTime() }))}>[ In setzen ({fmt.dur(marks.in)})</button>
              <button className="btn" onClick={() => setMarks((m) => ({ ...m, out: curTime() }))}>Out setzen ] ({marks.out !== null ? fmt.dur(marks.out) : 'Ende'})</button>
              <button className="btn primary" onClick={addClip}>＋ An Sequenz anhängen</button>
            </div>
          )}
          {sel && selIdx !== null && playAll === null && (
            <div className="row">
              <button className="btn" onClick={() => update(items.map((x, i) => (i === selIdx ? { ...x, inMs: Math.min(Math.round(curTime()), x.outMs - 40) } : x)))}>[ In = aktuelle Position</button>
              <button className="btn" onClick={() => update(items.map((x, i) => (i === selIdx ? { ...x, outMs: Math.max(Math.round(curTime()), x.inMs + 40) } : x)))}>Out = aktuelle Position ]</button>
              <span className="muted small">In {fmt.dur(sel.inMs)} · Out {fmt.dur(sel.outMs)} · {((sel.outMs - sel.inMs) / 1000).toFixed(2)} s</span>
            </div>
          )}
        </div>
        <div className="card col">
          <h2>Export</h2>
          <label className="row small"><input type="checkbox" checked={withWidgets} onChange={(e) => setWithWidgets(e.target.checked)} /> Widgets einbrennen (synchron zur Telemetrie)</label>
          <label className="f">Codec<select value={codec} onChange={(e) => setCodec(e.target.value as 'hevc')}><option value="hevc">HEVC (H.265) – Quellqualität</option><option value="h264">H.264 (max. 4096 px)</option></select></label>
          <label className="f">Qualität<select value={quality} onChange={(e) => setQuality(e.target.value as 'fast')}><option value="fast">Schnell (NVENC p2)</option><option value="quality">Hoch (NVENC p6)</option></select></label>
          <div className="muted small">Auflösung/Framerate standardmäßig vom ersten Clip (z. B. 4K120 → 4K120). Originale werden nie verändert; lokale KI pausiert während des Renderns.</div>
          <button className="btn primary" disabled={!items.length} onClick={exportSeq}>Exportieren…</button>
          <h3>Format überschreiben</h3>
          <FormatOverride seq={seq} toast={toast} />
        </div>
      </div>
      <div className="seq">
        {!items.length && <div className="muted small" style={{ padding: 20 }}>Clip links wählen, In/Out setzen und anhängen. Harte Schnitte, eine Spur.</div>}
        {items.map((it, i) => {
          const m = mById.get(it.assetId);
          return (
            <div key={i} className={`seq-item ${selIdx === i || playAll === i ? 'sel' : ''}`} style={{ minWidth: Math.max(140, Math.min(320, (it.outMs - it.inMs) / 50)) }} onClick={() => { setSelIdx(i); setPlayAll(null); }}>
              <b>{i + 1}. {m?.label ?? m?.name ?? 'offline'}</b>
              <div className="muted">{fmt.dur(it.inMs)} → {fmt.dur(it.outMs)} ({((it.outMs - it.inMs) / 1000).toFixed(1)} s)</div>
              <div className="row" style={{ marginTop: 4 }}>
                <button className="btn sm" onClick={(e) => { e.stopPropagation(); move(i, -1); }}>←</button>
                <button className="btn sm" onClick={(e) => { e.stopPropagation(); move(i, 1); }}>→</button>
                <button className="btn sm" title="Originalton / stumm" onClick={(e) => { e.stopPropagation(); update(items.map((x, k) => (k === i ? { ...x, audio: x.audio === 'mute' ? 'original' : 'mute' } : x))); }}>{it.audio === 'mute' ? '🔇' : '🔊'}</button>
                <button className="btn sm danger" onClick={(e) => { e.stopPropagation(); update(items.filter((_, k) => k !== i)); setSelIdx(null); }}>✕</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FormatOverride({ seq, toast }: { seq: SequenceDto; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [w, setW] = useState(seq.width ?? '');
  const [h, setH] = useState(seq.height ?? '');
  const [fps, setFps] = useState(seq.fpsNum ? `${seq.fpsNum}/${seq.fpsDen}` : '');
  async function apply(reset = false) {
    const [n, d] = String(fps).split('/').map(Number);
    await guard(engine.updateSequence(seq.id, reset ? { width: null, height: null, fpsNum: null, fpsDen: null } : { width: w ? Number(w) : null, height: h ? Number(h) : null, fpsNum: n || null, fpsDen: n ? d || 1 : null }), toast, 'Format gespeichert');
  }
  return (
    <div className="col">
      <div className="row"><input placeholder="Breite" style={{ width: 80 }} value={w} onChange={(e) => setW(e.target.value)} /><input placeholder="Höhe" style={{ width: 80 }} value={h} onChange={(e) => setH(e.target.value)} />
        <select value={fps} onChange={(e) => setFps(e.target.value)}><option value="">fps vom 1. Clip</option>{['24000/1001', '25/1', '30000/1001', '50/1', '60000/1001', '120000/1001'].map((f) => <option key={f}>{f}</option>)}</select></div>
      <div className="row"><button className="btn sm" onClick={() => apply()}>Übernehmen</button><button className="btn sm" onClick={() => apply(true)}>Vom 1. Clip</button>
        <button className="btn sm" onClick={() => { setW('1080'); setH('1920'); }}>9:16</button></div>
    </div>
  );
}

export { app };
