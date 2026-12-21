#!/usr/bin/env python3
"""
プラグインが書いた線維束のファイル（tck・vtk）を、プラグインと独立の読み手（nibabel・vtk）で読んで、
ファントムの真値（束の位置・長さ）と突き合わせる。あわせて、別の書き手（nibabel）で tck を作る（アプリの読み込みの検査に使う）。

  python dti-tract-file-check.py <truth.json> --all all.tck [--selected sel.tck --selected-bundle 3] [--vtk all.vtk] [--write-nib out.tck]

出力は JSON。nibabel と vtk が要る（無ければ終了コード 3。合格にしない）。
tck の座標は NIfTI と同じ向き（x: 左→右、y: 後→前、z: 足→頭）。患者座標 LPS へは x・y の符号を入れ替える。
"""
import argparse
import json
import sys

try:
    import nibabel as nib
    import numpy as np
    from nibabel.streamlines import Tractogram, TckFile
except ImportError as e:  # 黙って合格にしない
    print(json.dumps({"error": f"missing dependency: {e}"}))
    sys.exit(3)


def load_truth(path):
    t = json.load(open(path))
    nx, ny, nz = t["dims"]
    labels = np.asarray(t["labels"], dtype=np.int16).reshape(nz, ny, nx)
    iop = np.asarray(t["iop"], float)
    # 束の画素を 1 画素（26 近傍）広げたもの。追跡は、補間した FA が下限を切る所（束の縁から 1 画素以内）まで進むので、
    # 正しい座標なら全部の点がこの中に入る。
    core = labels >= 2
    pad = np.pad(core, 1)
    near = np.zeros_like(core)
    for dz in range(3):
        for dy in range(3):
            for dx in range(3):
                near |= pad[dz:dz + nz, dy:dy + ny, dx:dx + nx]
    return {
        "dims": (nx, ny, nz), "labels": labels, "near": near, "sp": float(t["spacing"]),
        "row": iop[:3], "col": iop[3:], "ipp0": np.asarray(t["ipp0"], float), "step": np.asarray(t["sliceStep"], float),
        "bundles": t["bundles"],
    }


def label_of(points_lps, T, near=False):
    """各点の最寄りの画素のラベル（画像の外は -1）。near=True なら、束から 1 画素以内か（0/1）。"""
    d = points_lps - T["ipp0"]
    i = np.rint(d @ T["row"] / T["sp"]).astype(int)
    j = np.rint(d @ T["col"] / T["sp"]).astype(int)
    k = np.rint(d @ T["step"] / (T["step"] @ T["step"])).astype(int)
    nx, ny, nz = T["dims"]
    ok = (i >= 0) & (i < nx) & (j >= 0) & (j < ny) & (k >= 0) & (k < nz)
    out = np.full(len(points_lps), -1, dtype=int)
    out[ok] = (T["near"] if near else T["labels"])[k[ok], j[ok], i[ok]]
    return out


def analyse(streamlines_ras, T):
    """線ごとに、点の大半が入っている束と長さを出す。座標は「tck の向き」として解釈する。"""
    flip = np.array([-1.0, -1.0, 1.0])
    per = {}
    in_bundle = 0
    near_bundle = 0
    total = 0
    lengths = []
    for s in streamlines_ras:
        p = np.asarray(s, float) * flip
        lab = label_of(p, T)
        total += len(lab)
        in_bundle += int(np.sum(lab >= 2))
        near_bundle += int(np.sum(label_of(p, T, near=True) == 1))
        length = float(np.sum(np.linalg.norm(np.diff(p, axis=0), axis=1))) if len(p) > 1 else 0.0
        lengths.append(length)
        b = lab[lab >= 2]
        if len(b) == 0:
            key = "none"
        else:
            vals, cnt = np.unique(b, return_counts=True)
            key = str(int(vals[np.argmax(cnt)]))
        per.setdefault(key, []).append(length)
    return {
        "lines": len(lengths),
        "points": total,
        "fractionOfPointsInBundles": (in_bundle / total) if total else None,
        "pointsNotWithinOneVoxelOfBundles": total - near_bundle,
        "medianMm": float(np.median(lengths)) if lengths else None,
        "maxMm": float(np.max(lengths)) if lengths else None,
        "bundles": {
            k: {"lines": len(v), "lengthMedianMm": float(np.median(v)), "truthLengthMm": T["bundles"].get(k, {}).get("lengthMm")}
            for k, v in sorted(per.items())
        },
    }


def read_vtk(path):
    import vtk
    from vtk.util.numpy_support import vtk_to_numpy
    r = vtk.vtkPolyDataReader()
    r.SetFileName(path)
    r.Update()
    pd = r.GetOutput()
    pts = vtk_to_numpy(pd.GetPoints().GetData()).astype(float) if pd.GetNumberOfPoints() else np.zeros((0, 3))
    sizes = []
    ids = vtk.vtkIdList()
    lines = pd.GetLines()
    lines.InitTraversal()
    order = []
    while lines.GetNextCell(ids):
        sizes.append(ids.GetNumberOfIds())
        order.extend(ids.GetId(q) for q in range(ids.GetNumberOfIds()))
    return pts, sizes, order, r.GetHeader()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("truth")
    ap.add_argument("--all", required=True)
    ap.add_argument("--selected")
    ap.add_argument("--vtk")
    ap.add_argument("--write-nib", help="nibabel で書く tck の出力先（--all の偶数番目の線だけ）")
    a = ap.parse_args()
    T = load_truth(a.truth)
    out = {"versions": {"nibabel": nib.__version__, "numpy": np.__version__}}

    tck = nib.streamlines.load(a.all)
    sl = list(tck.streamlines)
    out["header"] = {k: str(v) for k, v in tck.header.items() if k in ("count", "datatype", "generator", "selection", "fa_min", "max_angle_deg", "min_length_mm", "max_length_mm", "step_size")}
    out["all"] = analyse(sl, T)
    # 負例: 座標の変換を外したファイル（LPS のまま書いた tck）と同じもの = x・y の符号を戻した線。束から外れるはず。
    out["allWithoutConversion"] = analyse([np.asarray(s) * np.array([-1.0, -1.0, 1.0]) for s in sl], T)

    if a.selected:
        sel = nib.streamlines.load(a.selected)
        out["selected"] = analyse(list(sel.streamlines), T)
        out["selected"]["header"] = {k: str(v) for k, v in sel.header.items() if k in ("count", "selection")}

    if a.vtk:
        import vtk
        out["versions"]["vtk"] = vtk.vtkVersion.GetVTKVersion()
        pts, sizes, order, header = read_vtk(a.vtk)
        ras = np.concatenate([np.asarray(s, float) for s in sl]) if sl else np.zeros((0, 3))
        lps = ras * np.array([-1.0, -1.0, 1.0])
        same_shape = pts.shape == lps.shape
        out["vtk"] = {
            "header": header,
            "points": int(len(pts)),
            "lines": len(sizes),
            "pointsPerLineMatchTck": sizes == [len(s) for s in sl],
            "indicesAreSequential": order == list(range(len(pts))),
            "maxAbsDiffFromTckAsLpsMm": float(np.max(np.abs(pts - lps))) if same_shape and len(pts) else None,
            # 負例: vtk の座標を tck の向き（RAS）のままと比べると合わない。
            "maxAbsDiffFromTckRawMm": float(np.max(np.abs(pts - ras))) if same_shape and len(pts) else None,
        }

    if a.write_nib:
        half = sl[::2]
        TckFile(Tractogram(half, affine_to_rasmm=np.eye(4))).save(a.write_nib)
        lengths = [float(np.sum(np.linalg.norm(np.diff(np.asarray(s, float), axis=0), axis=1))) for s in half]
        out["nibWritten"] = {"lines": len(half), "medianMm": float(np.median(lengths)), "maxMm": float(np.max(lengths))}

    json.dump(out, sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
