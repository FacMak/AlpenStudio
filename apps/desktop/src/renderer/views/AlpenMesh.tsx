import { useEffect, useState } from 'react';
import { app, useEngineEvent, type AlpenMeshStatus } from '../api.ts';

/**
 * AlpenMesh Player (Skihelm-MP3-Player AlpenMesh Light 2). Die Oberfläche kommt vom mitgelieferten USB-Programm
 * (lokal, 127.0.0.1, Zufallsschlüssel) und wird hier im AlpenStudio-Fenster angezeigt. Die Ansicht bleibt nach dem
 * ersten Öffnen geladen (nur ausgeblendet), damit Uploads und Firmware-Updates beim Wechsel des Bereichs weiterlaufen.
 */
export function AlpenMeshView({ active }: { active: boolean }) {
  const [st, setSt] = useState<AlpenMeshStatus | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    try { setSt(await app.alpenmeshStart()); } catch (e) { setSt({ running: false, url: null, error: (e as Error).message, binary: null }); }
    setBusy(false);
  }
  useEffect(() => { if (active && !st?.url && !busy && !st?.error) void start(); }, [active]);
  useEngineEvent(['alpenmesh'], (_c, p) => setSt(p as AlpenMeshStatus));

  return (
    <div className="alpenmesh" style={{ display: active ? 'flex' : 'none' }}>
      {st?.url ? (
        <iframe key={st.url} src={st.url} title="AlpenMesh Player" />
      ) : (
        <div className="empty col" style={{ alignItems: 'center' }}>
          {busy || !st ? <p>AlpenMesh Player wird gestartet…</p> : (
            <>
              <p>{st.error ?? 'AlpenMesh Player läuft nicht.'}</p>
              <button className="btn primary" onClick={() => void start()}>Erneut versuchen</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
