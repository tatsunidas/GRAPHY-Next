/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** dcm4che 辞書によるタグ → keyword/VR 解決の検証（Spring 不要）。 */
class DicomTagControllerTest {

    private final DicomTagController controller = new DicomTagController();

    @Test
    void resolvesStandardTags() {
        Map<String, String> pn = controller.tag("00100010");
        assertEquals("PatientName", pn.get("keyword"));
        assertEquals("PN", pn.get("vr"));

        // カンマ/括弧入りでも正規化される
        Map<String, String> sd = controller.tag("(0008,103E)");
        assertEquals("SeriesDescription", sd.get("keyword"));
        assertEquals("0008103E", sd.get("tag"));
    }

    @Test
    void unknownOrMalformed_returnsEmpty() {
        Map<String, String> bad = controller.tag("xyz");
        assertEquals("", bad.get("keyword"));
        assertEquals("", bad.get("vr"));
    }

    /** 画像オーバーレイのタグ検索（辞書の一覧）が頼る前提: 主要なタグがあり、キーワード順で、区切り要素・グループ長は無い。 */
    @Test
    void dictionaryListSupportsTagSearch() {
        List<DicomTagController.TagDictEntry> all = controller.tags();
        assertTrue(all.size() > 1000, "標準辞書の一覧が空に近い: " + all.size());
        assertEquals("KVP", byTag(all, "00180060").keyword());
        assertEquals("DS", byTag(all, "00180060").vr());
        assertEquals("XRayTubeCurrent", byTag(all, "00181151").keyword());
        assertEquals("PatientName", byTag(all, "00100010").keyword());
        for (int i = 1; i < all.size(); i++) {
            assertTrue(all.get(i - 1).keyword().compareToIgnoreCase(all.get(i).keyword()) <= 0,
                    "キーワード順でない: " + all.get(i - 1).keyword() + " / " + all.get(i).keyword());
        }
        for (DicomTagController.TagDictEntry e : all) {
            assertTrue(!e.tag().startsWith("FFFE"), "区切り要素が入っている: " + e);
            assertTrue(!e.tag().endsWith("0000"), "グループ長が入っている: " + e);
        }
    }

    private static DicomTagController.TagDictEntry byTag(List<DicomTagController.TagDictEntry> all, String hex) {
        return all.stream().filter(e -> e.tag().equals(hex)).findFirst().orElseThrow(() -> new AssertionError("辞書に無い: " + hex));
    }
}
