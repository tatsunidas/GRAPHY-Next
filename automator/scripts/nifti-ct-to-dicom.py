"""
公開データセット（TotalSegmentator v2.0.1・CC BY 4.0）の 1 症例を、検査用の横断 DICOM にする（患者情報なし）。

    python nifti-ct-to-dicom.py <症例フォルダ（ct.nii.gz と segmentations/）> <出力フォルダ>

向きは補間せず軸の反転だけで LPS に写し、正解の肺葉（1〜5）と気管（9）を同じ並びで gt.npy に書く。
"""
import json
import os
import sys

import nibabel as nib
import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, generate_uid

case, out = sys.argv[1], sys.argv[2]
os.makedirs(os.path.join(out, "dicom"), exist_ok=True)


def load(path):
    return nib.as_closest_canonical(nib.load(path))


img = load(os.path.join(case, "ct.nii.gz"))
A = img.affine
vol = np.asarray(img.dataobj, np.float32)
nx, ny, nz = vol.shape
gt = np.zeros(vol.shape, np.uint8)
for name, code in (("lung_upper_lobe_right", 1), ("lung_middle_lobe_right", 2), ("lung_lower_lobe_right", 3),
                   ("lung_upper_lobe_left", 4), ("lung_lower_lobe_left", 5), ("trachea", 9)):
    gt[np.asarray(load(os.path.join(case, "segmentations", name + ".nii.gz")).dataobj) > 0] = code
# RAS の [x, y, z] → DICOM の [k, 行（後ろ向き）, 列（左向き）]
to_dicom = lambda a: np.ascontiguousarray(a[::-1, ::-1, :].transpose(2, 1, 0))
hu, labels = to_dicom(vol), to_dicom(gt)
lps = np.diag([-1.0, -1.0, 1.0])
M = lps @ A[:3, :3]
column_mm, row_mm = float(np.linalg.norm(M[:, 0])), float(np.linalg.norm(M[:, 1]))
iop = [float(v) for v in np.concatenate([-M[:, 0] / column_mm, -M[:, 1] / row_mm])]
study, series, frame = generate_uid(), generate_uid(), generate_uid()
stored = (np.rint(np.clip(hu, -1024, 3071)) + 1024).astype(np.uint16)
positions = []
for k in range(nz):
    meta = FileMetaDataset()
    sop = generate_uid()
    meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID = CTImageStorage, sop
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID, ds.SOPInstanceUID = CTImageStorage, sop
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.PatientName, ds.PatientID = "Public^Sample", "PUBLIC-" + os.path.basename(case)
    ds.StudyDate, ds.Modality, ds.SeriesDescription = "20260101", "CT", "PUBLIC CHEST CT"
    ds.SeriesNumber, ds.InstanceNumber = 1, k + 1
    ds.ImageOrientationPatient = iop
    ipp = lps @ (A @ [nx - 1, ny - 1, k, 1])[:3]
    ds.ImagePositionPatient = [round(float(v), 4) for v in ipp]
    positions.append([float(v) for v in ipp])
    ds.PixelSpacing = [row_mm, column_mm]
    ds.SliceThickness = float(np.linalg.norm(M[:, 2]))
    ds.Rows, ds.Columns = ny, nx
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
    ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 1, -1024, "HU"
    ds.WindowCenter, ds.WindowWidth = -600, 1500
    ds.PixelData = stored[k].tobytes()
    ds.save_as(os.path.join(out, "dicom", "ct%04d.dcm" % k), enforce_file_format=True)
np.save(os.path.join(out, "gt.npy"), labels)
widest = int(np.argmax(((labels >= 1) & (labels <= 5)).sum(axis=(1, 2))))  # 撮影に使う肺の広いスライス
json.dump({"studyUid": study, "seriesUid": series, "positions": positions, "shape": [nz, ny, nx], "lungSlice": widest}, open(os.path.join(out, "case.json"), "w"))
print(case, (nz, ny, nx), iop)
