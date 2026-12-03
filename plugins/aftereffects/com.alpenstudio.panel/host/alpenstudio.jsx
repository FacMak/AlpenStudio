// AlpenStudio – ExtendScript host side of the AE CEP panel (targets the AlpenStudio bridge API, see js/panel.js).
// No native JSON in ExtendScript -> tiny manual serializer. Overlays are tagged in FootageItem.comment and
// AVLayer.comment with "alpenstudio:v1;key=value;..." so "In AlpenStudio bearbeiten" can find them again.
function tmQ(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"'; }
function tmObj(o) {
  var p = [];
  for (var k in o) {
    var v = o[k];
    p.push(tmQ(k) + ':' + (typeof v === 'number' || typeof v === 'boolean' ? String(v) : (v === null || v === undefined ? 'null' : tmQ(v))));
  }
  return '{' + p.join(',') + '}';
}
var TM_PREFIX = 'alpenstudio:v1;';
function tmParseTag(c) {
  c = String(c || '');
  var i = c.indexOf(TM_PREFIX); if (i < 0) return null;
  var o = {}, parts = c.substr(i + TM_PREFIX.length).split(';');
  for (var k = 0; k < parts.length; k++) { var kv = parts[k].split('='); if (kv[0]) o[kv[0]] = kv.slice(1).join('='); }
  return o;
}

// Bridge token: read locally from the AlpenStudio app settings (ExtendScript file READ needs no special pref).
function alpenstudioReadToken() {
  var cands = ['/AlpenStudio/settings.json', '/@alpenstudio/desktop/settings.json', '/alpenstudio-desktop/settings.json', '/Telemyra/settings.json'];
  for (var i = 0; i < cands.length; i++) {
    var f = new File(Folder.userData.fsName + cands[i]);
    if (f.exists) { f.encoding = 'UTF-8'; f.open('r'); var s = f.read(); f.close();
      var m = /"bridgeToken"\s*:\s*"([^"]+)"/.exec(s); var pm = /"bridgeActivePort"\s*:\s*(\d+)/.exec(s);
      if (m) return tmObj({ ok: true, token: m[1], port: pm ? pm[1] : '47831', file: f.fsName }); }
  }
  return tmObj({ ok: false, error: 'AlpenStudio settings.json mit bridgeToken nicht gefunden' });
}

function alpenstudioCompInfo() {
  var comp = app.project && app.project.activeItem;
  if (!(comp && comp instanceof CompItem)) return tmObj({ ok: false, error: 'keine aktive Komposition' });
  return tmObj({ ok: true, name: comp.name, width: comp.width, height: comp.height, frameRate: comp.frameRate,
    duration: comp.duration, workAreaStart: comp.workAreaStart, workAreaDuration: comp.workAreaDuration, time: comp.time });
}

// Import a rendered overlay into the active comp (or a new comp), tag footage + layer.
function alpenstudioImport(path, tag, startTime) {
  try {
    var f = new File(path);
    if (!f.exists) return tmObj({ ok: false, error: 'file not found: ' + path });
    if (!app.project) app.newProject();
    app.beginUndoGroup('AlpenStudio Overlay importieren');
    var item = app.project.importFile(new ImportOptions(f));
    item.comment = TM_PREFIX + tag;
    var comp = app.project.activeItem, created = false;
    if (!(comp && comp instanceof CompItem)) {
      comp = app.project.items.addComp('AlpenStudio Overlay', item.width, item.height, 1, item.duration, item.frameRate);
      created = true;
    }
    var layer = comp.layers.add(item);
    if (startTime !== undefined && startTime !== null) layer.startTime = Number(startTime);
    layer.comment = TM_PREFIX + tag;
    var mv = new MarkerValue('AlpenStudio Overlay');
    mv.comment = TM_PREFIX + tag;
    layer.property('Marker').setValueAtTime(layer.inPoint, mv);
    app.endUndoGroup();
    return tmObj({ ok: true, compCreated: created, compName: comp.name, itemId: item.id, layerIndex: layer.index,
      hasAlpha: item.mainSource.hasAlpha, alphaMode: String(item.mainSource.alphaMode), w: item.width, h: item.height,
      fps: item.frameRate, duration: item.duration, comment: layer.comment });
  } catch (e) { return tmObj({ ok: false, error: String(e) }); }
}

// Returns the AlpenStudio tag of the first selected layer (as JSON string of the tag fields).
function alpenstudioSelected() {
  var comp = app.project && app.project.activeItem;
  if (!(comp && comp instanceof CompItem) || comp.selectedLayers.length === 0) return tmObj({ ok: false, error: 'AlpenStudio-Ebene auswählen' });
  var L = comp.selectedLayers[0];
  var t = tmParseTag(L.comment) || (L.source && tmParseTag(L.source.comment));
  if (!t) return tmObj({ ok: false, error: 'ausgewählte Ebene ist kein AlpenStudio-Overlay' });
  t.ok = true; t.layerName = L.name; t.width = L.width; t.height = L.height; t.durationS = L.source ? L.source.duration : 0;
  t.frameRate = comp.frameRate;
  return tmObj(t);
}

// Replace every footage item whose tag has key=value with newPath. AE's FootageItem.replace keeps
// layer transforms, effects, masks, timing and comments. Old render file stays on disk (non-destructive).
function alpenstudioReplace(key, value, newPath, newTag) {
  try {
    var n = 0, alpha = null;
    app.beginUndoGroup('AlpenStudio Overlay aktualisieren');
    for (var i = 1; i <= app.project.numItems; i++) {
      var it = app.project.item(i);
      var t = it instanceof FootageItem ? tmParseTag(it.comment) : null;
      if (t && t[key] === value) {
        it.replace(new File(newPath));
        it.comment = TM_PREFIX + newTag;
        alpha = it.mainSource.hasAlpha;
        n++;
      }
    }
    app.endUndoGroup();
    return tmObj({ ok: n > 0, replaced: n, hasAlpha: alpha, path: newPath });
  } catch (e) { return tmObj({ ok: false, error: String(e) }); }
}
