"""SEG の書き出しの幾何の検査（segGeometryCheck.ts）用の合成 DICOM と、書き出した SEG の読み戻し。

スライスごとに画素間隔・厚み・向き・行数と列数を変えたシリーズを作る。UID は実行のたびに変わる。

使い方:
  python3 -I segGeometrySynth.py make <出力先>   … 場合ごとのフォルダにファイルを作り、正しい値を JSON で出す
  python3 -I segGeometrySynth.py read <SEG>      … SEG の幾何・参照・画素数を JSON で出す

必要: numpy・pydicom。
"""
import hashlib
import json
import os
import sys

import numpy as np
from pydicom import dcmread
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import generate_uid

EXPLICIT = "1.2.840.10008.1.2.1"
CT = "1.2.840.10008.5.1.4.1.1.2"
ENHANCED_CT = "1.2.840.10008.5.1.4.1.1.2.1"
AXIAL = [1, 0, 0, 0, 1, 0]


def tilted(deg):
    """x 軸まわりに傾けた向き。"""
    a = np.radians(deg)
    return [1, 0, 0, 0, round(float(np.cos(a)), 8), round(float(np.sin(a)), 8)]


def slices(n=4, ps=(0.5, 0.5), thick=2, iop=AXIAL, size=160, z=None):
    zs = z or [2 * k for k in range(n)]
    return [dict(ps=list(ps) if ps else None, thick=thick, iop=list(iop), rows=size, cols=size, ipp=[-40, -40, zs[k]])
            for k in range(n)]


def along_normal(iop, distances):
    n = np.cross(iop[:3], iop[3:])
    return [[round(float(v), 6) for v in (np.array([-40.0, -40.0, 0.0]) + d * n)] for d in distances]


def cases():
    out = {}
    out["plain"] = slices()
    out["aniso"] = slices(ps=(0.4, 0.7), z=[0, 1, 2, 3])
    t = tilted(20)
    out["tilt"] = slices(ps=(0.4, 0.7), iop=t)
    for s, p in zip(out["tilt"], along_normal(t, [0, 2, 4, 6])):
        s["ipp"] = p
    out["gaps"] = slices(z=[0, 2, 4, 9])
    out["mixps"] = slices()
    for s in out["mixps"][2:]:
        s["ps"] = [0.8, 0.6]
    out["mixthick"] = slices()
    for s in out["mixthick"][2:]:
        s["thick"] = 5
    out["mixori"] = slices()
    for s in out["mixori"][2:]:
        s["iop"] = tilted(12)
    out["mixsize"] = slices()
    for s in out["mixsize"][2:]:
        s["rows"], s["cols"] = 128, 96
    out["nospacing"] = slices(ps=None)
    out["partspacing"] = slices()
    out["partspacing"][2]["ps"] = None
    out["enhuni"] = slices(ps=(0.4, 0.7))
    out["enhmix"] = slices()
    for s in out["enhmix"][2:]:
        s["ps"], s["thick"] = [0.8, 0.6], 5
    return out


def one(**kw):
    d = Dataset()
    for k, v in kw.items():
        setattr(d, k, v)
    return Sequence([d])


def base(study, series, for_uid, sop_class, name):
    ds = Dataset()
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = generate_uid()
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series
    ds.FrameOfReferenceUID = for_uid
    ds.PatientName = f"SEGGEO^{name}"
    ds.PatientID = f"SEGGEO-{name}"
    ds.StudyDate = "20260101"
    ds.Modality = "CT"
    ds.SeriesDescription = f"seg geometry {name}"
    ds.SeriesNumber = 1
    ds.InstanceNumber = 1
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    return ds


def pixels(s, k):
    a = np.full((s["rows"], s["cols"]), 100, dtype=np.uint16)
    a[4 + k : s["rows"] - 4, 4 : s["cols"] - 4] = 300 + 40 * k
    return a


def save(ds, path):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = EXPLICIT
    ds.file_meta = meta
    ds.save_as(path, enforce_file_format=True)


def make(out):
    truth = {}
    for name, sl in cases().items():
        folder = os.path.join(out, name)
        os.makedirs(folder, exist_ok=True)
        study, series, for_uid = generate_uid(), generate_uid(), generate_uid()
        if name.startswith("enh"):
            ds = base(study, series, for_uid, ENHANCED_CT, name)
            ds.Rows, ds.Columns = sl[0]["rows"], sl[0]["cols"]
            ds.NumberOfFrames = len(sl)
            shared = Dataset()
            shared.PixelValueTransformationSequence = one(RescaleSlope=1, RescaleIntercept=0, RescaleType="HU")
            shared.FrameVOILUTSequence = one(WindowCenter=300, WindowWidth=600)
            ds.SharedFunctionalGroupsSequence = Sequence([shared])
            items = []
            for k, s in enumerate(sl):
                item = Dataset()
                item.PlanePositionSequence = one(ImagePositionPatient=s["ipp"])
                item.PlaneOrientationSequence = one(ImageOrientationPatient=s["iop"])
                item.PixelMeasuresSequence = one(PixelSpacing=s["ps"], SliceThickness=s["thick"])
                item.FrameContentSequence = one(StackID="1", InStackPositionNumber=k + 1)
                items.append(item)
                s["sop"], s["frame"] = ds.SOPInstanceUID, k + 1
            ds.PerFrameFunctionalGroupsSequence = Sequence(items)
            ds.PixelData = np.stack([pixels(s, k) for k, s in enumerate(sl)]).tobytes()
            save(ds, os.path.join(folder, "0.dcm"))
        else:
            for k, s in enumerate(sl):
                ds = base(study, series, for_uid, CT, name)
                ds.InstanceNumber = k + 1
                ds.Rows, ds.Columns = s["rows"], s["cols"]
                ds.ImagePositionPatient = s["ipp"]
                ds.ImageOrientationPatient = s["iop"]
                if s["ps"]:
                    ds.PixelSpacing = s["ps"]
                ds.SliceThickness = s["thick"]
                ds.RescaleSlope, ds.RescaleIntercept = 1, 0
                ds.WindowCenter, ds.WindowWidth = 300, 600
                ds.PixelData = pixels(s, k).tobytes()
                save(ds, os.path.join(folder, f"{k}.dcm"))
                s["sop"], s["frame"] = ds.SOPInstanceUID, None
        truth[name] = {"dir": folder, "study": study, "series": series, "forUid": for_uid, "slices": sl}
    return truth


def nums(v):
    return None if v is None else [float(x) for x in v]


def measures(group):
    if "PixelMeasuresSequence" not in group:
        return None
    m = group.PixelMeasuresSequence[0]
    sbs = m.get("SpacingBetweenSlices")
    return {"ps": nums(m.get("PixelSpacing")), "thick": float(m.SliceThickness), "sbs": None if sbs is None else float(sbs)}


def orientation(group):
    if "PlaneOrientationSequence" not in group:
        return None
    return nums(group.PlaneOrientationSequence[0].ImageOrientationPatient)


def read(path):
    ds = dcmread(path)
    shared = ds.SharedFunctionalGroupsSequence[0]
    n = int(ds.NumberOfFrames)
    bits = np.unpackbits(np.frombuffer(ds.PixelData, dtype=np.uint8), bitorder="little")
    size = ds.Rows * ds.Columns
    frames = []
    for i, item in enumerate(ds.PerFrameFunctionalGroupsSequence):
        src = item.DerivationImageSequence[0].SourceImageSequence[0]
        plane = bits[i * size : (i + 1) * size]
        frames.append({
            "sop": str(src.ReferencedSOPInstanceUID),
            "frame": int(src.ReferencedFrameNumber) if "ReferencedFrameNumber" in src else None,
            "ipp": nums(item.PlanePositionSequence[0].ImagePositionPatient),
            "iop": orientation(item),
            "measures": measures(item),
            "segment": int(item.SegmentIdentificationSequence[0].ReferencedSegmentNumber),
            "pixels": int(plane.sum()),
            "hash": hashlib.sha256(plane.tobytes()).hexdigest()[:16],
        })
    assert len(frames) == n
    return {
        "rows": int(ds.Rows), "cols": int(ds.Columns), "frames": frames,
        "forUid": str(ds.get("FrameOfReferenceUID", "")),
        "sharedIop": orientation(shared), "sharedMeasures": measures(shared),
        "referenced": sorted(str(r.ReferencedSOPInstanceUID)
                             for r in ds.ReferencedSeriesSequence[0].ReferencedInstanceSequence),
        # 実行ごとに変わる値（UID・日時）を除いた、根の属性の一覧
        "root": {e.keyword: str(e.value) for e in ds
                 if e.VR not in ("SQ", "UI", "DA", "TM", "DT") and e.keyword not in ("PixelData", "PatientName", "PatientID")},
        "bytes": len(ds.PixelData),
    }


if __name__ == "__main__":
    print(json.dumps(make(sys.argv[2]) if sys.argv[1] == "make" else read(sys.argv[2])))
