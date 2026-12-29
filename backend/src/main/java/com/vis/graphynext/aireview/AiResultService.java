/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * AI の来歴を持つ保存済みの結果と、その現在の判断。来歴は索引に持たないので、保存されたファイルのヘッダから読む
 * （読んだ結果はファイルの更新時刻と大きさが変わるまで覚える）。
 */
@Service
public class AiResultService {

    private static final Logger log = LoggerFactory.getLogger(AiResultService.class);
    private static final int IN_CHUNK = 500;

    /**
     * @param sopInstanceUid null はシリーズ全体が 1 件の結果
     * @param status         {@code UNREVIEWED} か、最後の判断（取り消しの後は {@code UNREVIEWED}）
     * @param latest         最後の行（取り消しを含む。無ければ null）
     * @param savedRevision  AI の分割で確定してから保存するまでの修正量（無ければ null）
     */
    public record AiResult(String studyInstanceUid, String seriesInstanceUid, String sopInstanceUid, String kind,
                           String modality, String seriesDescription, long instanceCount, Long savedAt,
                           List<AiProvenance.Algorithm> algorithms, String status, AiReviewEntry latest,
                           AiMaskRevision savedRevision) {
    }

    /** @param notChecked ファイルが手元に無い・読めないため、来歴を確かめていない件数（「AI の結果ではない」とは違う） */
    public record Listing(List<AiResult> results, int notChecked) {
    }

    private record Header(String kind, List<AiProvenance.Algorithm> algorithms) {
    }

    private record Cached(long modified, long size, Header header) {
    }

    private final AiResultSourceRepository source;
    private final AiReviewRepository reviews;
    private final AiMaskRevisionRepository maskRevisions;
    private final StorageLayout layout;
    private final Map<Path, Cached> cache = new ConcurrentHashMap<>();

    public AiResultService(AiResultSourceRepository source, AiReviewRepository reviews,
                           AiMaskRevisionRepository maskRevisions, StorageLayout layout) {
        this.source = source;
        this.reviews = reviews;
        this.maskRevisions = maskRevisions;
        this.layout = layout;
    }

    /** @param aiGenerated 画素そのものが AI の計算で作られた画像（派生画像・Parametric Map） */
    public record SeriesOrigin(boolean aiGenerated, List<AiProvenance.Algorithm> algorithms) {
    }

    /** シリーズの表示に「AI が生成した画像」と出すか。SEG・GSPS は画像ではないので出さない。 */
    public SeriesOrigin seriesOrigin(String seriesUid) {
        List<DicomInstance> insts = source.bySeries(seriesUid);
        if (!insts.isEmpty()) {
            String modality = insts.get(0).getModality();
            if (!"SEG".equals(modality) && !"PR".equals(modality)) {
                Header h = header(insts.get(0), layout.resolveForRead(insts.get(0)));
                if (h != null && !h.algorithms().isEmpty()) {
                    return new SeriesOrigin(true, h.algorithms());
                }
            }
        }
        return new SeriesOrigin(false, List.of());
    }

    public Listing list(boolean unreviewedOnly) {
        Map<String, AiReviewEntry> latest = new HashMap<>();
        for (AiReviewEntry e : reviews.findAllByOrderByIdAsc()) {
            if (e.getFindingId() == null) {
                latest.put(key(e.getSeriesInstanceUid(), e.getSopInstanceUid()), e);
            }
        }
        Map<String, AiMaskRevision> edited = new HashMap<>();
        for (AiMaskRevision r : maskRevisions.findAllByOrderByIdAsc()) {
            edited.put(key(r.getSeriesInstanceUid(), r.getSopInstanceUid()), r);
        }
        Map<String, AiMaskRevision> edited = new HashMap<>();
        for (AiMaskRevision r : maskRevisions.findAllByOrderByIdAsc()) {
            edited.put(key(r.getSeriesInstanceUid(), r.getSopInstanceUid()), r);
        }
        List<AiResult> out = new ArrayList<>();
        int notChecked = 0;
        for (DicomInstance i : source.perInstanceCandidates()) {
            Header h = header(i, layout.localPath(i));
            if (h == null) {
                notChecked++;
            } else if (!h.algorithms().isEmpty()) {
                out.add(result(i, i.getSopInstanceUid(), 1, h, latest, edited));
            }
        }
        Map<String, Long> counts = new HashMap<>();
        source.seriesHeads().forEach(s -> counts.put(s.getSopUid(), s.getCount()));
        List<String> sops = new ArrayList<>(counts.keySet());
        for (int from = 0; from < sops.size(); from += IN_CHUNK) {
            for (DicomInstance i : source.bySopUids(sops.subList(from, Math.min(from + IN_CHUNK, sops.size())))) {
                Header h = header(i, layout.localPath(i));
                if (h == null) {
                    notChecked++;
                } else if (!h.algorithms().isEmpty()) {
                    out.add(result(i, null, counts.get(i.getSopInstanceUid()), h, latest, edited));
                }
            }
        }
        if (unreviewedOnly) {
            out.removeIf(r -> !"UNREVIEWED".equals(r.status()));
        }
        out.sort(Comparator.comparing((AiResult r) -> r.savedAt() == null ? 0L : r.savedAt()).reversed()
                .thenComparing(AiResult::seriesInstanceUid));
        return new Listing(out, notChecked);
    }

    /** 判断の対象。 */
    record Target(String studyInstanceUid, String seriesInstanceUid, String sopInstanceUid) {
    }

    /** 指定を、一覧に出る 1 件の結果に対応づける。AI の結果でなければ断る。 */
    Target resolveTarget(String seriesUid, String sopUid) {
        List<DicomInstance> insts = source.bySeries(seriesUid);
        if (insts.isEmpty()) {
            throw new IllegalArgumentException("対象のシリーズがありません");
        }
        DicomInstance named = null;
        if (sopUid != null) {
            named = insts.stream().filter(i -> sopUid.equals(i.getSopInstanceUid())).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("対象の SOP Instance がそのシリーズにありません"));
        }
        boolean perInstance = "SEG".equals(insts.get(0).getModality()) || "PR".equals(insts.get(0).getModality());
        if (perInstance && named == null && insts.size() > 1) {
            throw new IllegalArgumentException("sopInstanceUid を指定してください");
        }
        DicomInstance head = perInstance && named != null ? named : insts.get(0);
        Header h = header(head, layout.resolveForRead(head));
        if (h == null) {
            throw new IllegalStateException("対象のファイルを読めません");
        }
        if (h.algorithms().isEmpty()) {
            throw new IllegalArgumentException("対象は AI の来歴を持つ結果ではありません");
        }
        return new Target(head.getStudyInstanceUid(), seriesUid, perInstance ? head.getSopInstanceUid() : null);
    }

    /** 索引にあることを確かめる（直した版は手で作ったものでもよいので、来歴は問わない）。 */
    void requireStored(String seriesUid, String sopUid) {
        List<DicomInstance> insts = source.bySeries(seriesUid);
        if (insts.isEmpty() || (sopUid != null
                && insts.stream().noneMatch(i -> sopUid.equals(i.getSopInstanceUid())))) {
            throw new IllegalArgumentException("直した版がありません");
        }
    }

    private static String key(String seriesUid, String sopUid) {
        return seriesUid + "/" + (sopUid == null ? "" : sopUid);
    }

    private static AiResult result(DicomInstance i, String sopUid, long count, Header h,
                                   Map<String, AiReviewEntry> latest, Map<String, AiMaskRevision> edited) {
        AiReviewEntry e = latest.get(key(i.getSeriesInstanceUid(), sopUid));
        String status = e == null || AiReviewDecision.REVOKED.name().equals(e.getDecision())
                ? "UNREVIEWED" : e.getDecision();
        return new AiResult(i.getStudyInstanceUid(), i.getSeriesInstanceUid(), sopUid, h.kind(), i.getModality(),
                i.getSeriesDescription(), count, i.getReceivedAt(), h.algorithms(), status, e,
                edited.get(key(i.getSeriesInstanceUid(), sopUid)));
    }

    private Header header(DicomInstance i, Path file) {
        if (file == null) {
            return null;
        }
        try {
            long modified = Files.getLastModifiedTime(file).toMillis();
            long size = Files.size(file);
            Cached c = cache.get(file);
            if (c != null && c.modified() == modified && c.size() == size) {
                return c.header();
            }
            Attributes ds = AiProvenance.readHeader(file);
            Header h = new Header(AiProvenance.kind(ds), AiProvenance.of(ds));
            cache.put(file, new Cached(modified, size, h));
            return h;
        } catch (IOException e) {
            log.warn("AI の来歴を読めません: sop={}: {}", i.getSopInstanceUid(), e.toString());
            return null;
        }
    }
}
