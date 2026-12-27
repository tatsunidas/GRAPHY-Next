package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;

/**
 * Modality LUT Sequence (0028,3000) で値の変換を表にした画像の判定。backend の値の読み方は
 * RescaleSlope/Intercept（無ければ 1・0）だけで表を当てないので、値を使う処理は黙って格納値を使わず断る。
 */
public final class ModalityLutImage {
    private ModalityLutImage() {
    }

    public static boolean matches(Attributes ds) {
        Sequence s = ds.getSequence(Tag.ModalityLUTSequence);
        return s != null && !s.isEmpty();
    }
}
