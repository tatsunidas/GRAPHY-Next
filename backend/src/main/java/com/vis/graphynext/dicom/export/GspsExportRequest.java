/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.derived.DerivedSeriesRequest;
import java.util.List;

/**
 * 2D ビューアの ROI・注釈 → DICOM GSPS（Grayscale Softcopy Presentation State・11.1）書き出しリクエスト。
 *
 * <p>図形は画像ごと（SOP＋フレーム）に付く。座標は<b>画素座標</b>（DICOM の PIXEL の規約＝左上隅が (0,0)・
 * 画素 (i, j) の中心が (i+0.5, j+0.5)）で、<b>そのまま書く</b>（半画素の加算はしない）。
 *
 * @param studyInstanceUid  参照シリーズの StudyInstanceUID
 * @param seriesInstanceUid 参照シリーズの SeriesInstanceUID（患者・検査・画像サイズの継承元）
 * @param label             ContentLabel の元（null 可）
 * @param graphics          図形（点・折れ線）
 * @param texts             文字
 * @param seriesDescription シリーズ説明（null なら本体の既定）
 * @param producer          プラグインが作ったときの出所（null なら本体の機能による保存）
 */
public record GspsExportRequest(
        String studyInstanceUid,
        String seriesInstanceUid,
        String label,
        List<Graphic> graphics,
        List<Text> texts,
        String seriesDescription,
        DerivedSeriesRequest.Producer producer) {

    public GspsExportRequest(String studyInstanceUid, String seriesInstanceUid, String label,
                             List<Graphic> graphics, List<Text> texts) {
        this(studyInstanceUid, seriesInstanceUid, label, graphics, texts, null, null);
    }

    /**
     * @param sopInstanceUid 図形が乗る画像の SOPInstanceUID
     * @param frameNumber    多フレーム画像のフレーム番号（1 始まり）。単フレームは null
     * @param type           POINT（1 点）／POLYLINE（2 点以上。閉じる図形は先頭点を末尾にも置く）
     * @param points         [x,y,x,y,...]（画素座標）
     */
    public record Graphic(String sopInstanceUid, Integer frameNumber, String type, double[] points) {
    }

    /**
     * @param sopInstanceUid 文字が乗る画像の SOPInstanceUID
     * @param frameNumber    多フレーム画像のフレーム番号（1 始まり）。単フレームは null
     * @param text           文字（UTF-8）
     * @param anchorX        文字の位置 x（画素座標）
     * @param anchorY        文字の位置 y（画素座標）
     */
    public record Text(String sopInstanceUid, Integer frameNumber, String text, double anchorX, double anchorY) {
    }
}
