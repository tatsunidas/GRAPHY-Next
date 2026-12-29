/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.dicom.store.DicomInstance;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;

/** AI の結果を探すための、索引の読み出し。非表示の検査は含めない。 */
public interface AiResultSourceRepository extends Repository<DicomInstance, String> {

    /** 1 インスタンスが 1 件の結果になるもの（SEG・GSPS）。 */
    @Query("""
            select i from DicomInstance i
            where i.modality in ('SEG', 'PR')
              and i.studyInstanceUid not in (select h.studyInstanceUid from StudyHidden h)
            """)
    List<DicomInstance> perInstanceCandidates();

    interface SeriesHead {
        String getSopUid();

        long getCount();
    }

    /** 画像のシリーズ（Parametric Map・派生画像の候補）ごとの代表 1 件と枚数。 */
    @Query("""
            select min(i.sopInstanceUid) as sopUid, count(i) as count
            from DicomInstance i
            where (i.modality is null
                   or i.modality not in ('SEG', 'PR', 'SR', 'KO', 'DOC', 'REG', 'RTSTRUCT', 'RTPLAN', 'RTDOSE', 'RTRECORD'))
              and i.studyInstanceUid not in (select h.studyInstanceUid from StudyHidden h)
            group by i.studyInstanceUid, i.seriesInstanceUid
            """)
    List<SeriesHead> seriesHeads();

    @Query("select i from DicomInstance i where i.sopInstanceUid in :sopUids")
    List<DicomInstance> bySopUids(@Param("sopUids") Collection<String> sopUids);

    @Query("select i from DicomInstance i where i.seriesInstanceUid = :seriesUid order by i.sopInstanceUid")
    List<DicomInstance> bySeries(@Param("seriesUid") String seriesUid);
}
