#!/usr/bin/env python3
"""左パネルのサムネイルの、モダリティ別・圧縮別の検査（seriesThumbModalityCheck.ts）用 DICOM を作る。
**実行のたびに UID を新しく振る**（同じ SOP UID で作り直すと古いメタデータが残って結果が変わらないことがある）。

  python3 -I seriesThumbModalityGen.py <出力先フォルダ> <manifest.json の出力先> [実データのフォルダ ...]

合成シリーズ（SeriesDescription）。どれも 64x64。白い（明るく表示される）正方形が、スライス／フレーム k で
x 中心 = X0 + STEP*k と動く。中央（k = n//2）を描いていれば正方形の中心は x = X0 + STEP*(n//2)。
  非圧縮（Explicit VR LE）  U-CT U-MR U-PT U-MG2 U-MG1 U-US1 U-USMF U-XAMF U-XA2I
  JPEG Baseline（4.50）     B-XAMF B-US1 B-USMF
  JPEG 2000 Lossless（4.90）J-CT J-MG J-XAMF
  同一画像の 3 圧縮         Z-RAW Z-BASE Z-J2K（8bit 単フレーム。3 つのサムネイルは同じ位置になるはず）
  画像でないもの            N-SR N-PDF
  負例                      N-BLANK（全面ゼロの CT）
実データ（JPEG Lossless 4.57 / 4.70）は、引数のフォルダから拾い、患者・スタディを付け替えた複製を作る
（画素データには触れない。元のフォルダは読むだけ）。シリーズは R-<Modality>-<n>i<frames>f。
正解は生成時の定数（manifest に書く）。画像から測る側（スパイク）はこれを使うだけで、アプリの計算は使わない。
"""
import copy
import importlib.util
import io
import json
import sys
import time
from pathlib import Path

import numpy as np
import pydicom
from PIL import Image
from pydicom.dataset import FileDataset
from pydicom.encaps import encapsulate

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("reformatGen", HERE / "reformatGen.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

SOP = {
    "CT": "1.2.840.10008.5.1.4.1.1.2",
    "MR": "1.2.840.10008.5.1.4.1.1.4",
    "PT": "1.2.840.10008.5.1.4.1.1.128",
    "MG": "1.2.840.10008.5.1.4.1.1.1.2",
    "US1": "1.2.840.10008.5.1.4.1.1.6.1",
    "USMF": "1.2.840.10008.5.1.4.1.1.3.1",
    "XA": "1.2.840.10008.5.1.4.1.1.12.1",
    "SR": "1.2.840.10008.5.1.4.1.1.88.11",
    "PDF": "1.2.840.10008.5.1.4.1.1.104.1",
}
TS = {
    "raw": "1.2.840.10008.1.2.1",
    "baseline": "1.2.840.10008.1.2.4.50",
    "j2k": "1.2.840.10008.1.2.4.90",
}
JPEG_LOSSLESS = {"1.2.840.10008.1.2.4.57", "1.2.840.10008.1.2.4.70"}

N = 64
HALF = 5
X0, STEP = 7, 3


def marker_x(k: int) -> int:
    return X0 + STEP * k


def frame_array(yc: int, xc: int, fg, bg, spp: int, dtype) -> np.ndarray:
    """背景 bg に、(yc, xc) を中心にした 10x10 の正方形 fg。"""
    shape = (N, N, 3) if spp == 3 else (N, N)
    img = np.full(shape, bg, dtype=dtype)
    img[yc - HALF : yc + HALF, xc - HALF : xc + HALF] = fg
    return img


def encode_frames(frames, ts: str, spp: int, bits_alloc: int):
    """フレームの配列 → (PixelData のバイト列, カプセル化したか)。"""
    if ts == "raw":
        return b"".join(f.tobytes() for f in frames), False
    out = []
    for f in frames:
        buf = io.BytesIO()
        if ts == "baseline":
            Image.fromarray(f.astype(np.uint8)).save(buf, "JPEG", quality=95, subsampling=1 if spp == 3 else 0)
        else:  # j2k（可逆・コードストリームのみ）
            im = Image.fromarray(f.astype("<u2"), "I;16") if bits_alloc == 16 else Image.fromarray(f.astype(np.uint8))
            im.save(buf, "JPEG2000", irreversible=False, no_jp2=True)
        out.append(buf.getvalue())
    return encapsulate(out), True


def write_instance(
    d: Path, name: str, sop_class: str, patient, study_uid, series_uid, number, desc, modality,
    inst_no: int, frames, *, ts="raw", bits_alloc=16, bits_stored=16, photometric="MONOCHROME2", spp=1,
    window=None, slope=None, intercept=None, extra=None,
):
    ds = rg.base_ds(d / name, sop_class, patient, study_uid, series_uid, number, desc, modality)
    ds.StudyID = "THM1"
    ds.InstanceNumber = inst_no
    rows, cols = frames[0].shape[:2]
    ds.SamplesPerPixel = spp
    ds.PhotometricInterpretation = photometric
    ds.Rows = rows
    ds.Columns = cols
    ds.BitsAllocated = bits_alloc
    ds.BitsStored = bits_stored
    ds.HighBit = bits_stored - 1
    ds.PixelRepresentation = 0
    if spp == 3:
        ds.PlanarConfiguration = 0
    if window:
        ds.WindowCenter, ds.WindowWidth = window
    if slope is not None:
        ds.RescaleSlope, ds.RescaleIntercept = slope, intercept
    if len(frames) > 1:
        ds.NumberOfFrames = len(frames)
    if modality in ("CT", "MR", "PT"):
        ds.PixelSpacing = [1.0, 1.0]
        ds.SliceThickness = 1.0
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [0.0, 0.0, float(inst_no - 1)]
    for k, v in (extra or {}).items():
        setattr(ds, k, v)
    px, encap = encode_frames(frames, ts, spp, bits_alloc)
    ds.PixelData = px
    ds.file_meta.TransferSyntaxUID = pydicom.uid.UID(TS[ts])
    if encap:
        ds["PixelData"].VR = "OB"
        ds["PixelData"].is_undefined_length = True
    ds.save_as(str(d / name), enforce_file_format=True)


def main(out_dir: str, manifest_path: str, real_dirs):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    patient = {"name": "THMOD^SERIES", "id": f"THM{int(time.time())}", "for": rg.new_uid()}
    study_uid = rg.new_uid()
    series = {}
    state = {"no": 0}

    def new_series(desc: str, **info):
        state["no"] += 1
        uid = rg.new_uid()
        d = out / desc
        d.mkdir(parents=True, exist_ok=True)
        series[desc] = {"uid": uid, "number": state["no"], **info}
        return uid, state["no"], d

    def slices(desc, modality, sop, n, yc, ts="raw", **kw):
        """n 枚（インスタンス）のスタック。中央 n//2 に期待。"""
        bits_alloc = kw.get("bits_alloc", 16)
        fg = kw.pop("fg")
        bg = kw.pop("bg", 0)
        dtype = np.uint8 if bits_alloc == 8 else "<u2"
        uid, no, d = new_series(desc, kind="image", category=kw.pop("category"), ts=ts,
                                expect={"x": marker_x(n // 2), "y": yc}, instances=n, frames=1)
        spp = kw.get("spp", 1)
        for k in range(n):
            f = frame_array(yc, marker_x(k), fg, bg, spp, dtype)
            write_instance(d, f"{k:03d}.dcm", sop, patient, study_uid, uid, no, desc, modality, k + 1, [f], ts=ts, **kw)

    def multiframe(desc, modality, sop, nf, yc, ts="raw", **kw):
        """1 インスタンスに nf フレーム。中央フレーム nf//2 に期待。"""
        bits_alloc = kw.get("bits_alloc", 16)
        fg = kw.pop("fg")
        bg = kw.pop("bg", 0)
        spp = kw.get("spp", 1)
        dtype = np.uint8 if bits_alloc == 8 else "<u2"
        uid, no, d = new_series(desc, kind="image", category=kw.pop("category"), ts=ts,
                                expect={"x": marker_x(nf // 2), "y": yc}, instances=1, frames=nf)
        frames = [frame_array(yc, marker_x(k), fg, bg, spp, dtype) for k in range(nf)]
        write_instance(d, "000.dcm", sop, patient, study_uid, uid, no, desc, modality, 1, frames, ts=ts, **kw)

    # ── 非圧縮 ──
    slices("U-CT", "CT", SOP["CT"], 5, 14, fg=1000, window=(500, 1000), slope=1, intercept=0, category="uncompressed")
    slices("U-MR", "MR", SOP["MR"], 5, 20, fg=1000, window=(500, 1000), category="uncompressed")
    # PT: 窓の指定が無い（最小〜最大）・RescaleSlope あり（実機の PT と同じ形）
    slices("U-PT", "PT", SOP["PT"], 5, 26, fg=2000, slope=0.5, intercept=0, category="uncompressed",
           extra={"Units": "BQML"})
    slices("U-MG2", "MG", SOP["MG"], 1, 32, bits_stored=12, fg=3000, window=(1500, 3000), category="uncompressed",
           extra={"PresentationLUTShape": "IDENTITY"})
    # MONOCHROME1: 値が小さいほど白。背景を大きく、正方形を 0 にする（白い四角が見えるはず）
    slices("U-MG1", "MG", SOP["MG"], 1, 38, bits_stored=12, fg=0, bg=3000, window=(1500, 3000),
           photometric="MONOCHROME1", category="uncompressed")
    slices("U-US1", "US", SOP["US1"], 1, 44, bits_alloc=8, bits_stored=8, photometric="RGB", spp=3, fg=255,
           category="uncompressed")
    multiframe("U-USMF", "US", SOP["USMF"], 7, 50, bits_alloc=8, bits_stored=8, photometric="RGB", spp=3, fg=255,
               category="uncompressed", extra={"FrameTime": "40"})
    multiframe("U-XAMF", "XA", SOP["XA"], 9, 56, bits_stored=10, fg=800, window=(400, 800), category="uncompressed",
               extra={"FrameTime": "40", "CineRate": 25})
    # 実データ「DA Image Converted」と同じ形: インスタンス 2 つ・どちらも多フレーム。
    # 設計どおりなら「中央のインスタンス（index 1）の先頭フレーム」を描く。
    uid, no, d = new_series("U-XA2I", kind="image", category="uncompressed", ts="raw",
                            expect={"x": marker_x(0) + 30, "y": 14}, instances=2, frames=5,
                            note="インスタンス 2 つ・各 5 フレーム。期待は 2 つ目のインスタンスの先頭フレーム")
    for i in range(2):
        frames = [frame_array(14, marker_x(k) + 30 * i, 800, 0, 1, "<u2") for k in range(5)]
        write_instance(d, f"{i:03d}.dcm", SOP["XA"], patient, study_uid, uid, no, "U-XA2I", "XA", i + 1, frames,
                       bits_stored=10, window=(400, 800), extra={"FrameTime": "40", "CineRate": 25})

    # ── JPEG Baseline（8bit） ──
    multiframe("B-XAMF", "XA", SOP["XA"], 9, 14, ts="baseline", bits_alloc=8, bits_stored=8, fg=255,
               category="jpeg-baseline", extra={"FrameTime": "40", "CineRate": 25})
    slices("B-US1", "US", SOP["US1"], 1, 20, ts="baseline", bits_alloc=8, bits_stored=8, photometric="YBR_FULL_422",
           spp=3, fg=255, category="jpeg-baseline")
    multiframe("B-USMF", "US", SOP["USMF"], 7, 26, ts="baseline", bits_alloc=8, bits_stored=8,
               photometric="YBR_FULL_422", spp=3, fg=255, category="jpeg-baseline", extra={"FrameTime": "40"})

    # ── JPEG 2000 Lossless（16bit 容器） ──
    slices("J-CT", "CT", SOP["CT"], 5, 32, ts="j2k", fg=1000, window=(500, 1000), slope=1, intercept=0,
           category="jpeg2000")
    slices("J-MG", "MG", SOP["MG"], 1, 38, ts="j2k", fg=3000, window=(1500, 3000), category="jpeg2000")
    multiframe("J-XAMF", "XA", SOP["XA"], 9, 44, ts="j2k", fg=800, window=(400, 800), category="jpeg2000",
               extra={"FrameTime": "40", "CineRate": 25})

    # ── 同一画像の 3 圧縮（8bit・単フレーム・同じ位置） ──
    for desc, ts in (("Z-RAW", "raw"), ("Z-BASE", "baseline"), ("Z-J2K", "j2k")):
        slices(desc, "XA", SOP["XA"], 1, 50, ts=ts, bits_alloc=8, bits_stored=8, fg=255, category="same-image")

    # ── 画像でないもの ──
    uid, no, d = new_series("N-SR", kind="nonImage", category="non-image", glyph="SR", expect=None)
    ds = rg.base_ds(d / "000.dcm", SOP["SR"], patient, study_uid, uid, no, "N-SR", "SR")
    ds.StudyID = "THM1"
    ds.InstanceNumber = 1
    ds.ValueType = "CONTAINER"
    ds.ContinuityOfContent = "SEPARATE"
    ds.CompletionFlag = "COMPLETE"
    ds.VerificationFlag = "UNVERIFIED"
    ds.ContentDate = "20260101"
    ds.ContentTime = "090000"
    ds.save_as(str(d / "000.dcm"), enforce_file_format=True)
    uid, no, d = new_series("N-PDF", kind="nonImage", category="non-image", glyph="DOC", expect=None)
    ds = rg.base_ds(d / "000.dcm", SOP["PDF"], patient, study_uid, uid, no, "N-PDF", "DOC")
    ds.StudyID = "THM1"
    ds.InstanceNumber = 1
    ds.MIMETypeOfEncapsulatedDocument = "application/pdf"
    ds.DocumentTitle = "thumb-modality-check"
    ds.EncapsulatedDocument = b"%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
    ds.save_as(str(d / "000.dcm"), enforce_file_format=True)

    # ── 負例: 全面ゼロの CT（描けても「空」と判定できること） ──
    uid, no, d = new_series("N-BLANK", kind="blank", category="negative", expect=None, instances=3, frames=1)
    for k in range(3):
        f = np.zeros((N, N), dtype="<u2")
        write_instance(d, f"{k:03d}.dcm", SOP["CT"], patient, study_uid, uid, no, "N-BLANK", "CT", k + 1, [f],
                       window=(500, 1000), slope=1, intercept=0)

    # ── 実データ（JPEG Lossless）: 患者・スタディ・UID を付け替えた複製 ──
    real = copy_real(out, real_dirs, patient, study_uid, series, state)

    manifest = {
        "patientId": patient["id"], "studyUid": study_uid, "size": N, "half": HALF, "x0": X0, "step": STEP,
        "series": series, "real": real,
    }
    Path(manifest_path).write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"series": len(series), "real": len(real), "patientId": patient["id"]}))


# 付け替えで消す・置き換える識別情報（複製だけに適用。元のファイルは変えない）
CLEAR = [
    "OtherPatientIDs", "OtherPatientNames", "PatientBirthTime", "PatientAddress", "ReferringPhysicianName",
    "InstitutionName", "InstitutionAddress", "StationName", "OperatorsName", "PerformingPhysicianName",
    "PhysiciansOfRecord", "StudyDescription", "RequestingPhysician", "PatientComments", "AccessionNumber",
]


def copy_real(out: Path, real_dirs, patient, study_uid, series, state):
    """real_dirs の中から JPEG Lossless（4.57 / 4.70）のシリーズを拾い、1 スタディに付け替えて out へ複製する。"""
    groups = {}
    for root in real_dirs:
        for p in sorted(Path(root).rglob("*")):
            if not p.is_file() or p.suffix.lower() in (".json", ".txt", ".png", ".md"):
                continue
            try:
                ds = pydicom.dcmread(str(p), stop_before_pixels=True, force=False)
            except Exception:
                continue
            tsuid = str(getattr(ds.file_meta, "TransferSyntaxUID", ""))
            if tsuid not in JPEG_LOSSLESS or "SeriesInstanceUID" not in ds:
                continue
            key = (str(ds.SeriesInstanceUID), tsuid)
            groups.setdefault(key, []).append((p, int(ds.get("InstanceNumber", 0) or 0)))
    real = {}
    taken = {}
    for (_, tsuid), files in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        files.sort(key=lambda x: x[1])
        # 枚数が多いものは中央の 7 枚だけ（連続）。多フレーム 1 枚物は全部（1 枚）
        if len(files) > 7:
            mid = len(files) // 2
            files = files[mid - 3 : mid + 4]
        first = pydicom.dcmread(str(files[0][0]), stop_before_pixels=True)
        nframes = int(first.get("NumberOfFrames", 1) or 1)
        mod = str(first.get("Modality", "?"))
        base = f"R-{mod}-{len(files)}i{nframes}f"
        taken[base] = taken.get(base, 0) + 1
        desc = base if taken[base] == 1 else f"{base}-{taken[base]}"
        state["no"] += 1
        series_uid = rg.new_uid()
        d = out / desc
        d.mkdir(parents=True, exist_ok=True)
        for i, (p, _) in enumerate(files):
            ds = pydicom.dcmread(str(p))  # 画素は読み込むが展開しない（カプセル化のまま保持）
            ds.remove_private_tags()
            for kw in CLEAR:
                if kw in ds:
                    delattr(ds, kw)
            ds.PatientName = patient["name"]
            ds.PatientID = patient["id"]
            ds.PatientBirthDate = "19700101"
            ds.PatientSex = "O"
            ds.StudyInstanceUID = study_uid
            ds.StudyID = "THM1"
            ds.SeriesInstanceUID = series_uid
            ds.SeriesNumber = state["no"]
            ds.SeriesDescription = desc
            ds.FrameOfReferenceUID = patient["for"]
            sop = rg.new_uid()
            ds.SOPInstanceUID = sop
            ds.file_meta.MediaStorageSOPInstanceUID = sop
            ds.InstanceNumber = i + 1
            ds.save_as(str(d / f"{i:03d}.dcm"), enforce_file_format=True)
        real[desc] = {"uid": series_uid, "number": state["no"], "modality": mod, "instances": len(files),
                      "frames": nframes, "ts": tsuid}
    return real


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
