/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;

/**
 * フレームごとの値の変換（Rescale）と窓を、どの属性の組から読むかを決める。
 *
 * <p>順は、根（データセットの直下）→ フレームごとの機能グループ → 共有の機能グループ。根に値がある画像の値は
 * 変えない。どこにも無ければ根を返すので、呼び出し側の既定値（傾き 1・切片 0・窓なし）がそのまま使われる。
 * 画面側（{@code viewer/enhancedFunctionalGroups.ts}）も同じ順で読む。
 */
public final class FunctionalGroupValues {

    private FunctionalGroupValues() {
    }

    private static Attributes item(Attributes ds, int sequenceTag, int index) {
        Sequence s = ds.getSequence(sequenceTag);
        return s == null || index < 0 || index >= s.size() ? null : s.get(index);
    }

    /** フレーム（0 始まり）→ 共有の順で、機能グループの入れ子 1 件目を探す。 */
    static Attributes group(Attributes ds, int frame, int sequenceTag) {
        Attributes pf = item(ds, Tag.PerFrameFunctionalGroupsSequence, frame);
        Attributes g = pf == null ? null : pf.getNestedDataset(sequenceTag);
        if (g == null) {
            Attributes sh = item(ds, Tag.SharedFunctionalGroupsSequence, 0);
            g = sh == null ? null : sh.getNestedDataset(sequenceTag);
        }
        return g;
    }

    /** RescaleSlope・RescaleIntercept・RescaleType を読む属性の組。 */
    public static Attributes rescale(Attributes ds, int frame) {
        if (ds.containsValue(Tag.RescaleSlope) || ds.containsValue(Tag.RescaleIntercept)
                || ds.containsValue(Tag.ModalityLUTSequence)) {
            return ds;
        }
        Attributes g = group(ds, frame, Tag.PixelValueTransformationSequence);
        return g != null && (g.containsValue(Tag.RescaleSlope) || g.containsValue(Tag.RescaleIntercept)) ? g : ds;
    }

    /** WindowCenter・WindowWidth・VOILUTFunction を読む属性の組。 */
    public static Attributes voi(Attributes ds, int frame) {
        if (ds.containsValue(Tag.WindowCenter) || ds.containsValue(Tag.VOILUTSequence)) {
            return ds;
        }
        Attributes g = group(ds, frame, Tag.FrameVOILUTSequence);
        return g != null && g.containsValue(Tag.WindowCenter) ? g : ds;
    }
}
