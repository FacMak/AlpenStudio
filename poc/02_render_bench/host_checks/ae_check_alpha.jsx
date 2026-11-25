// Telemyra PoC 2 – After Effects alpha import check (ExtendScript, ES3).
// Non-destructive: imports test files into a NEW, unsaved project, writes a JSON report, closes without saving.
//
// Run (AE must NOT already be running, otherwise -r targets the open instance/project):
//   "D:\Creative\Adobe\Adobe programme\Adobe After Effects 2026\Support Files\AfterFX.exe" -r "F:\Telemyra\poc\02_render_bench\host_checks\ae_check_alpha.jsx"
// Or inside AE: File > Scripts > Run Script File...
// Paths: edit MEDIA / REPORT below if the sample_data location differs.
(function () {
    var MEDIA = "F:/Telemyra/poc/sample_data/02_render_bench/alpha/";
    var REPORT = "F:/Telemyra/poc/02_render_bench/results/ae_alpha_check.json";
    var QUIT_WHEN_DONE = true;

    var tests = [
        { id: "prores4444", file: "prores4444.mov", seq: false },
        { id: "prores4444xq", file: "prores4444xq.mov", seq: false },
        { id: "png_seq", file: "png_seq/f_00001.png", seq: true },
        { id: "qtrle", file: "qtrle.mov", seq: false },
        { id: "png_mov", file: "png_in.mov", seq: false },
        { id: "cfhd", file: "cineform.mov", seq: false },
        { id: "dnxhr444", file: "dnxhr444.mov", seq: false }
    ];

    function esc(s) { return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " "); }
    function toJson(v) {
        if (v === null || v === undefined) return "null";
        if (typeof v === "number" || typeof v === "boolean") return String(v);
        if (typeof v === "string") return '"' + esc(v) + '"';
        if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(toJson(v[i])); return "[" + a.join(",") + "]"; }
        var o = []; for (var k in v) if (v.hasOwnProperty(k)) o.push('"' + k + '":' + toJson(v[k])); return "{" + o.join(",") + "}";
    }
    function alphaModeName(m) {
        try {
            if (m === AlphaMode.IGNORE) return "IGNORE";
            if (m === AlphaMode.STRAIGHT) return "STRAIGHT";
            if (m === AlphaMode.PREMULTIPLIED) return "PREMULTIPLIED";
        } catch (e) {}
        return String(m);
    }

    var report = { host: "After Effects", version: app.version, buildName: app.buildName, startedAt: new Date().toString(), results: [] };
    try { app.beginSuppressDialogs(); } catch (e0) {}
    try {
        app.newProject(); // fresh untitled project; never saved
        for (var i = 0; i < tests.length; i++) {
            var t = tests[i];
            var r = { id: t.id, file: MEDIA + t.file };
            try {
                var f = new File(MEDIA + t.file);
                r.exists = f.exists;
                if (!f.exists) { r.error = "file missing"; report.results.push(r); continue; }
                var io = new ImportOptions(f);
                if (t.seq) { io.sequence = true; io.forceAlphabetical = true; }
                var item = app.project.importFile(io);
                r.name = item.name;
                r.width = item.width; r.height = item.height;
                r.frameRate = item.frameRate; r.duration = item.duration;
                r.hasAlpha = item.mainSource.hasAlpha;
                r.alphaMode = alphaModeName(item.mainSource.alphaMode);
                r.isStill = item.mainSource.isStill;
            } catch (e) { r.error = e.toString(); }
            report.results.push(r);
        }
    } catch (eAll) { report.fatal = eAll.toString(); }
    report.finishedAt = new Date().toString();

    var out = new File(REPORT);
    out.encoding = "UTF-8";
    out.open("w"); out.write(toJson(report)); out.close();

    try { app.endSuppressDialogs(false); } catch (e1) {}
    if (QUIT_WHEN_DONE) {
        try { app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES); } catch (e2) {}
        app.quit();
    }
})();
