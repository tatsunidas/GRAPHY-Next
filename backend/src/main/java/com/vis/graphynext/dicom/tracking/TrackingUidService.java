/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.tracking;

import org.dcm4che3.util.UIDUtils;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;

/**
 * 追跡 UID を、検査・出所・追跡 ID から一意に決める。SR（Tracking Unique Identifier）と
 * SEG（TrackingUID）が同じ値を使うための共通の入口。
 */
@Service
public class TrackingUidService {

    /** 本体自身が作るもの（プラグインでないもの）の出所。 */
    public static final String CORE_ORIGIN = "core";

    private final TrackingIdentityRepository repo;

    public TrackingUidService(TrackingIdentityRepository repo) {
        this.repo = repo;
    }

    /**
     * 追跡 UID を返す。{@code explicitUid} があればそれを使う（記録が無ければ、後の書き出しが同じ値を使えるよう記録する。
     * 記録が既にあって値が違うときは、記録を書き換えずに明示された値をこの 1 回だけ使う）。
     * 無ければ、記録があればその値、無ければ採番して記録する。
     */
    public String resolve(String studyInstanceUid, String origin, String trackingId, String explicitUid) {
        String org = origin == null || origin.isBlank() ? CORE_ORIGIN : origin;
        var existing = repo.findByStudyInstanceUidAndOriginAndTrackingId(studyInstanceUid, org, trackingId);
        if (explicitUid != null && !explicitUid.isBlank()) {
            if (existing.isEmpty()) {
                store(studyInstanceUid, org, trackingId, explicitUid);
            }
            return explicitUid;
        }
        if (existing.isPresent()) {
            return existing.get().getTrackingUid();
        }
        return store(studyInstanceUid, org, trackingId, UIDUtils.createUID());
    }

    private String store(String study, String origin, String trackingId, String uid) {
        try {
            repo.saveAndFlush(new TrackingIdentity(study, origin, trackingId, uid));
            return uid;
        } catch (DataIntegrityViolationException raced) {
            // 同時に別の書き出しが先に記録した。その値を使う。
            return repo.findByStudyInstanceUidAndOriginAndTrackingId(study, origin, trackingId)
                    .map(TrackingIdentity::getTrackingUid).orElseThrow(() -> raced);
        }
    }
}
