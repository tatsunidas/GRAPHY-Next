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
  CP-REG       6  軸位 26 枚。別の座標系で、固定側の座標を R(z 軸まわり 10°)·p+(6,-4,9) で写した先に置く（位置合わせの正解が厳密）。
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


# 向きが見た目で分かる「三脚」。中心から +x（患者の左 L）へ太い棒＋大きい球、+y（後方 P）へ棒＋中くらいの球、
# +z（頭側 H）へ長い棒＋小さい球と、12mm ごとの目盛り（スライス位置の目安）。−x・−y・−z には何も出ない。
# 反転・入れ替え・切り上げ/切り下げの取り違えが、画像を見るだけで分かる。HU 150 は窓 40/400 で灰白色（球の 900 は白）。
TRIPOD_C = (0.0, -0.8, 42.0)  # 格子上（x=0 は i=40、y は j=28、z は k=14）
TRIPOD_HU = 150.0


def add_orientation_tripod(vol: np.ndarray) -> None:
    z = np.arange(rg.NZ) * rg.DZ
    y = rg.Y0 + np.arange(rg.ROWS) * rg.PS_ROW
    x = rg.X0 + np.arange(rg.COLS) * rg.PS_COL
    Z, Y, X = np.meshgrid(z, y, x, indexing="ij")
    cx, cy, cz = TRIPOD_C
    dx, dy, dz = X - cx, Y - cy, Z - cz
    R = 1.6  # 棒の半径 mm

    def rod(along, lo, hi):
        axes = {"x": (dx, dy, dz), "y": (dy, dx, dz), "z": (dz, dx, dy)}[along]
        t, u, v = axes
        return (t >= lo) & (t <= hi) & (u * u + v * v <= R * R)

    def ball(c, r):
        return (X - c[0]) ** 2 + (Y - c[1]) ** 2 + (Z - c[2]) ** 2 <= r * r

    m = rod("x", 0, 20) | ball((cx + 20, cy, cz), 4.0)
    m |= rod("y", 0, 17) | ball((cx, cy + 17, cz), 3.0)
    m |= rod("z", 0, 30) | ball((cx, cy, cz + 30), 2.4)
    for k in range(1, 3):  # 12mm ごとの目盛り（z 方向の棒を横切る短い線、±4mm）
        zz = cz + 12 * k
        m |= (abs(Z - zz) <= 0.8) & (abs(dy) <= 0.8) & (abs(dx) <= 4.0)
    vol[m] = TRIPOD_HU


def main() -> None:
    out = Path(sys.argv[1])
    manifest_path = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "CPTEST^POINT", "id": f"CP{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    vol = rg.build_volume()  # [z, row(y), col(x)]
    add_orientation_tripod(vol)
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

    # 位置合わせ済みの動く側（moving）。座標系が別で、固定側の点 p を T(p)=R·p+t へ写す剛体変換の先に置く。
    # 画素はそのまま、向き（IOP）を R で回し、位置（IPP）を T で動かして作るので、変換の正解は厳密（固定側の球が
    # 同じ画素のまま、動く側の患者座標では T(球の中心) にある）。先頭 2 枚と末尾 2 枚を除いた 26 枚（添字の取り違えを検出するため）。
    import math

    deg, tvec = 10.0, (6.0, -4.0, 9.0)
    th = math.radians(deg)
    cs, sn = math.cos(th), math.sin(th)
    rot = [[cs, -sn, 0.0], [sn, cs, 0.0], [0.0, 0.0, 1.0]]

    def move(pt):
        return tuple(sum(rot[i][j] * pt[j] for j in range(3)) + tvec[i] for i in range(3))

    first, count = 2, 26
    reg_for = rg.new_uid()
    reg_ipps = [move((X0, Y0, k * DZ)) for k in range(first, first + count)]
    series["CP-REG"] = write(out, patient, study_uid, 6, "CP-REG", ax[first:first + count],
                             [cs, sn, 0, -sn, cs, 0], reg_ipps, PSR, PSC, DZ, for_uid=reg_for)
    reg = {
        "fixedFor": patient["for"], "movingFor": reg_for, "rotDeg": deg, "t": list(tvec),
        "matrix": [rot[0][0], rot[0][1], rot[0][2], tvec[0], rot[1][0], rot[1][1], rot[1][2], tvec[1],
                   rot[2][0], rot[2][1], rot[2][2], tvec[2], 0, 0, 0, 1],
        "firstSlice": first, "count": count,
    }

    manifest = {
        "patientId": patient["id"],
        "studyUid": study_uid,
        "series": series,
        "grid": {"cols": COLS, "rows": ROWS, "nz": NZ, "psCol": PSC, "psRow": PSR, "dz": DZ, "x0": X0, "y0": Y0},
        "spheres": rg.SPHERES,
        "corPartSlices": part,
        "reg": reg,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2))
    # 向きの目視確認用: 各向きの球 S1 を通る 1 枚の画素（確認は別の描画で行う）
    np.save(manifest_path.with_suffix(".cor-s1.npy"), cor[int(round((rg.SPHERES[0]["c"][1] - Y0) / PSR))])
    print(json.dumps({"series": list(series), "patientId": patient["id"]}))


if __name__ == "__main__":
    main()
