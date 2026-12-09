#!/usr/bin/env python3
"""DICOM の UID（SOP Class・転送構文など規格の UID を除く）を `2.25.<数>` に置き換えた複製を作る。参照どうしの対応は保つ。

  python3 -I uid225.py <入力フォルダ> <出力フォルダ>
"""
import sys
import uuid
from pathlib import Path

import pydicom

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
mapping: dict[str, str] = {}


def new(v: str) -> str:
    if v.startswith("1.2.840.10008."):
        return v
    return mapping.setdefault(v, f"2.25.{uuid.uuid4().int}")


def rewrite(_, e):
    if e.VR == "UI" and e.value:
        e.value = [new(str(x)) for x in e.value] if e.VM > 1 else new(str(e.value))


n = 0
for f in sorted(p for p in src.rglob("*") if p.is_file()):
    try:
        ds = pydicom.dcmread(f)
    except pydicom.errors.InvalidDicomError:
        continue
    ds.walk(rewrite)
    ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    ds.save_as(out / f"{n:05d}.dcm")
    n += 1
print(n, "files")
