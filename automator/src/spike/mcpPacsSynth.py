"""mcpPacsCheck.ts 用の合成データ（画素は検査用で、臨床データではない）。実行のたびに UID は新しくなる。

出力: <dir>/pacs/<札>/ に相手の PACS へ入れる検査、<dir>/local/<札>/ に手元へ入れる検査、<dir>/truth.json に各検査の値。
使い方: python3 -I mcpPacsSynth.py <出力ディレクトリ> [大きい検査の枚数]
"""
import json
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

SOP = {"CT": "1.2.840.10008.5.1.4.1.1.2", "MR": "1.2.840.10008.5.1.4.1.1.4"}


def make_study(root: str, key: str, pid: str, name: str, date: str, modality: str, series: list[int], size: int = 32) -> dict:
    out = os.path.join(root, key)
    os.makedirs(out, exist_ok=True)
    study_uid = generate_uid()
    desc = f"QRDESC {key} {date}"
    accession = f"QRACC{key.upper()}"
    result = {"key": key, "patientId": pid, "patientName": name, "birthDate": "19610417", "studyDate": date, "modality": modality,
              "studyUid": study_uid, "description": desc, "accession": accession, "series": [], "instances": sum(series)}
    rng = np.random.default_rng(len(key))
    pixels = rng.integers(0, 400, size=(size, size), dtype=np.int16).tobytes()
    for s, n in enumerate(series, start=1):
        series_uid, for_uid = generate_uid(), generate_uid()
        sops = []
        for k in range(n):
            meta = FileMetaDataset()
            meta.MediaStorageSOPClassUID = SOP[modality]
            sop_uid = generate_uid()
            sops.append(sop_uid)
            meta.MediaStorageSOPInstanceUID = sop_uid
            meta.TransferSyntaxUID = ExplicitVRLittleEndian
            meta.ImplementationClassUID = generate_uid()
            ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
            ds.SOPClassUID, ds.SOPInstanceUID = SOP[modality], sop_uid
            ds.PatientID, ds.PatientName, ds.PatientBirthDate = pid, name, "19610417"
            ds.AccessionNumber = accession
            ds.StudyInstanceUID, ds.SeriesInstanceUID = study_uid, series_uid
            ds.StudyDate, ds.StudyTime = date, "090000"
            ds.StudyDescription, ds.SeriesDescription = desc, f"QRSERIES {key} {s}"
            ds.SeriesNumber, ds.InstanceNumber = s, k + 1
            ds.Modality = modality
            ds.FrameOfReferenceUID = for_uid
            ds.ImagePositionPatient = [0.0, 0.0, float(k)]
            ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
            ds.PixelSpacing, ds.SliceThickness = [1.0, 1.0], 1.0
            ds.Rows, ds.Columns = size, size
            ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
            ds.BitsAllocated = ds.BitsStored = 16
            ds.HighBit, ds.PixelRepresentation = 15, 1
            ds.RescaleIntercept, ds.RescaleSlope = 0, 1
            ds.BurnedInAnnotation = "NO"
            ds.PixelData = pixels
            ds.save_as(os.path.join(out, f"s{s}_{k + 1:05d}.dcm"), enforce_file_format=True)
        result["series"].append({"seriesUid": series_uid, "number": s, "sops": sops})
    return result


def main(out: str, big: int) -> None:
    pacs, local = os.path.join(out, "pacs"), os.path.join(out, "local")
    a = ("QRPID-001", "QRTEST^ALPHA")
    truth = {
        "pacs": [
            make_study(pacs, "a1", *a, "20230110", "CT", [4]),
            make_study(pacs, "a2", *a, "20240220", "CT", [3, 2]),
            make_study(pacs, "a3", *a, "20250305", "MR", [3]),
            # 患者 ID が a の患者 ID を含む別の患者（部分一致で混ざらないことの検査）
            make_study(pacs, "b1", "QRPID-0010", "QRTEST^BRAVO", "20240707", "CT", [3]),
            make_study(pacs, "c1", "QRPID-CHARLIE", "QRTEST^CHARLIE", "20220505", "CT", [5]),
            # 相手の側で 1 枚を失わせて、部分的な失敗にする
            make_study(pacs, "d1", "QRPID-DELTA", "QRTEST^DELTA", "20210606", "CT", [6]),
            make_study(pacs, "big", "QRPID-ECHO", "QRTEST^ECHO", "20190909", "CT", [big]),
        ]
        + [make_study(pacs, f"many{i:02d}", "QRPID-MANY", "QRTEST^MANY", f"2018{1 + i // 28:02d}{1 + i % 28:02d}", "CT", [1], 8) for i in range(55)],
        "local": [
            make_study(local, "la", *a, "20250601", "CT", [2]),
            make_study(local, "lm", "QRPID-MANY", "QRTEST^MANY", "20250602", "CT", [1]),
            make_study(local, "lempty", "", "QRTEST^NOID", "20250603", "CT", [1]),
            make_study(local, "lwild", "QRPID*", "QRTEST^WILD", "20250604", "CT", [1]),
        ],
    }
    with open(os.path.join(out, "truth.json"), "w") as f:
        json.dump(truth, f)


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 3000)
