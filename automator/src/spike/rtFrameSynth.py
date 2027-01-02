"""複数フレームの画像を指す RTSTRUCT の検査（rtstructContourCheck.ts）用の合成 DICOM。UID は実行のたびに変わる。

  pos/   Enhanced CT（5 フレーム。フレーム 1 が一番上の面）と、フレーム番号あり・なしの輪郭を混ぜた RTSTRUCT
  nopos/ 超音波の動画（4 フレーム。患者座標なし）と、同じく番号あり・なしの輪郭の RTSTRUCT

使い方:
  python3 -I rtFrameSynth.py <出力先>   … ファイルを作り、期待値を JSON で出す
"""
import json
import os
import sys

from pydicom.dataset import Dataset
from pydicom.sequence import Sequence
from pydicom.uid import generate_uid

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from segFrameSynth import ENHANCED_CT, US_MF, enhanced, one, rect, save, us  # noqa: E402

RTSS = "1.2.840.10008.5.1.4.1.1.481.3"
NF = 5


def square(f, z):
    """rect(f) の画素をちょうど囲む輪郭（画素の中心が整数 mm、画素間隔 1 mm）。"""
    x, y, w, h = 10 + 30 * f - 0.5, 20 + 25 * f - 0.5, 10 + 6 * f, 20
    return [v for p in ((x, y), (x + w, y), (x + w, y + h), (x, y + h)) for v in (p[0], p[1], z)]


def rtstruct(path, study, patient, for_uid, sop_class, sop, rois):
    """rois: (名前, [(種別, 点列, フレーム番号 or None)])"""
    ds = Dataset()
    ds.SpecificCharacterSet = "ISO_IR 192"
    ds.SOPClassUID, ds.SOPInstanceUID = RTSS, generate_uid()
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study, generate_uid()
    ds.PatientName, ds.PatientID, ds.StudyDate = "FRAME^CHECK", patient, "20260101"
    ds.Modality, ds.SeriesNumber, ds.InstanceNumber = "RTSTRUCT", 50, 1
    ds.SeriesDescription = ds.StructureSetLabel = "FRAMES"
    ds.ReferencedFrameOfReferenceSequence = one(FrameOfReferenceUID=for_uid)
    names, contours = [], []
    for num, (name, items) in enumerate(rois, 1):
        a = Dataset()
        a.ROINumber, a.ROIName, a.ReferencedFrameOfReferenceUID, a.ROIGenerationAlgorithm = num, name, for_uid, "MANUAL"
        names.append(a)
        seq = []
        for kind, pts, frame in items:
            ci = Dataset()
            ci.ContourGeometricType, ci.NumberOfContourPoints = kind, len(pts) // 3
            ci.ContourData = [float(v) for v in pts]
            im = Dataset()
            im.ReferencedSOPClassUID, im.ReferencedSOPInstanceUID = sop_class, sop
            if frame is not None:
                im.ReferencedFrameNumber = frame
            ci.ContourImageSequence = Sequence([im])
            seq.append(ci)
        rc = Dataset()
        rc.ReferencedROINumber, rc.ROIDisplayColor = num, [255, 200, 0]
        rc.ContourSequence = Sequence(seq)
        contours.append(rc)
    ds.StructureSetROISequence = Sequence(names)
    ds.ROIContourSequence = Sequence(contours)
    save(ds, path)
    return ds.SeriesInstanceUID


def main():
    out = sys.argv[1]
    pos, nopos = (os.path.join(out, n) for n in ("pos", "nopos"))
    os.makedirs(pos)
    os.makedirs(nopos)
    study, series, for_uid, us_study, us_series, us_for = (generate_uid() for _ in range(6))
    z = lambda f: (NF - f) * 2
    closed = "CLOSED_PLANAR"
    sop = enhanced(pos, study, series, for_uid, NF)
    pos_rt = rtstruct(os.path.join(pos, "struct.dcm"), study, "FRAMECT", for_uid, ENHANCED_CT, sop, (
        # フレーム 1・3 は番号で、2・4 は位置で決まる。最後の 1 個は面と面の間にあって決まらない
        ("Mixed", [(closed, square(1, z(1)), 1), (closed, square(3, z(3)), 3),
                   (closed, square(2, z(2)), None), (closed, square(4, z(4)), None),
                   (closed, square(5, 1), None)]),
        ("Between", [(closed, square(1, 3), None), (closed, square(2, 5), None)]),
        ("Marks", [("POINT", [60, 60, z(2)], 2), ("OPEN_PLANAR", [20, 150, z(4), 80, 160, z(4)], None)]),
    ))
    us_sop = us(nopos, us_study, us_series, 4)
    nopos_rt = rtstruct(os.path.join(nopos, "struct.dcm"), us_study, "FRAMEUS", us_for, US_MF, us_sop, (
        ("Numbered", [(closed, square(1, 0), 1), (closed, square(2, 0), 2)]),
        ("Unnumbered", [(closed, square(3, 0), None)]),
    ))
    print(json.dumps({
        "pos": {"dir": pos, "study": study, "series": series, "sop": sop, "rtSeries": pos_rt, "frames": NF},
        "nopos": {"dir": nopos, "study": us_study, "series": us_series, "sop": us_sop, "rtSeries": nopos_rt},
        "areas": {f: int(rect(f).sum()) for f in range(1, NF + 1)},
    }))


if __name__ == "__main__":
    main()
