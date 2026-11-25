"""Telemyra PoC 2 - DaVinci Resolve Studio alpha import check (Resolve scripting API).

Non-destructive by design:
  * creates a throw-away project "Telemyra_PoC2_AlphaCheck_<ts>", imports the test files into its media pool,
    reads clip properties, then closes and deletes that project again;
  * refuses to run if the currently open project has unsaved work it would have to close
    (pass --force-switch to allow switching away from the current project; Resolve auto-saves on project switch).

Prerequisites:
  * DaVinci Resolve Studio running, Preferences > System > General > "External scripting using" = Local
  * Environment (Windows defaults):
      RESOLVE_SCRIPT_API=%PROGRAMDATA%\\Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting
      RESOLVE_SCRIPT_LIB=D:\\Davinci\\fusionscript.dll
      PYTHONPATH=%RESOLVE_SCRIPT_API%\\Modules
  * Python version supported by the Resolve build (3.6+ 64-bit).

Run:  python resolve_check_alpha.py [--media F:/Telemyra/poc/sample_data/02_render_bench/alpha] [--force-switch]
Output: ../results/resolve_alpha_check.json
"""
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
args = sys.argv[1:]
MEDIA = Path(args[args.index("--media") + 1]) if "--media" in args else HERE.parent.parent / "sample_data" / "02_render_bench" / "alpha"
REPORT = HERE.parent / "results" / "resolve_alpha_check.json"
FORCE_SWITCH = "--force-switch" in args

os.environ.setdefault("RESOLVE_SCRIPT_API", os.path.expandvars(r"%PROGRAMDATA%\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting"))
os.environ.setdefault("RESOLVE_SCRIPT_LIB", r"D:\Davinci\fusionscript.dll")
sys.path.append(os.path.join(os.environ["RESOLVE_SCRIPT_API"], "Modules"))

TESTS = [
    ("prores4444", "prores4444.mov"),
    ("prores4444xq", "prores4444xq.mov"),
    ("png_seq", "png_seq"),          # folder -> imported as image sequence
    ("qtrle", "qtrle.mov"),
    ("png_mov", "png_in.mov"),
    ("cfhd", "cineform.mov"),
    ("dnxhr444", "dnxhr444.mov"),
]
PROPS = ["File Name", "Resolution", "FPS", "Frames", "Video Codec", "Format", "Alpha mode", "Bit Depth", "Type"]


def main():
    report = {"host": "DaVinci Resolve", "startedAt": time.ctime(), "results": []}
    try:
        import DaVinciResolveScript as dvr  # noqa
    except Exception as e:  # pragma: no cover
        report["fatal"] = f"cannot import DaVinciResolveScript: {e}"
        return report
    resolve = dvr.scriptapp("Resolve")
    if resolve is None:
        report["fatal"] = "Resolve not reachable (not running, or external scripting disabled)"
        return report
    report["version"] = resolve.GetVersionString()
    report["product"] = resolve.GetProductName()
    pm = resolve.GetProjectManager()
    current = pm.GetCurrentProject()
    cur_name = current.GetName() if current else None
    report["previousProject"] = cur_name
    if cur_name and cur_name != "Untitled Project" and not FORCE_SWITCH:
        report["fatal"] = f"project '{cur_name}' is open; re-run with --force-switch to allow switching"
        return report

    name = f"Telemyra_PoC2_AlphaCheck_{int(time.time())}"
    proj = pm.CreateProject(name)
    if not proj:
        report["fatal"] = "CreateProject failed"
        return report
    try:
        ms = resolve.GetMediaStorage()
        pool = proj.GetMediaPool()
        for tid, rel in TESTS:
            p = MEDIA / rel
            r = {"id": tid, "path": str(p), "exists": p.exists()}
            if p.exists():
                items = ms.AddItemListToMediaPool([str(p)]) if p.is_dir() else pool.ImportMedia([str(p)])
                if items:
                    it = items[0]
                    r["props"] = {k: it.GetClipProperty(k) for k in PROPS}
                    alpha = (r["props"].get("Alpha mode") or "").lower()
                    r["alphaRecognized"] = alpha not in ("", "none")
                else:
                    r["error"] = "import returned no items (format unsupported?)"
            report["results"].append(r)
    finally:
        pm.CloseProject(proj)
        report["tempProjectDeleted"] = bool(pm.DeleteProject(name))
        if cur_name:
            pm.LoadProject(cur_name)
    report["finishedAt"] = time.ctime()
    return report


if __name__ == "__main__":
    rep = main()
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(rep, indent=2), encoding="utf-8")
    print(json.dumps(rep, indent=2))
