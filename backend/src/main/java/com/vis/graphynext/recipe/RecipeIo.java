/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.vis.graphynext.dicom.DicomController;
import com.vis.graphynext.dicom.qr.QrStudyRow;

import java.io.IOException;
import java.util.List;
import java.util.function.BooleanSupplier;

/** レシピが外へ出る 3 つの口（照会・取り寄せ・送信）。試験では差し替える。 */
interface RecipeIo {

    /**
     * 取り寄せ元へ検査を照会する。
     *
     * @param studyDateRange DICOM の日付範囲（{@code YYYYMMDD-YYYYMMDD}）。null なら日付で絞らない
     * @param modality null なら絞らない。PACS が検査のモダリティを返さないときはシリーズから補う
     */
    List<QrStudyRow> find(DicomController.RemoteAeDto source, String studyDateRange, String modality) throws IOException;

    /** 検査を自局へ取り寄せ、手元に揃ったことまで確かめる。失敗は {@link IOException}（メッセージは使わない固定の符号）。 */
    void retrieve(DicomController.RemoteAeDto source, String studyUid, int expectedInstances) throws IOException;

    /** 手元にある検査の枚数。 */
    long storedCount(String studyUid);

    /** @param error 失敗の符号（connect-failed・nothing-sent・internal）。無ければ null */
    record SendResult(int total, int sent, int failed, boolean cancelled, String error) {
        boolean ok() {
            return error == null && !cancelled && failed == 0 && sent > 0;
        }
    }

    /** 手元の検査を全シリーズ送る。終わるまで戻らない。{@code cancelled} が真になったら次の 1 枚の前で止める。 */
    SendResult send(DicomController.RemoteAeDto dest, String studyUid, BooleanSupplier cancelled);
}
