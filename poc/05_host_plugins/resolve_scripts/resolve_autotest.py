"""Telemyra PoC 5 - DaVinci Resolve automated test (run with ResolvePython.exe, Resolve running).

Creates a THROWAWAY project, imports a Telemyra ProRes 4444 overlay, checks alpha, appends to a
timeline, replaces the clip with a re-render (handoff), inserts the Telemyra OGraf title, sets its
parameters via the Fusion comp, renders the timeline with alpha, then deletes the project.
"""
import json, sys, time, urllib.request, os, glob

OUT = r"F:\Telemyra\poc\sample_data\05_host_plugins\resolve"
ENGINE = "http://127.0.0.1:47830"
os.makedirs(OUT, exist_ok=True)
report = {}


def save():
    with open(os.path.join(OUT, "resolve_report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1, default=str)


def api(method, path, body=None):
    req = urllib.request.Request(ENGINE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


import DaVinciResolveScript as dvr
resolve = None
for _ in range(90):
    resolve = dvr.scriptapp("Resolve")
    if resolve:
        break
    time.sleep(2)
if not resolve:
    report["error"] = "could not connect to Resolve (External scripting off or Resolve not running?)"
    save(); sys.exit(1)

report["product"] = resolve.GetProductName()
report["version"] = resolve.GetVersionString()
pm = resolve.GetProjectManager()
prev = pm.GetCurrentProject()
report["previousProject"] = prev.GetName() if prev else None
name = "TelemyraPoC5_throwaway_" + time.strftime("%H%M%S")
proj = pm.CreateProject(name)
report["projectCreated"] = bool(proj)
save()
try:
    mp = proj.GetMediaPool()
    r1 = api("POST", "/render", {"speedKmh": 57})
    clips = mp.ImportMedia([r1["path"]])
    clip = clips[0]
    clip.SetMetadata("Comments", f"telemyra:scene={r1['sceneId']};rev=1")
    props = clip.GetClipProperty()
    report["import"] = {k: props.get(k) for k in ("File Path", "Video Codec", "Alpha mode", "Resolution", "FPS", "Frames", "Bit Depth")}
    tl = mp.CreateEmptyTimeline("Telemyra Test TL")
    items = mp.AppendToTimeline([clip])
    report["appended"] = len(items or [])
    # handoff -> "edit in Telemyra" -> replace
    h = api("POST", "/handoff", {"sceneId": r1["sceneId"], "host": "Resolve", "hostRef": clip.GetName()})
    h2 = api("POST", f"/handoff/{h['token']}/complete", {"speedKmh": 67, "color": "#ff8800"})
    report["replaceOk"] = clip.ReplaceClip(h2["path"])
    p2 = clip.GetClipProperty()
    ti = tl.GetItemListInTrack("video", 1)
    report["afterReplace"] = {"File Path": p2.get("File Path"), "Alpha mode": p2.get("Alpha mode"),
                              "timelineItems": len(ti or []), "tiMediaPath": ti[0].GetMediaPoolItem().GetClipProperty("File Path") if ti else None}
    save()

    # --- OGraf title -------------------------------------------------------------
    og = {}
    tl2 = mp.CreateEmptyTimeline("Telemyra OGraf TL")
    proj.SetCurrentTimeline(tl2)
    title = None
    for cand in ("Telemyra Speed (PoC)", "Telemyra-Speed", "telemyra-speed-poc"):
        try:
            title = tl2.InsertFusionTitleIntoTimeline(cand) or tl2.InsertTitleIntoTimeline(cand)
        except Exception as e:  # noqa
            og.setdefault("insertErrors", []).append(f"{cand}: {e}")
        if title:
            og["insertedAs"] = cand
            break
    if title:
        og["fusionComps"] = title.GetFusionCompNames()
        comp = title.GetFusionCompByIndex(1)
        if comp:
            tools = comp.GetToolList(False) or {}
            og["tools"] = {str(k): (t.GetAttrs().get("TOOLS_RegID"), t.GetAttrs().get("TOOLS_Name")) for k, t in tools.items()}
            for t in tools.values():
                inputs = t.GetInputList() or {}
                names = [i.GetAttrs().get("INPS_ID") for i in inputs.values()]
                og.setdefault("inputs", {})[t.GetAttrs().get("TOOLS_Name")] = names
                for iid in names:
                    if iid and "speedSeries" in iid:
                        t.SetInput(iid, "10,20,30,40,50,60,70,80,90,99,90,80,70,60,50,40,30,20,10,5")
                        og["setSpeedSeries"] = t.GetInput(iid)
                    if iid and iid.endswith("sceneId"):
                        t.SetInput(iid, r1["sceneId"])
                        og["setSceneId"] = t.GetInput(iid)
        save()
        # render the OGraf timeline with alpha
        codecs = proj.GetRenderCodecs("mov") or {}
        og["movCodecs"] = codecs
        c4444 = next((v for k, v in codecs.items() if "4444" in k and "XQ" not in k), None)
        proj.SetCurrentRenderFormatAndCodec("mov", c4444)
        ok = proj.SetRenderSettings({"TargetDir": OUT, "CustomName": "ograf_render", "ExportVideo": True, "ExportAudio": False,
                                     "ExportAlpha": True, "MarkIn": 0, "MarkOut": 120})
        job = proj.AddRenderJob()
        og["renderJob"] = job
        if job and ok:
            t0 = time.time()
            proj.StartRendering(job)
            while proj.IsRenderingInProgress() and time.time() - t0 < 240:
                time.sleep(1)
            og["renderStatus"] = proj.GetRenderJobStatus(job)
            og["renderSeconds"] = round(time.time() - t0, 1)
            og["renderFiles"] = glob.glob(os.path.join(OUT, "ograf_render*"))
            proj.DeleteRenderJob(job)
    report["ograf"] = og
    save()
finally:
    pm.SaveProject()
    report["closed"] = pm.CloseProject(proj)
    report["deleted"] = pm.DeleteProject(name)
    save()
print(json.dumps(report, indent=1, default=str))
