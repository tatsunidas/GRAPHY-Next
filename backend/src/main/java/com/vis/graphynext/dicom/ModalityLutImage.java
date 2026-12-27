package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;

/**
 * Modality LUT Sequence (0028,3000) の表で値を変換する画像の判定。画面（{@code modalityLut.ts}）と同じく、
 * XA・XRF、RescaleSlope/Intercept もある画像、カラー画像には表を当てない（それらは backend も Rescale で読む）。
 * backend は表を当てないので、表を使う画像の値は黙って格納値を使わず断る。
 */
public final class ModalityLutImage {
    private ModalityLutImage() {
    }

    public static boolean usesTable(Attributes ds) {
        Sequence s = ds.getSequence(Tag.ModalityLUTSequence);
        return s != null && !s.isEmpty()
                && !ds.containsValue(Tag.RescaleSlope) && !ds.containsValue(Tag.RescaleIntercept)
                && ds.getInt(Tag.SamplesPerPixel, 1) == 1
                && !isProjectionXray(ds);
    }

    /** 表の出力のビット数（LUT Descriptor の 3 番目）。表を使わない・読めないときは 0。 */
    public static int tableBits(Attributes ds) {
        if (!usesTable(ds)) {
            return 0;
        }
        int[] descriptor = ds.getSequence(Tag.ModalityLUTSequence).get(0).getInts(Tag.LUTDescriptor);
        return descriptor != null && descriptor.length >= 3 ? descriptor[2] : 0;
    }

    private static boolean isProjectionXray(Attributes ds) {
        String modality = ds.getString(Tag.Modality, "").trim().toUpperCase(java.util.Locale.ROOT);
        return ds.getString(Tag.SOPClassUID, "").startsWith("1.2.840.10008.5.1.4.1.1.12.")
                || modality.equals("XA") || modality.equals("XRF") || modality.equals("RF");
    }
}
