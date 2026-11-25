"""Telemyra PoC 5 - probe: can an OGraf template be placed + parameterised + rendered via scripting?
Throwaway project; Fusion composition clip + OGrafLoader tool; render ProRes 4444 with alpha; delete project."""
import json, os, time, glob
import DaVinciResolveScript as dvr

OUT = r"F:\Telemyra\poc\sample_data\05_host_plugins\resolve"
TEMPLATE = os.path.expandvars(r"%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra\Telemyra-Speed.ograf.json")
rep = {}
def save():
    json.dump(rep, open(os.path.join(OUT, "resolve_ograf_report.json"), "w"), indent=1, default=str)

r = dvr.scriptapp("Resolve"); pm = r.GetProjectManager()
name = "TelemyraPoC5_ograf_" + time.strftime("%H%M%S")
p = pm.CreateProject(name); rep["project"] = bool(p)
try:
    mp = p.GetMediaPool()
    tl = mp.CreateEmptyTimeline("ograf"); p.SetCurrentTimeline(tl)
    r.OpenPage("edit")
    # 1) title insert by name (documented only for Fusion .setting titles)
    rep["insertTitle"] = {n: bool(tl.InsertFusionTitleIntoTimeline(n)) for n in ("Telemyra Speed (PoC)", "Telemyra-Speed")}
    # 2) Fusion composition + OGrafLoader tool
    ti = tl.InsertFusionCompositionIntoTimeline(); rep["fusionComp"] = bool(ti)
    comp = ti.GetFusionCompByIndex(1)
    tool = comp.AddTool("OGrafLoader", -32768, -32768)
    rep["toolAdded"] = bool(tool)
    if tool:
        inputs = tool.GetInputList() or {}
        rep["inputs"] = [(i.GetAttrs().get("INPS_ID"), i.GetAttrs().get("INPS_DataType")) for i in inputs.values()]
        for iid, dt in rep["inputs"]:
            if dt in ("Text", "Clip") and any(k in iid.lower() for k in ("file", "path", "template", "manifest")):
                rep.setdefault("pathSet", {})[iid] = tool.SetInput(iid, TEMPLATE)
        save()
        inputs = tool.GetInputList() or {}
        rep["inputsAfterLoad"] = [(i.GetAttrs().get("INPS_ID"), i.GetAttrs().get("INPS_DataType")) for i in inputs.values()]
        for iid, dt in rep["inputsAfterLoad"]:
            if "speedSeries" in iid:
                tool.SetInput(iid, "10,20,30,40,50,60,70,80,90,99,90,80,70,60,50,40,30,20,10,5"); rep["speedSeries"] = tool.GetInput(iid)
            if iid.endswith("label"):
                tool.SetInput(iid, "SPEED (via API)"); rep["label"] = tool.GetInput(iid)
        mo = comp.FindTool("MediaOut1")
        if mo: mo.ConnectInput("Input", tool); rep["connected"] = True
        save()
        codecs = p.GetRenderCodecs("mov") or {}
        c4444 = next((v for k, v in codecs.items() if "4444" in k and "XQ" not in k), None)
        rep["codec"] = c4444
        p.SetCurrentRenderFormatAndCodec("mov", c4444)
        p.SetRenderSettings({"TargetDir": OUT, "CustomName": "ograf_render", "ExportVideo": True, "ExportAudio": False,
                             "ExportAlpha": True, "MarkIn": 0, "MarkOut": 89})
        job = p.AddRenderJob(); rep["job"] = job
        if job:
            t0 = time.time(); p.StartRendering(job)
            while p.IsRenderingInProgress() and time.time() - t0 < 240: time.sleep(1)
            rep["status"] = p.GetRenderJobStatus(job); rep["secs"] = round(time.time() - t0, 1)
            rep["files"] = glob.glob(os.path.join(OUT, "ograf_render*")); p.DeleteRenderJob(job)
except Exception as e:
    rep["error"] = repr(e)
finally:
    pm.SaveProject(); rep["closed"] = pm.CloseProject(p); rep["deleted"] = pm.DeleteProject(name); save()
print(json.dumps(rep, indent=1, default=str))
