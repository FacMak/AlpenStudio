"""AlpenStudio × DaVinci Resolve Studio end-to-end test (real Resolve, real AlpenStudio app).

Run with Resolve's bundled Python while Resolve Studio and AlpenStudio (fixture library) are running:
  D:\\Davinci\\ResolvePython\\ResolvePython.exe scripts\\resolve-e2e.py <fixture.json> <evidenceDir> <titleName>

Creates a THROWAWAY project, imports an AlpenStudio ProRes 4444 overlay rendered by the app (checks alpha),
puts it over a video clip, inserts the AlpenStudio Fusion title, renders the timeline (H.264) and deletes
the throwaway project again. The user's projects are not touched.
"""
import json, os, subprocess, sys, time, urllib.request

fixture_file, ev_dir, title_name = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(ev_dir, exist_ok=True)
fx = json.load(open(fixture_file, encoding="utf-8"))
settings = json.load(open(os.path.join(os.environ["APPDATA"], "AlpenStudio", "settings.json"), encoding="utf-8"))
BRIDGE = "http://127.0.0.1:%d" % settings.get("bridgeActivePort", 47831)
report = {"startedAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "steps": []}


def step(name, ok, **data):
    report["steps"].append({"name": name, "ok": bool(ok), **data})
    print(("OK  " if ok else "FAIL") + " " + name, json.dumps(data, default=str)[:300])


def api(method, path, body=None):
    req = urllib.request.Request(BRIDGE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"content-type": "application/json", "x-alpenstudio-token": settings["bridgeToken"], "x-alpenstudio-client": "resolve-e2e"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def finish():
    report["ok"] = all(s["ok"] for s in report["steps"])
    json.dump(report, open(os.path.join(ev_dir, "resolve-e2e-report.json"), "w", encoding="utf-8"), indent=1, default=str)
    print("RESOLVE E2E:", "BESTANDEN" if report["ok"] else "FEHLER")


# 1) overlay rendered by the real AlpenStudio app (same request the Resolve plugin sends)
start = int(fx["runStartUtcMs"])
job = api("POST", "/api/render", {"projectId": fx["projectId"], "kind": "widget-alpha", "widgetSetId": fx["setId"], "startUtcMs": start,
                                    "endUtcMs": start + 4000, "width": 1920, "height": 1080, "fpsNum": 30, "fpsDen": 1, "format": "prores4444"})
for _ in range(300):
    j = api("GET", "/api/render-jobs/" + job["id"])
    if j["status"] in ("done", "failed", "cancelled"):
        break
    time.sleep(1)
overlay = j.get("outputPath")
step("AlpenStudio renders ProRes 4444 overlay", j["status"] == "done" and overlay and os.path.exists(overlay), path=overlay)

import DaVinciResolveScript as dvr
resolve = None
for _ in range(120):
    resolve = dvr.scriptapp("Resolve")
    if resolve:
        break
    time.sleep(1)
step("connected to Resolve", resolve is not None, product=resolve and resolve.GetProductName(), version=resolve and resolve.GetVersionString())
if not resolve:
    finish(); sys.exit(1)

pm = resolve.GetProjectManager()
original = pm.GetCurrentProject().GetName() if pm.GetCurrentProject() else None
if original and original.startswith("AlpenStudioE2E_"):
    pm.CloseProject(pm.GetCurrentProject())
    original = None
saved_projects = pm.GetProjectListInCurrentFolder() or []
if original not in saved_projects:
    original = None  # e.g. unsaved "Untitled Project"
for leftover in [n for n in saved_projects if n.startswith("AlpenStudioE2E_")]:  # only our own throwaway projects
    pm.DeleteProject(leftover)
pname = "AlpenStudioE2E_" + time.strftime("%Y%m%d_%H%M%S")
proj = pm.CreateProject(pname)
step("throwaway project created", proj is not None, project=pname, previous=original)
if not proj:
    finish(); sys.exit(1)
try:
    for k, v in (("timelineResolutionWidth", "1920"), ("timelineResolutionHeight", "1080"), ("timelineFrameRate", "30"), ("timelinePlaybackFrameRate", "30")):
        proj.SetSetting(k, v)
    mp = proj.GetMediaPool()
    bg_file = next(os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(os.path.dirname(fixture_file), "demo")) for f in fs if f.upper().endswith(".MP4"))
    items = mp.ImportMedia([bg_file, overlay])
    bg = next(i for i in items if i.GetClipProperty("File Path").upper().endswith(".MP4"))
    ov = next(i for i in items if i.GetClipProperty("File Path").lower().endswith(".mov"))
    props = ov.GetClipProperty()
    alpha = props.get("Alpha mode") or props.get("Alpha Mode")
    step("overlay imported, alpha recognised", alpha and alpha.lower() not in ("none", ""), codec=props.get("Video Codec"), alphaMode=alpha,
         resolution=props.get("Resolution"), fps=props.get("FPS"), frames=props.get("Frames"))

    tl = mp.CreateEmptyTimeline("AlpenStudio E2E")
    proj.SetCurrentTimeline(tl)
    tl.AddTrack("video")
    tl.AddTrack("video")
    # Titles are inserted with an *insert edit* (ripples all tracks) on the current destination track,
    # which follows the last append. So: make V3 the destination with a far-away helper clip, insert the
    # title at frame 0, remove the helper, and only then lay video (V1) and overlay (V2) at frame 0 with
    # non-rippling appends.
    if "--no-title" in sys.argv:
        title_name = "__none__"
    start_f = tl.GetStartFrame()
    helper = mp.AppendToTimeline([{"mediaPoolItem": bg, "trackIndex": 3, "recordFrame": start_f + 3000}])
    tl.SetCurrentTimecode(tl.GetStartTimecode())
    title = tl.InsertFusionTitleIntoTimeline(title_name) if title_name != "__none__" else None
    if helper:
        tl.DeleteClips(helper, False)
    a = mp.AppendToTimeline([{"mediaPoolItem": bg, "trackIndex": 1, "recordFrame": start_f}])
    b = mp.AppendToTimeline([{"mediaPoolItem": ov, "trackIndex": 2, "recordFrame": start_f}])
    step("background on V1, overlay on V2 at frame 0", bool(a) and bool(b) and a[0].GetStart() == start_f and b[0].GetStart() == start_f,
         v1Start=a and a[0].GetStart(), v2Start=b and b[0].GetStart(), timelineStart=start_f)
    tracks = {i: [x.GetName() for x in (tl.GetItemListInTrack("video", i) or [])] for i in range(1, tl.GetTrackCount("video") + 1)}
    step("AlpenStudio Fusion title on its own track V3 at frame 0", title is not None and title_name in tracks.get(3, []) and title.GetStart() == start_f,
         title=title_name, titleStart=title and title.GetStart(), tracks=tracks)

    out_dir = os.path.abspath(ev_dir)
    proj.SetCurrentRenderFormatAndCodec("mp4", "H264")
    proj.SetRenderSettings({"TargetDir": out_dir, "CustomName": "resolve-e2e-render", "SelectAllFrames": False, "MarkIn": tl.GetStartFrame(), "MarkOut": tl.GetStartFrame() + 119})
    jid = proj.AddRenderJob()
    started = proj.StartRendering([jid], False)
    for _ in range(600):
        if not proj.IsRenderingInProgress():
            break
        time.sleep(1)
    st = proj.GetRenderJobStatus(jid)
    mp4 = os.path.join(out_dir, "resolve-e2e-render.mp4")
    step("timeline rendered by Resolve", started and st.get("JobStatus") == "Complete" and os.path.exists(mp4), status=st, file=mp4)
    if os.path.exists(mp4):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1.5", "-i", mp4, "-frames:v", "1", os.path.join(out_dir, "resolve-render-frame.png")], check=False)
        proj.DeleteRenderJob(jid)
finally:
    pm.SaveProject()
    reloaded = bool(original) and pm.LoadProject(original)
    if not reloaded:
        pm.CloseProject(pm.GetCurrentProject())
    deleted = pm.DeleteProject(pname)
    step("throwaway project deleted", deleted, project=pname, reloaded=original if reloaded else None, remaining=[n for n in (pm.GetProjectListInCurrentFolder() or []) if n.startswith("AlpenStudioE2E_")])
    finish()
