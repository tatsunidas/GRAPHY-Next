#!/usr/bin/env python3
"""searchRulesCheck.ts 用の合成データ。実行のたびに UID と患者 ID を新しく振る。
  <out>/search/    4 患者・4 スタディ（CT/MR/PT/CT。性別・生年月日つき）。S1 には番号の重複・番号なしのシリーズ
  <out>/parA, parB 各 24 枚の CT（取り込みの並列度の比較用）＋ DICOM でないファイル 1 つ
使い方: python searchRulesSynth.py <出力フォルダ> <manifest.json>"""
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
MR = "1.2.840.10008.5.1.4.1.1.4"
PT = "1.2.840.10008.5.1.4.1.1.128"


def image(path, cls, patient, study, series, number, desc, modality, sex, birth, i):
    ds = rg.base_ds(path, cls, patient, study, series, number, desc, modality)
    if number is None:
        del ds.SeriesNumber
    ds.PatientSex = sex
    ds.PatientBirthDate = birth
    rg.pixel_module(ds, 8, 8)
    ds.PixelSpacing = [1.0, 1.0]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0.0, 0.0, float(i)]
    ds.InstanceNumber = i + 1
    ds.PixelData = np.full((8, 8), 100 + i, dtype="<u2").tobytes()
    ds.save_as(str(path), enforce_file_format=True)
    return str(ds.SOPInstanceUID)


def main(out_dir, manifest):
    out = Path(out_dir)
    stamp = int(time.time())
    people = [
        ("YAMADA^TARO", f"SRA{stamp}", "M", "19700101", CT, "CT"),
        ("yamada^hanako", f"SRB{stamp}", "F", "19800615", MR, "MR"),
        ("SATO^ICHIRO", f"SRC{stamp}", "F", "19950301", PT, "PT"),
        ("KATO^JIRO", f"SRD{stamp}", "M", "20010101", CT, "CT"),
    ]
    studies = []
    s1_series = []
    d = out / "search"
    d.mkdir(parents=True, exist_ok=True)
    for pi, (name, pid, sex, birth, cls, mod) in enumerate(people):
        patient = {"name": name, "id": pid, "for": rg.new_uid()}
        study = rg.new_uid()
        studies.append({"patientId": pid, "name": name, "sex": sex, "birth": birth, "modality": mod, "studyUid": study})
        # S1（先頭の検査）だけ、番号 10・番号 2 が 2 つ・番号なし の 4 シリーズ。ほかは 1 シリーズ
        specs = [(10, "ten"), (2, "two-a"), (2, "two-b"), (None, "none")] if pi == 0 else [(1, "one")]
        for k, (num, desc) in enumerate(specs):
            series = rg.new_uid()
            image(d / f"p{pi}-{k}.dcm", cls, patient, study, series, num, desc, mod, sex, birth, 0)
            if pi == 0:
                s1_series.append({"uid": series, "number": num})
    # 期待する並び: 番号の昇順・番号なしは 0 と同じ扱い（取り込みが 0 で保存する）・同値は SeriesInstanceUID
    s1_series.sort(key=lambda s: (s["number"] or 0, s["uid"]))
    par = {}
    for tag in ("parA", "parB"):
        pd = out / tag
        pd.mkdir(parents=True, exist_ok=True)
        patient = {"name": f"PAR^{tag}", "id": f"{tag}{stamp}", "for": rg.new_uid()}
        for st in range(2):
            study = rg.new_uid()
            series = rg.new_uid()
            for i in range(12):
                image(pd / f"s{st}-{i:02d}.dcm", CT, patient, study, series, 1, "par", "CT", "O", "19700101", i)
        (pd / "note.txt").write_text("not dicom", encoding="utf-8")
        par[tag] = str(pd)
    Path(manifest).write_text(json.dumps({
        "studies": studies, "searchDir": str(d), "s1ExpectedSeriesOrder": [s["uid"] for s in s1_series], "par": par,
    }), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
