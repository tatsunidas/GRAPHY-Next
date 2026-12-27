/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.tracking;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface TrackingIdentityRepository extends JpaRepository<TrackingIdentity, Long> {

    Optional<TrackingIdentity> findByStudyInstanceUidAndOriginAndTrackingId(
            String studyInstanceUid, String origin, String trackingId);
}
