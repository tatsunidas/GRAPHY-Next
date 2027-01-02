"""
肺の低吸収域解析プラグイン（vis-lung-density）の検査に使う合成の胸部 CT（DICOM）を作る。

    python make-lung-density-phantom.py <出力フォルダ> [--large]

患者座標（LPS: +x が患者の左、+z が頭）で体・左右の肺（楕円体、右を大きくする）・気管と主気管支を作り、
右肺と左肺の中に値の分かる直方体を置く（−980、−951、−950、−949 HU）。真値は truth.json に書く。
直方体のボクセル数は添字の範囲の積で決まる（測る側の計算は使わない）。

- chest: 160×128 画素 2 mm、2.5 mm 間隔 120 枚。厚さ 2.5 mm・B31f（スライス厚の注意が出る条件）
- nolung: 同じ体で肺と気道が無いもの（「肺野なし」の検査）
- --large: 512×512×600（0.7 mm・0.5 mm 間隔）。中止と大きさの検査用
- --norm: 再構成関数の正規化の検査用の 3 系列（別の検査）。肺の中を −900 HU にして雑音を足す
  - soft: 標準偏差 20 HU の雑音（軟らかい再構成関数に相当。STANDARD・1.25 mm）
  - sharp: soft に標準偏差 45 HU の雑音を足したもの（鋭い再構成関数に相当。LUNG・1.25 mm）
  - other: sharp と同じ画素で、スライス厚の属性だけ 2.5 mm（条件外の検査用）
  真値（−950 HU 未満の割合）は、作った肺のボクセルを数えて出す（測る側の計算は使わない）。
- --followup: 経時比較の検査用の 3 検査（別の患者 ID。GE・STANDARD・1.25 mm）。肺の中は一様
  - first（2025-06-01）: 肺を 0.93 倍に縮めた形、−820 HU（密度 180 g/L）
  - second（2026-11-01）: 元の大きさの肺。first の肺の質量（密度 × ボクセル数）を保って薄めた CT 値
  - sharp（2026-03-01）: second と同じ画素で、再構成関数の属性だけ LUNG（条件が違う記録の検査用）
  真値は、作った肺のボクセル数と入れた CT 値（測る側の計算は使わない）。
- --respiratory: 吸気・呼気の組の検査用（別の患者 ID。同じ検査の 3 シリーズ。GE・1.25 mm）
  - insp: 元の大きさの肺、−880 HU。右肺に −930 HU の直方体
  - exp: 肺を 0.85 倍に縮めた形、−800 HU。右肺に −900 HU とちょうど −856 HU の直方体、左肺に −870 HU の直方体
  - expsharp: exp と同じ画素で、再構成関数の属性だけ LUNG（条件が違う組の検査用）
  真値（肺容積・平均 CT 値・−856 HU 未満／以下の割合）は、作った肺のボクセルから数える（測る側の計算は使わない）。
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
large = "--large" in sys.argv
norm = "--norm" in sys.argv
followup = "--followup" in sys.argv
respiratory = "--respiratory" in sys.argv
SLOPE, INTERCEPT = 1.0, -1024.0

# 直方体 (名前, 側, HU, k0, k1, j0, j1, i0, i1)。chest の添字・半開区間
BOXES = [
    ("r980", "right", -980, 40, 60, 54, 74, 30, 44),
    ("r951", "right", -951, 60, 65, 54, 74, 30, 44),
    ("r950", "right", -950, 65, 70, 54, 74, 30, 44),
    ("r949", "right", -949, 70, 75, 54, 74, 30, 44),
    ("l980", "left", -980, 50, 60, 54, 64, 115, 125),
]


def volume(nx, ny, nz, sx, sy, sz, lungs=True, scale=1.0):
    ox, oy, oz = -(nx - 1) * sx / 2, -(ny - 1) * sy / 2, -(nz - 1) * sz / 2
    x = (ox + np.arange(nx) * sx)[None, :]
    y = (oy + np.arange(ny) * sy)[:, None]
    hu = np.empty((nz, ny, nx), np.int16)
    sides = {"right": 0, "left": 0}
    for k in range(nz):
        z = oz + k * sz
        v = np.where((x / 150) ** 2 + (y / 112) ** 2 <= 1, 40, -1000).astype(np.int16)
        if lungs:
            for side, c, r in (("right", (-85, 0, -5), (55, 70, 110)), ("left", (82, 0, -5), (47, 65, 105))):
                m = ((x - c[0]) / (r[0] * scale)) ** 2 + ((y - c[1]) / (r[1] * scale)) ** 2 + ((z - c[2]) / (r[2] * scale)) ** 2 <= 1
                v[m] = -850
                sides[side] += int(m.sum())
            if z >= 40:
                v[x ** 2 + y ** 2 <= 81] = -990
            elif z >= 20:
                off = 22 * (40 - z) / 20
                v[np.minimum((x - off) ** 2, (x + off) ** 2) + y ** 2 <= 49] = -990
        hu[k] = v
    return hu, (ox, oy, oz), sides


def write(folder, hu, origin, spacing, study, number, description, maker="SIEMENS", kernel="B31f", thickness=None, date="20261101", patient_id="LUNGPHANTOM01"):
    os.makedirs(folder, exist_ok=True)
    series, frame = generate_uid(), generate_uid()
    nz, ny, nx = hu.shape
    sx, sy, sz = spacing
    stored = (hu.astype(np.int32) - int(INTERCEPT)).astype(np.uint16)
    for k in range(nz):
        meta = FileMetaDataset()
        sop = generate_uid()
        meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID = CTImageStorage, sop
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID, ds.SOPInstanceUID = CTImageStorage, sop
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
        # 日本語の氏名（JIS の文字集合）。書き出した文書で化けないことを見る
        ds.SpecificCharacterSet = ["", "ISO 2022 IR 87"]
        ds.PatientName, ds.PatientID = "Phantom^LungDensity=肺^模型", patient_id
        ds.PatientBirthDate, ds.PatientSex = "19610203", "O"
        ds.StudyDate = ds.SeriesDate = date
        ds.StudyTime = ds.SeriesTime = "101500"
        ds.Modality = "CT"
        ds.Manufacturer, ds.ConvolutionKernel, ds.KVP = maker, kernel, 120
        if maker != "SIEMENS":
            ds.ManufacturerModelName = "PhantomScanner16"
        ds.SeriesDescription = description
        ds.SeriesNumber, ds.InstanceNumber = number, k + 1
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [origin[0], origin[1], origin[2] + k * sz]
        ds.SliceThickness, ds.PixelSpacing = (thickness or sz), [sy, sx]
        ds.Rows, ds.Columns = ny, nx
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = SLOPE, INTERCEPT, "HU"
        ds.WindowCenter, ds.WindowWidth = -600, 1500
        ds.PixelData = stored[k].tobytes()
        ds.save_as(os.path.join(folder, "ct%04d.dcm" % k), enforce_file_format=True)
    return series


os.makedirs(out, exist_ok=True)
study = generate_uid()
truth = {"studyUid": study}
if norm:
    base, origin, sides = volume(160, 128, 120, 2.0, 2.0, 2.5)
    lung = base == -850
    rng = np.random.default_rng(20270101)
    soft_f = -900 + 20 * rng.standard_normal(base.shape)
    sharp_f = soft_f + 45 * rng.standard_normal(base.shape)
    maker = "GE MEDICAL SYSTEMS"

    def series(values, name, number, kernel, thickness):
        hu = base.copy()
        # 格納できる下限（−1024 HU）で止める
        hu[lung] = np.clip(np.rint(values[lung]), -1024, 3000).astype(np.int16)
        uid = write(os.path.join(out, name), hu, origin, (2.0, 2.0, 2.5), study, number, "KERNEL PHANTOM " + name.upper(), maker, kernel, thickness)
        return uid, 100 * float((hu[lung] < -950).sum()) / int(lung.sum()), float(hu[lung].mean())

    soft_uid, soft_laa, soft_mean = series(soft_f, "soft", 1, "STANDARD", 1.25)
    sharp_uid, sharp_laa, sharp_mean = series(sharp_f, "sharp", 2, "LUNG", 1.25)
    other_uid, _, _ = series(sharp_f, "other", 3, "LUNG", 2.5)
    truth.update(softSeriesUid=soft_uid, sharpSeriesUid=sharp_uid, otherSeriesUid=other_uid,
                 softLaaPercent=soft_laa, sharpLaaPercent=sharp_laa, softMeanHu=soft_mean, sharpMeanHu=sharp_mean)
elif followup:
    maker, pid = "GE MEDICAL SYSTEMS", "LUNGPHANTOM02"
    small, origin, n1 = volume(160, 128, 120, 2.0, 2.0, 2.5, scale=0.93)
    full, _, n2 = volume(160, 128, 120, 2.0, 2.0, 2.5)
    count1, count2 = n1["right"] + n1["left"], n2["right"] + n2["left"]
    hu1 = -820
    # first の肺の質量（密度 [g/L] × ボクセル数）を保って、大きい肺に薄める。CT 値は整数にしか入らない
    hu2 = int(round((hu1 + 1000) * count1 / count2 - 1000))
    small[small == -850] = hu1
    full[full == -850] = hu2
    studies = {name: generate_uid() for name in ("first", "second", "sharp")}
    uids = {
        "first": write(os.path.join(out, "first"), small, origin, (2.0, 2.0, 2.5), studies["first"], 1, "FOLLOWUP PHANTOM FIRST", maker, "STANDARD", 1.25, "20250601", pid),
        "second": write(os.path.join(out, "second"), full, origin, (2.0, 2.0, 2.5), studies["second"], 1, "FOLLOWUP PHANTOM SECOND", maker, "STANDARD", 1.25, "20261101", pid),
        "sharp": write(os.path.join(out, "sharp"), full, origin, (2.0, 2.0, 2.5), studies["sharp"], 1, "FOLLOWUP PHANTOM SHARP", maker, "LUNG", 1.25, "20260301", pid),
    }
    voxel_ml = 2.0 * 2.0 * 2.5 / 1000
    truth = {"studies": studies, "series": uids, "patientId": pid, "hu": {"first": hu1, "second": hu2},
             "volumeMl": {"first": count1 * voxel_ml, "second": count2 * voxel_ml},
             "massG": {"first": (hu1 + 1000) * count1 * voxel_ml / 1000, "second": (hu2 + 1000) * count2 * voxel_ml / 1000}}
elif respiratory:
    maker, pid = "GE MEDICAL SYSTEMS", "LUNGPHANTOM03"
    voxel_ml = 2.0 * 2.0 * 2.5 / 1000

    def fill(hu, base, boxes):
        """肺（-850 の所）を base にし、直方体と肺の重なりに値を入れる。真値を返す。"""
        lung = hu == -850
        right = np.zeros(hu.shape, bool)
        right[:, :, : hu.shape[2] // 2] = True  # 列の小さい側が患者の右（x < 0）
        hu[lung] = base
        for k0, k1, j0, j1, i0, i1, value in boxes:
            box = np.zeros(hu.shape, bool)
            box[k0:k1, j0:j1, i0:i1] = True
            hu[box & lung] = value
        t = {}
        for side, m in (("all", lung), ("right", lung & right), ("left", lung & ~right)):
            v = hu[m].astype(np.float64)
            t[side] = {"volumeMl": float(m.sum() * voxel_ml), "meanHu": float(v.mean()),
                       "below856": float(100 * (v < -856).mean()), "atOrBelow856": float(100 * (v <= -856).mean())}
        return t

    insp, origin, _ = volume(160, 128, 120, 2.0, 2.0, 2.5)
    exp, _, _ = volume(160, 128, 120, 2.0, 2.0, 2.5, scale=0.85)
    truth_insp = fill(insp, -880, [(40, 60, 54, 74, 30, 44, -930)])
    truth_exp = fill(exp, -800, [(40, 60, 54, 74, 30, 44, -900), (60, 65, 54, 74, 30, 44, -856), (50, 60, 54, 64, 115, 125, -870)])
    uids = {
        "insp": write(os.path.join(out, "insp"), insp, origin, (2.0, 2.0, 2.5), study, 1, "PAIR PHANTOM A", maker, "STANDARD", 1.25, "20261101", pid),
        "exp": write(os.path.join(out, "exp"), exp, origin, (2.0, 2.0, 2.5), study, 2, "PAIR PHANTOM B", maker, "STANDARD", 1.25, "20261101", pid),
        "expsharp": write(os.path.join(out, "expsharp"), exp, origin, (2.0, 2.0, 2.5), study, 3, "PAIR PHANTOM C", maker, "LUNG", 1.25, "20261101", pid),
    }
    truth = {"studyUid": study, "series": uids, "patientId": pid, "insp": truth_insp, "exp": truth_exp}
elif large:
    hu, origin, _ = volume(512, 512, 600, 0.7, 0.7, 0.5)
    truth["largeSeriesUid"] = write(os.path.join(out, "large"), hu, origin, (0.7, 0.7, 0.5), study, 3, "LUNG PHANTOM LARGE")
else:
    hu, origin, sides = volume(160, 128, 120, 2.0, 2.0, 2.5)
    counts = {}
    for name, side, v, k0, k1, j0, j1, i0, i1 in BOXES:
        assert np.all(hu[k0:k1, j0:j1, i0:i1] == -850), name + " は肺の中に置くこと"
        hu[k0:k1, j0:j1, i0:i1] = v
        counts[name] = (k1 - k0) * (j1 - j0) * (i1 - i0)
    voxel_ml = 2.0 * 2.0 * 2.5 / 1000
    lung = sides["right"] + sides["left"]
    # 平均 CT 値と Gas Fraction（= 平均 HU ÷ −1000）の真値。肺の背景は −850、直方体はそれぞれの値
    hu_sum = {"right": -850.0 * sides["right"], "left": -850.0 * sides["left"]}
    for name, side, v, *_ in BOXES:
        hu_sum[side] += counts[name] * (v + 850)
    mean_hu = {"right": hu_sum["right"] / sides["right"], "left": hu_sum["left"] / sides["left"], "all": (hu_sum["right"] + hu_sum["left"]) / lung}
    below = counts["r980"] + counts["r951"] + counts["l980"]
    truth.update(
        seriesUid=write(os.path.join(out, "chest"), hu, origin, (2.0, 2.0, 2.5), study, 1, "LUNG PHANTOM CHEST"),
        lungVoxels={"right": sides["right"], "left": sides["left"]},
        volumeMl={"all": lung * voxel_ml, "right": sides["right"] * voxel_ml, "left": sides["left"] * voxel_ml},
        laaPercent={
            "<": 100 * below / lung,
            "<=": 100 * (below + counts["r950"]) / lung,
            "right<": 100 * (below - counts["l980"]) / sides["right"],
            "left<": 100 * counts["l980"] / sides["left"],
        },
        meanHu=mean_hu,
        gasFraction={k: -v / 1000 for k, v in mean_hu.items()},
        perc15=-850,
        perc1=-980,
        tracheaAirHu=-990,
    )
    empty, origin, _ = volume(160, 128, 120, 2.0, 2.0, 2.5, lungs=False)
    truth["noLungSeriesUid"] = write(os.path.join(out, "nolung"), empty, origin, (2.0, 2.0, 2.5), study, 2, "LUNG PHANTOM NO LUNG")
with open(os.path.join(out, "truth.json"), "w") as f:
    json.dump(truth, f, indent=1)
print(json.dumps(truth))
