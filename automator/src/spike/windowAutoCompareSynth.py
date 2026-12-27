"""windowAutoCompare.ts 用の合成 XA（窓の指定なしの書き出し・重畳の比較）。使い方: python3 -I windowAutoCompareSynth.py <出力ディレクトリ>

256×256 の 1 フレーム。左から右へ 500〜1500 の勾配と、下端の 3 行（約 1.2%）に 4000 の外れ値。
"""
import os
import sys

import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

out = sys.argv[1]
N = 256
os.makedirs(out, exist_ok=True)
a = np.arange(N)[None, :].repeat(N, axis=0) / (N - 1) * 1000 + 500
a[-3:, :] = 4000
meta = FileMetaDataset()
meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.12.1"
meta.MediaStorageSOPInstanceUID = generate_uid()
meta.TransferSyntaxUID = ExplicitVRLittleEndian
ds = FileDataset(os.path.join(out, "000.dcm"), {}, file_meta=meta, preamble=b"\0" * 128)
ds.SOPClassUID = meta.MediaStorageSOPClassUID
ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
ds.PatientName = "SYNTH^AUTOWIN"
ds.PatientID = "SYNTHAUTOWIN"
ds.StudyInstanceUID = generate_uid()
ds.SeriesInstanceUID = generate_uid()
ds.StudyDate = "20261227"
ds.SeriesDescription = "AUTOWIN-XA-END"
ds.Modality = "XA"
ds.SeriesNumber = 1
ds.InstanceNumber = 1
ds.Rows = N
ds.Columns = N
ds.PixelIntensityRelationship = "LIN"
ds.SamplesPerPixel = 1
ds.PhotometricInterpretation = "MONOCHROME2"
ds.BitsAllocated = 16
ds.BitsStored = 16
ds.HighBit = 15
ds.PixelRepresentation = 0
ds.PixelData = np.round(a).astype(np.uint16).tobytes()
ds.save_as(os.path.join(out, "000.dcm"), enforce_file_format=True)
print("ok")
