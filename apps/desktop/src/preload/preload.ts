import { contextBridge, ipcRenderer, webUtils } from 'electron';

type Res = { ok: true; result: unknown } | { ok: false; error: string };

async function unwrap(p: Promise<Res>): Promise<unknown> {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

contextBridge.exposeInMainWorld('alpenstudio', {
  engine: (method: string, ...args: unknown[]) => unwrap(ipcRenderer.invoke('engine:call', method, args)),
  app: (method: string, ...args: unknown[]) => unwrap(ipcRenderer.invoke('app:call', method, args)),
  on: (cb: (channel: string, payload: unknown) => void) => {
    const h = (_e: unknown, ch: string, p: unknown) => cb(ch, p);
    ipcRenderer.on('engine:event', h);
    return () => ipcRenderer.removeListener('engine:event', h);
  },
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  map: (method: string, ...args: unknown[]) => unwrap(ipcRenderer.invoke('map:call', method, args)),
  mapExport: {
    getJob: () => ipcRenderer.invoke('mapexport:job'),
    sendFrame: (meta: unknown, buf: ArrayBuffer) => ipcRenderer.invoke('mapexport:frame', meta, buf),
    done: (info: unknown) => ipcRenderer.invoke('mapexport:done', info),
    log: (m: string) => ipcRenderer.invoke('mapexport:log', m),
  },
});
