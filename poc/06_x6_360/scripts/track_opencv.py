"""PoC 6: OpenCV tracker comparison (CSRT / NanoTrack / VitTrack) on re-projected rectilinear views.

Same orchestration idea as src/tracker.ts: each frame a rectilinear view is rendered around the
previous estimate (seam-free via BORDER_WRAP), the OpenCV tracker updates inside that view, and the
bbox centre is converted back to yaw/pitch. On failure/low score -> coast with angular velocity.

usage: python -I scripts/track_opencv.py <data_dir> <clip> <csrt|nano|vit> <models_dir> <out_json>
"""
import json, sys, time, math
import numpy as np
import cv2

data_dir, clip, kind, models, out_path = sys.argv[1:6]
gt = json.load(open(f"{data_dir}/{clip}.gt.json"))
W, H = gt["width"], gt["height"]
SIZE_DEG = gt["targetRadiusDeg"] * 2
VIEW = 256
DEG_PER_PX = 0.15
F = 1.0 / math.radians(DEG_PER_PX)

def rot(yaw, pitch):
    y, p = math.radians(yaw), math.radians(-pitch)
    Ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    Rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    return Ry @ Rx

xs, ys = np.meshgrid(np.arange(VIEW) + 0.5 - VIEW / 2, -(np.arange(VIEW) + 0.5 - VIEW / 2))
LOCAL = np.stack([xs / F, ys / F, np.ones_like(xs)], -1)  # VIEW x VIEW x 3

def view(frame, yaw, pitch):
    d = LOCAL @ rot(yaw, pitch).T
    u = (np.arctan2(d[..., 0], d[..., 2]) / (2 * np.pi) + 0.5) * W - 0.5
    v = (0.5 - np.arctan2(d[..., 1], np.hypot(d[..., 0], d[..., 2])) / np.pi) * H - 0.5
    return cv2.remap(frame, u.astype(np.float32), v.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)

def px_to_yp(px, py, yaw, pitch):
    d = rot(yaw, pitch) @ np.array([(px - VIEW / 2) / F, -(py - VIEW / 2) / F, 1.0])
    return math.degrees(math.atan2(d[0], d[2])), math.degrees(math.atan2(d[1], math.hypot(d[0], d[2])))

def wrap(a):
    return (a + 180) % 360 - 180

def ang(a, b):
    da = np.array([math.cos(math.radians(a[1])) * math.sin(math.radians(a[0])), math.sin(math.radians(a[1])), math.cos(math.radians(a[1])) * math.cos(math.radians(a[0]))])
    db = np.array([math.cos(math.radians(b[1])) * math.sin(math.radians(b[0])), math.sin(math.radians(b[1])), math.cos(math.radians(b[1])) * math.cos(math.radians(b[0]))])
    return math.degrees(math.atan2(np.linalg.norm(np.cross(da, db)), float(da @ db)))

def make():
    if kind == "csrt":
        return cv2.TrackerCSRT_create(), None
    if kind == "nano":
        p = cv2.TrackerNano_Params(); p.backbone = f"{models}/nanotrack_backbone_sim.onnx"; p.neckhead = f"{models}/nanotrack_head_sim.onnx"
        return cv2.TrackerNano_create(p), "score"
    if kind == "vit":
        p = cv2.TrackerVit_Params(); p.net = f"{models}/object_tracking_vittrack_2023sep.onnx"
        return cv2.TrackerVit_create(p), "score"
    raise SystemExit("unknown tracker")

cap = cv2.VideoCapture(f"{data_dir}/{clip}.mp4", cv2.CAP_FFMPEG)
tr, has_score = make()
res, ms = [], 0.0
yaw = pitch = vy = vp = 0.0
coast = 0
box_px = SIZE_DEG * 1.2 / DEG_PER_PX
for i, g in enumerate(gt["frames"]):
    ok, frame = cap.read()
    if not ok:
        break
    t0 = time.perf_counter()
    if i == 0:
        yaw, pitch = g["yaw"], g["pitch"]
        img = view(frame, yaw, pitch)
        tr.init(img, (int(VIEW / 2 - box_px / 2), int(VIEW / 2 - box_px / 2), int(box_px), int(box_px)))
        state, score = "track", 1.0
    else:
        py_, pp_ = wrap(yaw + vy), pitch + vp   # predicted (per-frame velocity)
        img = view(frame, py_, pp_)
        ok, bb = tr.update(img)
        score = float(tr.getTrackingScore()) if has_score else (1.0 if ok else 0.0)
        if ok and score >= 0.3:
            ny, np_ = px_to_yp(bb[0] + bb[2] / 2, bb[1] + bb[3] / 2, py_, pp_)
            dy = wrap(ny - yaw); dp = np_ - pitch
            if coast == 0:
                vy, vp = 0.7 * vy + 0.3 * dy, 0.7 * vp + 0.3 * dp
            yaw, pitch, coast, state = wrap(ny), np_, 0, "track"
        else:
            yaw, pitch, coast, state = py_, pp_, coast + 1, "coast"
        # the tracker's internal box refers to the view it just saw; the next view is re-centred on
        # the estimate, so re-anchor the box at the centre (cheap re-init keeps the learnt model for CSRT? no -> only re-init on drift)
    ms += (time.perf_counter() - t0) * 1000
    res.append({"f": i, "yaw": yaw, "pitch": pitch, "state": state, "score": score, "err": ang((yaw, pitch), (g["yaw"], g["pitch"])), "vis": g["visible"]})

errs = np.array([r["err"] for r in res]); vis = np.array([r["vis"] >= 0.5 for r in res])
seam = [k for k in range(1, len(gt["frames"])) if abs(gt["frames"][k]["yaw"] - gt["frames"][k - 1]["yaw"]) > 180]
summary = {
    "tracker": kind, "opencv": cv2.__version__, "frames": len(res),
    "meanErrDeg": round(float(errs.mean()), 3), "medianErrDeg": round(float(np.median(errs)), 3), "maxErrDeg": round(float(errs.max()), 3),
    "pctWithin3deg_all": round(float((errs <= 3).mean() * 100), 2), "pctWithin3deg_visible": round(float((errs[vis] <= 3).mean() * 100), 2),
    "msPerFrame_incl_reprojection": round(ms / len(res), 2),
    "seamMaxErrPm15": [round(float(errs[max(0, k - 15):k + 15].max()), 3) for k in seam],
    "errLast30": round(float(errs[-30:].mean()), 3),
}
print(json.dumps(summary))
json.dump({"summary": summary, "perFrame": res}, open(out_path, "w"))
