/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

/**
 * PDF の文書を DICOM（Encapsulated PDF）として検査に足す要求。
 *
 * <p>患者・検査の属性は受け取らない。本体が {@code studyInstanceUid} の検査から引き継ぐ
 * （呼び出し側が指定できると、別の患者の文書を作れる）。
 *
 * @param pdfBase64 PDF のバイト列（Base64）
 * @param producer  出所（プラグイン id/名前/版）。null なら本体自身が作ったものとして扱う
 */
public record EncapsulatedPdfRequest(
        String studyInstanceUid,
        String seriesDescription,
        String documentTitle,
        String pdfBase64,
        MeasurementReportRequest.Producer producer) {
}
