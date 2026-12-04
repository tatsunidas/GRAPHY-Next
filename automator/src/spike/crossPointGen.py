#!/usr/bin/env python3
"""3D ポイント（crossPointCheck.ts）の検査用 DICOM を作る。**実行のたびに UID を新しく振る**。

reformatGen.py と同じ 3D 形状（患者座標 LPS mm の球 2 個）から、**同じ座標系の軸位・冠状・矢状を別々のシリーズとして**作る。
正解は 3D 形状（球の中心）で、画像から測る側と同じ仮定では作らない。

  python3 -I crossPointGen.py <出力先フォルダ> <manifest.json の出力先>

シリーズ（SeriesDescription・SeriesNumber）:
  CP-AX        1  軸位。IOP [1,0,0, 0,1,0]。法線 +z。
  CP-COR       2  冠状。IOP [1,0,0, 0,0,-1]（行は下向き＝z 減少）。法線 +y。
  CP-SAG       3  矢状。IOP [0,1,0, 0,0,-1]。法線 -x。
  CP-COR-PART  4  冠状の一部（y が球 S1 の手前で終わる）。範囲外の検査用。
  CP-AX-OFOR   5  軸位。FrameOfReferenceUID だけ別。座標系違いの負例。
"""
import importlib.util
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("reformatGen", HERE / "reformatGen.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

CT = "1.2.840.10008.5.1.4.1.1.2"


def write(out: Path, patient, study_uid, number, desc, imgs, iop, ipps, px_row, px_col, thickness, for_uid=None):
    """imgs: [n][rows][cols] の HU。ipps: n 個の IPP。"""
    series_uid = rg.new_uid()
    d = out / desc
    d.mkdir(parents=True, exist_ok=True)
    rows, cols = imgs[0].shape
    for k, img in enumerate(imgs):
        ds = rg.base_ds(d / f"{k:03d}.dcm", CT, patient, study_uid, series_uid, number, desc, "CT")
        if for_uid:
            ds.FrameOfReferenceUID = for_uid
        rg.pixel_module(ds, rows, cols)
        ds.RescaleSlope = 1
        ds.RescaleIntercept = -1024
        ds.PixelSpacing = [px_row, px_col]
        ds.SliceThickness = thickness
        ds.ImageOrientationPatient = iop
        ds.ImagePositionPatient = list(ipps[k])
        ds.InstanceNumber = k + 1
        ds.WindowCenter = 40
        ds.WindowWidth = 400
        ds.PixelData = (img + 1024).clip(0, 65535).astype("<u2").tobytes()
        ds.save_as(str(d / f"{k:03d}.dcm"), enforce_file_format=True)
    return series_uid


def main() -> None:
    out = Path(sys.argv[1])
    manifest_path = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "CPTEST^POINT", "id": f"CP{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    vol = rg.build_volume()  # [z, row(y), col(x)]
    NZ, ROWS, COLS = rg.NZ, rg.ROWS, rg.COLS
    X0, Y0, DZ, PSR, PSC = rg.X0, rg.Y0, rg.DZ, rg.PS_ROW, rg.PS_COL
    ztop = (NZ - 1) * DZ

    series = {}
    # 軸位: 画像 [row=y, col=x]、スライス k は z = k*DZ。
    ax = [vol[k] for k in range(NZ)]
    series["CP-AX"] = write(out, patient, study_uid, 1, "CP-AX", ax, [1, 0, 0, 0, 1, 0],
                            [(X0, Y0, k * DZ) for k in range(NZ)], PSR, PSC, DZ)
    # 冠状: スライス j は y = Y0 + j*PSR。画像 [row=下向き(z 減少), col=x]。
    cor = [vol[::-1, j, :] for j in range(ROWS)]
    cor_ipps = [(X0, Y0 + j * PSR, ztop) for j in range(ROWS)]
    series["CP-COR"] = write(out, patient, study_uid, 2, "CP-COR", cor, [1, 0, 0, 0, 0, -1], cor_ipps, DZ, PSC, PSR)
    # 矢状: スライス i は x = X0 + i*PSC。画像 [row=下向き, col=y]。法線は -x。
    sag = [vol[::-1, :, i] for i in range(COLS)]
    sag_ipps = [(X0 + i * PSC, Y0, ztop) for i in range(COLS)]
    series["CP-SAG"] = write(out, patient, study_uid, 3, "CP-SAG", sag, [0, 1, 0, 0, 0, -1], sag_ipps, DZ, PSR, PSC)
    # 冠状の一部（先頭 20 枚: y = Y0 .. Y0+19*PSR）。球 S1（y=-8）は、最後の面（y=-8.9）より 0.9mm 先なので範囲外。
    part = 20
    series["CP-COR-PART"] = write(out, patient, study_uid, 4, "CP-COR-PART", cor[:part], [1, 0, 0, 0, 0, -1],
                                  cor_ipps[:part], DZ, PSC, PSR)
    # 座標系違いの軸位。
    other_for = rg.new_uid()
    series["CP-AX-OFOR"] = write(out, patient, study_uid, 5, "CP-AX-OFOR", ax, [1, 0, 0, 0, 1, 0],
                                 [(X0, Y0, k * DZ) for k in range(NZ)], PSR, PSC, DZ, for_uid=other_for)

    manifest = {
        "patientId": patient["id"],
        "studyUid": study_uid,
        "series": series,
        "grid": {"cols": COLS, "rows": ROWS, "nz": NZ, "psCol": PSC, "psRow": PSR, "dz": DZ, "x0": X0, "y0": Y0},
        "spheres": rg.SPHERES,
        "corPartSlices": part,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2))
    # 向きの目視確認用: 各向きの球 S1 を通る 1 枚の画素（確認は別の描画で行う）
    np.save(manifest_path.with_suffix(".cor-s1.npy"), cor[int(round((rg.SPHERES[0]["c"][1] - Y0) / PSR))])
    print(json.dumps({"series": list(series), "patientId": patient["id"]}))


if __name__ == "__main__":
    main()
