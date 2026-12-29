#!/usr/bin/env python3
"""前回検査の比較（priorCompareCheck.ts）の合成 CT を作る。実行のたびに UID と患者 ID を新しく振る。

体の形は患者座標（LPS mm）の解析的な関数。前回の検査は、今回の点 p を T(p) = R(z 軸まわり 4°)·p + t へ写した
位置に同じ体があるものとして、自分の格子で直接サンプリングする（今回の画素を写したものではない）。

  python3 priorCompareGen.py <出力先フォルダ> <manifest.json の出力先>

患者:
  A: 今回（2026-12-20）と前回（2026-06-15）。位置合わせができる組。
  A0: A の患者 ID に 1 文字足した別の患者（2026-10-01）。A の前回として出てはいけない。
  B: 今回と前回。前回は体の中の濃淡を反転してあり、自動の位置合わせは失敗する。結節（900 HU）は両方に写る。
  E: 患者 ID が空の 2 検査。帯を出してはいけない。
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

CT = "1.2.840.10008.5.1.4.1.1.2"
N, PS, DZ = 96, 2.0, 3.0
XY0 = -95.0
NODULES = [[-36.0, -12.0, 60.0], [34.0, 16.0, 120.0]]


def body(x, y, z, inverted):
    """HU。inverted は体の中の軟部と肺の濃淡を入れ替える（結節はそのまま）。"""
    def ell(cx, cy, cz, a, b, c):
        return ((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 + ((z - cz) / c) ** 2 <= 1.0

    soft, air_lung = (-800.0, 40.0) if inverted else (40.0, -800.0)
    hu = np.full(x.shape, -1000.0, dtype=np.float32)
    hu[(x / 82.0) ** 2 + (y / 62.0) ** 2 + ((z - 95.0) / 150.0) ** 2 <= 1.0] = soft
    hu[ell(-38, -6, 80, 28, 40, 70)] = air_lung
    hu[ell(40, -2, 95, 24, 36, 55)] = air_lung
    hu[ell(14, -18, 70, 22, 20, 26)] = -100.0 if inverted else 150.0
    hu[(x - 4) ** 2 + (y - 42) ** 2 <= 11 ** 2] = -300.0 if inverted else 200.0
    hu[ell(30, 34, 140, 12, 9, 16)] = -90.0
    for cx, cy, cz in NODULES:
        hu[(x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 <= 7.0 ** 2] = 900.0
    return hu


def write(out: Path, patient, study_uid, date, desc, z0, nz, for_uid, transform, inverted):
    """transform = (回転角[deg], 平行移動) は今回→この検査。この検査の点 q の中身は、今回の点 T^-1(q) の中身。"""
    deg, t = transform
    th = math.radians(deg)
    cs, sn = math.cos(th), math.sin(th)
    series_uid = rg.new_uid()
    d = out / f"{desc}-{study_uid[-8:]}"
    d.mkdir(parents=True, exist_ok=True)
    axis = XY0 + np.arange(N) * PS
    Y, X = np.meshgrid(axis, axis, indexing="ij")
    for k in range(nz):
        z = z0 + k * DZ
        qx, qy = X - t[0], Y - t[1]
        px, py = cs * qx + sn * qy, -sn * qx + cs * qy
        img = body(px, py, np.full(X.shape, z - t[2]), inverted)
        ds = rg.base_ds(d / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, 2, desc, "CT")
        ds.StudyDate = date
        ds.StudyDescription = "CT chest"
        ds.FrameOfReferenceUID = for_uid
        rg.pixel_module(ds, N, N)
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.PixelSpacing = [PS, PS]
        ds.SliceThickness = DZ
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [XY0, XY0, z]
        ds.InstanceNumber = k + 1
        ds.WindowCenter = 40
        ds.WindowWidth = 400
        ds.PixelData = (img + 1024).clip(0, 65535).astype("<u2").tobytes()
        ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)
    return {"studyUid": study_uid, "seriesUid": series_uid, "forUid": for_uid, "z0": z0, "nz": nz, "desc": desc}


def main() -> None:
    out, manifest_path = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    stamp = int(time.time())
    manifest = {"nodules": NODULES, "dz": DZ}
    same = (0.0, (0.0, 0.0, 0.0))

    def patient(key, pid, studies):
        p = {"name": f"PRIOR^{key}", "id": pid, "for": ""}
        manifest[key] = {"patientId": pid}
        for name, date, desc, z0, nz, transform, inverted in studies:
            manifest[key][name] = write(out, p, rg.new_uid(), date, desc, z0, nz, rg.new_uid(), transform, inverted)
            manifest[key][name]["transform"] = {"deg": transform[0], "t": list(transform[1])}

    cur = ("current", "20261220", "PR-NOW", 0.0, 64, same, False)
    patient("A", f"PRA{stamp}", [cur, ("prior", "20260615", "PR-OLD", 12.0, 66, (4.0, (8.0, -6.0, 21.0)), False)])
    patient("A0", f"PRA{stamp}0", [("current", "20261001", "PR-PART", 0.0, 8, same, False)])
    patient("B", f"PRB{stamp}", [("current", "20261220", "PR-BNOW", 0.0, 64, same, False), ("prior", "20260301", "PR-INV", 12.0, 66, (0.0, (6.0, 0.0, 24.0)), True)])
    patient("E", "", [("current", "20261220", "PR-ENOW", 0.0, 64, same, False), ("prior", "20260101", "PR-NOID", 0.0, 8, same, False)])
    manifest_path.write_text(json.dumps(manifest, indent=2))
    print(json.dumps({k: manifest[k]["patientId"] for k in ("A", "A0", "B", "E")}))


if __name__ == "__main__":
    main()
