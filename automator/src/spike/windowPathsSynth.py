"""windowPathsCheck.ts 用の合成データ。使い方: python3 -I windowPathsSynth.py <出力ディレクトリ>

XA（DICOM の窓 500/1000）とそれを参照する GSPS（窓 1000/2000）、CT と同じ座標系の MR（窓 800/200。前景用）、
窓の指定が無い CT（0.2% が高値。Slicer の再構成用）、PET 2 系列（体重・投与量あり＝SUV、先頭スライスは全 0／体重なし＝SUVR 用。上の約 0.44% が高値）。
"""
import os
import sys

import numpy as np
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
study = generate_uid()
frame = generate_uid()


def new(name, sop_class, modality, series_uid, number, desc):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(os.path.join(out, name), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName = "SYNTH^PATHS"
    ds.PatientID = "SYNTHPATHS"
    ds.StudyInstanceUID = study
    ds.SeriesInstanceUID = series_uid
    ds.StudyDate = ds.SeriesDate = ds.AcquisitionDate = "20261227"
    ds.StudyTime = "090000"
    ds.Modality = modality
    ds.SeriesNumber = number
    ds.InstanceNumber = 1
    ds.SeriesDescription = desc
    return ds


def image(ds, a, signed=False, spacing=1.0):
    ds.Rows, ds.Columns = a.shape
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 1 if signed else 0
    ds.PixelSpacing = [spacing, spacing]
    ds.PixelData = a.astype(np.int16 if signed else np.uint16).tobytes()


def place(ds, k, n, spacing=1.0, thick=4.0):
    ds.FrameOfReferenceUID = frame
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [-(n - 1) * spacing / 2, -(n - 1) * spacing / 2, k * thick]
    ds.SliceThickness = thick


N = 256
ramp = np.arange(N)[None, :].repeat(N, axis=0) / (N - 1)

xa_series = generate_uid()
xa = new("xa.dcm", "1.2.840.10008.5.1.4.1.1.12.1", "XA", xa_series, 1, "WP-XA-END")
image(xa, np.round(ramp * 2000))
xa.PixelIntensityRelationship = "LIN"
xa.WindowCenter, xa.WindowWidth = 500, 1000
xa.save_as(xa.filename, enforce_file_format=True)

pr = new("pr.dcm", "1.2.840.10008.5.1.4.1.1.11.1", "PR", generate_uid(), 2, "WP-PR-END")
ref = Dataset()
ref.ReferencedSOPClassUID = xa.SOPClassUID
ref.ReferencedSOPInstanceUID = xa.SOPInstanceUID
rs = Dataset()
rs.SeriesInstanceUID = xa_series
rs.ReferencedImageSequence = Sequence([ref])
pr.ReferencedSeriesSequence = Sequence([rs])
voi = Dataset()
voi.WindowCenter, voi.WindowWidth = 1000, 2000
pr.SoftcopyVOILUTSequence = Sequence([voi])
area = Dataset()
area.DisplayedAreaTopLeftHandCorner = [1, 1]
area.DisplayedAreaBottomRightHandCorner = [N, N]
area.PresentationSizeMode = "SCALE TO FIT"
pr.DisplayedAreaSelectionSequence = Sequence([area])
pr.PresentationLUTShape = "IDENTITY"
pr.ContentLabel = "WP"
pr.ContentDescription = "window 1000/2000"
pr.PresentationCreationDate, pr.PresentationCreationTime = "20261227", "090000"
pr.ContentCreatorName = "SYNTH"
pr.save_as(pr.filename, enforce_file_format=True)

ct_series, mr_series = generate_uid(), generate_uid()
for k in range(4):
    ct = new(f"ct{k}.dcm", "1.2.840.10008.5.1.4.1.1.2", "CT", ct_series, 3, "WP-BASE-END")
    a = np.full((N, N), -1000.0)
    a[40:216, 40:216] = 40
    image(ct, a, signed=True)
    place(ct, k, N)
    ct.InstanceNumber = k + 1
    ct.RescaleSlope, ct.RescaleIntercept = 1, 0
    ct.WindowCenter, ct.WindowWidth = 40, 400
    ct.save_as(ct.filename, enforce_file_format=True)
    mr = new(f"mr{k}.dcm", "1.2.840.10008.5.1.4.1.1.4", "MR", mr_series, 4, "WP-FG-END")
    image(mr, np.round(ramp * 1000))
    place(mr, k, N)
    mr.InstanceNumber = k + 1
    mr.WindowCenter, mr.WindowWidth = 800, 200
    mr.save_as(mr.filename, enforce_file_format=True)

sl_series = generate_uid()
for k in range(4):
    ds = new(f"sl{k}.dcm", "1.2.840.10008.5.1.4.1.1.2", "CT", sl_series, 7, "WP-SLICE-END")
    a = 100 + 900 * ramp
    a[40:47, 100:119] = 5000  # 133 画素 = 0.2%
    image(ds, np.round(a), signed=True)
    place(ds, k, N)
    ds.InstanceNumber = k + 1
    ds.RescaleSlope, ds.RescaleIntercept = 1, 0
    ds.save_as(ds.filename, enforce_file_format=True)

M = 128
pt_ramp = 100 + 900 * np.arange(M)[None, :].repeat(M, axis=0) / (M - 1)
for name, number, weight in (("SUV", 5, 70), ("SUVR", 6, None)):
    series = generate_uid()
    for k in range(4):
        ds = new(f"pt{number}_{k}.dcm", "1.2.840.10008.5.1.4.1.1.128", "PT", series, number, f"WP-{name}-END")
        a = pt_ramp.copy()
        a[20:28, 60:69] = 5000  # 72 画素 = 0.44%
        if name == "SUV":
            a = a * 4 if k else a * 0
        image(ds, np.round(a / 2), spacing=2.0)
        place(ds, k, M, spacing=2.0)
        ds.InstanceNumber = k + 1
        ds.RescaleSlope, ds.RescaleIntercept = 2, 0
        ds.Units = "BQML"
        ds.CorrectedImage = ["ATTN", "DECY"]
        ds.DecayCorrection = "START"
        ds.SeriesTime = ds.AcquisitionTime = "100000"
        r = Dataset()
        r.RadiopharmaceuticalStartTime = "090000"
        r.RadionuclideTotalDose = 2.0e8
        r.RadionuclideHalfLife = 6586.2
        ds.RadiopharmaceuticalInformationSequence = Sequence([r])
        if weight:
            ds.PatientWeight = weight
        ds.save_as(ds.filename, enforce_file_format=True)
print("ok")
