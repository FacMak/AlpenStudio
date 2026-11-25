// Telemyra PoC 5 – AE automated test, run via: AfterFX.exe -r ae_autotest.jsx (AE 26 quits after the script).
// Reads ae_autotest_config.js (written by run_ae_test.ps1), creates a THROWAWAY project in sample_data,
// exercises the CEP panel's ExtendScript functions, writes a JSON report.
(function () {
  var OUTDIR = 'F:/Telemyra/poc/sample_data/05_host_plugins/ae';
  var lines = [];
  function rep(k, v) { lines.push('"' + k + '":' + v); flush(); }
  function q(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"'; }
  function flush() { var f = new File(OUTDIR + '/ae_report.json'); f.encoding = 'UTF-8'; f.open('w'); f.write('{' + lines.join(',\n') + '}'); f.close(); }
  try {
    rep('started', q(new Date().toString()));
    rep('aeVersion', q(app.version));
    var cfgFile = new File(OUTDIR + '/ae_autotest_config.js'); cfgFile.open('r'); var cfg = eval(cfgFile.read()); cfgFile.close();
    app.beginSuppressDialogs();
    app.newProject();
    $.evalFile(new File(cfg.hostJsx));
    rep('readToken', telemyraReadToken());
    var comp = app.project.items.addComp('Telemyra Test Comp', 1280, 720, 1, 3, 30);
    comp.openInViewer();
    rep('compInfo', telemyraCompInfo());
    rep('import', telemyraImport(cfg.r1, cfg.tag1, 0));
    var layer = comp.layer(1);
    layer.position.setValue([700, 400]);            // user modification that must survive the replace
    layer.selected = true;
    rep('selected', telemyraSelected());
    rep('replace', telemyraReplace('job', cfg.jobId, cfg.r2, cfg.tag2));
    rep('afterReplace', '{"layerSource":' + q(layer.source.mainSource.file.fsName) + ',"footageComment":' + q(layer.source.comment) +
      ',"hasAlpha":' + layer.source.mainSource.hasAlpha + ',"positionKept":' + (layer.position.value[0] === 700 && layer.position.value[1] === 400) +
      ',"markers":' + layer.property('Marker').numKeys + '}');
    rep('cepMenuCmdId', app.findMenuCommandId('Telemyra (PoC)'));
    var aep = new File(OUTDIR + '/telemyra_throwaway.aep');
    app.project.save(aep);
    rep('savedAep', q(aep.fsName));
    app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES);
    rep('done', 'true');
  } catch (e) {
    rep('error', q(e.toString() + ' line ' + e.line));
  }
  app.quit();
})();
