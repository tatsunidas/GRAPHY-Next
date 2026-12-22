/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface AutoSendItemRepository extends JpaRepository<AutoSendItem, String> {

    @Query("select i from AutoSendItem i where i.aeTitle = :ae and i.state = 'PENDING' and i.nextAttemptAt <= :now order by i.createdAt")
    List<AutoSendItem> findDue(@Param("ae") String ae, @Param("now") long now);

    long countByState(String state);

    @Query("select min(i.createdAt) from AutoSendItem i where i.state = 'PENDING'")
    Long oldestPendingCreatedAt();

    /** 設定の送信先と違う待ちに、送らない理由を付ける（毎周期同じ文言なら更新しない）。 */
    @Modifying
    @Transactional
    @Query("update AutoSendItem i set i.lastError = :msg where i.state = 'PENDING' and i.aeTitle <> :ae and (i.lastError is null or i.lastError <> :msg)")
    int markOtherDestination(@Param("ae") String ae, @Param("msg") String msg);

    /** ［今すぐ再送］: 設定の送信先の待ちと拒否を、いま送る状態に戻す。 */
    @Modifying
    @Transactional
    @Query("update AutoSendItem i set i.state = 'PENDING', i.attempts = 0, i.nextAttemptAt = :now, i.lastError = null where i.aeTitle = :ae")
    int resetForRetry(@Param("ae") String ae, @Param("now") long now);
}
