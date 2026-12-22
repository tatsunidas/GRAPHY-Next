/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

/** GRAPHY が新しく作った DICOM を保管庫へ保存した（自動返送の入口）。受信・取り込みでは発行しない。 */
public record GeneratedDicomStored(String sopInstanceUid, String studyInstanceUid, String seriesInstanceUid) {
}
