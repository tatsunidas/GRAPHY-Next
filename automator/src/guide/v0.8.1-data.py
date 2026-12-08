"""v0.8.1 操作ガイドの合成 PET（Units = CNTS / GML）を作る。引数は出力先。"""
import glob
import os
import subprocess
import sys
import tempfile

import pydicom
from pydicom.uid import generate_uid

out = sys.argv[1]
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
with tempfile.TemporaryDirectory() as src:
    subprocess.run([sys.executable, os.path.join(root, "automator", "scripts", "make-pet-suv-phantom.py"), src], check=True)
    for units in ("CNTS", "GML"):
        os.makedirs(os.path.join(out, units))
        study, series = generate_uid(), generate_uid()
        for p in glob.glob(os.path.join(src, "*.dcm")):
            d = pydicom.dcmread(p)
            d.Units = units
            d.PatientID, d.PatientName = f"PET-{units}", f"Phantom^{units}"
            d.SeriesDescription = f"PET {units}"
            d.PatientWeight = 70
            d.StudyInstanceUID, d.SeriesInstanceUID = study, series
            d.SOPInstanceUID = d.file_meta.MediaStorageSOPInstanceUID = generate_uid()
            if units == "CNTS":
                d.add_new(0x70530010, "LO", "Philips PET Private Group")
                d.add_new(0x70531000, "DS", "0.0005")
            d.save_as(os.path.join(out, units, os.path.basename(p)))
