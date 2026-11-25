"""Telemyra PoC 5 - probe 2: OGrafLoader TemplatePath + DynParam via API, render through a Fusion Saver (PNG+alpha).
Uses a THROWAWAY project and deletes it (also cleans up probe-1 leftovers named TelemyraPoC5_*)."""
import json, os, time, glob
import DaVinciResolveScript as dvr

OUT = r"F:\Telemyra\poc\sample_data\05_host_plugins\resolve\ograf_png"
os.makedirs(OUT, exist_ok=True)
TEMPLATE = os.path.expandvars(r"%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra\Telemyra-Speed.ograf.json")
rep = {}
r = dvr.scriptapp("Resolve"); pm = r.GetProjectManager()
cur = pm.GetCurrentProject()
name = cur.GetName() if cur and cur.GetName().startswith("TelemyraPoC5_") else None
p = cur if name else pm.CreateProject(name := "TelemyraPoC5_ograf2_" + time.strftime("%H%M%S"))
try:
    mp = p.GetMediaPool()
    tl = mp.CreateEmptyTimeline("ograf2_" + time.strftime("%H%M%S")); p.SetCurrentTimeline(tl)
    ti = tl.InsertFusionCompositionIntoTimeline()
    comp = ti.GetFusionCompByIndex(1)
    comp.Lock()
    og = comp.AddTool("OGrafLoader", 0, 0)
    og.SetInput("TemplatePath", TEMPLATE)
    rep["TemplatePath"] = og.GetInput("TemplatePath")
    rep["dynBefore"] = {f"DynParamText{i}": og.GetInput(f"DynParamText{i}") for i in range(4)}
    og.SetInput("DynParamText0", "SPEED via API")
    og.SetInput("DynParamText2", "10,20,30,40,50,60,70,80,90,99")
    rep["dynAfter"] = {f"DynParamText{i}": og.GetInput(f"DynParamText{i}") for i in range(4)}
    rep["num0"] = og.GetInput("DynParamNum0")
    sv = comp.AddTool("Saver", 1, 0)
    sv.SetInput("Clip", os.path.join(OUT, "ograf_.png"))
    sv.ConnectInput("Input", og)
    comp.Unlock()
    t0 = time.time()
    rep["renderOk"] = comp.Render({"Start": 0, "End": 15, "Wait": True})
    rep["renderSecs"] = round(time.time() - t0, 1)
    rep["files"] = sorted(glob.glob(os.path.join(OUT, "*.png")))[:3]
except Exception as e:
    rep["error"] = repr(e)
finally:
    pm.SaveProject(); rep["closed"] = pm.CloseProject(p)
    rep["deleted"] = {n: pm.DeleteProject(n) for n in (pm.GetProjectListInCurrentFolder() or []) if n.startswith("TelemyraPoC5_")}
    rep["remaining"] = pm.GetProjectListInCurrentFolder()
    json.dump(rep, open(os.path.join(OUT, "..", "resolve_ograf_report2.json"), "w"), indent=1, default=str)
print(json.dumps(rep, indent=1, default=str))
