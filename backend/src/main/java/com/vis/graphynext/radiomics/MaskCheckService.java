/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** マスク（SEG）の参照元と、テクスチャの対象の選択が合っているかを調べる。画素は読まない。 */
@Service
public class MaskCheckService {

    private final DicomStorageService storage;
    private final RadiomicsMode mode;

    public MaskCheckService(DicomStorageService storage, RadiomicsMode mode) {
        this.storage = storage;
        this.mode = mode;
    }

    public record Response(String status, int referenced, int matched, int suggestedTimePoint) {}

    public Response check(TextureSeriesRequest req) throws IOException {
        mode.require("テクスチャ可視化マップ");
        if (req.maskSeriesUid() == null || req.maskSeriesUid().isBlank()) {
            return of(new MaskCheck.Result(MaskCheck.Status.UNKNOWN, 0, 0, -1));
        }
        Set<String> refSops = new HashSet<>();
        Set<String> refSeries = new HashSet<>();
        List<Path> files = storage.resolveFiles(req.studyInstanceUid(), List.of(req.maskSeriesUid()));
        if (files.isEmpty()) {
            return of(new MaskCheck.Result(MaskCheck.Status.UNKNOWN, 0, 0, -1));
        }
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(files.get(0).toFile())) {
            ds = in.readDataset(-1, Tag.PixelData);
        }
        collectReferences(ds, refSeries, refSops);

        SeriesLayout layout = storage.seriesLayout(req.studyInstanceUid(), req.sourceSeriesUid());
        Set<String> selected = new HashSet<>();
        Map<Integer, Set<String>> byTime = new TreeMap<>();
        if (layout != null) {
            for (SeriesLayout.Cell c : layout.cells()) {
                if (c.c() != req.channel()) {
                    continue;
                }
                byTime.computeIfAbsent(c.t(), k -> new HashSet<>()).add(c.sopInstanceUid());
                if (c.t() == req.timePoint()) {
                    selected.add(c.sopInstanceUid());
                }
            }
        }
        return of(MaskCheck.classify(refSops, refSeries, req.sourceSeriesUid(), selected, byTime));
    }

    static void collectReferences(Attributes ds, Set<String> series, Set<String> sops) {
        Sequence seq = ds.getSequence(Tag.ReferencedSeriesSequence);
        if (seq == null) {
            return;
        }
        for (Attributes item : seq) {
            String uid = item.getString(Tag.SeriesInstanceUID);
            if (uid != null && !uid.isBlank()) {
                series.add(uid);
            }
            Sequence inst = item.getSequence(Tag.ReferencedInstanceSequence);
            if (inst != null) {
                for (Attributes i : inst) {
                    String sop = i.getString(Tag.ReferencedSOPInstanceUID);
                    if (sop != null && !sop.isBlank()) {
                        sops.add(sop);
                    }
                }
            }
        }
    }

    private static Response of(MaskCheck.Result r) {
        return new Response(r.status().name(), r.referenced(), r.matched(), r.suggestedTimePoint());
    }
}
