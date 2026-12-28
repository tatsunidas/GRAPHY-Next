/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.springframework.beans.factory.ObjectProvider;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** シリーズのうち、指定の Modality のデータセットを画素まで読む（standalone / web 両対応）。 */
final class SeriesDatasets {

    private SeriesDatasets() {}

    static List<Attributes> read(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider,
            String studyUid, String seriesUid, String modality) throws IOException {
        List<Attributes> out = new ArrayList<>();
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        if (web != null) {
            for (Attributes inst : web.searchInstances(studyUid, seriesUid, Map.of())) {
                String sop = inst.getString(Tag.SOPInstanceUID);
                if (sop == null || sop.isBlank()) {
                    continue;
                }
                byte[] dicom = web.retrieveInstance(studyUid, seriesUid, sop);
                if (dicom != null) {
                    add(out, new DicomInputStream(new ByteArrayInputStream(dicom)), modality);
                }
            }
            return out;
        }
        for (Path f : storage.resolveFiles(studyUid, List.of(seriesUid))) {
            add(out, new DicomInputStream(f.toFile()), modality);
        }
        return out;
    }

    private static void add(List<Attributes> out, DicomInputStream stream, String modality) throws IOException {
        try (DicomInputStream in = stream) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
            Attributes ds = in.readDataset();
            if (modality.equals(ds.getString(Tag.Modality))) {
                out.add(ds);
            }
        }
    }
}
