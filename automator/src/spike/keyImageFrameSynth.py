"""keyImageFrameCheck.ts 用の合成データ（患者情報は合成の値だけ。UID は毎回新規）。

どのシリーズも 256×256・8 フレームで、フレーム k（1 始まり）は明るい四角が左から k 番目にある。

- xa.dcm   : XA シネ（非圧縮）
- xarle.dcm: XA シネ（RLE 圧縮）
- usjpg.dcm: US シネ（JPEG Baseline 圧縮のカラー）
- nm.dcm   : NM の断層（backend がフレームを切り出して配る）
- pm.dcm   : Parametric Map（float。backend が切り出して配る）
- seg.dcm  : SEG（BINARY。backend が切り出して配る）
- ect.dcm  : Enhanced CT

使い方: python3 -I keyImageFrameSynth.py <出力ディレクトリ>
"""
import io
import os
import sys

import numpy as np
from PIL import Image
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import ExplicitVRLittleEndian, JPEGBaseline8Bit, RLELossless, generate_uid

N, SIZE = 8, 256
PATIENT = "KEYFRAME"


def frames(low, high):
    a = np.full((N, SIZE, SIZE), low, np.uint8)
    for k in range(N):
        a[k, 100:156, 8 + k * 30:32 + k * 30] = high
    return a


def base(sop_class, modality, study, number, description):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = generate_uid()
    ds = FileDataset(None, {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID, ds.SOPInstanceUID = sop_class, meta.MediaStorageSOPInstanceUID
    ds.PatientID, ds.PatientName = PATIENT, f"{PATIENT}^SYNTH"
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study, generate_uid()
    ds.StudyDate, ds.StudyTime = "20260101", "090000"
    ds.Modality = modality
    ds.SeriesDescription = description
    ds.SeriesNumber, ds.InstanceNumber = number, 1
    ds.NumberOfFrames = N
    ds.Rows, ds.Columns = SIZE, SIZE
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    return ds


def bits(ds, allocated, signed=0):
    ds.BitsAllocated = ds.BitsStored = allocated
    ds.HighBit, ds.PixelRepresentation = allocated - 1, signed


def seq(**values):
    item = Dataset()
    for k, v in values.items():
        setattr(item, k, v)
    return [item]


def geometry(ds, study, window=None):
    """機能グループに位置・向き・画素の大きさを書く（フレーム k は z = 3k mm）。"""
    ds.FrameOfReferenceUID = study
    shared = Dataset()
    shared.PlaneOrientationSequence = seq(ImageOrientationPatient=[1, 0, 0, 0, 1, 0])
    shared.PixelMeasuresSequence = seq(PixelSpacing=[1.0, 1.0], SliceThickness=3.0)
    if window:
        shared.FrameVOILUTSequence = seq(WindowCenter=window[0], WindowWidth=window[1])
    ds.SharedFunctionalGroupsSequence = [shared]
    per = []
    for k in range(N):
        item = Dataset()
        item.PlanePositionSequence = seq(ImagePositionPatient=[0, 0, 3.0 * k])
        item.FrameContentSequence = seq(StackID="1", InStackPositionNumber=k + 1)
        per.append(item)
    ds.PerFrameFunctionalGroupsSequence = per
    return per


def save(ds, out, name):
    ds.save_as(os.path.join(out, name), enforce_file_format=True)


def xa(out, study, name, number, rle):
    ds = base("1.2.840.10008.5.1.4.1.1.12.1", "XA", study, number, f"synthetic {name}")
    bits(ds, 8)
    ds.FrameTime = 100
    ds.WindowCenter, ds.WindowWidth = 128, 256
    ds.PixelData = frames(60, 230).tobytes()
    if rle:
        ds.compress(RLELossless, generate_instance_uid=False)
    save(ds, out, f"{name}.dcm")


def us(out, study):
    ds = base("1.2.840.10008.5.1.4.1.1.3.1", "US", study, 3, "synthetic usjpg")
    bits(ds, 8)
    ds.SamplesPerPixel, ds.PhotometricInterpretation, ds.PlanarConfiguration = 3, "YBR_FULL_422", 0
    ds.FrameTime = 100
    blobs = []
    for f in frames(60, 230):
        buf = io.BytesIO()
        Image.fromarray(np.stack([f] * 3, axis=-1)).save(buf, "JPEG", quality=95, subsampling=1)
        blobs.append(buf.getvalue())
    ds.PixelData = encapsulate(blobs)
    ds.file_meta.TransferSyntaxUID = JPEGBaseline8Bit
    ds.LossyImageCompression = "01"
    save(ds, out, "usjpg.dcm")


def nm(out, study):
    ds = base("1.2.840.10008.5.1.4.1.1.20", "NM", study, 4, "synthetic nm")
    bits(ds, 16)
    ds.ImageType = ["ORIGINAL", "PRIMARY", "RECON TOMO", "EMISSION"]
    ds.FrameOfReferenceUID = study
    ds.NumberOfSlices = N
    ds.SliceVector = list(range(1, N + 1))
    ds.FrameIncrementPointer = 0x00540080
    ds.DetectorInformationSequence = seq(ImagePositionPatient=[0, 0, 0], ImageOrientationPatient=[1, 0, 0, 0, 1, 0])
    ds.PixelSpacing, ds.SliceThickness, ds.SpacingBetweenSlices = [1.0, 1.0], 3.0, 3.0
    ds.WindowCenter, ds.WindowWidth = 128, 256
    ds.PixelData = frames(60, 230).astype(np.uint16).tobytes()
    save(ds, out, "nm.dcm")


def pm(out, study):
    # 実際のマップに多い形: 値は小さい float で、窓は機能グループにだけある（最上位の WindowCenter は無い）。
    ds = base("1.2.840.10008.5.1.4.1.1.30", "MR", study, 5, "synthetic pm")
    ds.ImageType = ["DERIVED", "PRIMARY", "MIXED", "NONE"]
    ds.BitsAllocated = 32
    geometry(ds, study, window=(0.0015, 0.003))
    ds.SharedFunctionalGroupsSequence[0].RealWorldValueMappingSequence = seq(
        RealWorldValueSlope=1.0, RealWorldValueIntercept=0.0, LUTLabel="v", LUTExplanation="value",
        DoubleFloatRealWorldValueFirstValueMapped=0.0, DoubleFloatRealWorldValueLastValueMapped=0.003)
    ds.FloatPixelData = (frames(60, 230) * 1e-5).astype("<f4").tobytes()
    save(ds, out, "pm.dcm")


def seg(out, study):
    ds = base("1.2.840.10008.5.1.4.1.1.66.4", "SEG", study, 6, "synthetic seg")
    ds.ImageType = ["DERIVED", "PRIMARY"]
    ds.SegmentationType = "BINARY"
    ds.BitsAllocated = ds.BitsStored = 1
    ds.HighBit, ds.PixelRepresentation = 0, 0
    ds.SegmentSequence = seq(SegmentNumber=1, SegmentLabel="square", SegmentAlgorithmType="MANUAL")
    for item in geometry(ds, study):
        item.SegmentIdentificationSequence = seq(ReferencedSegmentNumber=1)
    ds.PixelData = np.packbits((frames(0, 1) > 0).ravel(), bitorder="little").tobytes()
    save(ds, out, "seg.dcm")


def ect(out, study):
    ds = base("1.2.840.10008.5.1.4.1.1.2.1", "CT", study, 7, "synthetic ect")
    ds.ImageType = ["ORIGINAL", "PRIMARY", "VOLUME", "NONE"]
    bits(ds, 16)
    geometry(ds, study, window=(128, 256))
    ds.RescaleIntercept, ds.RescaleSlope = 0, 1
    ds.WindowCenter, ds.WindowWidth = 128, 256
    ds.PixelData = frames(60, 230).astype(np.uint16).tobytes()
    save(ds, out, "ect.dcm")


def main(out):
    os.makedirs(out, exist_ok=True)
    study = generate_uid()
    xa(out, study, "xa", 1, False)
    xa(out, study, "xarle", 2, True)
    us(out, study)
    nm(out, study)
    pm(out, study)
    seg(out, study)
    ect(out, study)


if __name__ == "__main__":
    main(sys.argv[1])
