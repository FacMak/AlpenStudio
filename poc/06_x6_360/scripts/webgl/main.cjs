// Electron harness for the WebGL2 reframing benchmark (hidden window, results -> results/webgl_bench.json).
// usage: npx electron scripts/webgl/main.cjs <data_dir>
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const dataDir = path.resolve(process.argv[process.argv.length - 1]);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, x: 0, y: 0, width: 640, height: 400, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  ipcMain.on('done', (_e, res) => {
    res.gpu = app.getGPUFeatureStatus();
    fs.writeFileSync(path.join(__dirname, '..', '..', 'results', 'webgl_bench.json'), JSON.stringify(res, null, 1));
    console.log(JSON.stringify(res));
    app.quit();
  });
  ipcMain.on('log', (_e, m) => console.log(m));
  await win.loadFile(path.join(__dirname, 'bench.html'), { query: { data: dataDir } });
});
