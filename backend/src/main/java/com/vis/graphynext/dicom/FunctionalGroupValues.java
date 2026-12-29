/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;

/**
 * フレームごとの値の変換（Rescale）・窓・幾何を、どの属性の組から読むかを決める。
 *
 * <p>順は、根（データセットの直下）→ フレームごとの機能グループ → 共有の機能グループ。根に値がある画像の値は
 * 変えない。どこにも無ければ根を返すので、呼び出し側の既定値（傾き 1・切片 0・窓なし）がそのまま使われる。
 * 画面側（{@code viewer/enhancedFunctionalGroups.ts}）も同じ順で読む。
 *
 * <p>幾何には 2 通りある。{@link #imagePosition} などはインスタンスを 1 枚の画像として扱う所（一覧情報・面の判定）向けで、
 * 複数フレームは根だけを読む。{@link #framePosition} などはフレームを 1 枚ずつ並べる所（npz・NIfTI）向け。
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

    /** 幾何の属性 {@code tag} を読む属性の組（根 → フレームごと → 共有）。 */
    private static Attributes geometry(Attributes ds, int frame, int sequenceTag, int tag) {
        if (ds.containsValue(tag)) {
            return ds;
        }
        Attributes g = group(ds, frame, sequenceTag);
        return g != null && g.containsValue(tag) ? g : ds;
    }

    private static Attributes singleFrame(Attributes ds, int sequenceTag, int tag) {
        return ds.getInt(Tag.NumberOfFrames, 1) > 1 ? ds : geometry(ds, 0, sequenceTag, tag);
    }

    /** 1 フレームの画像の ImagePositionPatient（無ければ null）。 */
    public static double[] imagePosition(Attributes ds) {
        return singleFrame(ds, Tag.PlanePositionSequence, Tag.ImagePositionPatient).getDoubles(Tag.ImagePositionPatient);
    }

    /** 1 フレームの画像の ImageOrientationPatient（無ければ null）。 */
    public static double[] imageOrientation(Attributes ds) {
        return singleFrame(ds, Tag.PlaneOrientationSequence, Tag.ImageOrientationPatient)
                .getDoubles(Tag.ImageOrientationPatient);
    }

    /** 1 フレームの画像の PixelSpacing（行の間隔\列の間隔。無ければ null）。 */
    public static double[] pixelSpacing(Attributes ds) {
        return singleFrame(ds, Tag.PixelMeasuresSequence, Tag.PixelSpacing).getDoubles(Tag.PixelSpacing);
    }

    /**
     * フレーム（0 始まり）の位置。複数フレームは<b>フレームごと</b>の機能グループだけを読む（根や共有の 1 つの値は
     * どのフレームの位置でもないので使わない）。無ければ null。
     */
    public static double[] framePosition(Attributes ds, int frame) {
        if (ds.getInt(Tag.NumberOfFrames, 1) <= 1) {
            return imagePosition(ds);
        }
        Attributes pf = item(ds, Tag.PerFrameFunctionalGroupsSequence, frame);
        Attributes g = pf == null ? null : pf.getNestedDataset(Tag.PlanePositionSequence);
        return g == null ? null : g.getDoubles(Tag.ImagePositionPatient);
    }

    /** フレーム（0 始まり）の向き（無ければ null）。 */
    public static double[] frameOrientation(Attributes ds, int frame) {
        return geometry(ds, frame, Tag.PlaneOrientationSequence, Tag.ImageOrientationPatient)
                .getDoubles(Tag.ImageOrientationPatient);
    }

    /** フレーム（0 始まり）の画素間隔（無ければ null）。 */
    public static double[] framePixelSpacing(Attributes ds, int frame) {
        return geometry(ds, frame, Tag.PixelMeasuresSequence, Tag.PixelSpacing).getDoubles(Tag.PixelSpacing);
    }

    /** SliceThickness・SpacingBetweenSlices（{@code tag}）を読む属性の組。 */
    public static Attributes pixelMeasures(Attributes ds, int frame, int tag) {
        return geometry(ds, frame, Tag.PixelMeasuresSequence, tag);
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
