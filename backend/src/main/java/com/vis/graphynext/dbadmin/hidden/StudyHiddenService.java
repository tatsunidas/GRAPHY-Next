/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.hidden;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/** 検査の「非表示」の状態。 */
@Service
public class StudyHiddenService {

    private final StudyHiddenRepository hidden;
    private final DicomInstanceRepository instances;

    public StudyHiddenService(StudyHiddenRepository hidden, DicomInstanceRepository instances) {
        this.hidden = hidden;
        this.instances = instances;
    }

    @Transactional(readOnly = true)
    public List<String> list() {
        return hidden.findAll().stream().map(StudyHidden::getStudyInstanceUid).sorted().toList();
    }

    /**
     * まとめて非表示にする・表示に戻す。非表示にするときは、保管庫に無い検査が 1 件でもあれば何も変えずに拒否する
     * （IllegalArgumentException）。同じ操作を重ねてもよい。
     */
    @Transactional
    public void set(List<String> studyUids, boolean hide) {
        if (studyUids == null || studyUids.isEmpty()
                || studyUids.stream().anyMatch(u -> u == null || u.isBlank())) {
            throw new IllegalArgumentException("studyUids は必須です");
        }
        Set<String> uids = new LinkedHashSet<>(studyUids);
        if (!hide) {
            uids.forEach(hidden::deleteById);
            return;
        }
        for (String uid : uids) {
            if (instances.countByStudyInstanceUid(uid) == 0) {
                throw new IllegalArgumentException("その検査は保管庫にありません: " + uid);
            }
        }
        for (String uid : uids) {
            if (!hidden.existsById(uid)) {
                hidden.save(new StudyHidden(uid, Instant.now()));
            }
        }
    }

    /** 画像を消したあと、画像が 1 件も残っていない検査の記録を消す（取り込み直したら表示される）。 */
    @Transactional
    public void forgetDeleted(List<DicomInstance> removed) {
        removed.stream().map(DicomInstance::getStudyInstanceUid).filter(Objects::nonNull).distinct()
                .filter(uid -> instances.countByStudyInstanceUid(uid) == 0)
                .forEach(hidden::deleteById);
    }
}
