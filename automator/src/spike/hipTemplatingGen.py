#!/usr/bin/env python3
"""人工股関節テンプレートのプラグインの実機検証（hipTemplatingCheck.ts）用の、合成の骨盤正面 X 線（DX）を作る。
**実行のたびに UID を新しく振る**。患者情報は含まない。被写体は寸法の分かっている球と円柱だけ（骨の形ではない）。

  python3 -I hipTemplatingGen.py <出力先フォルダ> <truth.json の出力先>

作り方: 点線源（検出器からの高さ SID）から検出器の各画素へ線を引き、立体を通る長さから濃度を決める（投影）。
真値は立体の寸法と置いた位置（mm）で、検出器上の位置は立体の点を同じ幾何で投影して求める。プラグインの計算は使わない。

座標: 検出器面を z=0、線源を (0, 0, SID)。x は画像の右向き、y は画像の下向き（mm）。画像の左が被写体の右。

シリーズ（どれも 1 枚）
  HIP-CAL    球のマーカーを股関節と同じ高さに置く。Imager Pixel Spacing だけを持つ
  HIP-OFF    球のマーカーを別の高さ（検出器寄り）に置く
  HIP-SWAP   HIP-CAL の左右を入れ替えた配置
  HIP-GEOM   HIP-CAL と同じ配置。Pixel Spacing（股関節の高さに換算した値）と校正の種別 GEOMETRY を持ち、白黒は MONOCHROME1
  HIP-BONE   （第 3 引数に骨の地図 npz を渡したときだけ）公開の骨の形の投影。見た目の確認用で、寸法の真値には使わない
"""
import importlib.util
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("reformatGen", HERE / "reformatGen.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

DX = "1.2.840.10008.5.1.4.1.1.1.1"
COLS, ROWS, IPS = 900, 700, 0.4  # 検出器 360 x 280 mm
SID = 1100.0
HIP_Z = 150.0   # 股関節の高さ（検出器から）
OFF_Z = 50.0    # HIP-OFF のマーカーの高さ
MARKER_D = 25.0
HEAD_D = 52.0
MU = 0.05       # 1 mm あたりの減弱（見た目用）


def unit(v):
    v = np.asarray(v, dtype=float)
    return v / np.linalg.norm(v)


def layout(mirror: bool, marker_z: float):
    """立体の一覧と、目印の点（3D）。mirror で左右（x の符号）を入れ替える。"""
    sx = -1.0 if mirror else 1.0
    P = lambda x, y, z=HIP_Z: np.array([sx * x, y, z], dtype=float)
    # 傾けた円板（カップの開口面の代わり）: 長軸は検出器に平行で水平から 40 度、短軸は検出器から 70 度起こす
    a = math.radians(40.0)
    u = np.array([sx * math.cos(a), -math.sin(a), 0.0])
    w = np.array([sx * math.sin(a), math.cos(a), 0.0])
    v = math.cos(math.radians(70.0)) * w + math.sin(math.radians(70.0)) * np.array([0.0, 0.0, 1.0])
    disk_c = P(-90.0, -60.0)
    pts = {
        "markerCenter": np.array([0.0, 40.0, marker_z]),
        "headR": P(-90.0, -60.0), "headL": P(90.0, -60.0),
        "teardropR": P(-45.0, -22.0), "teardropL": P(45.0, -18.0),
        "trochR": P(-105.0, 28.0), "trochL": P(105.0, 40.0),
        "canalR1": P(-128.0, 20.0), "canalR2": P(-120.0, 125.0),
        "canalL1": P(128.0, 20.0), "canalL2": P(122.0, 125.0),
        "diskLong1": disk_c - 26.0 * u, "diskLong2": disk_c + 26.0 * u,
    }
    spheres = [
        (pts["markerCenter"], MARKER_D / 2),
        (pts["headL"], HEAD_D / 2),
        (pts["teardropR"], 3.0), (pts["teardropL"], 3.0),
        (pts["trochR"], 3.0), (pts["trochL"], 3.0),
    ]
    cylinders = [  # (一端, 他端, 半径)
        (pts["canalR1"], pts["canalR2"], 7.0),
        (pts["canalL1"], pts["canalL2"], 7.0),
        (disk_c - 1.0 * unit(np.cross(u, v)), disk_c + 1.0 * unit(np.cross(u, v)), 26.0),
    ]
    return pts, spheres, cylinders


def project(p):
    """立体の点を、線源から検出器へ投影した位置（mm）。"""
    t = SID / (SID - p[2])
    return np.array([p[0] * t, p[1] * t])


def to_px(q):
    """検出器上の mm を、画像の座標（左上の画素の左上の角が 0,0）へ。"""
    return [float(q[0] / IPS + COLS / 2), float(q[1] / IPS + ROWS / 2)]


def render(spheres, cylinders) -> np.ndarray:
    xs = (np.arange(COLS) + 0.5 - COLS / 2) * IPS
    ys = (np.arange(ROWS) + 0.5 - ROWS / 2) * IPS
    X, Y = np.meshgrid(xs, ys)
    S = np.array([0.0, 0.0, SID])
    D = np.stack([X, Y, np.full_like(X, -SID)], axis=-1)
    D /= np.linalg.norm(D, axis=-1, keepdims=True)
    path = np.zeros_like(X)
    for c, r in spheres:
        oc = S - c
        b = D @ oc
        disc = b * b - (oc @ oc - r * r)
        path += np.where(disc > 0, 2 * np.sqrt(np.maximum(disc, 0)), 0)
    for p0, p1, r in cylinders:
        ax = unit(p1 - p0)
        length = float(np.linalg.norm(p1 - p0))
        oc = S - p0
        d_par = D @ ax
        d_perp = D - d_par[..., None] * ax
        oc_perp = oc - (oc @ ax) * ax
        A = np.sum(d_perp * d_perp, axis=-1)
        B = 2 * (d_perp @ oc_perp)
        C = oc_perp @ oc_perp - r * r
        disc = B * B - 4 * A * C
        ok = (disc > 0) & (A > 1e-12)
        sq = np.sqrt(np.maximum(disc, 0))
        A_safe = np.where(A > 1e-12, A, 1.0)
        t0, t1 = (-B - sq) / (2 * A_safe), (-B + sq) / (2 * A_safe)
        # 両端の面で切る
        oc_par = oc @ ax
        with np.errstate(divide="ignore", invalid="ignore"):
            ta, tb = (0 - oc_par) / d_par, (length - oc_par) / d_par
        lo, hi = np.minimum(ta, tb), np.maximum(ta, tb)
        seg = np.minimum(t1, hi) - np.maximum(t0, lo)
        path += np.where(ok & (seg > 0), seg, 0)
    return 400.0 + 3200.0 * (1.0 - np.exp(-MU * path))


def silhouette_check(img, c, r, name):
    """描いた球の影の幅が、接線の幾何から求めた幅と 1 画素以内で合うかを、生成の中で確かめる。"""
    q = project(c)
    row = int(round(q[1] / IPS + ROWS / 2 - 0.5))
    on = np.where(img[row] > 400.0 + 1.0)[0]
    cx = q[0] / IPS + COLS / 2
    near = on[np.abs(on + 0.5 - cx) < (r * 1.4) / IPS]
    width_px = near.max() - near.min() + 1
    # 線源から見た球の接線: 中心の方向から asin(r / 距離) だけ開く（x-z 面内で計算）
    dist = math.hypot(c[0], SID - c[2])
    base = math.atan2(c[0], SID - c[2])
    half = math.asin(r / dist)
    want = (SID * math.tan(base + half) - SID * math.tan(base - half)) / IPS
    assert abs(width_px - want) <= 1.0, (name, width_px, want)
    return want


def write(out: Path, desc, series_no, img, patient, study_uid, geom: bool):
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    series_uid = rg.new_uid()
    ds = rg.base_ds(d / "dx.dcm", DX, patient, study_uid, series_uid, series_no, desc, "DX")
    del ds.FrameOfReferenceUID
    rg.pixel_module(ds, ROWS, COLS, photometric="MONOCHROME1" if geom else "MONOCHROME2")
    ds.ImageType = ["ORIGINAL", "PRIMARY", ""]
    ds.PresentationIntentType = "FOR PRESENTATION"
    ds.BodyPartExamined = "PELVIS"
    ds.ViewPosition = "AP"
    ds.PatientOrientation = ["L", "F"]
    ds.InstanceNumber = 1
    ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 1, 0, "US"
    ds.PixelIntensityRelationship = "LOG"
    ds.PixelIntensityRelationshipSign = -1 if geom else 1
    ds.ImagerPixelSpacing = [IPS, IPS]
    ds.DistanceSourceToDetector = SID
    arr = np.clip(np.round(img), 0, 4095)
    if geom:
        ds.PixelSpacing = [IPS * (SID - HIP_Z) / SID] * 2
        ds.PixelSpacingCalibrationType = "GEOMETRY"
        ds.PixelSpacingCalibrationDescription = "object plane at hip height"
        arr = 4095 - arr
    ds.WindowCenter, ds.WindowWidth = 2000, 3600
    ds.PixelData = arr.astype("<u2").tobytes()
    ds.save_as(str(d / "dx.dcm"), enforce_file_format=True)
    return series_uid, ds.SOPInstanceUID


def line_dist(p, a, b):
    """点 p から、a-b を通る直線までの距離（同じ高さの面の中、mm）。"""
    ab, ap = b[:2] - a[:2], p[:2] - a[:2]
    return abs(ab[0] * ap[1] - ab[1] * ap[0]) / float(np.linalg.norm(ab))


def bone_series(out: Path, series_no, bone_path, patient, study_uid):
    """骨の見た目のシリーズ HIP-BONE。公開の骨の形を同じ幾何で投影した「骨を通る長さ」の地図（別の道具で作った npz）に、
    股関節の高さの球のマーカーを足す。寸法の真値には使わない（骨頭の径は球の当てはめによる目安）。"""
    z = np.load(bone_path)
    meta = json.loads(str(z["meta"]))
    g = meta["geometry"]
    assert (g["cols"], g["rows"], g["imagerPixelSpacing"], g["sid"], g["hipZ"]) == (COLS, ROWS, IPS, SID, HIP_Z), "骨の地図の幾何が違う"
    thick = z["thickness"].astype(np.float64)
    marker_c = np.array([0.0, 55.0, HIP_Z])
    marker = (render([(marker_c, MARKER_D / 2)], []) - 400.0) / 3200.0
    img = 400.0 + 3200.0 * (1.0 - np.exp(-0.03 * thick) * (1.0 - marker))
    series_uid, sop_uid = write(out, "HIP-BONE", series_no, img, patient, study_uid, False)
    t = SID / (SID - HIP_Z)
    return {
        "seriesUid": series_uid, "sopUid": sop_uid, "appearanceOnly": True, "source": meta["source"],
        "markerCenterPx": to_px(project(marker_c)), "markerWidthPx": MARKER_D * t / IPS,
        "headR": meta["headR"], "headL": meta["headL"], "trochR": meta["trochR"], "trochL": meta["trochL"],
    }


def main(out_dir: str, truth_path: str, bone_path: str | None = None):
    out = Path(out_dir)
    patient = {"name": "HIPTPL^PHANTOM", "id": f"HIP{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    truth = {
        "patientId": patient["id"], "patientName": patient["name"], "studyUid": study_uid,
        "geometry": {"sid": SID, "hipZ": HIP_Z, "offZ": OFF_Z, "imagerPixelSpacing": IPS, "rows": ROWS, "cols": COLS,
                     "magnificationAtHip": SID / (SID - HIP_Z), "magnificationAtOff": SID / (SID - OFF_Z)},
        "markerDiameterMm": MARKER_D, "headDiameterMm": HEAD_D, "series": {},
    }
    cases = [("HIP-CAL", False, HIP_Z, False), ("HIP-OFF", False, OFF_Z, False), ("HIP-SWAP", True, HIP_Z, False), ("HIP-GEOM", False, HIP_Z, True)]
    for no, (desc, mirror, marker_z, geom) in enumerate(cases, start=1):
        pts, spheres, cylinders = layout(mirror, marker_z)
        img = render(spheres, cylinders)
        marker_w = silhouette_check(img, pts["markerCenter"], MARKER_D / 2, desc + " marker")
        head_w = silhouette_check(img, pts["headL"], HEAD_D / 2, desc + " head")
        series_uid, sop_uid = write(out, desc, no, img, patient, study_uid, geom)
        # 被写体の右・左（mirror のときは画像上の左右が入れ替わる）
        side = {"R": "L", "L": "R"} if mirror else {"R": "R", "L": "L"}
        R, L = side["R"], side["L"]
        td = (pts["teardrop" + R], pts["teardrop" + L])
        d_r = line_dist(pts["troch" + R], *td)
        d_l = line_dist(pts["troch" + L], *td)
        tq = [project(td[0]), project(td[1])]
        dq = [project(pts["diskLong1"]), project(pts["diskLong2"])]
        ang = lambda a, b: math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
        incl = abs(ang(dq[0], dq[1]) - ang(tq[0], tq[1])) % 180.0
        incl = min(incl, 180.0 - incl)
        head_key = "headL"  # 球を置いた側（mirror のときは画像の左＝被写体の右）
        canal = ("canalL1", "canalL2")
        truth["series"][desc] = {
            "seriesUid": series_uid, "sopUid": sop_uid, "markerZ": marker_z, "mirror": mirror,
            "px": {k: to_px(project(p)) for k, p in pts.items()},
            # 被写体の右・左で引ける名前（左右を入れ替えた配置では、立体の名前の R・L と逆になる）
            "subjectPx": {(k.translate(str.maketrans("RL", "LR")) if mirror and k[:4] in ("head", "tear", "troc", "cana") else k): to_px(project(p)) for k, p in pts.items()},
            "markerWidthPx": marker_w, "headWidthPx": head_w,
            "headSide": "R" if mirror else "L",
            "trochDistanceMm": {"R": d_r, "L": d_l},
            "legLengthDifferenceMm": d_r - d_l,
            "inclinationDeg": incl,
            "femoralOffsetMm": line_dist(pts[head_key], pts[canal[0]], pts[canal[1]]),
        }
    if bone_path:
        truth["bone"] = bone_series(out, len(cases) + 1, bone_path, patient, study_uid)
    Path(truth_path).write_text(json.dumps(truth, indent=2), encoding="utf-8")
    print(json.dumps({k: {"lld": round(v["legLengthDifferenceMm"], 3), "incl": round(v["inclinationDeg"], 3), "offset": round(v["femoralOffsetMm"], 3)} for k, v in truth["series"].items()}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
